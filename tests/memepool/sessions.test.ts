import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jest } from '@jest/globals';
import { FileSessionStore, MemorySessionStore, Sessions, sessionKey } from '../../services/memepool/src/sessions.ts';
import type { SessionRecord, SessionStore } from '../../services/memepool/src/sessions.ts';

const MINUTE = 60_000;

describe('sessions', () => {
    let clock: number;
    let store: MemorySessionStore;
    const failed = jest.fn();
    const made = (delay = 0, from: SessionStore = store) => new Sessions(from, 10 * MINUTE, 60 * MINUTE, () => clock, delay, 100, failed);

    beforeEach(() => {
        clock = Date.UTC(2026, 11, 25);
        store = new MemorySessionStore();
        failed.mockReset();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('saves a new session at once, by the hash of its token', async () => {
        const sessions = made(60_000);
        const token = await sessions.start('did:cid:alice');
        const [[key, session]] = store.loaded();

        expect(key).toBe(sessionKey(token));
        expect(session).toStrictEqual({ user: 'did:cid:alice', id: expect.any(String), started: clock, used: clock, ends: clock + 10 * MINUTE });
        expect(JSON.stringify(store.loaded())).not.toContain(token);
    });

    it('saves a moved end after a delay, together with what moved meanwhile', async () => {
        jest.useFakeTimers();
        const save = jest.spyOn(store, 'save');
        const sessions = made(10_000);
        const one = await sessions.start('did:cid:alice');
        const two = await sessions.start('did:cid:bob');

        save.mockClear();
        clock += 6 * MINUTE;
        expect(sessions.use(one)).toBe('did:cid:alice');
        expect(sessions.use(two)).toBe('did:cid:bob');
        expect(save).not.toHaveBeenCalled();

        jest.advanceTimersByTime(10_000);
        expect(save).toHaveBeenCalledTimes(1);
        expect(store.loaded().map(([, session]) => session.ends)).toStrictEqual([clock + 10 * MINUTE, clock + 10 * MINUTE]);

        // A use that moves nothing saves nothing.
        clock += MINUTE;
        sessions.use(one);
        jest.advanceTimersByTime(10_000);
        expect(save).toHaveBeenCalledTimes(1);
    });

    it('saves the end of a session at once, and drops a moved end that waits', async () => {
        jest.useFakeTimers();
        const sessions = made(10_000);
        const one = await sessions.start('did:cid:alice');
        const two = await sessions.start('did:cid:alice');
        const other = await sessions.start('did:cid:bob');

        clock += 6 * MINUTE;
        sessions.use(other);
        expect(await sessions.end(sessionKey(one))).toBe(true);
        expect(await sessions.end(sessionKey(one))).toBe(false);
        expect(store.loaded().map(([key]) => key)).toStrictEqual([sessionKey(two), sessionKey(other)]);
        // The moved end was saved with the ending.
        expect(store.loaded()[1][1].ends).toBe(clock + 10 * MINUTE);

        expect(await sessions.endAll('did:cid:alice')).toStrictEqual([sessionKey(two)]);
        expect(store.loaded().map(([key]) => key)).toStrictEqual([sessionKey(other)]);
        expect(sessions.use(two)).toBeUndefined();
    });

    it('takes back the sessions a store kept, without those that ended', async () => {
        const sessions = made();
        const kept = await sessions.start('did:cid:alice');

        clock += 6 * MINUTE;
        const later = await sessions.start('did:cid:bob');

        clock += 5 * MINUTE;
        const again = made();

        expect(again.use(kept)).toBeUndefined();
        expect(again.use(later)).toBe('did:cid:bob');
        expect(again.entries().map(([key]) => key)).toStrictEqual([sessionKey(later)]);
    });

    it('starts no session it cannot save, and refuses to say one ended before that is saved', async () => {
        let failing = true;
        const flaky: SessionStore = { loaded: () => [], save: () => (failing ? Promise.reject(new Error('disk full')) : Promise.resolve()) };
        const sessions = made(0, flaky);

        await expect(sessions.start('did:cid:alice')).rejects.toThrow('disk full');
        expect(sessions.entries()).toStrictEqual([]);

        failing = false;
        const token = await sessions.start('did:cid:alice');

        failing = true;
        await expect(sessions.end(sessionKey(token))).rejects.toThrow('disk full');
        await expect(sessions.endAll('did:cid:alice')).resolves.toStrictEqual([]);
    });

    it('waits for the store before saying a session ended', async () => {
        let release!: () => void;
        const sessions = made();
        const token = await sessions.start('did:cid:alice');

        jest.spyOn(store, 'save').mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));

        let ended = false;
        const ending = sessions.end(sessionKey(token)).then(() => { ended = true; });

        await Promise.resolve();
        expect(ended).toBe(false);
        release();
        await ending;
        expect(ended).toBe(true);
    });

    it('saves a moved end at once when the earlier end is closer than the delay, so a restart keeps the session', async () => {
        jest.useFakeTimers();
        const sessions = made(10_000);
        const token = await sessions.start('did:cid:alice');

        clock += 10 * MINUTE - 1;
        expect(sessions.use(token)).toBe('did:cid:alice');
        await Promise.resolve();

        clock += 1;
        const restarted = made(10_000);

        expect(restarted.use(token)).toBe('did:cid:alice');
    });

    it('reports a later save that fails, and keeps the sessions', async () => {
        const sessions = made(0);
        const token = await sessions.start('did:cid:alice');

        jest.spyOn(store, 'save').mockRejectedValue(new Error('disk full'));
        clock += 6 * MINUTE;
        expect(sessions.use(token)).toBe('did:cid:alice');
        await Promise.resolve();
        await Promise.resolve();
        expect(failed).toHaveBeenCalledWith(new Error('disk full'));
        expect(sessions.use(token)).toBe('did:cid:alice');
    });

    it('keeps no more sessions than its limit, putting out the oldest', async () => {
        const sessions = new Sessions(store, 10 * MINUTE, 60 * MINUTE, () => clock, 0, 2, failed);
        const first = await sessions.start('did:cid:a');
        const second = await sessions.start('did:cid:b');
        const third = await sessions.start('did:cid:c');

        expect(sessions.use(first)).toBeUndefined();
        expect(sessions.use(second)).toBe('did:cid:b');
        expect(sessions.use(third)).toBe('did:cid:c');
    });
});

describe('the sessions file', () => {
    let dir: string;
    const SESSION: SessionRecord = { user: 'did:cid:alice', id: 'id', started: 1, used: 2, ends: 3 };

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'memepool-sessions-'));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('holds no sessions before it is written', async () => {
        const file = new FileSessionStore(dir);

        await file.load();
        expect(file.loaded()).toStrictEqual([]);
    });

    it('is read back as it was written, and only the service\'s user can read it', async () => {
        const file = new FileSessionStore(dir);

        await file.save([['key', SESSION]]);

        const again = new FileSessionStore(dir);

        await again.load();
        expect(again.loaded()).toStrictEqual([['key', SESSION]]);
        expect((await stat(join(dir, 'sessions.json'))).mode & 0o777).toBe(0o600);
        expect(JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8'))).toStrictEqual([['key', SESSION]]);
    });

    it('writes one save after another, so the last one stands', async () => {
        const file = new FileSessionStore(dir);

        await Promise.all([file.save([['one', SESSION]]), file.save([['two', SESSION]])]);

        const again = new FileSessionStore(dir);

        await again.load();
        expect(again.loaded()).toStrictEqual([['two', SESSION]]);
    });

    it('stops the service when it does not hold sessions', async () => {
        for (const text of ['{', '{}', '[["key"]]', JSON.stringify([['key', { ...SESSION, ends: 'later' }]])]) {
            await writeFile(join(dir, 'sessions.json'), text);
            await expect(new FileSessionStore(dir).load()).rejects.toThrow();
        }
    });
});
