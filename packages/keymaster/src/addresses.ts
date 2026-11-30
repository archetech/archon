import { isPrivateHostname, fetchPublicHttps } from '@didcid/common/net';
import { CID } from 'multiformats/cid';
import {
    InvalidParameterError,
    KeymasterError,
    WalletNotFoundError,
} from '@didcid/common/errors';
import type {
    AddressInfo,
    AddressCheckResult,
    ResolvedAddressInfo,
    IDInfo,
    StoredAddressInfo,
    WalletFile,
} from '@didcid/keymaster/types';
import type Keymaster from './keymaster.js';

export function isValidDID(did: string): boolean {
    if (typeof did !== 'string' || !did.startsWith('did:')) {
        return false;
    }

    const parts = did.split(':');
    if (parts.length < 3) {
        return false;
    }

    const suffix = parts.pop();
    if (!suffix) {
        return false;
    }

    try {
        CID.parse(suffix);
        return true;
    }
    catch {
        return false;
    }
}

const ADDRESS_CHALLENGE_RESPONSE_RETRIES = 5;
const ADDRESS_CHALLENGE_RESPONSE_DELAY_MS = 1000;

// The private members of the Keymaster that the address code uses.
export interface AddressInternals {
    mutateWallet(mutator: (wallet: WalletFile) => void | Promise<void>): Promise<void>;
}

export class Addresses {
    constructor(private readonly keymaster: Keymaster, private readonly internals: AddressInternals) { }

    private normalizeAddressDomain(domain: string): string {
        if (typeof domain !== 'string' || !domain.trim()) {
            throw new InvalidParameterError('domain');
        }

        const trimmed = domain.trim().toLowerCase();

        try {
            const url = trimmed.includes('://')
                ? new URL(trimmed)
                : new URL(`https://${trimmed}`);

            if (!url.hostname) {
                throw new Error('missing hostname');
            }

            // Rejected here rather than at each call site: getAddress,
            // importAddress and checkAddress all normalize through this
            // method, and the guard used to sit on only one of the three
            // paths that fetch a caller-supplied host (#252).
            if (isPrivateHostname(url.hostname)) {
                throw new InvalidParameterError('domain');
            }

            return url.host.toLowerCase();
        }
        catch {
            throw new InvalidParameterError('domain');
        }
    }

    private parseAddress(address: string): {
        address: string;
        name: string;
        domain: string;
    } {
        if (typeof address !== 'string' || !address.trim()) {
            throw new InvalidParameterError('address');
        }

        const trimmed = address.trim().toLowerCase();
        const parts = trimmed.split('@');

        if (parts.length !== 2 || !parts[0] || !parts[1]) {
            throw new InvalidParameterError('address');
        }

        const [name, domainText] = parts;
        const domain = this.normalizeAddressDomain(domainText);

        return {
            address: `${name}@${domain}`,
            name,
            domain,
        };
    }

    private async getResponseData(response: Response): Promise<any> {
        try {
            return await response.json();
        }
        catch {
            return null;
        }
    }

    private async getResponseError(response: Response, fallback: string): Promise<string> {
        const data = await this.getResponseData(response);

        if (typeof data?.message === 'string') {
            return data.message;
        }

        if (typeof data?.error === 'string') {
            return data.error;
        }

        return fallback;
    }

    private addressApiEndpoints(domain: string, path: string): string[] {
        return [
            `https://${domain}/names/api/${path}`,
            `https://${domain}/api/${path}`,
        ];
    }

    private async fetchAddressApiResponse(
        domain: string,
        path: string,
        init: RequestInit | undefined,
        fallback: string
    ): Promise<Response> {
        let lastResponse: Response | null = null;
        let sawNetworkError = false;

        for (const endpoint of this.addressApiEndpoints(domain, path)) {
            try {
                const response = await fetchPublicHttps(endpoint, init);

                if (response.ok) {
                    return response;
                }

                lastResponse = response;
            }
            catch {
                sawNetworkError = true;
            }
        }

        if (lastResponse) {
            throw new KeymasterError(await this.getResponseError(lastResponse, fallback));
        }

        if (sawNetworkError) {
            throw new KeymasterError(fallback);
        }

        throw new KeymasterError(fallback);
    }

    private async createAddressBearerToken(domain: string): Promise<string> {
        let lastError = 'Failed to fetch address challenge';

        for (const endpoint of this.addressApiEndpoints(domain, 'challenge')) {
            try {
                const response = await fetchPublicHttps(endpoint);

                if (!response.ok) {
                    lastError = await this.getResponseError(response, lastError);
                    continue;
                }

                const data = await this.getResponseData(response);
                if (typeof data?.challenge !== 'string') {
                    lastError = 'Invalid address challenge';
                    continue;
                }

                return this.keymaster.createResponse(data.challenge, {
                    retries: ADDRESS_CHALLENGE_RESPONSE_RETRIES,
                    delay: ADDRESS_CHALLENGE_RESPONSE_DELAY_MS,
                });
            }
            catch (error) {
                // No wallet is not a property of this endpoint; trying the next
                // one cannot help, and reporting it as a challenge failure hides
                // the remedy.
                if (error instanceof WalletNotFoundError) {
                    throw error;
                }
                lastError = 'Failed to fetch address challenge';
            }
        }

        throw new KeymasterError(lastError);
    }

    private async fetchAddressRelayAgent(domain: string): Promise<string | null> {
        for (const endpoint of this.addressApiEndpoints(domain, 'config')) {
            try {
                const response = await fetchPublicHttps(endpoint);

                if (!response.ok) {
                    continue;
                }

                const data = await this.getResponseData(response);
                const candidate = data?.relayAgent ?? data?.heraldRelayAgent;

                if (typeof candidate === 'string' && isValidDID(candidate)) {
                    return candidate;
                }
            }
            catch {
                // Relay discovery is optional; address claims should still succeed.
            }
        }

        return null;
    }

    private addressMetadata(info: StoredAddressInfo): AddressInfo {
        const metadata: Record<string, any> = { ...info };
        delete metadata.name;
        return metadata as AddressInfo;
    }

    private collectAddresses(id: IDInfo | undefined): Record<string, AddressInfo> {
        const addresses: Record<string, AddressInfo> = {};

        for (const [domain, info] of Object.entries(id?.addresses || {})) {
            addresses[`${info.name}@${domain}`] = this.addressMetadata(info);
        }

        return addresses;
    }

    async listAddresses(): Promise<Record<string, AddressInfo>> {
        const wallet = await this.keymaster.loadWallet();

        if (!wallet.current) {
            return {};
        }

        return this.collectAddresses(wallet.ids[wallet.current]);
    }

    async getAddress(domain: string): Promise<ResolvedAddressInfo | null> {
        const normalizedDomain = this.normalizeAddressDomain(domain);
        const id = await this.keymaster.fetchIdInfo();
        const stored = id.addresses?.[normalizedDomain];

        if (!stored) {
            return null;
        }

        return {
            domain: normalizedDomain,
            name: stored.name,
            address: `${stored.name}@${normalizedDomain}`,
            ...this.addressMetadata(stored),
        };
    }

    async importAddress(domain: string): Promise<Record<string, AddressInfo>> {
        const normalizedDomain = this.normalizeAddressDomain(domain);
        const current = await this.keymaster.fetchIdInfo();
        const response = await fetchPublicHttps(`https://${normalizedDomain}/.well-known/names`);

        if (!response.ok) {
            throw new KeymasterError(await this.getResponseError(response, 'Failed to import addresses'));
        }

        const data = await this.getResponseData(response) as { names?: Record<string, string> } | null;
        const names = data?.names && typeof data.names === 'object' ? data.names : {};
        const imported: Record<string, AddressInfo> = {};
        const added = new Date().toISOString();
        const relay = await this.fetchAddressRelayAgent(normalizedDomain);

        await this.internals.mutateWallet((wallet) => {
            const id = wallet.ids[wallet.current!];
            if (!id.addresses) {
                id.addresses = {};
            }

            for (const [name, did] of Object.entries(names)) {
                if (did !== current.did) {
                    continue;
                }

                const address = `${String(name).toLowerCase()}@${normalizedDomain}`;
                id.addresses[normalizedDomain] = {
                    name: String(name).toLowerCase(),
                    added,
                    ...(relay ? { relay } : {}),
                };
                imported[address] = {
                    added,
                    ...(relay ? { relay } : {}),
                };
            }
        });

        return imported;
    }

    async checkAddress(address: string): Promise<AddressCheckResult> {
        const parsed = this.parseAddress(address);

        let response: Response;
        try {
            response = await fetchPublicHttps(`https://${parsed.domain}/.well-known/names/${encodeURIComponent(parsed.name)}`);
        }
        catch {
            return {
                address: parsed.address,
                status: 'unreachable',
                available: false,
                did: null,
            };
        }

        if (response.status === 404) {
            const contentType = response.headers.get('content-type') || '';
            const data = contentType.includes('application/json')
                ? await this.getResponseData(response)
                : null;

            if (typeof data?.error === 'string' && data.error === 'Name not found') {
                return {
                    address: parsed.address,
                    status: 'available',
                    available: true,
                    did: null,
                };
            }

            return {
                address: parsed.address,
                status: 'unsupported',
                available: false,
                did: null,
            };
        }

        if (!response.ok) {
            throw new KeymasterError(await this.getResponseError(response, 'Failed to check address'));
        }

        const data = await this.getResponseData(response);

        if (typeof data?.did !== 'string') {
            return {
                address: parsed.address,
                status: 'unsupported',
                available: false,
                did: null,
            };
        }

        return {
            address: parsed.address,
            status: 'claimed',
            available: false,
            did: data.did,
        };
    }

    async addAddress(address: string): Promise<boolean> {
        const parsed = this.parseAddress(address);
        const bearerToken = await this.createAddressBearerToken(parsed.domain);
        await this.fetchAddressApiResponse(parsed.domain, 'name', {
            method: 'PUT',
            headers: {
                Authorization: `Bearer ${bearerToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: parsed.name }),
        }, 'Failed to add address');
        const relay = await this.fetchAddressRelayAgent(parsed.domain);

        await this.internals.mutateWallet((wallet) => {
            const id = wallet.ids[wallet.current!];
            if (!id.addresses) {
                id.addresses = {};
            }

            id.addresses[parsed.domain] = {
                name: parsed.name,
                added: new Date().toISOString(),
                ...(relay ? { relay } : {}),
            };
        });

        return true;
    }

    async removeAddress(address: string): Promise<boolean> {
        const parsed = this.parseAddress(address);
        const id = await this.keymaster.fetchIdInfo();
        const stored = id.addresses?.[parsed.domain];

        if (!stored || stored.name !== parsed.name) {
            throw new InvalidParameterError('address');
        }

        const bearerToken = await this.createAddressBearerToken(parsed.domain);
        await this.fetchAddressApiResponse(parsed.domain, 'name', {
            method: 'DELETE',
            headers: {
                Authorization: `Bearer ${bearerToken}`,
            },
        }, 'Failed to remove address');

        await this.internals.mutateWallet((wallet) => {
            const id = wallet.ids[wallet.current!];
            const addresses = id.addresses;
            const stored = addresses?.[parsed.domain];
            if (!addresses || !stored || stored.name !== parsed.name) {
                return;
            }

            delete addresses[parsed.domain];
        });

        return true;
    }

    private resolveStoredAddressForPublish(id: IDInfo, address?: string): {
        address: string;
        info: StoredAddressInfo;
    } {
        if (address !== undefined) {
            const parsed = this.parseAddress(address);
            const stored = id.addresses?.[parsed.domain];

            if (!stored || stored.name !== parsed.name) {
                throw new InvalidParameterError('address');
            }

            return {
                address: parsed.address,
                info: stored,
            };
        }

        const entries = Object.entries(id.addresses || {});

        if (entries.length !== 1) {
            throw new InvalidParameterError('address');
        }

        const [domain, info] = entries[0];
        return {
            address: `${info.name}@${domain}`,
            info,
        };
    }

    async publishAddress(address?: string, name?: string): Promise<boolean> {
        const id = await this.keymaster.fetchIdInfo(name);
        const did = id.did;
        const stored = this.resolveStoredAddressForPublish(id, address);
        const doc = await this.keymaster.resolveDID(did);
        const didDocument = { ...doc.didDocument! };
        const serviceId = `${did}#email`;
        const services = (didDocument.service || []).filter(s => s.id !== serviceId);
        const didDocumentData = {
            ...(doc.didDocumentData as Record<string, unknown> || {}),
            address: stored.address,
        };

        if (stored.info.relay) {
            services.push({
                id: serviceId,
                type: 'Email',
                serviceEndpoint: `mailto:${stored.address}`,
            });
        }

        if (services.length > 0) {
            didDocument.service = services;
        }
        else {
            delete didDocument.service;
        }

        return this.keymaster.updateDID(did, { didDocument, didDocumentData });
    }

    async unpublishAddress(name?: string): Promise<boolean> {
        const id = await this.keymaster.fetchIdInfo(name);
        const did = id.did;
        const doc = await this.keymaster.resolveDID(did);
        const didDocument = { ...doc.didDocument! };
        const serviceId = `${did}#email`;
        const services = (didDocument.service || []).filter(s => s.id !== serviceId);
        const didDocumentData = { ...(doc.didDocumentData as Record<string, unknown> || {}) };

        delete didDocumentData.address;

        if (services.length > 0) {
            didDocument.service = services;
        }
        else {
            delete didDocument.service;
        }

        return this.keymaster.updateDID(did, { didDocument, didDocumentData });
    }
}
