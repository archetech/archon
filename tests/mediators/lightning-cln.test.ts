import { createServer, type AddressInfo } from 'net';
import nock from 'nock';
import { createInvoice, checkInvoice } from '../../services/mediators/lightning/src/lightning.ts';
import { LightningUnavailableError } from '../../services/mediators/lightning/src/errors.ts';

// nock patches the http module and the global Headers class, which every test
// file shares. Restoring them lets this file's module graph be collected.
afterAll(() => {
    nock.restore();
});

const CLN = 'https://cln.test:3001';
const config = { restUrl: CLN, rune: 'test-rune' };

// A port on this host that nothing listens on: bound, read, then released.
async function closedPort(): Promise<number> {
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>(resolve => server.close(() => resolve()));
    return port;
}

afterEach(() => {
    nock.cleanAll();
});

describe('CLN createInvoice', () => {
    it('refuses to ask CLN without a rune', async () => {
        const scope = nock(CLN).post('/v1/invoice').reply(200, {});

        await expect(createInvoice({ restUrl: CLN, rune: '' }, 21, 'memo'))
            .rejects.toStrictEqual(new LightningUnavailableError('CLN rune is not configured'));
        expect(scope.isDone()).toBe(false);
    });

    it('asks for the amount in millisats with the rune and a unique label', async () => {
        let sent: any;
        let headers: Record<string, any> = {};
        nock(CLN)
            .post('/v1/invoice')
            .reply(function (_uri, body) {
                sent = body;
                headers = this.req.headers;
                return [200, { bolt11: 'lnbc210n1', payment_hash: 'hash-1', expires_at: Math.floor(Date.now() / 1000) + 600 }];
            });

        const invoice = await createInvoice(config, 21, 'coffee');

        expect(sent.amount_msat).toBe(21000);
        expect(sent.description).toBe('coffee');
        expect(sent.label).toMatch(/^lightning-mediator-\d+-[0-9a-f]{8}$/);
        expect(headers.rune).toBe('test-rune');
        expect(invoice.paymentRequest).toBe('lnbc210n1');
        expect(invoice.paymentHash).toBe('hash-1');
        expect(invoice.amountSat).toBe(21);
        expect(invoice.label).toBe(sent.label);
        // Seconds from now until CLN's absolute expiry.
        expect(invoice.expiry).toBeGreaterThan(590);
        expect(invoice.expiry).toBeLessThanOrEqual(600);
    });

    it('takes an hour as the expiry when CLN gives none', async () => {
        nock(CLN).post('/v1/invoice').reply(200, { bolt11: 'lnbc1', payment_hash: 'hash-1' });

        const invoice = await createInvoice(config, 1, '');

        expect(invoice.expiry).toBe(3600);
    });

    it.each([
        ['message', { message: 'Duplicate label' }, 'Duplicate label'],
        ['error', { error: 'Rune not authorized' }, 'Rune not authorized'],
    ])('reports CLN\'s %s', async (_field, body, expected) => {
        nock(CLN).post('/v1/invoice').reply(400, body);

        await expect(createInvoice(config, 21, 'memo')).rejects.toStrictEqual(new LightningUnavailableError(expected));
    });

    it('reports axios\' error code when CLN gives no detail', async () => {
        nock(CLN).post('/v1/invoice').reply(500, {});

        await expect(createInvoice(config, 21, 'memo'))
            .rejects.toStrictEqual(new LightningUnavailableError('ERR_BAD_RESPONSE'));
    });

    it('reports the error code when CLN cannot be reached', async () => {
        await expect(createInvoice({ restUrl: `https://127.0.0.1:${await closedPort()}`, rune: 'r' }, 21, 'memo'))
            .rejects.toStrictEqual(new LightningUnavailableError('ECONNREFUSED'));
    });
});

describe('CLN checkInvoice', () => {
    it('reports a paid invoice with its preimage and amount in sats', async () => {
        let sent: any;
        nock(CLN)
            .post('/v1/listinvoices')
            .reply((_uri, body) => {
                sent = body;
                return [200, {
                    invoices: [
                        { payment_hash: 'other', status: 'paid' },
                        { payment_hash: 'hash-1', status: 'paid', payment_preimage: 'pre-1', amount_msat: 21999 },
                    ],
                }];
            });

        const result = await checkInvoice(config, 'hash-1');

        expect(sent).toEqual({ payment_hash: 'hash-1' });
        expect(result).toEqual({ paid: true, preimage: 'pre-1', paymentHash: 'hash-1', amountSat: 21 });
    });

    it('reports an unpaid invoice without an amount when CLN gives none', async () => {
        nock(CLN).post('/v1/listinvoices').reply(200, { invoices: [{ payment_hash: 'hash-1', status: 'unpaid' }] });

        const result = await checkInvoice(config, 'hash-1');

        expect(result).toEqual({ paid: false, preimage: undefined, paymentHash: 'hash-1', amountSat: undefined });
    });

    it.each([
        ['no matching invoice', { invoices: [{ payment_hash: 'other', status: 'paid' }] }],
        ['no invoices at all', {}],
    ])('reports an invoice it cannot find as unpaid (%s)', async (_case, body) => {
        nock(CLN).post('/v1/listinvoices').reply(200, body);

        await expect(checkInvoice(config, 'hash-1')).resolves.toEqual({ paid: false, paymentHash: 'hash-1' });
    });

    it.each([
        [{ message: 'bad rune' }, 'bad rune'],
        [{ error: 'not found' }, 'not found'],
        [{}, 'ERR_BAD_RESPONSE'],
    ])('reports a CLN failure', async (body, expected) => {
        nock(CLN).post('/v1/listinvoices').reply(502, body);

        await expect(checkInvoice(config, 'hash-1')).rejects.toStrictEqual(new LightningUnavailableError(expected));
    });

    it('reports the error code when CLN cannot be reached', async () => {
        await expect(checkInvoice({ restUrl: `https://127.0.0.1:${await closedPort()}`, rune: 'r' }, 'hash-1'))
            .rejects.toStrictEqual(new LightningUnavailableError('ECONNREFUSED'));
    });
});
