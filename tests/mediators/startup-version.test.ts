import { jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Each mediator's main() logs its version as its first statement. The module is
// imported afresh and main() is called at once, so the version must already be
// known when the module finishes loading. main() is called without configure(),
// so it fails right after that line, before it touches anything.
const mediators = [
    ['Ethereum', 'ethereum'],
    ['Filecoin', 'filecoin'],
    ['Hyperswarm', 'hyperswarm'],
    ['Pinning', 'pinning'],
    ['Satoshi', 'satoshi'],
    ['Solana', 'solana'],
    ['Zcash', 'zcash'],
];

afterEach(() => {
    jest.restoreAllMocks();
});

describe.each(mediators)('the %s mediator', (name, dir) => {
    it('logs its package version when it starts', async () => {
        const pkgUrl = new URL(`../../services/mediators/${dir}/package.json`, import.meta.url);
        const { version } = JSON.parse(readFileSync(pkgUrl, 'utf-8'));
        expect(version).toMatch(/^\d+\.\d+\.\d+/);

        jest.resetModules();
        const mediator = await import(`../../services/mediators/${dir}/src/${dir}-mediator.ts`);
        const log = jest.spyOn(console, 'log').mockImplementation(() => {});

        const started = mediator.main();
        const first = log.mock.calls[0]?.[0];
        await started.catch(() => {});

        expect(first).toMatch(new RegExp(`^Starting ${name} mediator v${version.replace(/\./g, '\\.')} \\(`));
    });
});

// The Filecoin wallet's storage client is loaded only to start the wallet.
jest.unstable_mockModule('../../services/mediators/filecoin-wallet/src/filecoin-pin.ts', () => ({
    configureWallet: jest.fn(),
    getPaymentInfo: jest.fn(),
    getWalletAddress: jest.fn(),
    pinCid: jest.fn(),
}));

// Each chain wallet sets wallet_version_info when its module loads, and logs the
// same version once it is listening. The gauge is read from the prom-client
// registry the wallet uses, right after the module loads.
const wallets = ['ethereum', 'filecoin', 'satoshi', 'solana', 'zcash'];

describe.each(wallets)('the %s wallet', (name) => {
    it('knows its package version when its module loads', async () => {
        const walletDir = new URL(`../../services/mediators/${name}-wallet/`, import.meta.url);
        const { version } = JSON.parse(readFileSync(new URL('package.json', walletDir), 'utf-8'));
        const walletRequire = createRequire(new URL('package.json', walletDir));

        jest.resetModules();
        const { register } = await import(walletRequire.resolve('prom-client'));
        await import(`../../services/mediators/${name}-wallet/src/wallet-api.ts`);
        const read = register.getSingleMetric('wallet_version_info')?.get();

        const { values } = await read;
        expect(values.map((value: { labels: { version: string } }) => value.labels.version)).toEqual([version]);
    });
});
