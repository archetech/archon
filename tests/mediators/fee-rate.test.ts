import { bumpFeeRate } from '../../services/mediators/satoshi/src/bump.ts';
import { toFeeRate as satoshi } from '../../services/mediators/satoshi/src/fee.ts';
import { toFeeRate as satoshiWallet } from '../../services/mediators/satoshi-wallet/src/fee.ts';

// The mediator computes the rate and the wallet clamps it again before it
// reaches bitcoind. Each package carries its own copy, so a suite importing one
// leaves the other unexercised -- and the wallet's is the one on the wire.
const IMPLEMENTATIONS = [
    ['satoshi', satoshi],
    ['satoshi-wallet', satoshiWallet],
] as const;

// Bitcoin Core rejects a fee_rate carrying more than three decimals as
// "Invalid amount". Converting bitcoind's BTC/kvB estimate to sat/vB does not
// cancel in binary floating point, so every anchor failed on a node whose local
// estimate beat the oracle -- which on an empty mempool is always (#1033).

describe.each(IMPLEMENTATIONS)('%s toFeeRate', (_name, toFeeRate) => {
    it('rounds the conversions that carry floating point error', () => {
        // The values that broke anchoring: (feerate / 1000) * 1e8.
        expect(toFeeRate((0.00003614 / 1000) * 1e8)).toBe(3.614);
        expect(toFeeRate((0.00002829 / 1000) * 1e8)).toBe(2.829);
    });

    it('leaves a rate Bitcoin Core already accepts alone', () => {
        expect(toFeeRate(1)).toBe(1);
        expect(toFeeRate(1.2)).toBe(1.2);
        expect(toFeeRate(5.001)).toBe(5.001);
    });

    it('never returns more than three decimals', () => {
        const rates = [3.6140000000000003, 2.8289999999999997, 1 / 3, 0.0001, 12.34567];

        for (const rate of rates) {
            const decimals = (String(toFeeRate(rate)).split('.')[1] ?? '').length;
            expect(decimals).toBeLessThanOrEqual(3);
        }
    });
});

describe('bumpFeeRate', () => {
    // A replacement must pay what it replaces plus the incremental relay fee for
    // its own size, or Bitcoin Core refuses it (#2102). Core works both out in
    // whole sats, rounding a fee rate's fee up.
    const feeAt = (satPerKvb: number, vsize: number) => Math.ceil(satPerKvb * vsize / 1000);
    const paysEnough = (rate: number, replacedFeeSat: number, vsize: number, incrementalSatPerKvb: number) =>
        feeAt(Math.round(rate * 1000), vsize) >= replacedFeeSat + feeAt(incrementalSatPerKvb, vsize);

    it('raises an estimate below the minimum a replacement pays to that minimum', () => {
        // The anchor seen on mainnet: 630 sats at 3.3 sat/vB, an estimate of 4.2,
        // and Core's default incremental relay fee of 1 sat/vB.
        const rate = bumpFeeRate({ replacedFeeSat: 630, vsize: 190, estimateSatPerVb: 4.2, incrementalSatPerKvb: 1000 });

        expect(rate).toBe(4.316);
        expect(paysEnough(4.2, 630, 190, 1000)).toBe(false);
        expect(paysEnough(rate, 630, 190, 1000)).toBe(true);
    });

    it('keeps an estimate that already pays the minimum', () => {
        expect(bumpFeeRate({ replacedFeeSat: 630, vsize: 190, estimateSatPerVb: 6.5, incrementalSatPerKvb: 1000 })).toBe(6.5);
        expect(bumpFeeRate({ replacedFeeSat: 630, vsize: 190, estimateSatPerVb: 3.614000000000001, incrementalSatPerKvb: 100 })).toBe(3.614);
    });

    it('follows the node\'s incremental relay fee', () => {
        // Bitcoin Core 30 lowered the default to 0.1 sat/vB: 19 sats at 190 vB.
        expect(bumpFeeRate({ replacedFeeSat: 627, vsize: 190, estimateSatPerVb: 3.35, incrementalSatPerKvb: 100 })).toBe(3.4);
    });

    it('does not round a minimum that is a whole thousandth up a further thousandth', () => {
        expect(bumpFeeRate({ replacedFeeSat: 600, vsize: 200, estimateSatPerVb: 3.5, incrementalSatPerKvb: 1000 })).toBe(4);
    });

    it('pays the minimum, and at most a sat more, whatever the sizes', () => {
        for (let vsize = 110; vsize < 1000; vsize += 7) {
            for (const replacedFeeSat of [vsize, vsize * 2 + 13, vsize * 3 + 1, vsize * 11 + 5, 1990]) {
                for (const incrementalSatPerKvb of [100, 1000, 1234]) {
                    const rate = bumpFeeRate({ replacedFeeSat, vsize, estimateSatPerVb: 0, incrementalSatPerKvb });

                    expect(paysEnough(rate, replacedFeeSat, vsize, incrementalSatPerKvb)).toBe(true);
                    expect(feeAt(Math.round(rate * 1000), vsize)).toBeLessThanOrEqual(replacedFeeSat + feeAt(incrementalSatPerKvb, vsize) + 1);
                    expect(rate).toBe(Math.round(rate * 1000) / 1000);
                }
            }
        }
    });
});
