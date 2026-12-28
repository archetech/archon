import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { getEventHash, validateEvent, verifyEvent } from 'nostr-tools/pure';
import { createWrap } from 'nostr-tools/nip59';
import { toBunkerURL } from 'nostr-tools/nip46';

const now = () => Math.floor(Date.now() / 1000);
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const addressed = (event, pubkey) => {
    const recipients = event.tags.filter(tag => tag[0] === 'p');
    return recipients.length === 1 && recipients[0][1] === pubkey;
};

function check(ok) {
    if (!ok) throw new Error('Invalid Nostr operation');
}

// Strip the library's cached verification symbol before checking untrusted input.
function verified(input, kind) {
    const event = structuredClone(input);
    check(event.kind === kind && Number.isSafeInteger(event.created_at) && verifyEvent(event));
    return event;
}

export function identity(keymaster, did, pubkey) {
    check(typeof did === 'string' && did.startsWith('did:') && hex(pubkey));
    return Object.freeze({
        pubkey,
        encrypt: (peer, data) => keymaster.nip44Encrypt(did, pubkey, peer, data),
        decrypt: (peer, data) => keymaster.nip44Decrypt(did, pubkey, peer, data),
        async sign(template) {
            const event = await keymaster.signNostrEvent(template, { did, pubkey });
            check(event.pubkey === pubkey && verifyEvent(event));
            return event;
        },
    });
}

// One instance per identity. Pairings are deliberately ephemeral and fail
// closed on restart. Neither clients nor relays can modify local policy.
export function bunker(owner, pool, urls) {
    const relays = [...new Set(urls)];
    check(relays.length && relays.every(url => {
        const u = new URL(url);
        return !u.username && !u.password && (u.protocol === 'wss:' ||
            (u.protocol === 'ws:' && u.hostname === '127.0.0.1'));
    }));
    const grants = new Map();
    const revoke = client => grants.delete(client);
    function invite(client, methods, peers = []) {
        check(hex(client) && client !== owner.pubkey && !grants.has(client));
        check(peers.every(peer => hex(peer) && peer !== client && !grants.has(peer)));
        for (const grant of grants.values()) check(!grant.peers.has(client));
        const secret = randomBytes(32).toString('hex');
        grants.set(client, {
            secret, expires: now() + 300, methods: new Set(methods),
            peers: new Set(peers), seen: new Map(),
        });
        return toBunkerURL({ pubkey: owner.pubkey, relays, secret });
    }

    async function execute(g, method, params) {
        if (method === 'connect') {
            check(g.secret && now() < g.expires && params[0] === owner.pubkey &&
                hex(params[1]) && timingSafeEqual(Buffer.from(params[1]), Buffer.from(g.secret)));
            g.secret = null;
            return 'ack';
        }
        check(!g.secret);
        if (method === 'ping') return 'pong';
        if (method === 'switch_relays') return JSON.stringify(relays);
        if (method === 'logout') return 'ack';
        check(g.methods.has(method));
        if (method === 'get_public_key') return owner.pubkey;
        if (method === 'sign_event') {
            const { kind, tags, content, created_at, pubkey } = JSON.parse(params[0]);
            // No arbitrary protocol signatures, wallet requests or payment events.
            check(kind === 1 && (!pubkey || pubkey === owner.pubkey) && Number.isSafeInteger(created_at));
            const template = { kind, tags, content, created_at };
            check(validateEvent({ ...template, pubkey: owner.pubkey }));
            return JSON.stringify(await owner.sign(template));
        }
        const [peer, data] = params;
        check(params.length === 2 && g.peers.has(peer));
        if (method === 'nip44_encrypt') return owner.encrypt(peer, data);
        if (method === 'nip44_decrypt') return owner.decrypt(peer, data);
        throw new Error('Denied');
    }

    async function receive(raw) {
        const client = raw.pubkey;
        const g = grants.get(client);
        if (!g || raw.content?.length > 90000) return;
        const event = verified(raw, 24133);
        check(addressed(event, owner.pubkey) && Math.abs(now() - event.created_at) <= 90);
        const request = JSON.parse(await owner.decrypt(client, event.content));
        const { id, method, params } = request;
        check(typeof id === 'string' && id.length > 0 && id.length <= 128 &&
            Array.isArray(params) && params.every(p => typeof p === 'string'));
        if (grants.get(client) !== g || (g.secret && method !== 'connect')) return;
        for (const [key, until] of g.seen) if (until < now()) g.seen.delete(key);
        if (g.seen.has(id) || g.seen.size >= 1024) return;
        g.seen.set(id, now() + 181);
        let response;
        try {
            response = { id, result: await execute(g, method, params) };
        } catch {
            response = { id, result: null, error: 'Denied' };
        }
        if (grants.get(client) !== g) return;
        const content = await owner.encrypt(client, JSON.stringify(response));
        const reply = await owner.sign({ kind: 24133, tags: [['p', client]], created_at: now(), content });
        if (grants.get(client) !== g) return;
        if (method === 'logout' && response.result === 'ack') revoke(client);
        await Promise.any(pool.publish(relays, reply));
    }

    // Bound crypto work even when a relay repeatedly delivers the same event.
    let pending = 0;
    const subscription = pool.subscribe(relays, {
        kinds: [24133], '#p': [owner.pubkey], since: now() - 90,
    }, {
        onevent(event) {
            if (!grants.has(event.pubkey) || pending >= 16) return;
            pending++;
            void receive(event).catch(() => {}).finally(() => { pending--; });
        },
    });
    return { invite, revoke, close() { grants.clear(); subscription.close(); } };
}

export async function inbox(pool, discovery, recipient, allowed) {
    check(hex(recipient));
    const events = await pool.querySync(discovery, { kinds: [10050], authors: [recipient] });
    const lists = [];
    for (const event of events) {
        try {
            if (event.pubkey === recipient) lists.push(verified(event, 10050));
        } catch { /* ignore invalid announcements */ }
    }
    const latest = lists.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0];
    const urls = latest?.tags.filter(([key, url]) => key === 'relay' && allowed.includes(url))
        .map(tag => tag[1]);
    check(urls?.length);
    return [...new Set(urls)];
}

export async function wrap(owner, recipient, content) {
    check(hex(recipient) && typeof content === 'string');
    const rumor = { kind: 14, tags: [['p', recipient]], created_at: now(), pubkey: owner.pubkey, content };
    rumor.id = getEventHash(rumor);
    return Promise.all([...new Set([recipient, owner.pubkey])].map(async peer => {
        const seal = await owner.sign({
            kind: 13, tags: [], created_at: now() - randomInt(172800),
            content: await owner.encrypt(peer, JSON.stringify(rumor)),
        });
        return createWrap(seal, peer);
    }));
}

export async function unwrap(owner, input, seen) {
    try {
        const gift = verified(input, 1059);
        check(addressed(gift, owner.pubkey));
        const seal = verified(JSON.parse(await owner.decrypt(gift.pubkey, gift.content)), 13);
        check(seal.tags.length === 0);
        const rumor = JSON.parse(await owner.decrypt(seal.pubkey, seal.content));
        check(rumor.kind === 14 && !('sig' in rumor) && rumor.pubkey === seal.pubkey &&
            Number.isSafeInteger(rumor.created_at) && rumor.id === getEventHash(rumor) &&
            (rumor.pubkey === owner.pubkey || addressed(rumor, owner.pubkey)));
        if (seen.has(rumor.id)) return null;
        seen.add(rumor.id);
        return rumor;
    } catch {
        throw new Error('Invalid private message');
    }
}
