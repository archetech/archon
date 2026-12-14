import { spawn } from 'child_process';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// Runs docker/tor/entrypoint.sh under the host's sh, with su-exec, chown and
// tor replaced by stubs, so its handling of Tor's process is checked without
// starting Tor.

let dir: string;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tor-entrypoint-'));
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    mkdirSync(join(dir, 'hostname'));
    const stub = (name: string, body: string) => {
        writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
        chmodSync(join(bin, name), 0o755);
    };
    stub('su-exec', 'shift; exec "$@"');
    stub('chown', 'exit 0');
    // Exits on its own after a moment, as a Tor that fails would.
    stub('tor', 'sleep 2; exit 3');
});

afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

function entrypoint(): Promise<{ status: number | null; seconds: number }> {
    const started = Date.now();
    const child = spawn('sh', ['docker/tor/entrypoint.sh'], {
        env: {
            PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
            TOR_SERVICES_LIB: 'docker/tor/services.sh',
            TORRC: join(dir, 'torrc'),
            HOSTNAME_DIR: join(dir, 'hostname'),
            HS_ROOT: join(dir, 'tor', 'hs'),
            DATA_DIR: join(dir, 'tor', 'data'),
            // A target that resolves, so the entrypoint settles into its long pause.
            TOR_SERVICES: 'web:localhost:8080',
        },
        stdio: 'ignore',
    });
    return new Promise(resolve => {
        child.on('exit', status => resolve({ status, seconds: (Date.now() - started) / 1000 }));
    });
}

describe('tor entrypoint', () => {
    it('exits with Tor\'s status as soon as Tor exits, without waiting out its pause', async () => {
        const { status, seconds } = await entrypoint();

        expect(status).toBe(3);
        expect(seconds).toBeLessThan(10);
    }, 20_000);
});
