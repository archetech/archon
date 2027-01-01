# Credentials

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

<!-- example: credentials/issue-and-verify.ts -->

In Python:

<!-- example: credentials/issue-and-verify.py -->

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

<!-- example: credentials/revoke.ts -->

## As of a past time

`verifyResponse(response, { versionTime })` resolves the response, the challenge and each credential as they were at that time. An issuer's signature is checked, as always, against the key the issuer had when it signed. A verifier that recorded when it checked a presentation can check it again later and get the same answer, even if the credential has since been revoked. A credential that was valid then is reported as valid then; whether that is what the app wants to know is the app's decision.

<!-- example: credentials/past-time.ts -->

## Changing a kind of credential

A credential names its schema by DID, in `credentialSchema.id`, and a request matches a credential by that DID alone. Keymaster never reads the schema again once it has bound a credential, and does not check claims against it (see Schemas above), so what an issuer does to a schema changes how verifiers can tell credentials apart, not whether old ones still verify.

- **A compatible change**, such as a new optional field, can be made to the schema itself with `setSchema(did, schema)`. The schema keeps its DID, so every credential already issued still names it and still meets requests for it. New credentials bound to it get the new fields in their template. A verifier that reads the new field has to accept credentials without it.
- **An incompatible change**, such as a renamed or removed field or a claim whose meaning changes, gets a new schema with a new DID. A verifier then asks for the kind it understands. A request names one schema, and `match` needs every request met, so a verifier that accepts either kind during a change creates a challenge for each, or reads `vps` itself instead of relying on `match`.
- **Moving a credential to the new schema** is an update: the issuer reads it, sets the new `credentialSchema` and claims, and calls `updateCredential`. The credential keeps its DID, the holder's wallet reads the new content there, and presentations made before no longer verify. An issuer that has many holders can instead issue new credentials and revoke the old ones once holders have accepted them.

The same holds for any JSON an app stores, in public data, assets or vault items: whatever reads it later may find versions written by an older app. Put a version number in each stored document, as Memeplex's feed and collection documents start with `"feed": 1` and `"collection": 1` (chapter 10), and have the reader handle every version it can still find, or rewrite old documents when it next writes them.

<!-- example: credentials/schema-versions.ts -->

## Over DIDComm

A credential can also be sent as a DIDComm message: `sendCredentialDidComm(did, to)` sends the signed credential itself, which also reaches a holder whose DID is not a `did:cid`. An Archon holder's wallet accepts it with `acceptCredentialDidComm(message)`, which checks that the attached credential is the one its DID holds. Chapter 8 covers DIDComm.
