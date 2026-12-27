import { createServer, type AddressInfo } from 'net';
import nock from 'nock';
import {
    checkPayment,
    createInvoice,
    createWallet,
    getBalance,
    getPayments,
    payInvoice,
} from '../../services/mediators/lightning/src/lnbits.ts';
import { LightningPaymentError, LightningUnavailableError, PaymentNotFoundError } from '../../services/mediators/lightning/src/errors.ts';

// nock patches the http module and the global Headers class, which every test
// file shares. Restoring them lets this file's module graph be collected.
afterAll(() => {
    nock.restore();
});

const LNBITS = 'http://lnbits.test';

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

describe('LNbits createWallet', () => {
    it('creates an account and returns its keys', async () => {
        let sent: any;
        nock(LNBITS).post('/api/v1/account').reply((_uri, body) => {
            sent = body;
            return [200, { id: 'w1', adminkey: 'admin', inkey: 'invoice' }];
        });

        await expect(createWallet(LNBITS, 'archon')).resolves.toEqual({ walletId: 'w1', adminKey: 'admin', invoiceKey: 'invoice' });
        expect(sent).toEqual({ name: 'archon' });
    });
});

describe('LNbits error mapping', () => {
    // 400, 402 and 409 are refusals the caller can act on; anything else means
    // LNbits failed.
    it.each([400, 402, 409])('reports %s as a payment refusal with LNbits\' detail', async (status) => {
        nock(LNBITS).post('/api/v1/account').reply(status, { detail: 'not allowed' });

        await expect(createWallet(LNBITS, 'archon')).rejects.toStrictEqual(new LightningPaymentError('not allowed'));
    });

    it.each([401, 404, 500, 503])('reports %s as LNbits being unavailable', async (status) => {
        nock(LNBITS).post('/api/v1/account').reply(status, { detail: 'broken' });

        const error = await createWallet(LNBITS, 'archon').catch(e => e);
        expect(error).toBeInstanceOf(LightningUnavailableError);
        expect(error.message).toBe('Lightning service unavailable: broken');
    });

    it('reports axios\' error code when LNbits gives no detail', async () => {
        nock(LNBITS).post('/api/v1/account').reply(500, {});

        await expect(createWallet(LNBITS, 'archon'))
            .rejects.toStrictEqual(new LightningUnavailableError('ERR_BAD_RESPONSE'));
    });

    it('reports the error code when LNbits cannot be reached', async () => {
        await expect(createWallet(`http://127.0.0.1:${await closedPort()}`, 'archon')).rejects.toStrictEqual(new LightningUnavailableError('ECONNREFUSED'));
    });

    it('reports a balance reply with no balance as unavailable', async () => {
        nock(LNBITS).get('/api/v1/wallet').reply(200, {});

        await expect(getBalance(LNBITS, 'inkey')).rejects.toStrictEqual(new LightningUnavailableError('LNbits returned no wallet balance'));
    });
});

describe('LNbits createInvoice', () => {
    it('asks for an incoming payment with the invoice key', async () => {
        let sent: any;
        let key: any;
        nock(LNBITS).post('/api/v1/payments').reply(function (_uri, body) {
            sent = body;
            key = this.req.headers['x-api-key'];
            return [201, { payment_request: 'lnbc1', payment_hash: 'hash-1' }];
        });

        await expect(createInvoice(LNBITS, 'inkey', 21, 'coffee')).resolves.toEqual({ paymentRequest: 'lnbc1', paymentHash: 'hash-1' });
        expect(sent).toEqual({ out: false, amount: 21, memo: 'coffee' });
        expect(key).toBe('inkey');
    });

    it('sends a description as the hex of its UTF-8 bytes, for LNbits to hash, and no memo', async () => {
        let sent: any;
        nock(LNBITS).post('/api/v1/payments').reply((_uri, body) => {
            sent = body;
            return [201, { payment_request: 'lnbc1', payment_hash: 'hash-1' }];
        });

        await createInvoice(LNBITS, 'inkey', 21, 'coffee', '{"kind":9734,"content":"⚡"}');

        expect(sent).toEqual({
            out: false,
            amount: 21,
            unhashed_description: Buffer.from('{"kind":9734,"content":"⚡"}', 'utf8').toString('hex'),
        });
        expect(sent.unhashed_description.endsWith('e29aa1227d')).toBe(true);
    });

    it('reports a refusal', async () => {
        nock(LNBITS).post('/api/v1/payments').reply(400, { detail: 'amount too small' });

        await expect(createInvoice(LNBITS, 'inkey', 0, '')).rejects.toStrictEqual(new LightningPaymentError('amount too small'));
    });
});

describe('LNbits payInvoice', () => {
    it('pays with the admin key', async () => {
        let sent: any;
        let key: any;
        nock(LNBITS).post('/api/v1/payments').reply(function (_uri, body) {
            sent = body;
            key = this.req.headers['x-api-key'];
            return [201, { payment_hash: 'hash-2' }];
        });

        await expect(payInvoice(LNBITS, 'adminkey', 'lnbc1x')).resolves.toEqual({ paymentHash: 'hash-2' });
        expect(sent).toEqual({ out: true, bolt11: 'lnbc1x' });
        expect(key).toBe('adminkey');
    });

    it('reports too little money as a refusal', async () => {
        nock(LNBITS).post('/api/v1/payments').reply(402, { detail: 'Insufficient balance.' });

        await expect(payInvoice(LNBITS, 'adminkey', 'lnbc1x')).rejects.toStrictEqual(new LightningPaymentError('Insufficient balance.'));
    });
});

describe('LNbits getPayments', () => {
    function replies(body: unknown) {
        nock(LNBITS)
            .get('/api/v1/payments/paginated')
            .query({ limit: '100', sortby: 'time', direction: 'desc' })
            .reply(200, body as nock.Body);
    }

    it('normalizes each payment', async () => {
        replies({
            data: [
                { payment_hash: 'h1', amount: 21000, fee: -1500, memo: 'in', time: 't1', status: 'success', expiry: 'e1' },
                { checking_id: 'c2', amount: -5000, status: 'failed' },
                { status: 'pending' },
            ],
        });

        await expect(getPayments(LNBITS, 'adminkey')).resolves.toEqual([
            { paymentHash: 'h1', amount: 21, fee: 1, memo: 'in', time: 't1', pending: false, status: 'success', expiry: 'e1' },
            { paymentHash: 'c2', amount: -5, fee: 0, memo: '', time: '', pending: false, status: 'failed', expiry: undefined },
            { paymentHash: '', amount: 0, fee: 0, memo: '', time: '', pending: true, status: 'pending', expiry: undefined },
        ]);
    });

    it('reads a plain array as well as a page', async () => {
        replies([{ payment_hash: 'h1', amount: 1000, status: 'success' }]);

        const payments = await getPayments(LNBITS, 'adminkey');

        expect(payments.map(p => p.paymentHash)).toEqual(['h1']);
    });

    it('reads anything else as no payments', async () => {
        replies({ total: 0 });

        await expect(getPayments(LNBITS, 'adminkey')).resolves.toEqual([]);
    });

    it('reports a failure', async () => {
        nock(LNBITS).get('/api/v1/payments/paginated').query(true).reply(503, { detail: 'down' });

        await expect(getPayments(LNBITS, 'adminkey')).rejects.toStrictEqual(new LightningUnavailableError('down'));
    });
});

describe('LNbits checkPayment', () => {
    it.each([
        [{ paid: true, status: 'success', preimage: 'p1' }, { paid: true, status: 'success', preimage: 'p1' }],
        [{ paid: false, status: 'failed' }, { paid: false, status: 'failed', preimage: undefined }],
        [{ paid: false }, { paid: false, status: 'pending', preimage: undefined }],
        [{ paid: 'yes', status: 'success', preimage: 'p1' }, { paid: false, status: 'success', preimage: 'p1' }],
    ])('reads %j', async (body, expected) => {
        nock(LNBITS).get('/api/v1/payments/hash-1').reply(200, body);

        await expect(checkPayment(LNBITS, 'inkey', 'hash-1')).resolves.toEqual(expected);
    });

    it('reports a hash the wallet does not hold as not found', async () => {
        nock(LNBITS).get('/api/v1/payments/hash-1').reply(404, { detail: 'Payment does not exist.' });

        const error = await checkPayment(LNBITS, 'inkey', 'hash-1').catch(e => e);
        expect(error).toBeInstanceOf(PaymentNotFoundError);
        expect(error).toBeInstanceOf(LightningUnavailableError);
        expect(error.message).toBe('Lightning service unavailable: Payment does not exist.');
    });

    it('asks once more after a second when a paid payment has no preimage yet', async () => {
        nock(LNBITS).get('/api/v1/payments/hash-1').reply(200, { paid: true, status: 'success' });
        nock(LNBITS).get('/api/v1/payments/hash-1').reply(200, { paid: true, status: 'success', preimage: 'p1' });

        await expect(checkPayment(LNBITS, 'inkey', 'hash-1')).resolves.toEqual({ paid: true, status: 'success', preimage: 'p1' });
    });

    it('reports a failure of the second request as LNbits being unavailable', async () => {
        nock(LNBITS).get('/api/v1/payments/hash-1').reply(200, { paid: true, status: 'success' });
        nock(LNBITS).get('/api/v1/payments/hash-1').reply(500, { detail: 'down' });

        const error = await checkPayment(LNBITS, 'inkey', 'hash-1').catch(e => e);
        expect(error).toStrictEqual(new LightningUnavailableError('down'));
        expect(error.message).toBe('Lightning service unavailable: down');
    });

    it('reports a refusal of the second request as a payment refusal', async () => {
        nock(LNBITS).get('/api/v1/payments/hash-1').reply(200, { paid: true, status: 'success' });
        nock(LNBITS).get('/api/v1/payments/hash-1').reply(400, { detail: 'bad hash' });

        await expect(checkPayment(LNBITS, 'inkey', 'hash-1'))
            .rejects.toStrictEqual(new LightningPaymentError('bad hash'));
    });

    it('reports a failure of the first request', async () => {
        nock(LNBITS).get('/api/v1/payments/hash-1').reply(500, { detail: 'down' });

        await expect(checkPayment(LNBITS, 'inkey', 'hash-1'))
            .rejects.toStrictEqual(new LightningUnavailableError('down'));
    });
});
