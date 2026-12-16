import { toFeeRate } from '@didcid/mediator-kit/fee';

// The rate to replace a pending transaction at. A replacement must pay at
// least the fees of what it replaces plus the node's incremental relay fee for
// its own size (BIP125), so a bump to an estimate only a little above the
// current rate is refused. The rate is raised to that minimum where the
// estimate falls short of it. The minimum is worked out in whole sats, as
// Bitcoin Core works it out, and the rate is the smallest one with three
// decimals whose fee at this size reaches it.
export function bumpFeeRate(options: {
    // What the transaction and its descendants pay now, in sats.
    replacedFeeSat: number;
    vsize: number;
    estimateSatPerVb: number;
    // The node's incremental relay fee, in sats per 1000 vB.
    incrementalSatPerKvb: number;
}): number {
    const { replacedFeeSat, vsize, estimateSatPerVb, incrementalSatPerKvb } = options;
    const minimumSat = replacedFeeSat + Math.ceil(incrementalSatPerKvb * vsize / 1000);
    // Thousandths of a sat per vB. Every operand is an integer, so the
    // division is exact wherever its result is a whole number.
    const minimum = Math.ceil(minimumSat * 1000 / vsize) / 1000;
    const estimate = toFeeRate(estimateSatPerVb);

    return estimate >= minimum ? estimate : minimum;
}
