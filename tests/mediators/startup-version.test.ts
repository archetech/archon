import { jest } from '@jest/globals';
import { readFileSync } from 'node:fs';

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
