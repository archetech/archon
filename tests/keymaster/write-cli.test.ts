import { execFile } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import path from 'path';

// What a write command does with the node's answer, through the real script
// against a stub Keymaster service: OK and status 0 for a write the node took,
// the refusal on standard error and a failing status for one it did not. A
// script goes by the status, so `revoke-did <id> && next` must stop at a refusal.
// python/keymaster/tests/test_cli_exit_status.py has the same for the Python CLI.

type Reply = { status?: number, body: unknown };

const SCRIPT = path.resolve('scripts/archon-cli.js');

let server: http.Server;
let url: string;
let cwd: string;
let answer: boolean;
let requests: string[];

// [command line, the request it makes, what it prints when taken, when refused]
const WRITES: [string[], string, string, string][] = [
    [['revoke-did', 'did:cid:asset'], 'DELETE /did/did:cid:asset', 'OK', 'Update failed'],
    [['rotate-keys'], 'POST /keys/rotate', 'OK', 'Update failed'],
    [['change-registry', 'did:cid:asset', 'hyperswarm'], 'POST /ids/did:cid:asset/change-registry', 'OK', 'Update failed'],
    [['accept-credential', 'did:cid:credential'], 'POST /credentials/held', 'OK', 'Update failed'],
    [['unpublish-didcomm'], 'DELETE /didcomm/publish', 'unpublished', 'failed'],
];

// A wallet restored while the controller index could not be read for Bob.
const INCOMPLETE_WALLET = {
    version: 2,
    seed: { mnemonicEnc: { salt: 's', iv: 'i', data: 'd' } },
    counter: 1,
    ids: { Bob: { did: 'did:cid:bob', account: 0, index: 0 } },
    current: 'Bob',
    ownedIncomplete: ['did:cid:bob'],
};
const INCOMPLETE_WARNING = 'Warning: the owned assets of Bob may be incomplete, because the controller index could not be read. Run fix-wallet to finish rebuilding them.';

const ALIAS_REFUSED = 'Invalid parameter: alias must be a non-empty string';

beforeAll(async () => {
    // Away from the repo, so a developer's .env cannot reach the command.
    cwd = mkdtempSync(path.join(tmpdir(), 'write-cli-'));
    server = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => {
            const route = `${req.method} ${req.url!.replace('/api/v1', '')}`;
            let reply: Reply;
            if (route === 'GET /ready') {
                reply = { body: { ready: true } };
            }
            else if (route === 'POST /wallet/fix') {
                requests.push(route);
                reply = {
                    body: {
                        fix: {
                            idsRemoved: 1, ownedRemoved: 0, heldRemoved: 2, aliasesRemoved: 0,
                            idsUnresolved: 1, ownedUnresolved: 0, heldUnresolved: 1, aliasesUnresolved: 1,
                            idsKept: ['Alice', 'Bob'],
                        },
                    },
                };
            }
            else if (route === 'POST /wallet/recover') {
                requests.push(route);
                reply = { body: { wallet: INCOMPLETE_WALLET, ownedIncomplete: INCOMPLETE_WALLET.ownedIncomplete } };
            }
            else if (route.startsWith('POST /ids/') && route.endsWith('/recover')) {
                requests.push(route);
                reply = { body: { recovered: 'Bob', ownedIncomplete: INCOMPLETE_WALLET.ownedIncomplete } };
            }
            else if (route === 'GET /wallet') {
                requests.push(route);
                reply = { body: { wallet: INCOMPLETE_WALLET } };
            }
            else if (route === 'POST /aliases') {
                requests.push(route);
                reply = { status: 400, body: { error: ALIAS_REFUSED } };
            }
            else if (route === 'POST /didcomm/credential/accept' || WRITES.some(([, request]) => request === route)) {
                requests.push(route);
                reply = { body: { ok: answer } };
            }
            else {
                reply = { status: 404, body: { error: `no route ${route}` } };
            }
            res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(reply.body));
        });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(cwd, { recursive: true, force: true });
});

beforeEach(() => {
    requests = [];
});

function run(...args: string[]): Promise<{ status: number, stdout: string, stderr: string }> {
    return new Promise((resolve) => {
        execFile(process.execPath, [SCRIPT, ...args], {
            cwd,
            env: { PATH: process.env.PATH, ARCHON_KEYMASTER_URL: url },
        }, (error, stdout, stderr) => {
            resolve({ status: error ? Number(error.code) : 0, stdout: stdout.trim(), stderr: stderr.trim() });
        });
    });
}

it('reports an empty alias that the node refuses, after the credential is accepted', async () => {
    answer = true;

    const { status, stdout, stderr } = await run('accept-credential', 'did:cid:credential', '--alias', '');

    expect(requests).toEqual(['POST /credentials/held', 'POST /aliases']);
    expect({ status, stdout, stderr }).toEqual({ status: 1, stdout: 'OK', stderr: ALIAS_REFUSED });
});

it('prints what fix-wallet removed, what it kept unresolved and the identities it kept for their funds', async () => {
    const { status, stdout } = await run('fix-wallet');

    expect(requests).toEqual(['POST /wallet/fix']);
    expect(status).toBe(0);
    expect(stdout.split('\n')).toEqual([
        '1 IDs and 0 owned DIDs and 2 held DIDs and 0 aliases were removed',
        '1 IDs and 0 owned DIDs and 1 held DIDs and 1 aliases did not resolve and were kept',
        'Deactivated IDs kept because they hold Cashu or Lightning state: Alice, Bob',
    ]);
});

it('warns when recovery could not rebuild the owned assets of an identity', async () => {
    const wallet = await run('recover-wallet-did');
    expect(wallet.status).toBe(0);
    expect(JSON.parse(wallet.stdout)).toEqual(INCOMPLETE_WALLET);
    expect(wallet.stderr).toBe(INCOMPLETE_WARNING);

    const id = await run('recover-id', 'did:cid:bob');
    expect(id).toEqual({ status: 0, stdout: 'Bob', stderr: INCOMPLETE_WARNING });
});

it('adds no alias when none is given', async () => {
    answer = true;

    const { status, stdout } = await run('accept-credential', 'did:cid:credential');

    expect(requests).toEqual(['POST /credentials/held']);
    expect({ status, stdout }).toEqual({ status: 0, stdout: 'OK' });
});

describe.each(WRITES)('%j', (args, request, taken, refused) => {
    it('prints its success and exits 0 when the node takes the write', async () => {
        answer = true;

        const { status, stdout, stderr } = await run(...args);

        expect(requests).toEqual([request]);
        expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: taken, stderr: '' });
    });

    it('prints the refusal on standard error and exits 1 when the node refuses it', async () => {
        answer = false;

        const { status, stdout, stderr } = await run(...args);

        expect(requests).toEqual([request]);
        expect({ status, stdout, stderr }).toEqual({ status: 1, stdout: '', stderr: refused });
    });
});

it('prints the answer to a credential over DIDComm either way, and fails when it was not accepted', async () => {
    const file = path.join(cwd, 'message.json');
    writeFileSync(file, '{}');

    answer = true;
    const taken = await run('accept-credential-didcomm', file);
    answer = false;
    const refused = await run('accept-credential-didcomm', file);

    expect(requests).toEqual(['POST /didcomm/credential/accept', 'POST /didcomm/credential/accept']);
    expect({ ...taken, stdout: JSON.parse(taken.stdout) }).toEqual({ status: 0, stdout: { ok: true }, stderr: '' });
    expect({ ...refused, stdout: JSON.parse(refused.stdout) }).toEqual({ status: 1, stdout: { ok: false }, stderr: 'Credential not accepted' });
});

it('stops a chain of commands at the write the node refused', async () => {
    answer = false;

    const chained = await new Promise<{ status: number, stdout: string }>((resolve) => {
        execFile('/bin/sh', ['-c', `"${process.execPath}" "${SCRIPT}" revoke-did did:cid:asset && echo carried-on`], {
            cwd,
            env: { PATH: process.env.PATH, ARCHON_KEYMASTER_URL: url },
        }, (error, stdout) => resolve({ status: error ? Number(error.code) : 0, stdout: stdout.trim() }));
    });

    expect(chained).toEqual({ status: 1, stdout: '' });
});
