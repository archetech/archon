import { Operation } from '@didcid/gatekeeper/types';
import CipherNode from '@didcid/cipher/node';
import { JsonPinStore } from './state.js';
import type { PinningServiceProvider, ProviderPinStatus } from './provider.js';
import { providerError } from './provider.js';

export interface PinningGatekeeper {
    getQueue(registry: string): Promise<Operation[]>;
    clearQueue(registry: string, operations: Operation[]): Promise<boolean>;
    addJSON(data: object): Promise<string>;
}

export interface ProcessQueueResult {
    queued: number;
    pinned: number;
    pending: number;
    failed: number;
    lastError?: string;
    lastFailedFingerprint?: string;
}

function registryOf(operation: Operation): string | undefined {
    return operation.registration?.registry;
}

export function fingerprintOperation(cipher: CipherNode, operation: Operation): string {
    return cipher.hashJSON(JSON.parse(cipher.canonicalizeJSON(operation)));
}

export async function operationCid(gatekeeper: PinningGatekeeper, cipher: CipherNode, operation: Operation): Promise<string> {
    const canonical = JSON.parse(cipher.canonicalizeJSON(operation));
    return gatekeeper.addJSON(canonical);
}

// Whether the provider answered and refused the request (a 4xx response), as
// opposed to not answering or failing itself. A refusal is about one request,
// so the rest of the queue is still worth trying. Rate limiting (429) is not a
// refusal: it applies to every request, so the run stops.
function refusedByProvider(error: any): boolean {
    const status = error?.response?.status;

    return typeof status === 'number' && status >= 400 && status < 500 && status !== 429;
}

function pinName(fingerprint: string): string {
    return `archon-${fingerprint.slice(0, 16)}`;
}

export async function processPinningQueue(
    registry: string,
    gatekeeper: PinningGatekeeper,
    store: JsonPinStore,
    cipher: CipherNode,
    provider: PinningServiceProvider,
    origins: string[]
): Promise<ProcessQueueResult> {
    await store.load();
    const operations = await gatekeeper.getQueue(registry);
    const pinned: Operation[] = [];
    let pending = 0;
    let failed = 0;
    let lastError: string | undefined;
    let lastFailedFingerprint: string | undefined;

    for (const operation of operations) {
        const fingerprint = fingerprintOperation(cipher, operation);
        const existing = store.get(fingerprint);

        if (existing?.status === 'pinned') {
            pinned.push(operation);
            continue;
        }

        let cid = existing?.cid;
        const opRegistry = registryOf(operation);

        try {
            cid ||= await operationCid(gatekeeper, cipher, operation);

            let requestid = existing?.provider === provider.name ? existing.requestid : undefined;
            let status: ProviderPinStatus | undefined;

            if (requestid) {
                try {
                    status = await provider.getStatus(requestid);
                } catch (error: any) {
                    if (!refusedByProvider(error)) {
                        throw error;
                    }
                    // The provider no longer has this request, so its status
                    // can never be read. The pin is submitted again.
                    requestid = undefined;
                }
            }

            if (!status) {
                try {
                    status = await provider.pin({
                        cid,
                        name: pinName(fingerprint),
                        origins,
                        meta: {
                            archonFingerprint: fingerprint,
                            archonCid: cid,
                        },
                    });
                } catch (error: any) {
                    if (!refusedByProvider(error)) {
                        throw error;
                    }
                    // A provider refuses a second pin of a CID it already has.
                    // Its own record of that pin is used in place of a new one.
                    const found = await provider.find(cid);
                    if (!found) {
                        throw error;
                    }
                    status = found;
                }
            }

            if (requestid) {
                await store.recordStatus(fingerprint, status.status, status.response);
            } else {
                await store.recordSubmitted(
                    fingerprint,
                    cid,
                    opRegistry,
                    provider.name,
                    status.requestid,
                    status.status,
                    status.response
                );
            }

            if (status.status === 'pinned') {
                pinned.push(operation);
                continue;
            }

            if (status.status === 'failed') {
                failed += 1;
                lastError = 'Pinning provider reported failed status';
                lastFailedFingerprint = fingerprint;
                await store.recordFailure(fingerprint, cid, opRegistry, provider.name, lastError, true);
                continue;
            }

            pending += 1;
        } catch (error: any) {
            const message = providerError(error);
            if (cid) {
                await store.recordFailure(fingerprint, cid, opRegistry, provider.name, message);
            }
            failed += 1;
            lastError = message;
            lastFailedFingerprint = fingerprint;
            // A refusal concerns this operation only. Anything else means the
            // provider or the node cannot be used right now, so the run stops
            // and the rest is tried at the next one.
            if (refusedByProvider(error)) {
                continue;
            }
            break;
        }
    }

    if (pinned.length > 0) {
        await gatekeeper.clearQueue(registry, pinned);
    }

    return {
        queued: operations.length,
        pinned: pinned.length,
        pending,
        failed,
        lastError,
        lastFailedFingerprint,
    };
}
