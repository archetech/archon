import { jest } from '@jest/globals';
import { Amount, getEncodedToken, PaymentRequest } from '@cashu/cashu-ts';
import {
    CashuPaymentRefusedError,
    CashuPaymentUnavailableError,
    cashuPaymentRequest,
    checkCashuToken,
    keymasterCashuPayments,
    nodeCashuPayments,
    normalizeMintUrl,
} from '../../services/drawbridge/server/src/cashu-payment.ts';

const MINT = 'https://node.example/cashu';

function token(options: { mint?: string; unit?: string; amounts?: number[]; secret?: string } = {}): string {
    return getEncodedToken({
        mint: options.mint ?? MINT,
        unit: options.unit ?? 'sat',
        proofs: (options.amounts ?? [8, 2]).map(amount => ({
            id: '009a1f293253e41e',
            amount: Amount.from(amount),
            secret: options.secret ?? `secret-${amount}`,
            C: '02' + '11'.repeat(32),
        })),
    });
}

describe('cashuPaymentRequest', () => {
    it('asks for the price in sats, once, at the node mint only', () => {
        const encoded = cashuPaymentRequest(21, MINT);
        expect(encoded.startsWith('creqA')).toBe(true);

        const request = PaymentRequest.fromEncodedRequest(encoded);
        expect(request.amount?.toNumber()).toBe(21);
        expect(request.unit).toBe('sat');
        expect(request.mints).toEqual([MINT]);
        expect(request.singleUse).toBe(true);
        // NUT-24 payments travel in the header, so no transport is named.
        expect(request.transport).toBeUndefined();
    });
});

describe('checkCashuToken', () => {
    it('accepts a token from the node mint for at least the price', () => {
        expect(() => checkCashuToken(token(), 10, MINT)).not.toThrow();
        expect(() => checkCashuToken(token(), 7, MINT)).not.toThrow();
    });

    it('accepts the mint URL spelled with a trailing slash or another case of host', () => {
        expect(() => checkCashuToken(token({ mint: 'https://NODE.example/cashu/' }), 10, MINT)).not.toThrow();
    });

    it.each([
        ['not a token', 'cashuBnot-a-token', 'does not hold a Cashu token'],
        ['another mint', token({ mint: 'https://other.example/cashu' }), 'not from the accepted mint'],
        ['another unit', token({ unit: 'usd' }), "unit must be sat"],
        ['too little', token({ amounts: [8] }), 'holds 8 sat; the price is 10 sat'],
        ['a P2PK lock', token({ secret: '["P2PK",{"nonce":"00","data":"02aa"}]' }), 'spending conditions'],
    ])('refuses %s', (_case, value, message) => {
        expect(() => checkCashuToken(value, 10, MINT)).toThrow(CashuPaymentRefusedError);
        expect(() => checkCashuToken(value, 10, MINT)).toThrow(message);
    });
});

describe('normalizeMintUrl', () => {
    it("names a mint as Keymaster's wallet does", () => {
        expect(normalizeMintUrl('https://Node.Example:443/cashu/')).toBe('https://node.example/cashu');
        expect(normalizeMintUrl('not a url')).toBeNull();
    });
});

// An answered Keymaster request as KeymasterClient rethrows it: the JSON body,
// with the HTTP status as a non-enumerable property.
function answered(error: string, status: number) {
    return Object.defineProperty({ error }, 'status', { value: status, enumerable: false });
}

describe('keymasterCashuPayments', () => {
    function keymaster() {
        return {
            listCashuMints: jest.fn<(name?: string) => Promise<Array<{ url: string; error?: string }>>>(),
            receiveCashu: jest.fn<(token: string, name?: string) => Promise<{ amount: number }>>(),
        };
    }

    it('is ready only while the node identity holds the node mint, checking at most once a minute', async () => {
        const km = keymaster();
        const warn = jest.fn();
        km.listCashuMints.mockResolvedValue([{ url: 'https://other.example/cashu' }]);
        const payments = keymasterCashuPayments(km, 'node-id', MINT, { warn });

        expect(await payments.ready()).toBe(false);
        expect(km.listCashuMints).toHaveBeenCalledWith('node-id');
        expect(warn).toHaveBeenCalledTimes(1);

        km.listCashuMints.mockResolvedValue([{ url: `${MINT}/` }]);
        expect(await payments.ready()).toBe(false);
        expect(km.listCashuMints).toHaveBeenCalledTimes(1);
    });

    it('is ready when the node mint is listed without an error', async () => {
        const km = keymaster();
        km.listCashuMints.mockResolvedValue([{ url: MINT }]);
        expect(await keymasterCashuPayments(km, 'node-id', MINT).ready()).toBe(true);

        const failing = keymaster();
        failing.listCashuMints.mockResolvedValue([{ url: MINT, error: 'mint unreachable' }]);
        expect(await keymasterCashuPayments(failing, 'node-id', MINT).ready()).toBe(false);

        const unreachable = keymaster();
        unreachable.listCashuMints.mockRejectedValue(new Error('connect ECONNREFUSED'));
        expect(await keymasterCashuPayments(unreachable, 'node-id', MINT).ready()).toBe(false);
    });

    it('logs an unreachable Keymaster without the admin key its request carried', async () => {
        const km = keymaster();
        const warn = jest.fn();
        // The shape KeymasterClient rethrows on a transport failure.
        const axiosError = Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:4226'), {
            code: 'ECONNREFUSED',
            config: { headers: { 'X-Archon-Admin-Key': 'admin-secret-key' } },
            request: {},
        });
        km.listCashuMints.mockRejectedValue(axiosError);

        expect(await keymasterCashuPayments(km, 'node-id', MINT, { warn }).ready()).toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(warn.mock.calls)).not.toContain('admin-secret-key');
        expect(warn.mock.calls[0][0]).toContain('ECONNREFUSED');
    });

    it('is not ready when the lookup stalls past its deadline', async () => {
        const km = keymaster();
        const warn = jest.fn();
        km.listCashuMints.mockReturnValue(new Promise(() => {}));
        const started = Date.now();

        expect(await keymasterCashuPayments(km, 'node-id', MINT, { warn }, 50).ready()).toBe(false);
        expect(Date.now() - started).toBeLessThan(2000);
        expect(warn.mock.calls[0][0]).toContain('no answer within 50 ms');
    });

    it('redeems the token into the node identity and returns what was received', async () => {
        const km = keymaster();
        km.receiveCashu.mockResolvedValue({ amount: 2 });
        expect(await keymasterCashuPayments(km, 'node-id', MINT).redeem('cashuBtoken')).toBe(2);
        expect(km.receiveCashu).toHaveBeenCalledWith('cashuBtoken', 'node-id');
    });

    it('shares one lookup between concurrent readiness checks', async () => {
        const km = keymaster();
        let answer: (mints: Array<{ url: string }>) => void = () => {};
        km.listCashuMints.mockReturnValue(new Promise(resolve => { answer = resolve; }));
        const payments = keymasterCashuPayments(km, 'node-id', MINT);

        const checks = [payments.ready(), payments.ready(), payments.ready()];
        answer([{ url: MINT }]);

        expect(await Promise.all(checks)).toEqual([true, true, true]);
        expect(km.listCashuMints).toHaveBeenCalledTimes(1);
    });

    it('refuses a token Keymaster refuses, passing on its reason', async () => {
        const km = keymaster();
        km.receiveCashu.mockRejectedValue(answered('Error: Cashu token already spent', 400));
        const redeem = keymasterCashuPayments(km, 'node-id', MINT).redeem('cashuBtoken');
        await expect(redeem).rejects.toThrow(CashuPaymentRefusedError);
        await expect(keymasterCashuPayments(km, 'node-id', MINT).redeem('cashuBtoken'))
            .rejects.toThrow('Cashu token already spent');
    });

    it('refuses whatever Keymaster answers 400 for, as both ports do for a bad token', async () => {
        for (const reason of [
            'Error: Invalid parameter: token',            // TypeScript
            'Invalid parameter: token amount does not cover its fee', // Python
            'Cashu token locked: locked to a key this identity does not hold',
            'Error: Keymaster: mint refused: duplicate inputs',
            'mint refused: invalid proof signature',
        ]) {
            const km = keymaster();
            km.receiveCashu.mockRejectedValue(answered(reason, 400));
            await expect(keymasterCashuPayments(km, 'node-id', MINT).redeem('cashuBtoken'))
                .rejects.toThrow(CashuPaymentRefusedError);
        }
    });

    it("treats the node's own failures as unavailable, not as a refused token", async () => {
        for (const [reason, status] of [
            ['Error: Failed to save wallet', 500],                    // a Keymaster fault
            ['Cashu mint not added: https://node.example/cashu', 400], // operator setup missing
        ] as const) {
            const km = keymaster();
            const warn = jest.fn();
            km.receiveCashu.mockRejectedValue(answered(reason, status));
            await expect(keymasterCashuPayments(km, 'node-id', MINT, { warn }).redeem('cashuBtoken'))
                .rejects.toThrow(CashuPaymentUnavailableError);
            expect(warn.mock.calls[0][0]).toContain(reason);
        }
    });

    it('is unavailable when the mint or Keymaster cannot be reached', async () => {
        const mintDown = keymaster();
        mintDown.receiveCashu.mockRejectedValue(answered('Error: Cashu mint unavailable: connect ECONNREFUSED', 503));
        await expect(keymasterCashuPayments(mintDown, 'node-id', MINT).redeem('cashuBtoken'))
            .rejects.toThrow(CashuPaymentUnavailableError);

        const keymasterDown = keymaster();
        keymasterDown.receiveCashu.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { request: {} }));
        await expect(keymasterCashuPayments(keymasterDown, 'node-id', MINT).redeem('cashuBtoken'))
            .rejects.toThrow(CashuPaymentUnavailableError);
    });
});

describe('nodeCashuPayments', () => {
    const settings = {
        mintUrl: MINT,
        mintBackend: 'cln',
        keymasterURL: 'http://keymaster:4226',
        keymasterAdminKey: 'admin-key',
        nodeId: 'node',
    };

    function keymaster() {
        return {
            listCashuMints: jest.fn(async () => [{ url: MINT }]),
            receiveCashu: jest.fn(async () => ({ amount: 10 })),
        };
    }

    function logger() {
        return { info: jest.fn(), warn: jest.fn() };
    }

    it('offers payment from a mint with the cln backend', async () => {
        const km = keymaster();
        const connect = jest.fn(async () => km);
        const log = logger();
        const payments = await nodeCashuPayments(settings, connect, log);

        expect(payments?.mintUrl).toBe(MINT);
        await expect(payments!.ready()).resolves.toBe(true);
        expect(connect).toHaveBeenCalledTimes(1);
        expect(log.warn).not.toHaveBeenCalled();
    });

    it.each([
        ['fakewallet', "'fakewallet'"],
        ['', 'not set'],
        ['lnbits', "'lnbits'"],
    ])('is off for a mint whose backend is %j, and says why once', async (mintBackend, shown) => {
        const connect = jest.fn(async () => keymaster());
        const log = logger();
        const payments = await nodeCashuPayments({ ...settings, mintBackend }, connect, log);

        expect(payments).toBeUndefined();
        expect(connect).not.toHaveBeenCalled();
        expect(log.warn).toHaveBeenCalledTimes(1);
        expect(log.warn.mock.calls[0][0]).toContain(`ARCHON_CASHU_MINT_BACKEND is ${shown}`);
    });

    it('is off without a public mint, a Keymaster or a node identity', async () => {
        const connect = jest.fn(async () => keymaster());
        const log = logger();
        for (const missing of [{ mintUrl: null }, { keymasterURL: '' }, { keymasterAdminKey: '' }, { nodeId: '' }]) {
            await expect(nodeCashuPayments({ ...settings, ...missing }, connect, log)).resolves.toBeUndefined();
        }
        expect(connect).not.toHaveBeenCalled();
        expect(log.warn).not.toHaveBeenCalled();
    });
});
