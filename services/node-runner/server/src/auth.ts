import { randomBytes, randomInt, scrypt as scryptCallback, timingSafeEqual } from 'crypto';
import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import { join } from 'path';

const SETUP_CODE_FILE = 'setup-code';
const PASSWORD_FILE = 'admin-password';

// No 0/O or 1/I, so a code read from a terminal is typed back correctly.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const SCRYPT = { N: 1 << 15, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 };

export const MIN_PASSWORD_LENGTH = 12;
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_FAILURE_DELAY_MS = 30 * 1000;
// Clients whose failures are tracked at once. When the table is full, the
// least recently used client with no check in progress is forgotten.
export const MAX_SOURCES = 1024;
// Shared by new clients while every tracked client has a check in progress.
const OVERFLOW_SOURCE = 'overflow';

// The key that failures are counted under for a client address: an IPv4
// address, or the /64 prefix of an IPv6 address, since one IPv6 host usually
// controls a whole /64.
export function sourceKey(address: string | undefined): string {
    if (!address) {
        return 'unknown';
    }
    const lower = address.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) {
        return mapped[1];
    }
    if (!lower.includes(':')) {
        return lower;
    }
    const [head, tail = ''] = lower.split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const groups = lower.includes('::')
        ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
        : left;
    return `${groups.slice(0, 4).map(g => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
}

export class AuthError extends Error {
    constructor(message: string, readonly status: number) {
        super(message);
    }
}

function scrypt(password: string, salt: Buffer, N: number, r: number, p: number, keylen: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        scryptCallback(password, salt, keylen, { N, r, p, maxmem: SCRYPT.maxmem }, (err, key) => {
            if (err) {
                reject(err);
            }
            else {
                resolve(key);
            }
        });
    });
}

export function generateSetupCode(): string {
    const chars = Array.from({ length: 12 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]);
    return [chars.slice(0, 4), chars.slice(4, 8), chars.slice(8)].map(group => group.join('')).join('-');
}

// Codes are compared without dashes, spaces or case, so either form typed back works.
function canonicalCode(code: string): Buffer {
    return Buffer.from(code.toUpperCase().replace(/[^A-Z0-9]/g, ''));
}

export async function hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await scrypt(password, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.keylen);
    return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join(':');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
    const [scheme, N, r, p, salt, hash] = stored.trim().split(':');
    if (scheme !== 'scrypt' || !hash) {
        return false;
    }
    const expected = Buffer.from(hash, 'base64');
    const key = await scrypt(password, Buffer.from(salt, 'base64'), Number(N), Number(r), Number(p), expected.length);
    return timingSafeEqual(key, expected);
}

async function readOptional(path: string): Promise<string | null> {
    try {
        return await fs.readFile(path, 'utf-8');
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return null;
        }
        throw error;
    }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export interface AuthOptions {
    dataDir: string;
    log?: (message: string) => void;
    now?: () => number;
    failureDelayMs?: number;
}

interface Source {
    failures: number;
    gate: Promise<unknown>;
    pending: number;
}

// The admin password is stored only as a scrypt hash in the data directory.
// Until one exists, the first visitor must present a one-time setup code that
// node-runner writes to the same directory and its log, so whoever reaches the
// page first cannot claim it. Deleting the hash resets the password.
export class Auth {
    private readonly dataDir: string;
    private readonly log: (message: string) => void;
    private readonly now: () => number;
    private readonly failureDelayMs: number;
    private readonly sessions = new Map<string, number>();
    private readonly revocations = new EventEmitter();
    // Failures are counted per client address. One client's checks run one
    // at a time, each failure delaying its next check longer, so parallel
    // guesses cannot outrun the delay. The delay holds back only that client,
    // so a client guessing wrong does not delay anyone else's login.
    private readonly sources = new Map<string, Source>();
    // Password hashing runs one at a time across all clients, so many clients
    // at once cannot pile up scrypt work. A client has at most one check in
    // progress, so a login waits for at most one hash per other client.
    private hashing: Promise<unknown> = Promise.resolve();

    constructor(options: AuthOptions) {
        this.dataDir = options.dataDir;
        this.log = options.log ?? (message => console.log(message));
        this.now = options.now ?? Date.now;
        this.failureDelayMs = options.failureDelayMs ?? 1000;
    }

    private get passwordPath(): string {
        return join(this.dataDir, PASSWORD_FILE);
    }

    private get setupCodePath(): string {
        return join(this.dataDir, SETUP_CODE_FILE);
    }

    async isConfigured(): Promise<boolean> {
        return (await readOptional(this.passwordPath)) !== null;
    }

    // Called at startup and whenever the setup page is shown, so deleting the
    // password hash brings back setup without a restart. An existing code is
    // kept, so a restart does not invalidate the one the installer printed.
    // Once unconfigured, every session ends: a reset logs everyone out.
    async ensureSetupCode(announce = false): Promise<string | null> {
        if (await this.isConfigured()) {
            return null;
        }
        if (this.sessions.size) {
            this.sessions.clear();
            this.revocations.emit('revoke', null);
        }
        let code = (await readOptional(this.setupCodePath))?.trim();
        if (!code) {
            code = generateSetupCode();
            await fs.mkdir(this.dataDir, { recursive: true });
            await fs.writeFile(this.setupCodePath, `${code}\n`, { mode: 0o600 });
            announce = true;
        }
        if (announce) {
            this.log(`node-runner is not set up yet. Setup code: ${code} (also in ${this.setupCodePath})`);
        }
        return code;
    }

    // The entry for a client, most recently used last.
    private sourceFor(key: string): Source {
        const known = this.sources.get(key);
        if (known) {
            this.sources.delete(key);
            this.sources.set(key, known);
            return known;
        }
        if (this.sources.size >= MAX_SOURCES && key !== OVERFLOW_SOURCE) {
            for (const [other, entry] of this.sources) {
                if (!entry.pending) {
                    this.sources.delete(other);
                    break;
                }
            }
            if (this.sources.size >= MAX_SOURCES) {
                return this.sourceFor(OVERFLOW_SOURCE);
            }
        }
        const entry: Source = { failures: 0, gate: Promise.resolve(), pending: 0 };
        this.sources.set(key, entry);
        return entry;
    }

    private checked<T>(source: string, check: (entry: Source) => Promise<T>): Promise<T> {
        const entry = this.sourceFor(source);
        entry.pending += 1;
        const run = entry.gate.then(() => check(entry), () => check(entry));
        entry.gate = run.catch(() => {}).finally(() => {
            entry.pending -= 1;
        });
        return run;
    }

    private hashed<T>(work: () => Promise<T>): Promise<T> {
        const run = this.hashing.then(work, work);
        this.hashing = run.catch(() => {});
        return run;
    }

    private async failed(entry: Source): Promise<void> {
        entry.failures += 1;
        await sleep(Math.min(this.failureDelayMs * 2 ** (entry.failures - 1), MAX_FAILURE_DELAY_MS));
    }

    // A success clears the client's failures and, unless more of its checks
    // are queued, its entry.
    private succeeded(source: string, entry: Source): void {
        entry.failures = 0;
        if (entry.pending <= 1 && this.sources.get(source) === entry) {
            this.sources.delete(source);
        }
    }

    // `source` is the client's key from sourceKey.
    setup(code: string, password: string, source = 'unknown'): Promise<string> {
        return this.checked(source, entry => this.setupNow(code, password, source, entry));
    }

    private async setupNow(code: string, password: string, source: string, entry: Source): Promise<string> {
        if (await this.isConfigured()) {
            throw new AuthError('node-runner is already set up', 409);
        }
        const stored = (await readOptional(this.setupCodePath))?.trim();
        const given = canonicalCode(code || '');
        const expected = stored ? canonicalCode(stored) : null;
        if (!expected || given.length !== expected.length || !timingSafeEqual(given, expected)) {
            await this.failed(entry);
            throw new AuthError('The setup code is not correct', 401);
        }
        this.succeeded(source, entry);
        if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
            throw new AuthError(`The password must be at least ${MIN_PASSWORD_LENGTH} characters`, 400);
        }
        // Created exclusively: of two setups racing with the same code, only
        // the first to write sets the password.
        try {
            await fs.writeFile(this.passwordPath, `${await this.hashed(() => hashPassword(password))}\n`, { mode: 0o600, flag: 'wx' });
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
                throw new AuthError('node-runner is already set up', 409);
            }
            throw error;
        }
        await fs.rm(this.setupCodePath, { force: true });
        return this.createSession();
    }

    login(password: string, source = 'unknown'): Promise<string> {
        return this.checked(source, entry => this.loginNow(password, source, entry));
    }

    private async loginNow(password: string, source: string, entry: Source): Promise<string> {
        const stored = await readOptional(this.passwordPath);
        if (stored === null) {
            throw new AuthError('node-runner is not set up yet', 409);
        }
        if (typeof password !== 'string' || !(await this.hashed(() => verifyPassword(password, stored)))) {
            await this.failed(entry);
            throw new AuthError('The password is not correct', 401);
        }
        this.succeeded(source, entry);
        return this.createSession();
    }

    private createSession(): string {
        const token = randomBytes(32).toString('hex');
        this.sessions.set(token, this.now() + SESSION_TTL_MS);
        return token;
    }

    // Sessions slide: each authenticated request extends the expiry.
    checkSession(token: string | undefined): boolean {
        if (!token) {
            return false;
        }
        const expires = this.sessions.get(token);
        if (expires === undefined) {
            return false;
        }
        if (expires <= this.now()) {
            this.sessions.delete(token);
            return false;
        }
        this.sessions.set(token, this.now() + SESSION_TTL_MS);
        return true;
    }

    // Whether a session is still valid, without extending it: long-lived
    // streams recheck access this way so they do not keep an idle session alive.
    peekSession(token: string | undefined): boolean {
        const expires = token ? this.sessions.get(token) : undefined;
        return expires !== undefined && expires > this.now();
    }

    logout(token: string | undefined): void {
        if (token && this.sessions.delete(token)) {
            this.revocations.emit('revoke', token);
        }
    }

    // Called with the ended session's token, or null when every session ended.
    onRevoke(listener: (token: string | null) => void): () => void {
        this.revocations.on('revoke', listener);
        return () => this.revocations.off('revoke', listener);
    }
}
