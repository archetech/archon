import type express from 'express';
import { GatekeeperQueueFullError, GatekeeperTimeoutError, GatekeeperUnavailableError } from '@didcid/clients/gatekeeper';
import {
    ArchonError,
    CashuUnavailableError,
    LightningUnavailableError,
    MemeplexUnavailableError,
    QueueFullError,
    UnknownIDError,
    WalletNotFoundError,
} from '@didcid/common/errors';

// Status by error class, the classification the Python service also uses
// (docs/services/keymaster/README.md §16.3, #1103/#1108). Routes used to hardcode
// a status in each catch block, inconsistently -- the same class of failure came
// back 400 on one route and 500 on another. Classifying by the thrown error puts
// a client error at 4xx and a server fault at 5xx wherever it is raised.
export function statusForError(error: unknown): number {
    if (error instanceof UnknownIDError || error instanceof WalletNotFoundError) {
        return 404;
    }
    if (error instanceof GatekeeperTimeoutError) {
        return 504;
    }
    if (error instanceof GatekeeperUnavailableError) {
        return 503;
    }
    if (error instanceof GatekeeperQueueFullError || error instanceof QueueFullError) {
        // The node cannot take the operation until its mediator clears some
        // of the registry's queue; a retry then can succeed.
        return 503;
    }
    if (error instanceof LightningUnavailableError || error instanceof CashuUnavailableError || error instanceof MemeplexUnavailableError) {
        // An upstream service is down -- not the caller's fault, not this
        // node's bug either.
        return 503;
    }
    if (error instanceof ArchonError) {
        // Every other Archon error is a bad request: invalid parameter, invalid
        // DID, invalid operation, an unmet precondition.
        return 400;
    }
    // An error this service did not classify is an unexpected fault.
    return 500;
}

// A client rethrows an upstream reply as the plain object it was, so String() would
// turn the reason into [object Object].
function errorText(error: unknown): string {
    if (error instanceof Error) {
        return error.toString();
    }
    if (error && typeof error === 'object') {
        const { error: detail, message } = error as { error?: unknown; message?: unknown };
        const text = detail ?? message;
        return typeof text === 'string' ? text : JSON.stringify(error);
    }
    return String(error);
}

export function sendError(res: express.Response, error: unknown): void {
    res.status(statusForError(error)).send({ error: errorText(error) });
}

// Resolve-style routes answer 404 for any failed resolution, but a Gatekeeper
// that timed out or could not be reached is no evidence the ID is unknown.
export function sendNotFound(res: express.Response, error: unknown, body: { error: string }): void {
    if (error instanceof GatekeeperTimeoutError || error instanceof GatekeeperUnavailableError) {
        sendError(res, error);
        return;
    }
    res.status(404).send(body);
}
