import { execFile } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import path from 'path';

// The Memeplex commands, through the real script against a stub Keymaster
// service: what each sends, prints and exits with. What Keymaster makes of an
// object is tests/keymaster/memeplex.test.ts.

type Reply = { status?: number, body: unknown };

const SCRIPT = path.resolve('scripts/archon-cli.js');
const OBJECT = 'did:cid:object';
// Files whose bytes are not text, so that reading them as text would change them.
const PDF = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0xff, 0xfe, 0x00, 0x80]);
const SOURCE = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0x00, 0xc3, 0x28]);
const FILES = { pdf: PDF.toString('base64'), source: SOURCE.toString('base64') };
const PUBLICATION = { state: 'published', did: OBJECT, versions: [{ outcome: 'attributed', type: 'create' }], current: 0, memeplex: { v: 1, kind: 'post' } };

let server: http.Server;
let url: string;
let cwd: string;
let routes: Record<string, () => Reply>;
let requests: { route: string, body: any }[];

beforeAll(async () => {
    // Away from the repo, so a developer's .env cannot reach the command.
    cwd = mkdtempSync(path.join(tmpdir(), 'memeplex-cli-'));
    writeFileSync(path.join(cwd, 'post.json'), JSON.stringify({ kind: 'post', title: 'An article' }));
    writeFileSync(path.join(cwd, 'body.txt'), '# An article\n\nIts text.\n');
    writeFileSync(path.join(cwd, 'paper.pdf'), PDF);
    writeFileSync(path.join(cwd, 'source.tar.gz'), SOURCE);
    server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', chunk => { raw += chunk; });
        req.on('end', () => {
            const route = `${req.method} ${req.url!.replace('/api/v1', '')}`;
            let reply: Reply;
            if (route === 'GET /ready') {
                reply = { body: { ready: true } };
            }
            else if (routes[route]) {
                requests.push({ route, body: raw ? JSON.parse(raw) : undefined });
                reply = routes[route]();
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
    routes = {
        'POST /memeplex/grant-requests': () => ({ body: { did: 'did:cid:request', link: 'archon://auth?grant=did:cid:request', request: { v: 1, name: 'Agent', registries: ['BTC:mainnet'] } } }),
        'POST /memeplex/objects': () => ({ body: { did: OBJECT } }),
        [`PUT /memeplex/objects/${OBJECT}`]: () => ({ body: { ok: true } }),
        [`DELETE /memeplex/objects/${OBJECT}`]: () => ({ body: { ok: true } }),
        [`POST /memeplex/objects/${OBJECT}/hand-over`]: () => ({ body: { ok: true } }),
        [`POST /memeplex/objects/${OBJECT}/continue`]: () => ({ body: { did: 'did:cid:continued' } }),
        [`GET /memeplex/objects/${OBJECT}/status`]: () => ({ body: { publication: PUBLICATION } }),
    };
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

describe('memeplex-request-grant', () => {
    it('sends the name and the lists given, and prints the request', async () => {
        const { status, stdout } = await run('memeplex-request-grant', 'Agent', '--registries', 'BTC:mainnet, ETH:mainnet', '--actions', 'memeplex:post');

        expect(status).toBe(0);
        expect(JSON.parse(stdout)).toEqual({ did: 'did:cid:request', link: 'archon://auth?grant=did:cid:request', request: { v: 1, name: 'Agent', registries: ['BTC:mainnet'] } });
        expect(requests).toEqual([{
            route: 'POST /memeplex/grant-requests',
            body: { name: 'Agent', options: { registries: ['BTC:mainnet', 'ETH:mainnet'], actions: ['memeplex:post'] } },
        }]);
    });

    it('leaves the lists to Keymaster when none are given', async () => {
        await run('memeplex-request-grant', 'Agent');

        expect(requests[0].body).toEqual({ name: 'Agent', options: {} });
    });
});

describe('memeplex-publish', () => {
    it('sends the fields of the file, the grant and the text of the body, and prints the DID alone', async () => {
        const { status, stdout } = await run('memeplex-publish', 'post.json', '--grant', 'did:cid:grant', '--body', 'body.txt');

        expect(status).toBe(0);
        expect(stdout).toBe(OBJECT);
        expect(requests).toEqual([{
            route: 'POST /memeplex/objects',
            body: { object: { kind: 'post', title: 'An article' }, options: { grant: 'did:cid:grant', body: '# An article\n\nIts text.\n' } },
        }]);
    });

    it('sends the bytes of the PDF and the source in base64', async () => {
        const { status } = await run('memeplex-publish', 'post.json', '-r', 'BTC:mainnet', '--pdf', 'paper.pdf', '--source', 'source.tar.gz');

        expect(status).toBe(0);
        expect(requests[0].body).toEqual({ object: { kind: 'post', title: 'An article' }, options: { registry: 'BTC:mainnet', ...FILES } });
    });

    it('sends the registry for an object under the current ID\'s own key', async () => {
        const { status } = await run('memeplex-publish', 'post.json', '-r', 'BTC:mainnet');

        expect(status).toBe(0);
        expect(requests[0].body).toEqual({ object: { kind: 'post', title: 'An article' }, options: { registry: 'BTC:mainnet' } });
    });

    it('fails with the refusal Keymaster gives', async () => {
        routes['POST /memeplex/objects'] = () => ({ status: 400, body: { error: 'Error: Invalid parameter: not a valid post: schema' } });

        const { status, stdout, stderr } = await run('memeplex-publish', 'post.json', '-r', 'BTC:mainnet');

        expect(status).toBe(1);
        expect(stdout).toBe('');
        expect(stderr).toContain('not a valid post: schema');
    });

    it('fails before calling Keymaster when the file cannot be read', async () => {
        const { status, stderr } = await run('memeplex-publish', 'missing.json', '-r', 'BTC:mainnet');

        expect(status).toBe(1);
        expect(stderr).toContain('missing.json');
        expect(requests).toEqual([]);
    });
});

describe('memeplex-edit', () => {
    it('sends the fields and the body, and prints OK', async () => {
        const { status, stdout } = await run('memeplex-edit', OBJECT, 'post.json', '--body', 'body.txt');

        expect(status).toBe(0);
        expect(stdout).toBe('OK');
        expect(requests).toEqual([{
            route: `PUT /memeplex/objects/${OBJECT}`,
            body: { object: { kind: 'post', title: 'An article' }, options: { body: '# An article\n\nIts text.\n' } },
        }]);
    });

    it('sends the bytes of the PDF and the source in base64', async () => {
        const { status } = await run('memeplex-edit', OBJECT, 'post.json', '--pdf', 'paper.pdf', '--source', 'source.tar.gz');

        expect(status).toBe(0);
        expect(requests[0].body).toEqual({ object: { kind: 'post', title: 'An article' }, options: FILES });
    });

    it('fails when the node did not accept the edit', async () => {
        routes[`PUT /memeplex/objects/${OBJECT}`] = () => ({ body: { ok: false } });

        const { status, stderr } = await run('memeplex-edit', OBJECT, 'post.json');

        expect(status).toBe(1);
        expect(stderr).toBe('Update failed');
    });
});

describe('memeplex-withdraw', () => {
    it('withdraws and prints OK', async () => {
        const { status, stdout } = await run('memeplex-withdraw', OBJECT);

        expect(status).toBe(0);
        expect(stdout).toBe('OK');
        expect(requests).toEqual([{ route: `DELETE /memeplex/objects/${OBJECT}`, body: undefined }]);
    });

    it('acts as the identity named', async () => {
        routes[`DELETE /memeplex/objects/${OBJECT}?identity=second`] = () => ({ body: { ok: true } });

        const { status, stdout } = await run('memeplex-withdraw', OBJECT, '--identity', 'second');

        expect(status).toBe(0);
        expect(stdout).toBe('OK');
        expect(requests).toEqual([{ route: `DELETE /memeplex/objects/${OBJECT}?identity=second`, body: undefined }]);
    });
});

describe('memeplex-hand-over', () => {
    it.each([
        [[], {}],
        [['did:cid:grant'], { grant: 'did:cid:grant' }],
        [['did:cid:grant', '--identity', 'second'], { grant: 'did:cid:grant', identity: 'second' }],
    ])('with %j sends the grant named', async (grant, body) => {
        const { status, stdout } = await run('memeplex-hand-over', OBJECT, ...grant);

        expect(status).toBe(0);
        expect(stdout).toBe('OK');
        expect(requests).toEqual([{ route: `POST /memeplex/objects/${OBJECT}/hand-over`, body }]);
    });
});

describe('memeplex-continue', () => {
    it('sends the changes of the file, the grant, the version and the text of the body, and prints the DID alone', async () => {
        const { status, stdout } = await run('memeplex-continue', OBJECT, 'post.json', '--grant', 'did:cid:grant', '--version-id', 'bagaaieraversion', '--body', 'body.txt');

        expect(status).toBe(0);
        expect(stdout).toBe('did:cid:continued');
        expect(requests).toEqual([{
            route: `POST /memeplex/objects/${OBJECT}/continue`,
            body: { options: { grant: 'did:cid:grant', versionId: 'bagaaieraversion', changes: { kind: 'post', title: 'An article' }, body: '# An article\n\nIts text.\n' } },
        }]);
    });

    it('sends the bytes of the PDF and the source in base64', async () => {
        const { status } = await run('memeplex-continue', OBJECT, '--pdf', 'paper.pdf', '--source', 'source.tar.gz');

        expect(status).toBe(0);
        expect(requests[0].body).toEqual({ options: FILES });
    });

    it('sends no changes, grant or version when none are given', async () => {
        const { status, stdout } = await run('memeplex-continue', OBJECT);

        expect(status).toBe(0);
        expect(stdout).toBe('did:cid:continued');
        expect(requests).toEqual([{ route: `POST /memeplex/objects/${OBJECT}/continue`, body: { options: {} } }]);
    });

    it('fails with the refusal Keymaster gives', async () => {
        routes[`POST /memeplex/objects/${OBJECT}/continue`] = () => ({ status: 400, body: { error: 'Error: Invalid parameter: a continuation cannot change a publication\'s kind' } });

        const { status, stdout, stderr } = await run('memeplex-continue', OBJECT);

        expect(status).toBe(1);
        expect(stdout).toBe('');
        expect(stderr).toContain('a continuation cannot change a publication\'s kind');
    });
});

describe('memeplex-status', () => {
    it('prints what the indexer reports', async () => {
        const { status, stdout } = await run('memeplex-status', OBJECT);

        expect(status).toBe(0);
        expect(JSON.parse(stdout)).toEqual(PUBLICATION);
        expect(requests).toEqual([{ route: `GET /memeplex/objects/${OBJECT}/status`, body: undefined }]);
    });

    it('prints null, and says so, when the indexer has no attributed publication', async () => {
        routes[`GET /memeplex/objects/${OBJECT}/status`] = () => ({ body: { publication: null } });

        const { status, stdout, stderr } = await run('memeplex-status', OBJECT);

        expect(status).toBe(0);
        expect(stdout).toBe('null');
        expect(stderr).toBe(`The node's Memeplex indexer has no attributed publication of ${OBJECT}`);
    });

    it('prints the reason a continuation does not count, and says so', async () => {
        const unchained = { state: 'none', did: OBJECT, continuation: 'not-successor' };
        routes[`GET /memeplex/objects/${OBJECT}/status`] = () => ({ body: { publication: unchained } });

        const { status, stdout, stderr } = await run('memeplex-status', OBJECT);

        expect(status).toBe(0);
        expect(JSON.parse(stdout)).toEqual(unchained);
        expect(stderr).toBe(`${OBJECT} continues another object and is not part of its publication: not-successor`);
    });

    it('fails when the node cannot say', async () => {
        routes[`GET /memeplex/objects/${OBJECT}/status`] = () => ({ status: 503, body: { error: 'Error: Memeplex indexer unavailable: this node runs no Memeplex indexer' } });

        const { status, stdout, stderr } = await run('memeplex-status', OBJECT);

        expect(status).toBe(1);
        expect(stdout).toBe('');
        expect(stderr).toContain('this node runs no Memeplex indexer');
    });
});
