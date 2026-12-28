# Optional agent signer and private messages

This Node example depends on the NIP-44 operations in
[Keymaster](../../../../docs/services/keymaster/README.md#121-nostr). Run it inside the
trusted TypeScript Keymaster process. It opens outbound relay connections only.
Never give a remote client an admin token, an SSH account or a wallet copy.

## Adopt an existing identity

Record the exact DID, npub and corresponding hex public key from a trusted
source. Back up the encrypted wallet privately. Upgrade the software where the
wallet already runs. Do not call addNostr, importNostr or exportNsec to upgrade.
Check an unpublished signature against the pinned key before inviting a client.
Use the in-process Keymaster instance. The HTTP SDK has no binding operation.
The adapter calls `bindNostrIdentity(did, pubkey)` once. Its signer checks
the exact DID and expected key on every operation, even when the wallet’s
current identity changes. It uses the same peer-first NIP-44 methods as
Keymaster. After a key rotation or replacement, close the adapter and review
the new public key before creating a new binding and pairing clients.

    import { SimplePool } from 'nostr-tools/pool';
    import { identity, bunker, inbox, wrap, unwrap } from './agent.mjs';

    const owner = identity(keymaster, did, pubkey);
    const pool = new SimplePool({ enableReconnect: true });
    const service = bunker(owner, pool, approvedRelayURLs);
    const uri = service.invite(clientPubkey,
        ['get_public_key', 'sign_event', 'nip44_encrypt', 'nip44_decrypt'],
        [approvedPeer]);

Choose reviewed wss:// relay URLs (ws://127.0.0.1 is for local tests).
Authenticate the client's fresh public key out of band. Deliver the returned
bunker:// URI through a private channel. Never log it. The client must use that
same key and NIP-44 transport. Each invitation expires in five minutes and
connect consumes it once. Requested permissions never extend the local grant.
Use separate client and messaging keys. Run one adapter per owner.

After connect, ping, switch_relays and logout are session controls.
get_public_key, sign_event (only kind 1 notes) and nip44_encrypt/decrypt
(only listed peers) require explicit grants. A note signature permits public
posting by its holder. A decrypt grant can read historical ciphertext with
that peer. No NIP-04, financial method or wallet event signing is provided.
Keep payment and spending policy outside this process.

Call service.revoke(clientPubkey) to remove one grant immediately. Use a new
client key for re-pairing. A restart drops every grant. Stop with
service.close() and pool.destroy() on a dedicated pool. Restore the previous
software after stopping clients if necessary. No wallet changes are required.

## NIP-17 one-to-one messages

Publish signed kind 10050 relay lists for both participants first. Query
trusted discovery relays and intersect the newest valid list with a local
allowlist. Never follow arbitrary addresses from an untrusted event.

    const destinations = await inbox(pool, discovery, peer, allowed);
    const own = await inbox(pool, discovery, owner.pubkey, allowed);
    const [gift, copy] = await wrap(owner, peer, text);
    await Promise.any(pool.publish(destinations, gift));
    await Promise.any(pool.publish(own, copy));

Subscribe on your inbox relays for kind 1059 with a p tag naming your public
key. Allow for two days of timestamp randomization. For each event call
await unwrap(owner, event, seen), where seen is a Set retained across deliveries.
A verified new rumor is returned once. Duplicate rumor IDs return null.
Persist IDs locally across restarts for durable deduplication. Keep errors and
message contents out of telemetry. This sample covers direct text only.
It does not implement a durable inbox or group membership.

## Reproduce

From the repository root after npm ci and npm run build, with nak v0.20.7
on PATH or its executable path in NAK, run

    npm ci --prefix packages/keymaster/examples/nostr --ignore-scripts
    node --test packages/keymaster/examples/nostr/agent.test.mjs
    node packages/keymaster/examples/nostr/interop.mjs

The example has its own private package and lockfile. Only that package
installs nostr-tools for relay transport, gift wrapping and interop checks.
The published Keymaster and wallet builds do not depend on it.

The test uses disposable in-memory identities and a loopback relay. It pairs
nostr-tools BunkerSigner clients, checks independent revocation, exchanges
NIP-44 data with a separate Go nak bunker, and sends a gift to the standard
nostr-tools NIP-59 reader. It does not test public relay availability.
