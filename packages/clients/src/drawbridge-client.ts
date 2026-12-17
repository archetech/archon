import {
    DataIntegrityProof,
    DrawbridgeInterface,
    GatekeeperClientOptions,
    LightningBalance,
    LightningUnpublication,
    LightningConfig,
    LightningInvoice,
    LightningPayment,
    LightningPaymentRecord,
    LightningPaymentStatus,
    MemeplexIndexerAnswer,
} from './gatekeeper-types.js';
import GatekeeperClient, { throwError } from './gatekeeper-client.js';
import { segment } from './path.js';

export * from './gatekeeper-types.js';

export default class DrawbridgeClient extends GatekeeperClient implements DrawbridgeInterface {

    static override async create(options: GatekeeperClientOptions): Promise<DrawbridgeClient> {
        const client = new DrawbridgeClient();
        await client.connect(options);
        return client;
    }

    async isLightningSupported(): Promise<boolean> {
        try {
            const response = await this.axios.get(`${this.API}/lightning/supported`);
            return response.data?.supported === true;
        } catch {
            return false;
        }
    }

    async createLightningWallet(name: string): Promise<LightningConfig> {
        try {
            const response = await this.axios.post(`${this.API}/lightning/wallet`, { name });
            return response.data;
        } catch (error) {
            throwError(error);
        }
    }

    async getLightningBalance(invoiceKey: string): Promise<LightningBalance> {
        try {
            const response = await this.axios.post(`${this.API}/lightning/balance`, { invoiceKey });
            return response.data;
        } catch (error) {
            throwError(error);
        }
    }

    async createLightningInvoice(invoiceKey: string, amount: number, memo: string): Promise<LightningInvoice> {
        try {
            const response = await this.axios.post(`${this.API}/lightning/invoice`, { invoiceKey, amount, memo });
            return response.data;
        } catch (error) {
            throwError(error);
        }
    }

    async payLightningInvoice(adminKey: string, bolt11: string): Promise<LightningPayment> {
        try {
            const response = await this.axios.post(`${this.API}/lightning/pay`, { adminKey, bolt11 });
            return response.data;
        } catch (error) {
            throwError(error);
        }
    }

    async checkLightningPayment(invoiceKey: string, paymentHash: string): Promise<LightningPaymentStatus> {
        try {
            const response = await this.axios.post(`${this.API}/lightning/payment`, { invoiceKey, paymentHash });
            return response.data;
        } catch (error) {
            throwError(error);
        }
    }

    async publishLightning(did: string, invoiceKey: string, proof: DataIntegrityProof): Promise<{ ok: boolean; publicHost?: string }> {
        try {
            const response = await this.axios.post(`${this.API}/lightning/publish`, { did, invoiceKey, proof });
            return response.data;
        } catch (error) {
            throwError(error);
        }
    }

    // The node's public DIDComm relay endpoint (`<publicHost>/didcomm`), or
    // undefined if unconfigured or the gateway doesn't expose it (e.g. a plain
    // Gatekeeper). Used by publishDidComm to auto-discover its endpoint.
    async getDidCommEndpoint(): Promise<string | undefined> {
        try {
            const response = await this.axios.get(`${this.API}/didcomm-endpoint`);
            return response.data?.endpoint || undefined;
        } catch {
            return undefined;
        }
    }

    // The node mint's public URL (`<publicHost>/cashu`), or undefined if the
    // node runs no mint, its public host is not https, or the gateway doesn't
    // expose it (e.g. a plain Gatekeeper). Used by addCashu to find the node's
    // own mint.
    async getCashuMint(): Promise<string | undefined> {
        try {
            const response = await this.axios.get(`${this.API}/cashu-mint`);
            return response.data?.url || undefined;
        } catch {
            return undefined;
        }
    }

    async unpublishLightning(did: string, authority: LightningUnpublication): Promise<boolean> {
        try {
            const response = await this.axios.delete(`${this.API}/lightning/publish/${segment(did)}`, { data: authority });
            return response.data.ok;
        } catch (error) {
            throwError(error);
        }
    }

    async getLightningPayments(adminKey: string): Promise<LightningPaymentRecord[]> {
        try {
            const response = await this.axios.post(`${this.API}/lightning/payments`, { adminKey });
            return response.data.payments;
        } catch (error) {
            throwError(error);
        }
    }

    // The node's Memeplex indexer's answer for one object, read through the
    // public `/memeplex` mount, which is beside the node's API and not under
    // it. Every status is answered, not thrown; only a request that got no
    // answer at all throws.
    async getMemeplexPublication(did: string): Promise<MemeplexIndexerAnswer> {
        try {
            const response = await this.axios.get(`${this.baseUrl}/memeplex/api/v1/publications/${segment(did)}`, {
                validateStatus: () => true,
            });
            return { status: response.status, body: response.data };
        } catch (error) {
            throwError(error);
        }
    }

    async zapLightning(adminKey: string, did: string, amount: number, memo?: string): Promise<LightningPayment> {
        try {
            const response = await this.axios.post(`${this.API}/lightning/zap`, { adminKey, did, amount, memo });
            return response.data;
        } catch (error) {
            throwError(error);
        }
    }
}
