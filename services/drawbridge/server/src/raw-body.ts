import express from 'express';

// Herald's SendGrid Inbound Parse webhook, as Drawbridge exposes it.
export const INBOUND_EMAIL_PATH = '/names/api/inbound-email';

// Reads binary and multipart bodies into `req.body` as raw bytes, so that the
// proxies can pass them on unchanged. A POST to the IPFS stream route is left
// unread, since that route reads the request itself.
export function rawBodyParser(): express.RequestHandler {
    const rawParser = express.raw({ type: 'application/octet-stream', limit: '10mb' });
    // Capture multipart form data as raw bytes for proxy passthrough (e.g., SendGrid webhook)
    const multipartRawParser = express.raw({ type: 'multipart/*', limit: '10mb' });
    // SendGrid Inbound Parse posts an email of up to 30 MB to Herald, and
    // retries any answer that is not 2xx until it gives up, so a 413 here
    // loses the email. The margin covers the form's own encoding.
    const inboundEmailParser = express.raw({ type: 'multipart/*', limit: '35mb' });

    return (req, res, next) => {
        if (req.path === '/api/v1/ipfs/stream' && req.method === 'POST') {
            return next();
        }
        const contentType = req.headers['content-type'] || '';
        if (contentType.startsWith('multipart/')) {
            if (req.method === 'POST' && req.path === INBOUND_EMAIL_PATH) {
                return inboundEmailParser(req, res, next);
            }
            return multipartRawParser(req, res, next);
        }
        rawParser(req, res, next);
    };
}
