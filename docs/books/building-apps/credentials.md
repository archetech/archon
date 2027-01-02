# 6. Credentials

*The examples in this book were checked against Archon 0.18.0.*

**At the end of this chapter** you can issue a credential to a user, hold one in a wallet, ask a user to present credentials and check what they present, update and revoke a credential, check a presentation as of a past time, and change a kind of credential while credentials of the old kind are still held.

**It needs** chapters 3 and 5: a credential is presented by answering a challenge. The examples are given Keymasters on one node, one for each party.

**Examples:** `issue-and-verify.ts`, `revoke.ts`, `past-time.ts` and `schema-versions.ts`, all run in-process, in `examples/credentials/`. `issue-and-verify.py` is `issue-and-verify.ts` in Python, run against a node.

## Three parties

A credential is a statement one identity, the *issuer*, signs about another, the *subject*: "this DID is a gold member of the Garden Club". It follows the W3C Verifiable Credentials data model: `issuer`, `credentialSubject` with the subject's `id` and the claims, `validFrom`, an optional `validUntil`, and a `proof`, the issuer's signature.

The subject keeps the credential in their wallet and is then its *holder*. A *verifier*, such as an app the user signs in to, asks the holder to present credentials and checks what comes back. The three are usually three wallets on three devices; in the examples they are three Keymasters on one node.

## Schemas

A schema is an asset that names a kind of credential. `createSchema(schema)` creates one from a JSON Schema document, `getSchema(did)` reads it and `testSchema(did)` says whether a DID is one. A verifier asks for credentials by schema, so two issuers who issue the same kind of credential can share one.

Keymaster checks only that a schema has `$schema` and `properties`. It does not check a credential's claims against the schema when it issues the credential or when a verifier checks it, so an app that relies on a claim's form checks it itself.

## Issuing

The issuer builds the credential with `bindCredential(subject, { schema, claims, validFrom, validUntil })`, which fills in the issuer (the current identity), the subject and the schema, and signs and stores it with `issueCredential(credential)`. The credential is an asset of the issuer's, and the node holds only ciphertext. When the subject is a `did:cid` DID, it is encrypted to the subject and the issuer. When the subject is a DID of another method, it is encrypted to the issuer alone, so the subject cannot read the asset, and the credential reaches them as a signed DIDComm attachment instead (chapter 8). Its DID is written into the credential as its `id` before the issuer signs it, so a copy of the credential under another DID does not verify.

`issueCredential` returns the credential's DID. The issuer gives it to the holder: `sendCredential(did)` creates a notice to the subject naming it, which the holder's wallet finds when it checks its notices (chapter 8), or the app can hand the DID over itself. `listIssued()` lists what the current identity has issued.

## Holding

The holder's wallet takes the credential with `acceptCredential(did)`, which refuses a credential whose subject is not the current identity. `listCredentials()` lists the credentials the identity holds and `getCredential(did)` decrypts one. `removeCredential(did)` takes one out of the list; the credential itself stays on the node.

A holder can also list a credential on their own DID with `publishCredential(did)`, so that anyone resolving the DID sees it. Without `{ reveal: true }` the claims are left out, but the rest of the credential, including its issuer and schema, is public. That entry keeps the original proof, which was made over the claims, so it no longer verifies: it is a public listing of the subject, issuer and schema, not a credential anyone can check. A verifier who needs proof asks for the credential with a challenge. `unpublishCredential(did)` takes it off again.

```ts
import type { Book } from '../../../../lib/book.js';

// An issuer, a holder and a verifier, each with a wallet of their own.
export default async function issueAndVerify({ keymaster, newKeymaster, log }: Book) {
    const issuer = keymaster;
    const club = await issuer.createId('Garden Club');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    const verifiersWallet = await newKeymaster();
    await verifiersWallet.createId('Seed Library');

    // The issuer publishes a schema: the kind of credential it issues.
    const schema = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' } },
        required: ['membership'],
    });
    log('Schema', schema);

    // It binds a credential to Alice, with the claims it makes, and issues it.
    const bound = await issuer.bindCredential(alice, { schema, claims: { membership: 'gold' } });
    const credential = await issuer.issueCredential(bound);
    log('Issued', credential);

    // The node holds the credential encrypted to Alice and the issuer.
    const stored = await issuer.resolveDID(credential);
    log('What the node stores:', Object.keys(stored.didDocumentData as object));

    // Alice's wallet accepts it, and it is among the credentials she holds.
    log('Accepted:', await alicesWallet.acceptCredential(credential));
    log('Held:', (await alicesWallet.listCredentials()).includes(credential));
    const vc = await alicesWallet.getCredential(credential);
    log('Claims:', vc!.credentialSubject);

    // The verifier asks for a credential of that schema from that issuer.
    const challenge = await verifiersWallet.createChallenge({
        credentials: [{ schema, issuers: [club] }],
    });

    // Alice's wallet answers with the credential that meets the request.
    const response = await alicesWallet.createResponse(challenge);

    // The verifier checks the answer. Only a match counts.
    const verified = await verifiersWallet.verifyResponse(response);
    log('Match:', verified.match, 'responder is Alice:', verified.responder === alice);
    log('Requested', verified.requested, 'fulfilled', verified.fulfilled);
    if (verified.match) {
        const [presented] = verified.vps as { issuer: string, credentialSubject: Record<string, unknown> }[];
        log('Presented by the issuer asked for:', presented.issuer === club, 'membership:', presented.credentialSubject.membership);
    }

    // A wallet without such a credential answers too, and does not match.
    const bobsWallet = await newKeymaster();
    await bobsWallet.createId('Bob');
    const bobs = await verifiersWallet.verifyResponse(await bobsWallet.createResponse(challenge));
    log('Bob matches:', bobs.match, 'fulfilled', bobs.fulfilled);

    // Alice can list the credential on her own DID. Without `reveal`, the
    // claims are left out and only the subject is shown.
    const listed = await alicesWallet.publishCredential(credential);
    log('Listed on her DID:', (listed as { credentialSubject: unknown }).credentialSubject);
}
```

*`credentials/issue-and-verify.ts`*

Output:

```text
Schema did:cid:…1
Issued did:cid:…2
What the node stores: [
  "encrypted"
]
Accepted: true
Held: true
Claims: {
  "id": "did:cid:…3",
  "membership": "gold"
}
Match: true responder is Alice: true
Requested 1 fulfilled 1
Presented by the issuer asked for: true membership: gold
Bob matches: false fulfilled 0
Listed on her DID: {
  "id": "did:cid:…3"
}
```

In Python:

```py
from book import Book, run


# An issuer, a holder and a verifier, each with a wallet of their own.
async def issue_and_verify(book: Book) -> None:
    issuer, log = book.keymaster, book.log
    club = await issuer.create_id("Garden Club")

    alices_wallet = await book.new_keymaster()
    alice = await alices_wallet.create_id("Alice")

    verifiers_wallet = await book.new_keymaster()
    await verifiers_wallet.create_id("Seed Library")

    # The issuer publishes a schema: the kind of credential it issues.
    schema = await issuer.create_schema({
        "$schema": "http://json-schema.org/draft-07/schema#",
        "type": "object",
        "properties": {"membership": {"type": "string"}},
        "required": ["membership"],
    })
    log("Schema", schema)

    # It binds a credential to Alice, with the claims it makes, and issues it.
    bound = await issuer.bind_credential(alice, {"schema": schema, "claims": {"membership": "gold"}})
    credential = await issuer.issue_credential(bound)
    log("Issued", credential)

    # The node holds the credential encrypted to Alice and the issuer.
    stored = await issuer.resolve_did(credential)
    log("What the node stores:", list(stored["didDocumentData"]))

    # Alice's wallet accepts it, and it is among the credentials she holds.
    log("Accepted:", await alices_wallet.accept_credential(credential))
    log("Held:", credential in await alices_wallet.list_credentials())
    vc = await alices_wallet.get_credential(credential)
    log("Claims:", vc["credentialSubject"])

    # The verifier asks for a credential of that schema from that issuer.
    challenge = await verifiers_wallet.create_challenge({
        "credentials": [{"schema": schema, "issuers": [club]}],
    })

    # Alice's wallet answers with the credential that meets the request.
    response = await alices_wallet.create_response(challenge)

    # The verifier checks the answer. Only a match counts.
    verified = await verifiers_wallet.verify_response(response)
    log("Match:", verified["match"], "responder is Alice:", verified.get("responder") == alice)
    log("Requested", verified["requested"], "fulfilled", verified["fulfilled"])
    if verified["match"]:
        presented = verified["vps"][0]
        log("Presented by the issuer asked for:", presented["issuer"] == club,
            "membership:", presented["credentialSubject"]["membership"])

    # A wallet without such a credential answers too, and does not match.
    bobs_wallet = await book.new_keymaster()
    await bobs_wallet.create_id("Bob")
    bobs = await verifiers_wallet.verify_response(await bobs_wallet.create_response(challenge))
    log("Bob matches:", bobs["match"], "fulfilled", bobs["fulfilled"])

    # Alice can list the credential on her own DID. Without `reveal`, the
    # claims are left out and only the subject is shown.
    listed = await alices_wallet.publish_credential(credential)
    log("Listed on her DID:", listed["credentialSubject"])


run(issue_and_verify)
```

*`credentials/issue-and-verify.py`*

Output:

```text
Schema did:cid:…1
Issued did:cid:…2
What the node stores: [
  "encrypted"
]
Accepted: true
Held: true
Claims: {
  "id": "did:cid:…3",
  "membership": "gold"
}
Match: true responder is Alice: true
Requested 1 fulfilled 1
Presented by the issuer asked for: true membership: gold
Bob matches: false fulfilled 0
Listed on her DID: {
  "id": "did:cid:…3"
}
```

## Asking for credentials

A verifier asks with a challenge that lists what it wants: `createChallenge({ credentials: [{ schema, issuers }] })`. `issuers` is optional; without it, a credential of the schema from any issuer meets the request. The holder's wallet answers with `createResponse(challenge)`, which picks the credentials that meet the requests, and presents each one encrypted to the verifier.

`verifyResponse(response)` decrypts the response and keeps each presented credential only if:

1. the credential's DID and the presentation both resolve and hold encrypted data, so a revoked credential, whose DID was deleted, is dropped;
2. the presentation holds the same content as the credential's DID holds now, by its hash, so a credential the issuer has since changed is dropped;
3. its proof is a valid signature by the issuer it names, with the key the issuer had when it signed;
4. it names the DID it was presented under as its `id`;
5. its subject is the `responder`. A credential vouches only for its subject, and anyone it has been presented to, or who reads a copy its holder published with `reveal`, can present it again, so one presented by anyone else is dropped.

It then assigns the kept credentials to the requests, one each, by schema and issuer, and sets `match` only if every request is met and the response is still at its first version, whose creator is the `responder`. `requested` and `fulfilled` count the requests; only `match` says the response is good. The kept credentials are in `vps`.

What it does not check: a credential's `validFrom` and `validUntil`, and the claims themselves. A verifier that cares reads them from `vps`.

Two things follow. The challenge is created by an identity of the verifier's and the response is encrypted to it, so `verifyResponse` has to decrypt it as that same identity. By default both calls act as the current identity; on a shared Keymaster service, whose current identity every caller shares (chapter 2), a verifier names its identity instead, as `controller` in `createChallenge`'s options and `identity` in `verifyResponse`'s, so that another caller changing the current identity in between does not break the check. Chapter 13's apps do this. And a challenge and a response are created to expire an hour later, after which a node may remove them, so a verifier keeps the result of a check, not the response's DID.

## Updating and revoking

The issuer changes a credential with `updateCredential(did, credential)`, which signs the new content and stores it under the same DID. The holder reads the new claims there. A presentation made before the change no longer verifies, because its content no longer matches the DID's; the holder answers again.

`revokeCredential(did)` deletes the credential's DID. Nobody can read it after that, and a presentation of it no longer verifies. On a chain registry the deletion takes effect once it is anchored, and until then `listRevocations()` lists it as pending.

```ts
import type { Book } from '../../../../lib/book.js';

export default async function revoke({ keymaster, newKeymaster, log }: Book) {
    const issuer = keymaster;
    const club = await issuer.createId('Garden Club');
    const schema = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' } },
    });

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const verifiersWallet = await newKeymaster();
    await verifiersWallet.createId('Seed Library');

    const credential = await issuer.issueCredential(
        await issuer.bindCredential(alice, { schema, claims: { membership: 'gold' } }),
    );
    await alicesWallet.acceptCredential(credential);

    const check = async () => {
        const challenge = await verifiersWallet.createChallenge({ credentials: [{ schema, issuers: [club] }] });
        const verified = await verifiersWallet.verifyResponse(await alicesWallet.createResponse(challenge));
        return verified.match;
    };
    log('Before:', await check());

    // The issuer changes the claims. The credential keeps its DID, and Alice
    // reads the new claims there.
    const vc = await issuer.getCredential(credential);
    vc!.credentialSubject!.membership = 'silver';
    await issuer.updateCredential(credential, vc!);
    log('Updated claims:', (await alicesWallet.getCredential(credential))!.credentialSubject!.membership);
    log('After the update:', await check());

    // The issuer revokes it: the credential's DID is deleted, and a
    // presentation of it no longer verifies.
    await issuer.revokeCredential(credential);
    log('After revocation:', await check());
    const read = await alicesWallet.getCredential(credential).then(() => 'yes', (error: Error) => `no (${error.message})`);
    log('Alice can still read it:', read);

    // listRevocations lists the deletions on a chain registry that wait to be
    // anchored. On hyperswarm, which anchors nothing, there are none to wait
    // for.
    log('Waiting to be anchored:', await issuer.listRevocations());
}
```

*`credentials/revoke.ts`*

Output:

```text
Before: true
Updated claims: silver
After the update: true
After revocation: false
Alice can still read it: no (Invalid parameter: did not encrypted)
Waiting to be anchored: []
```

## As of a past time

`verifyResponse(response, { versionTime })` resolves the response, the challenge and each credential as they were at that time. An issuer's signature is checked, as always, against the key the issuer had when it signed. A verifier that recorded when it checked a presentation can check it again later and get the same answer, even if the credential has since been revoked. A credential that was valid then is reported as valid then; whether that is what the app wants to know is the app's decision.

```ts
import type { Book } from '../../../../lib/book.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 20));

export default async function pastTime({ keymaster, newKeymaster, log }: Book) {
    const issuer = keymaster;
    const club = await issuer.createId('Garden Club');
    const schema = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' } },
    });

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const verifiersWallet = await newKeymaster();
    await verifiersWallet.createId('Seed Library');

    const credential = await issuer.issueCredential(
        await issuer.bindCredential(alice, { schema, claims: { membership: 'gold' } }),
    );
    await alicesWallet.acceptCredential(credential);

    const challenge = await verifiersWallet.createChallenge({ credentials: [{ schema, issuers: [club] }] });
    const response = await alicesWallet.createResponse(challenge);
    log('Verified when answered:', (await verifiersWallet.verifyResponse(response)).match);

    // The verifier notes when it checked, and the credential is revoked later.
    await tick();
    const checkedAt = new Date().toISOString();
    await tick();
    await issuer.revokeCredential(credential);

    log('Verified now:', (await verifiersWallet.verifyResponse(response)).match);

    // As of the time it was checked, every DID the check reads is resolved as
    // it was then, and the answer was valid.
    const then = await verifiersWallet.verifyResponse(response, { versionTime: checkedAt });
    log('Verified as of', checkedAt, then.match);
}
```

*`credentials/past-time.ts`*

Output:

```text
Verified when answered: true
Verified now: false
Verified as of <time 1> true
```

## Changing a kind of credential

A credential names its schema by DID, in `credentialSchema.id`, and a request matches a credential by that DID alone. Keymaster never reads the schema again once it has bound a credential, and does not check claims against it (see Schemas above), so what an issuer does to a schema changes how verifiers can tell credentials apart, not whether old ones still verify.

- **A compatible change**, such as a new optional field, can be made to the schema itself with `setSchema(did, schema)`. The schema keeps its DID, so every credential already issued still names it and still meets requests for it. New credentials bound to it get the new fields in their template. A verifier that reads the new field has to accept credentials without it.
- **An incompatible change**, such as a renamed or removed field or a claim whose meaning changes, gets a new schema with a new DID. A verifier then asks for the kind it understands. A request names one schema, and `match` needs every request met, so a verifier that accepts either kind during a change creates a challenge for each, or reads `vps` itself instead of relying on `match`.
- **Moving a credential to the new schema** is an update: the issuer reads it, sets the new `credentialSchema` and claims, and calls `updateCredential`. The credential keeps its DID, the holder's wallet reads the new content there, and presentations made before no longer verify. An issuer that has many holders can instead issue new credentials and revoke the old ones once holders have accepted them.

The same holds for any JSON an app stores, in public data, assets or vault items: whatever reads it later may find versions written by an older app. Put a version number in each stored document, as Memeplex's feed and collection documents start with `"feed": 1` and `"collection": 1` (chapter 10), and have the reader handle every version it can still find, or rewrite old documents when it next writes them.

```ts
import type { Book } from '../../../../lib/book.js';

// An issuer changes the kind of credential it issues: first by adding a field
// to its schema, then by moving to a new schema.
export default async function schemaVersions({ keymaster, newKeymaster, log }: Book) {
    const issuer = keymaster;
    const club = await issuer.createId('Garden Club');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    const verifiersWallet = await newKeymaster();
    await verifiersWallet.createId('Seed Library');

    const v1 = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' } },
        required: ['membership'],
    });
    const credential = await issuer.issueCredential(
        await issuer.bindCredential(alice, { schema: v1, claims: { membership: 'gold' } }));
    await alicesWallet.acceptCredential(credential);

    const asks = async (schema: string) => {
        const challenge = await verifiersWallet.createChallenge({ credentials: [{ schema, issuers: [club] }] });
        return (await verifiersWallet.verifyResponse(await alicesWallet.createResponse(challenge))).match;
    };
    log('Matches the first schema:', await asks(v1));

    // A compatible change: the schema gains an optional field. The schema
    // keeps its DID, so the credential still names it and still matches.
    await issuer.setSchema(v1, {
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' }, since: { type: 'string' } },
        required: ['membership'],
    });
    log('After adding a field, still matches:', await asks(v1));
    log('A new template has:', Object.keys(await issuer.createTemplate(v1)));

    // An incompatible change gets a new schema DID, so a verifier can tell
    // the two kinds apart.
    const v2 = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { level: { type: 'integer' }, since: { type: 'string' } },
        required: ['level'],
    });

    // The issuer moves Alice's credential to it: same DID, new schema and
    // claims, signed again. Alice's wallet reads the new content there.
    const vc = (await issuer.getCredential(credential))!;
    vc.credentialSchema = { id: v2, type: 'JsonSchema' };
    vc.credentialSubject = { id: alice, level: 3, since: '2026-01-01' };
    await issuer.updateCredential(credential, vc);
    log('Alice holds:', (await alicesWallet.getCredential(credential))!.credentialSubject);

    log('Matches the first schema:', await asks(v1), 'the second:', await asks(v2));
}
```

*`credentials/schema-versions.ts`*

Output:

```text
Matches the first schema: true
After adding a field, still matches: true
A new template has: [
  "membership",
  "since",
  "$schema"
]
Alice holds: {
  "id": "did:cid:…1",
  "level": 3,
  "since": "2026-01-01"
}
Matches the first schema: false the second: true
```

## Over DIDComm

A credential can also be sent as a DIDComm message: `sendCredentialDidComm(did, to)` sends the signed credential itself, which also reaches a holder whose DID is not a `did:cid`. An Archon holder's wallet accepts it with `acceptCredentialDidComm(message)`, which checks that the attached credential is the one its DID holds. Chapter 8 covers DIDComm.

*Memeplex edition (v0.17.0): [did:cid:bagaaierac7672zs7vxh7nwp256eqogijlh5es47z7ofvikrx3rzlo25h5i6a](https://4tress.org/memepool/p/did:cid:bagaaierac7672zs7vxh7nwp256eqogijlh5es47z7ofvikrx3rzlo25h5i6a)*
