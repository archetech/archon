// Run after npm run build with nak on PATH. No public relay or persistent wallet.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent } from 'nostr-tools/pure';
import { SimplePool } from 'nostr-tools/pool';
import { BunkerSigner, parseBunkerInput } from 'nostr-tools/nip46';
import { wrapEvent, unwrapEvent, createWrap, createSeal, createRumor } from 'nostr-tools/nip59';
import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import Cipher from '@didcid/cipher/node';
import Db from '@didcid/gatekeeper/db/json-memory';
import Wallet from '@didcid/keymaster/wallet/json-memory';
import Memory from '@didcid/ipfs/memory';
import { identity, bunker, inbox, wrap, unwrap } from './agent.mjs';

const pool = new SimplePool();
const ipfs = new Memory();
const children = [];
const clients = [];
const port = 30000 + Math.floor(Math.random() * 20000);
const relays = ['ws://127.0.0.1:' + port];
const note = { kind: 1, tags: [], created_at: Math.floor(Date.now() / 1000), content: '' };
let stage = 'startup';
let signer;

async function launch(args, env = {}) {
    const child = spawn(process.env.NAK || 'nak', args, {
        env: { PATH: process.env.PATH, ...env }, stdio: 'ignore',
    });
    children.push(child);
    await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
    await delay(600);
    assert(child.exitCode === null);
}

function client(key, pointer) {
    const remote = BunkerSigner.fromBunker(key, pointer, { pool, timeout: 3000 });
    clients.push(remote);
    return remote;
}

try {
    await launch(['serve', '--hostname', '127.0.0.1', '--port', String(port)]);
    await ipfs.start();
    const gatekeeper = new Gatekeeper({ db: new Db('test'), ipfs, registries: ['local'] });
    const km = new Keymaster({ gatekeeper, wallet: new Wallet(), cipher: new Cipher(), passphrase: crypto.randomUUID() });
    await km.loadOrCreateWallet();
    const did = await km.createId('owner', { registry: 'local' });
    const { pubkey, npub } = await km.addNostr();
    await km.createId('other', { registry: 'local' });
    const owner = identity(km, did, pubkey);
    const peerKey = generateSecretKey();
    const peer = getPublicKey(peerKey);
    const data = crypto.randomUUID();
    await assert.rejects(identity(km, did, peer).sign(note));

    stage = 'NIP-17 discovery';
    const list = finalizeEvent({ ...note, kind: 10050, tags: [['relay', relays[0]]] }, peerKey);
    await Promise.any(pool.publish(relays, list));
    const destinations = await inbox(pool, relays, peer, relays);
    await assert.rejects(inbox(pool, relays, peer, []));
    stage = 'NIP-17 gift';
    const [gift, copy] = await wrap(owner, peer, data);
    await Promise.any(pool.publish(destinations, gift));
    const [received] = await pool.querySync(destinations, { kinds: [1059], ids: [gift.id] });
    const message = unwrapEvent(received, peerKey);
    assert(message.content === data && message.pubkey === pubkey);
    assert((await unwrap(owner, copy, new Set())).id === message.id);
    const template = { ...note, kind: 14, tags: [['p', pubkey]], content: data };
    const reply = wrapEvent(template, peerKey, pubkey);
    const seen = new Set();
    const opened = await unwrap(owner, reply, seen);
    assert(opened.pubkey === peer && opened.content === data);
    assert(await unwrap(owner, wrapEvent(template, peerKey, pubkey), seen) === null);
    await assert.rejects(unwrap(owner, { ...reply, sig: '0'.repeat(128) }, seen));
    const forged = createSeal(createRumor(template, generateSecretKey()), peerKey, pubkey);
    await assert.rejects(unwrap(owner, createWrap(forged, pubkey), seen));
    console.log('PASS NIP-17 discovery, relay delivery, sender verification, self copy and duplicates');

    stage = 'NIP-46 connection';
    signer = bunker(owner, pool, relays);
    const key = generateSecretKey();
    const app = getPublicKey(key);
    const uri = signer.invite(app, ['sign_event', 'get_public_key', 'nip44_encrypt', 'nip44_decrypt'], [peer]);
    const pointer = await parseBunkerInput(uri);
    const remote = client(key, pointer);
    await delay(250);
    await remote.connect();
    assert(await remote.getPublicKey() === pubkey);
    stage = 'NIP-46 signing';
    const signed = await remote.signEvent(note);
    assert(verifyEvent(signed) && signed.pubkey === pubkey);
    const ciphertext = await remote.nip44Encrypt(peer, data);
    assert(await remote.nip44Decrypt(peer, ciphertext) === data);
    stage = 'NIP-46 policy';
    await assert.rejects(remote.signEvent({ ...note, kind: 23194 }), /Denied/);
    await assert.rejects(remote.nip44Encrypt(pubkey, data), /Denied/);
    await assert.rejects(remote.connect(), /Denied/);
    const second = generateSecretKey();
    const other = client(second, await parseBunkerInput(signer.invite(getPublicKey(second), ['get_public_key'])));
    await other.connect();
    await assert.rejects(other.signEvent(note), /Denied/);
    signer.revoke(app);
    await assert.rejects(remote.ping());
    await other.ping();
    const doc = await km.resolveDID(did);
    assert(doc.didDocumentData.nostr.npub === npub && doc.didDocument.id === did);
    console.log('PASS NIP-46 connection, signing, NIP-44, policy, independent revocation and identity continuity');

    stage = 'standalone nak bunker';
    const nakKey = generateSecretKey();
    const nakPub = getPublicKey(nakKey);
    const control = generateSecretKey();
    await launch(['bunker', '-k', getPublicKey(control), ...relays],
        { NOSTR_SECRET_KEY: Buffer.from(nakKey).toString('hex') });
    const nak = client(control, { relays, pubkey: nakPub, secret: null });
    await nak.connect();
    assert(await nak.getPublicKey() === nakPub);
    assert(await nak.nip44Decrypt(pubkey, await owner.encrypt(nakPub, data)) === data);
    assert(await owner.decrypt(nakPub, await nak.nip44Encrypt(pubkey, data)) === data);
    assert(verifyEvent(await nak.signEvent(note)));
    console.log('PASS independent nak bunker signing and bidirectional NIP-44');
} catch (error) {
    console.error('FAIL', stage, error.name, error.stack?.split('\n').find(line => line.includes('interop.mjs:'))?.match(/mjs:\d+/)?.[0]);
    process.exitCode = 1;
} finally {
    signer?.close();
    for (const remote of clients) await remote.close();
    pool.destroy();
    for (const child of children) child.kill();
    await ipfs.stop();
}
