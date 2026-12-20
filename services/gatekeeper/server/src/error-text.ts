import type { Response } from 'express';

// Sends an error's text as plain text. Express's `res.send` of a string
// defaults to text/html, and error text can repeat what the caller sent (a
// registry name, a CID, an operation field), which a browser opening the
// address would then run as a page of this origin.
export function sendErrorText(res: Response, status: number, error: unknown): void {
    res.status(status)
        .type('text/plain')
        .set('X-Content-Type-Options', 'nosniff')
        .send(String(error));
}
