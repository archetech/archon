import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import { bunker } from './agent.mjs';

// Stub only the encrypted channel. Requests still require genuine signatures.
test('verify before decrypt, pin client, reject replay and revoke', async () => {
    let deliver;
    let requests = 0;
    const replies = [];
    const pool = {
        subscribe(_, __, params) { deliver = params.onevent; return { close() {} }; },
        publish(_, reply) { replies.push(reply); return [Promise.resolve()]; },
    };
    const key = generateSecretKey();
    const app = getPublicKey(key);
    const owner = {
        pubkey: getPublicKey(generateSecretKey()),
        decrypt(_, content) { requests++; return content; },
        encrypt(_, content) { return content; },
        sign(template) { return template; },
    };
    assert.throws(() => bunker(owner, pool, ['ws://example.org']));
    const service = bunker(owner, pool, ['wss://example.org']);
    const secret = new URL(service.invite(app, [])).searchParams.get('secret');
    const request = (id, token, signer = key, target = owner.pubkey, age = 0) => finalizeEvent({
        created_at: Math.floor(Date.now() / 1000) - age,
        kind: 24133, tags: [['p', target]],
        content: JSON.stringify({ id, method: 'connect', params: [owner.pubkey, token] }),
    }, signer);
    const event = request('1', secret);
    deliver(request('2', secret, generateSecretKey()));
    deliver(request('3', secret, key, app));
    deliver(request('4', secret, key, owner.pubkey, 200));
    deliver({ ...event, sig: '0'.repeat(128) });
    await flush();
    assert.equal(requests, 0);
    deliver(request('5', '0'.repeat(64)));
    await flush();
    assert.equal(JSON.parse(replies[0].content).error, 'Denied');
    deliver(event);
    deliver(event);
    await flush();
    assert.equal(replies.length, 2);
    assert.equal(JSON.parse(replies[1].content).result, 'ack');
    service.revoke(app);
    deliver(event);
    await flush();
    assert.equal(requests, 3);
    service.close();
});
