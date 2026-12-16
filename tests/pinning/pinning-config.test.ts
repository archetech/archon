// The configuration is read from the environment when the module is first
// imported, so the environment is set before the import.
process.env.ARCHON_PIN_PROVIDER = 'pinata';
process.env.ARCHON_PIN_API_TOKEN = 'token';
process.env.ARCHON_PIN_IMPORT_INTERVAL = '5';
process.env.ARCHON_PIN_ORIGINS = ' /ip4/1.2.3.4/tcp/4001 , ,/dns4/example.org/tcp/4001 ';
delete process.env.ARCHON_PIN_API_URL;
delete process.env.ARCHON_PIN_METRICS_PORT;

const { default: config } = await import('../../services/mediators/pinning/src/config.ts');
const { createProvider, PinningServiceProvider } = await import('../../services/mediators/pinning/src/provider.ts');

describe('pinning mediator configuration', () => {
    it('reads the provider, its default address, numbers and origins from the environment', () => {
        expect(config.provider).toBe('pinata');
        expect(config.apiUrl).toBe('https://api.pinata.cloud/psa');
        expect(config.importInterval).toBe(5);
        expect(config.metricsPort).toBe(4273);
        expect(config.origins).toEqual(['/ip4/1.2.3.4/tcp/4001', '/dns4/example.org/tcp/4001']);
    });

    it('builds the provider from the configuration', () => {
        const provider = createProvider();

        expect(provider).toBeInstanceOf(PinningServiceProvider);
        expect(provider.name).toBe('pinata');
    });

    it('refuses to build a provider without a token', () => {
        expect(() => new PinningServiceProvider('filebase', 'https://api.filebase.io/v1/ipfs', undefined))
            .toThrow('ARCHON_PIN_API_TOKEN is required');
    });
});
