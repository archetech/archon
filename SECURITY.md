# Security

## Reporting a vulnerability

Report suspected vulnerabilities privately via [GitHub Security Advisories](https://github.com/archetech/archon/security/advisories/new). Please do not open a public issue for an unpatched vulnerability.

This is the channel that [Archonomicon](GOVERNANCE.md) rule 52 names for vulnerabilities in the `did:cid` protocol or any implementation of it. Players do not disclose a reported vulnerability until a fix has been released, and rules 53 to 56 govern emergency fixes and telling node operators to upgrade.

A past point-in-time review is kept in [SECURITY_AUDIT.md](SECURITY_AUDIT.md).

---

## Key generation and entropy

This section documents where Archon's private keys come from and how much entropy they carry. It exists because "the private key is 256 bits" is true of the *value* and misleading about the *entropy* — the two differ, and the difference is worth stating plainly.

Every claim below was verified against the code and by executing the relevant paths, not read off documentation.

### Wallet keys derive from a single 128-bit seed

```
generateMnemonic(wordlist, 128)   128 bits of entropy (12 words)
  ↓ BIP39 seed — PBKDF2-HMAC-SHA512, 2048 iterations
512-bit seed                      still 128 bits of entropy
  ↓ HDKey.fromMasterSeed → derive("m/44'/0'/{account}'/0/{index}")
32-byte secp256k1 private key     256-bit value, 128 bits of entropy
```

`packages/cipher/src/cipher-base.ts` calls `@scure/bip39`'s `generateMnemonic(wordlist, 128)`. The Python port states the same strength — `python/keymaster/src/keymaster/crypto.py` uses `Mnemonic("english").generate(strength=128)` — so both implementations agree.

The PBKDF2 stretch to a 512-bit seed **adds no entropy**. Stretching increases the cost of a brute-force attempt per guess; it does not increase the number of guesses required.

### Why 128 bits is the right choice, not a shortfall

secp256k1 provides roughly **128-bit security** — Pollard's rho solves the discrete log on a 256-bit curve in about 2¹²⁸ operations. Seed entropy of 128 bits is therefore *matched to the curve*, not the limiting factor. Raising the mnemonic to 256 bits (24 words) would not make the resulting keys harder to attack; the curve still caps the attacker's work at ~2¹²⁸.

12 words is also the dominant default across BIP-39 wallets.

### The real consequence is correlation, not strength

Every identity in a wallet derives from one master seed, distinguished only by the `account` index in the derivation path. **Compromising the mnemonic compromises every DID derived from it**, across all accounts, retroactively and permanently.

This is inherent to hierarchical-deterministic wallets and is intended — it is what makes a single mnemonic a complete backup. It does mean the mnemonic is the entire security boundary for wallet-derived keys, and that separate mnemonics, not separate accounts, are what actually isolate identities.

### One seed phrase for the whole node

This is by design: a node has **one** mnemonic, and everything it controls derives from it. The wallet mediators hold no seed of their own — each fetches the Keymaster's over HTTP at startup and derives its chain keys from it:

```js
// services/mediators/*/src/wallet-api.ts or wallet-service.ts
const response = await axios.get(`${config.keymasterURL}/api/v1/wallet/mnemonic`, { headers });
```

So the same 128-bit seed that produces your DIDs also produces the on-chain spending keys:

| service | derivation path | standard |
| --- | --- | --- |
| Identity / DID keys | `m/44'/0'/{account}'/0/{index}` | BIP-44 |
| DIDComm X25519 | `m/44'/0'/{account}'/1'/0'` | SLIP-0010 Ed25519, converted to X25519 |
| Ed25519 assertion key | `m/44'/0'/{account}'/2'/0'` | SLIP-0010 Ed25519 |
| Bitcoin (`satoshi-wallet`) | `m/84'/{0\|1}'/0'` | BIP-84 native segwit |
| Ethereum (`ethereum-wallet`) | `m/44'/60'/0'/0/0` | BIP-44 |
| Solana (`solana-wallet`) | `m/44'/501'/0'/0'` | ed25519-hd-key |
| Zcash (`zcash-wallet`) | `m/44'/{133\|1}'/0'/0/{i}` | BIP-44 transparent |
| Filecoin (`filecoin-wallet`) | `m/44'/461'/0'/0/0` | BIP-44 |

Chain paths are overridable per service (`ARCHON_WALLET_ETH_DERIVATION_PATH` and equivalents); the identity paths are not.

The benefit is the usual HD-wallet one, applied node-wide: twelve words back up the entire node — every DID, on every account, plus every chain wallet — and restoring them reconstructs all of it. There is no per-service key material to enumerate, escrow, or lose.

The cost is that the mnemonic is a **funds-bearing** secret, not only an identity secret. Compromising it does not merely expose every DID; it yields spending authority over every chain wallet the node operates. Treat it accordingly, and note that isolating funds from identities — or one identity from another — requires a **separate node with its own mnemonic**, not a separate account index.

Two operational consequences follow from the mediators fetching rather than holding the seed:

- **`GET /api/v1/wallet/mnemonic` returns the decrypted mnemonic.** It sits behind the admin-key middleware, which fails closed: both Keymaster ports refuse to start without `ARCHON_ADMIN_API_KEY`, and answer 403 if no key is configured. That makes the admin key equivalent to the mnemonic itself — anyone holding it can read the seed — so generate a long random key (`openssl rand -hex 32`) and keep it out of anything you would not put the seed phrase in.
- **The plaintext mnemonic crosses the service boundary** when a wallet first needs its keys and again on each `POST /wallet/setup`. The bitcoin, Ethereum, Solana and Zcash wallets keep the keys they derive from it in memory for the life of the process (`wallet-keys.ts`), not the mnemonic itself, so the spending keys are in each wallet's memory from then on. Within a Docker network that is contained, but it means Keymaster's port is as sensitive as the wallet file itself, and exposing it beyond the compose network changes the threat model entirely.

### Nostr keys are the DID key in another format

`getNostrKeys` returns the imported `nsec` if one is present; otherwise it converts the identity's own secp256k1 keypair (`fetchKeyPair`) into nostr format. Absent an explicit import, **the nostr identity and the DID share one private key** — a compromise of either is a compromise of both, and rotating one rotates the other.

Lightning is different: the LNbits `invoiceKey` and `adminKey` are issued by that external service and stored in the wallet. They are not seed-derived and not recoverable from the mnemonic.

### Keys that do not derive from the seed

Two paths generate independent key material at full width:

| path | source | entropy |
| --- | --- | --- |
| Vault keypair (`generateRandomJwk`) | `secp.utils.randomPrivateKey()` → `randomBytes(48)` reduced per FIPS 186 B.4.1 | ~256 bits |
| Salts (`generateRandomSalt`) | `randomBytes(32)` / `getRandomValues(32)` | 256 bits |
| Passphrase salt / IV | `@noble/hashes` `randomBytes` | 128 / 96 bits |

A vault keypair is *not* recoverable from the mnemonic. That is a deliberate trade-off in the opposite direction from the wallet keys, and worth knowing before assuming a seed backup covers everything.

DIDComm X25519 keys and Ed25519 assertion keys **are** seed-derived, from the BIP39 seed along SLIP-0010's hardened-only Ed25519 tree (`slip10DerivePath` in `packages/cipher/src/slip10.ts`, `slip10_ed25519_bytes` in the Python port). The DIDComm key is that Ed25519 key converted to X25519 (`deriveX25519Jwk`), so the same seed always yields the same key-agreement keypair.

### Randomness source

Every path reaches `crypto.getRandomValues`, but **through two independent implementations**, not one:

| generator | RNG | reached via |
| --- | --- | --- |
| Mnemonic, salts, passphrase IV | `@noble/hashes` `randomBytes` | `@scure/bip39` `generateMnemonic()`, `generateRandomSalt()` |
| Vault keypair | `@noble/secp256k1`'s own `randomBytes` | `secp.utils.randomPrivateKey()` |

`@noble/secp256k1` does not use `@noble/hashes` for this — it ships its own. The two are separate packages on separate version lines, so **a dependency bump can change one and leave the other untouched**. (`@noble/curves`, `@scure/bip32` and `@scure/bip39` each pin an exact `@noble/hashes` version, so a bump can also leave nested copies behind.) Anything asserting a property of "the RNG" has to assert it of both.

Both refuse to degrade, reading `globalThis.crypto` at call time:

```js
// @noble/hashes
const cr = typeof globalThis === 'object' ? globalThis.crypto : null;
if (typeof cr?.getRandomValues !== 'function')
    throw new Error('crypto.getRandomValues must be defined');

// @noble/secp256k1 — dereferences it, so an absent crypto throws
const cr = () => globalThis?.crypto;
```

There is no silent degradation to `Math.random()` on any path, in either the Node or browser build. This is the property most worth preserving — a weak-RNG regression is invisible in tests and catastrophic in production, so `tests/cipher/rng.test.ts` asserts it of both implementations, in both directions: that each draws from `crypto.getRandomValues`, and that each throws rather than returning anything when no CSPRNG exists.

Note what those tests deliberately do **not** do. A degraded RNG still produces output that looks random, so neither statistical testing nor any assertion about the shape of a generated mnemonic would catch a substitution. Only provenance and the absence of a fallback are worth asserting.

### Where the entropy ultimately comes from

`crypto.getRandomValues` is where Archon's responsibility ends, but it is not where the randomness originates. Below it, both implementations above converge on one chain — on a Linux node:

```
generateMnemonic() · randomPrivateKey() · generateRandomSalt()
  ↓ @noble/hashes randomBytes
crypto.getRandomValues                       Web Crypto
  ↓ Node routes this to OpenSSL RAND_bytes
OpenSSL 3.x CTR-DRBG (AES-256-CTR)           periodically reseeded
  ↓ seeded via the OS entropy syscall
getrandom(2)                                 BCryptGenRandom / getentropy elsewhere
  ↓
Linux kernel CSPRNG (ChaCha20)
  ↑ seeded and continuously reseeded from
interrupt timing jitter · RDSEED/RDRAND · bootloader/EFI seed · seed file across reboots
  ↑ which in turn originate in
thermal noise in silicon · timing variance between physically independent clocks
```

`@noble/hashes` has no other branch: it calls `crypto.getRandomValues` or throws. Node 19 and later expose `globalThis.crypto`, as browsers do, so every supported runtime takes that path.

#### The bottom of the chain is physics

Everything above is transport. A DRBG expands entropy, a seed file carries it across a reboot, `getrandom(2)` hands it over — none of them *create* any. Follow the inputs down and they terminate in two physical processes:

**Thermal noise in silicon.** `RDSEED` is backed by an on-die entropy source: a circuit deliberately driven into a metastable state, whose settling direction is decided by Johnson–Nyquist noise — the random thermal motion of charge carriers in the transistors. That raw output is biased, so the hardware conditions it (Intel's design runs it through AES-CBC-MAC) before `RDSEED` returns it. The randomness is manufactured by heat, not by an algorithm.

**Timing variance between independent physical systems.** The kernel timestamps hardware interrupts with the CPU cycle counter and mixes in the low bits. Those bits are unpredictable because the events and the clock measuring them are physically decoupled: a network packet's arrival is determined by events on another machine, a disk completion by mechanical and thermal conditions in the drive, and the sampling clock itself drifts against them through oscillator phase noise — which is, again, thermal. Related jitter-entropy designs measure variance in the CPU's own execution timing, arising from cache state, frequency scaling, and the same underlying noise.

So the honest answer to "where does the entropy ultimately come from" is: **thermal noise in physical hardware**, sampled either directly by a dedicated circuit or indirectly through timing. It bottoms out in statistical mechanics — and at the smallest scale, quantum effects — not in any part of the software stack.

Two caveats worth stating:

- **This host is a WSL2 VM with no `hw_random` device** (`rng_available` is `none`), so the kernel's hardware-RNG framework contributes nothing here. On such systems the arch-random path (`RDSEED` on this i7-14700F) and interrupt timing carry the load. A cloud VM typically also gets `virtio-rng`, which is the *host's* entropy passed through — it does not generate any, which is why a cloned guest is dangerous.
- **"Random" here means physically unpredictable, not provably indeterminate.** The security claim is that no attacker can model thermal fluctuations in your specific silicon well enough to predict the output — not a metaphysical claim about determinism.

Three consequences worth understanding:

**The CPU's hardware RNG is an input, not the source.** Linux mixes `RDSEED`/`RDRAND` into the pool rather than emitting them directly, so a backdoored CPU RNG cannot by itself determine what Archon gets. (With `random.trust_cpu`, which many distributions enable, that hardware output is additionally *credited* toward initial seeding — it still passes through the ChaCha20 construction.)

**Containers do not have their own entropy.** A dockerised node shares the host kernel's CSPRNG rather than having one of its own. The quality of every key Archon generates is therefore a property of the **host**, so that is where this is hardened, not in the image.

**The real risk is a cloned or freshly-booted image.** This is the one failure mode that could actually make Archon keys predictable, and it happens before any Archon code runs:

- A VM cloned from a snapshot taken *after* the CRNG was seeded starts life with the same CRNG state as every other clone. Two nodes from one golden image can generate the same mnemonic.
- A golden image that ships a `/var/lib/systemd/random-seed` (or equivalent) hands every instance the same seed file.
- An embedded or minimal system booting with no seed file and little interrupt activity can sit with an uninitialised CRNG.

`getrandom(2)` blocking until initialisation is the protection against the third case, and it is why nothing here silently falls back to weak randomness. It is **not** protection against the first two — a cloned seeded state looks perfectly initialised. If you build node images, generate identities after first boot, not in the image, and strip any seed file from the template.

### Mnemonic at rest

The mnemonic is stored encrypted, never in plaintext: PBKDF2-HMAC-SHA512 at **100,000 iterations** over a 16-byte random salt, then AES-GCM with a 12-byte random IV. `PBKDF2_ITERATIONS` can raise the count but not lower it: a smaller value is used only when `NODE_ENV=test`, and otherwise both Keymasters encrypt with 100,000 and log a warning. The count is not stored with the ciphertext, so decryption tries the encryption count and then the configured count, which keeps a wallet encrypted with a lower configured count readable while that value is still set. Such a wallet is re-encrypted with 100,000 iterations when its passphrase is changed.

### Not configurable

Mnemonic strength cannot be raised through any public interface — `generateMnemonic()` takes no parameter in `Cipher`, `CipherBase`, or the Python port. A user *can* import a 24-word mnemonic via `newWallet(mnemonic)`, and a 256-bit mnemonic derives correctly, but Archon will never generate one.

Given the curve-matching argument above, this is defensible. It would only be worth changing as a hedge against future concerns about entropy quality rather than for present cryptographic strength.

### Summary

| property | value |
| --- | --- |
| Wallet seed entropy | **128 bits** (12-word BIP-39) |
| Derived key value | 256-bit secp256k1 scalar |
| Effective security | ~128 bits, matched to secp256k1 |
| Derivation | `m/44'/0'/{account}'/0/{index}`, deterministic |
| Chain wallets | same mnemonic, BIP-44/84 coin paths, fetched from Keymaster |
| Vault keys | ~256 bits, independent, **not** seed-recoverable |
| RNG | two implementations (`@noble/hashes`, `@noble/secp256k1`); both throw rather than degrading |
| Entropy origin | thermal noise (RDSEED, interrupt timing) → kernel CSPRNG → OpenSSL DRBG |
| Main RNG risk | cloned VM images / shipped seed files |
| Mnemonic at rest | PBKDF2-SHA512, at least 100k iters, + AES-GCM |
| TS / Python parity | both fixed at 128 bits |

---

## Cryptography in use

This section records every place Archon uses a cryptographic algorithm: what it protects, the algorithm and its parameters, the library, where the code is, which implementations have it, whether what it produces is public and permanent, and what replacing the algorithm would involve. It records what is used; it does not grade it. Key derivation, randomness and the mnemonic's encryption are covered in [Key generation and entropy](#key-generation-and-entropy) above and are not repeated here.

"TS" is the TypeScript code under `packages/` and `services/`, "Py" the Python Keymaster under `python/`, and "Rust" the Rust Gatekeeper under `rust/services/gatekeeper`. "Public" means the output is either written to a DID's history on a registry other than `local`, so every node replicates it, or added to a node's IPFS daemon, from which anyone who has the CID can fetch it whatever the DID's registry; either way anyone can keep a copy. "Local" means it stays with one node, wallet or session and can be replaced. A `local` DID's history is not distributed, but two things it produces still reach IPFS: both Gatekeepers add every create, update and delete operation they accept to IPFS under its operation ID (TS `generateCID(operation, true)` in `createDID` and `updateDID`; Rust `store_operation` in `handle_did_operation`), and both Keymasters add every vault item's ciphertext to IPFS (below). Both Gatekeepers also add the operations they receive from peers and mediators (see "What is public and permanent").

### Libraries

| | TS | Py | Rust |
| --- | --- | --- | --- |
| secp256k1 ECDSA, ECDH | `@noble/secp256k1` (`packages/cipher`); Node `crypto` (OpenSSL) for operation verification in `CipherNode.verifyMessage` | `cryptography` (OpenSSL) | `k256` |
| BIP340 Schnorr | `@noble/curves` | `coincurve` (libsecp256k1) | — |
| Ed25519, X25519 | `@noble/curves` | `cryptography` | — |
| Hashes, HMAC, PBKDF2 | `@noble/hashes` | `hashlib`, `hmac` | `multihash-codetable` (SHA-256) |
| AES-GCM, AES-CBC, ChaCha20-Poly1305, XChaCha20-Poly1305 | `@noble/ciphers` | `cryptography`; XChaCha20 is HChaCha20 written in `didcomm_crypto.py` over `ChaCha20Poly1305` | — |
| HKDF | `@noble/hashes` | `cryptography` | — |
| BIP32, BIP39, SLIP-0010 | `@scure/bip32`, `@scure/bip39`; SLIP-0010 in `packages/cipher/src/slip10.ts` | `bip-utils`, `mnemonic` | — |
| JSON canonicalization (RFC 8785) | `canonicalize` | `rfc8785` | `serde_json_canonicalizer` |
| CIDs | `multiformats` | — | `cid` |

The Python Keymaster does not verify DID operations; only the two Gatekeepers do. Apart from TLS in its HTTP and MongoDB clients (rustls), the Rust Gatekeeper uses cryptography only for operation verification, CIDs and a constant-time admin-key comparison.

### Signatures on DID operations

Every create, update and delete operation carries one proof, signed by the DID's key (an agent) or its controller's key (an asset).

| Proof label | What is signed | Signers | Verifiers |
| --- | --- | --- | --- |
| `DataIntegrityProof` with cryptosuite `archon-ecdsa-secp256k1-jcs-2026` | ECDSA on secp256k1 over `SHA-256( SHA-256(JCS(proof without proofValue)) ‖ SHA-256(JCS(operation without proof)) )`. `proofValue` is the 64-byte `r ‖ s`, unpadded base64url. | TS `operationProof` (`packages/keymaster/src/keymaster.ts`); Py `_operation_proof` (`python/keymaster/src/keymaster/core.py`) | TS `operationSigningBytes`, `verifySignature` (`packages/gatekeeper/src/gatekeeper.ts`); Rust `operation_message_hash`, `verify_sig` (`src/proofs.rs`) |
| `EcdsaSecp256k1Signature2019` (legacy) | ECDSA on secp256k1 over `SHA-256(JCS(operation without proof))`. The proof's own members (`created`, `proofPurpose`, `verificationMethod`) are outside the signature. | Both Keymasters still use it for the seed-bank create operation, whose DID depends on it (`resolveSeedBank`; `resolve_seed_bank`) | Both Gatekeepers, as above |

- Key: for an agent create, the operation's `publicJwk`; otherwise the verification method the proof names, which must have a `publicKeyJwk` with `kty: EC`, `crv: secp256k1` and 32-byte `x` and `y` (`isWellFormedSecp256k1Jwk`, `operationKey`; Rust `public_jwk_to_sec1_bytes`, `operation_key`). The resolved document of an agent lists that key as `EcdsaSecp256k1VerificationKey2019` (`gatekeeper.ts`, `resolver.rs`).
- Both Gatekeepers reject a `proofValue` that is not 64 bytes or whose `r` or `s` is zero or not below the curve order. The TS Gatekeeper verifies with OpenSSL and rejects high-S signatures explicitly (`CipherNode.verifyMessage`).
- Nonces: TS signs with `@noble/secp256k1`'s default, RFC 6979 deterministic nonces and low-S. Py signs with OpenSSL's random nonce and normalizes to low-S (`sign_hash` in `crypto.py`).
- Output: public and permanent. An operation's signature cannot be replaced; a later key rotation protects only later operations.
- Replacing it: a new suite name accepted by `isOperationProofType` / `is_operation_proof_type` and `verifyProofFormat` in both Gatekeepers, a key type other than a secp256k1 JWK accepted by `operationKey` / `operation_key`, signing support in both Keymasters, and the did:cid specification. Both existing labels must stay verifiable, because every accepted history is replayed from its operations.

The suites are defined in [docs/scheme.md](docs/scheme.md#cryptosuites).

### Signatures on credentials and other signed objects

`addProof` (TS `keymaster.ts`, Py `add_proof` in `core.py`) signs credentials, verifiable presentations and arbitrary JSON (the `sign-file` command, the Keymaster API's `POST /keys/sign`, the MCP `archon_sign_file` tool).

| Proof | Algorithm | When |
| --- | --- | --- |
| `archon-ecdsa-secp256k1-jcs-2026` | As for operations, with the document in place of the operation and `@context` copied into the proof configuration. Purpose `assertionMethod` by default. | Always |
| `eddsa-jcs-2022` | Ed25519 over the 64-byte concatenation `SHA-256(JCS(proof config)) ‖ SHA-256(JCS(document))`; `proofValue` is base58btc multibase. The key is `#key-assertion-1`, a `Multikey` derived on SLIP-0010. | Added as a second proof when the identity has published that key (`publishAssertionKey`) |
| `EcdsaSecp256k1Signature2019` | ECDSA secp256k1 over `SHA-256(JCS(document))` | Verified only |

- Verification is in the Keymasters (`verifyProof`, `verifyOneProof`; Py `verify_proof`), not the Gatekeepers. One valid proof of a supported suite is enough. The key type is chosen by the verification method: `publicKeyMultibase` must decode to an Ed25519 key, and `publicKeyJwk` must have `kty: EC`.
- A secp256k1 signature is accepted by both Keymasters only in its low-S form, 64 bytes with `r` and `s` in `[1, n)`: `verifySig` in `cipher-base.ts` through `@noble/secp256k1`, and `verify_sig` in `crypto.py`, which checks the same before handing the signature to OpenSSL. A proof in the high-S form, or one that is not a well-formed signature, does not verify. Both ports run `tests/fixtures/ecdsa-signature-vectors.json`.
- Ed25519 verification differs between ports: TS uses `@noble/curves` with the cofactored ZIP-215 rule (`verifyEd25519` in `cipher-base.ts`); Py uses OpenSSL, which is uncofactored (`verify_ed25519` in `didcomm_crypto.py`). [docs/scheme.md](docs/scheme.md) describes the difference.
- Issued and updated credentials are signed and then encrypted to the holder (below), so their signatures are public only to those who can decrypt them; a credential or file a user publishes in the clear is public and permanent.
- Challenges, responses, grants, grant requests, polls, Memeplex objects and mediator batches carry no signature of their own. Each is an asset, and its author is established by the operation proof of its creation.
- Lightning publish and unpublish (`publicationProof` in `packages/keymaster/src/lightning.ts`; Py `_publication_proof` in `core.py`; verified by `verifyPublicationProof` in `services/mediators/lightning/src/publication-proof.ts`): an `archon-ecdsa-secp256k1-jcs-2026` proof with purpose `authentication` over `{ service: 'Lightning', action, did, invoiceKey? }`, which the mediator rebuilds from the request and checks against the `authentication` key of the DID's confirmed document. It accepts a proof whose `created` is within 5 minutes of its clock. The proof is sent to the node and not stored. Local. `tests/fixtures/lightning-publication-vectors.json` holds signed examples that the mediator and both Keymasters run.
- DIDComm relay mailbox access (`services/didcomm/server/src/mailbox.ts`; signer in `packages/keymaster/src/didcomm.ts`): ECDSA secp256k1 over `SHA-256(challenge)` with the key in `verificationMethod[0]`, against a single-use 32-byte random challenge. Local.
- Nostr events (`packages/keymaster/src/nostr.ts`; `core.py`): BIP340 Schnorr over the SHA-256 event ID of the NIP-01 serialization, with the identity's secp256k1 key unless an `nsec` was imported. TS uses `@noble/curves` `schnorr.sign` with its default auxiliary randomness; Py uses `coincurve` with empty auxiliary data. The browser extension's NIP-07 provider (`apps/browser-extension/src/contentScript/nostr-provider.ts`) signs through the same Keymaster and refuses NIP-04 encryption. Events are published to Nostr relays, outside Archon.
- Nostr message content ([NIP-44 v2](https://github.com/nostr-protocol/nips/blob/master/44.md), `packages/keymaster/src/nip44.ts` and `python/keymaster/src/keymaster/nip44.py`): Both Keymasters use the same key selection as Nostr signing. They derive a conversation key from the secp256k1 ECDH x coordinate with HKDF-SHA256 and the salt `nip44-v2`. A fresh 32-byte nonce selects the ChaCha20 key and IV and the HMAC-SHA256 key. Both ports verify the MAC over the nonce and ciphertext before decryption. TypeScript uses `@noble/curves`, `@noble/hashes` and `@noble/ciphers`. Python uses `coincurve`, `cryptography` and the standard library’s `hmac`. The caller must verify the signed event separately.
- Optional NIP-46 and NIP-17 example (`packages/keymaster/examples/nostr`, TypeScript Keymaster only). The in-process signer pins a DID and public key and rechecks the selected key for each Schnorr signature and NIP-44 operation. The example uses nostr-tools for event verification and ephemeral NIP-59 gift wraps. The remote client receives only the operations allowed by its local grant. Keep the signer binding inside the trusted process.
- Nostr zap requests and receipts (NIP-57, `services/herald/server/src/zaps.ts`): Herald checks a zap request's NIP-01 event ID and BIP340 Schnorr signature with `verifySchnorr` in `cipher-base.ts` (`@noble/curves`), and signs zap receipts locally the same way as Keymaster signs Nostr events, with the `nsec` of its service identity, read once at startup through `exportNsec`. Receipts are published to Nostr relays, outside Archon. TS only.
- Replacing it: credential suites are chosen per proof, so a new suite needs signing and a `verifyOneProof` branch in both Keymasters. Mailbox authentication and Nostr are tied to the secp256k1 identity key.

### Encryption to an identity

Every place a Keymaster encrypts for a DID uses one construction (`buildJweCompact` / `parseJweCompact` in `packages/cipher/src/jwe.ts`; `build_jwe_compact` / `parse_jwe_compact` in `python/keymaster/src/keymaster/crypto.py`):

- JWE compact serialization, `alg: ECDH-ES` (direct key agreement), `enc: A256GCM`.
- A fresh ephemeral secp256k1 key per message; the shared secret is the x-coordinate of the ECDH point.
- Content key: Concat KDF with SHA-256 (RFC 7518 §4.6.2), AlgorithmID `A256GCM`, empty PartyUInfo and PartyVInfo, 256 bits (`concat-kdf.ts`; `concat_kdf`).
- AES-256-GCM with a 96-bit random IV; the AAD is the base64url protected header.
- The recipient key is the `publicKeyJwk` of the recipient document's **first** verification method (`getPublicKeyJwk`; Py `get_public_key_jwk`). Both Keymasters require `kty: EC`.
- Decryption in both Keymasters refuses any `alg` other than `ECDH-ES` and any `enc` other than `A256GCM` (`tests/fixtures/jwe-header-vectors.json`).
- Decryption tries the identity's secp256k1 keys at every index from the current one down to 0 (`decryptWithDerivedKeys`), so ciphertext addressed to a rotated key stays readable.
- Legacy ciphertext (not a JWE) is decrypted only by the TS Keymaster (`decryptBytesLegacy` in `cipher-base.ts`): ECDH on secp256k1 between the sender's and recipient's identity keys, the first 32 bytes of the 33-byte compressed shared point as the key, and XChaCha20-Poly1305 with the nonce stored with the ciphertext. Nothing encrypts this way; the Python Keymaster cannot read it.

Where it is used. All of these are public and permanent when created on a registry other than `local`. On `local` the DID's history is not distributed, but its operations and its vault items' ciphertext are still added to the node's IPFS:

| Use | What is encrypted, to which key | Also stored in the clear |
| --- | --- | --- |
| Encrypted messages and JSON (`encryptMessage`, `encryptJSON`) | The message to the recipient (`cipher_receiver`) and, by default, to the sender's own key (`cipher_sender`) | With `includeHash`, `cipher_hash`: SHA-256 of the plaintext |
| Credentials (`issueCredential`, `updateCredential`) | The signed credential to the holder and the issuer | `cipher_hash`, always |
| Challenge responses and presentations (`createResponse`) | Encrypted JSON to the challenger; presentations with `includeHash` | `cipher_hash` of each presentation |
| Vaults (`createVault` and the vault methods) | A random secp256k1 vault key, not derived from the seed. Its private key is encrypted to each member's identity key; the item list and each item's bytes to the vault key; the member list to the vault key, or to the owner's key when members are secret; the options to the owner's key. Each item's ciphertext is always added to IPFS as text (`addText`; Py `add_text`) and its CID kept in the item list; when the encoded JWE string is shorter than 8 KB (`maxDataLength`; Py `max_data_length`), a second copy is also kept in the item list itself, which is encrypted to the vault key. | Member key IDs: SHA-256 of the vault's salt and the member DID's suffix (or full DID in version 0 vaults); `sha256`: SHA-256 of the canonical plaintext item list |
| Dmail, polls | Dmail is a vault with the recipients as members. A poll is a vault; ballots are encrypted JSON to the poll owner. | As for vaults |
| Memepool private feeds and settings (`services/memepool/src/feeds.ts`) | Vaults owned by the Memepool service's identity with the user as member, on `hyperswarm` | As for vaults |
| Wallet and identity backups (`backupWallet`, `backupId`) | The whole wallet, or one identity's entry, to the public key of the BIP32 master node. A wallet backup is an asset controlled by the seed-bank DID, on the registry given (the default registry otherwise); an identity backup is an asset controlled by that identity, on the identity's registry, and the identity's DID data names it as `backupStore`. | — |

Replacing it means a new `alg`, a new key type in the recipient's document, a rule for choosing the encryption key other than "the first verification method", and both Keymasters. Data already encrypted stays readable only to the old key, and anyone holding a copy can attack it later.

### DIDComm

DIDComm v2 envelopes (`packages/cipher/src/didcomm.ts`; `python/keymaster/src/keymaster/didcomm_crypto.py`; key selection in `packages/keymaster/src/didcomm.ts` and `core.py`). Both ports implement the same set.

| Part | Algorithms |
| --- | --- |
| Key agreement | X25519 only. The identity's key is published as a `JsonWebKey2020` `keyAgreement` method (`#key-agreement-1`). A foreign `did:key` or `did:peer` Ed25519 key is converted to X25519. A secp256k1 key is refused. |
| Anoncrypt | `ECDH-ES+A256KW`: ephemeral X25519, Concat KDF with SHA-256 (AlgorithmID = `alg`, `apv` = SHA-256 of the sorted recipient key IDs), AES-256 key wrap (RFC 3394) of one content key per recipient |
| Authcrypt | `ECDH-1PU+A256KW`: as above, with `Z = Ze ‖ Zs` (ephemeral and sender static X25519) and the content tag as SuppPrivInfo |
| Content encryption | `XC20P` (XChaCha20-Poly1305, 192-bit nonce; the anoncrypt default and the Forward wrapper), `A256CBC-HS512` (AES-256-CBC with HMAC-SHA-512 truncated to 256 bits; the authcrypt default), `A256GCM` (on request) |
| Signed messages | JWS `ES256K`: ECDSA secp256k1 over SHA-256 of the signing input, with the identity key in `verificationMethod[0]`. There is no Ed25519 DIDComm signature. A high-S or malformed signature fails verification, as for a credential proof. |
| Long-form `did:peer:4` | SHA-256 multihash of the encoded document, checked on resolution |

- The X25519 key is derived from the seed (see the derivation table above). Ephemeral keys, content keys and IVs come from `x25519.utils.randomSecretKey` and `@noble/hashes` `randomBytes` (TS), and `X25519PrivateKey.generate` and `os.urandom` (Py).
- Output: messages are held by the receiving relay (`services/didcomm`) until the recipient removes them or their TTL ends (`ARCHON_DIDCOMM_MESSAGE_TTL_MS`, 7 days by default), and travel over HTTP(S) or Tor. Fetching (`/messages/fetch`) only lists them; removal is a separate signed request (`/messages/remove`). `receiveDidComm` sends it for the messages it unpacked unless called with `ack: false`, and never for Cashu token messages, which stay until `ackDidComm` names them. Messages are not replicated on the DID network. The `keyAgreement` key in the DID document is public.
- Replacing it: the envelope `alg` and `enc` values are named per message, so a new one is added to both ports' pack and unpack functions; the key type is fixed to X25519 in `normalizeX25519PublicKey` and `resolveKeyAgreement`.

### Hashes, content identifiers and other digests

| Use | Algorithm | Where | Output |
| --- | --- | --- | --- |
| DID | `did:cid:` followed by CIDv1, codec `json` (0x0200), multihash SHA-256 of the RFC 8785 canonical create operation including its proof, base32. The prefix may come from `registration.prefix`. | TS `generateCID` (`packages/ipfs/src/utils.ts`) via `Gatekeeper.generateDID`; Rust `generate_did_from_operation`, `generate_json_cid` | Public, permanent |
| Operation ID, `versionId`, `previd` | The same CID of the operation | As above; `ensure_event_opid` in Rust | Public, permanent |
| Other JSON stored in IPFS (`POST /ipfs/json`) | The same CID format and hash (CIDv1, `json` codec, SHA-256), but over a different serialization: not RFC 8785. TS `Gatekeeper.addJSON` passes no `canonical` option, so `encodeJSON` uses the `json` codec's own encoding, which keeps the property order it was given; Rust `ipfs_add_json` puts `serde_json`'s serialization with `block/put`. Property order can change such a CID, unlike an operation's. | `packages/ipfs/src/kubo-client.ts`, `utils.ts`; `rust/services/gatekeeper/src/api.rs` | Public |
| Text and binary stored in IPFS (vault items, files, images) | Kubo `add` with `cidVersion: 1` and no hash option, so Kubo's default (SHA-256) | `kubo-client.ts` | Public |
| Mediator batches | A batch is an asset `{ batch: { version: 1, ops: [operation CIDs] } }` signed like any asset. Bitcoin and Zcash anchor its DID in an `OP_RETURN`; Ethereum and Solana anchor its DID and `batchHash` = SHA-256 of the DID string. | `services/mediators/*/src/*-mediator.ts`, `*-wallet/src/wallet-api.ts` or `wallet-service.ts` | Public, permanent |
| Canonicalization | RFC 8785 (JCS) | TS `canonicalize`; Py `rfc8785`; Rust `serde_json_canonicalizer`; shared vectors in `tests/gatekeeper/canonicalization-vectors.json` | — |
| Digests stored next to ciphertext | SHA-256 of plaintext (`cipher_hash`, vault `sha256`) | See the encryption table | Public |
| Vault member key IDs, Memepool settings alias | SHA-256 of salt and DID; SHA-256 of the user's DID (first 22 base64url characters) | `generateSaltedId`; `services/memepool/src/feeds.ts` | Public; local |
| Hyperswarm topic | SHA-256 of the protocol name | `services/mediators/hyperswarm/src/hyperswarm-mediator.ts` | Public |
| Bitcoin block parsing | Double SHA-256 to compute transaction IDs | `services/mediators/satoshi/src/satoshi-mediator.ts` | — |
| Proof of work | SHA-256 of the canonical object with leading zero bits (`addProofOfWork`, `checkProofOfWork`). No caller outside tests. | `packages/cipher/src/cipher-base.ts` | — |

Replacing the hash: CIDs name their hash in the multihash, but both Gatekeepers compute a DID and every operation ID with SHA-256 only and compare against it, and the proof construction fixes SHA-256.

### The wallet at rest

- The mnemonic: PBKDF2-HMAC-SHA512 and AES-256-GCM, as described under [Mnemonic at rest](#mnemonic-at-rest) (`packages/cipher/src/passphrase.ts`; `encrypt_with_passphrase` in `crypto.py`).
- The rest of the wallet (identities, aliases, imported `nsec`s, LNbits keys, Cashu proofs and counters): encrypted with the JWE construction above to the public key of the BIP32 master node `m` (`encryptWalletForStorage`, `decryptWalletFromStorage`; Py `encrypt_wallet_for_storage`, `decrypt_wallet`).
- The storage backends (`packages/keymaster/src/db/`: JSON file, Redis, SQLite, MongoDB, browser `localStorage`, `chrome.storage.local`) add no encryption.
- The owned store (assets each identity owns, kept outside the wallet by the JSON, SQLite, Redis, MongoDB and in-memory backends; `packages/keymaster/src/owned.ts`, `python/keymaster/src/keymaster/owned.py`). Four 32-byte keys are derived from the BIP39 seed with HKDF-SHA256, no salt, info `archon-keymaster-owned/<use>` for `fingerprint`, `identity`, `entry` and `value`. The store's fingerprint, an identity's prefix and an entry's key are the first 16 bytes of HMAC-SHA256 under their key, over `wallet`, the identity DID, and `<identity DID> <asset DID>`. An entry's value is the asset DID encrypted with ChaCha20-Poly1305 under the `value` key with a random 12-byte nonce, and the identity DID as associated data. No stored key or value contains a DID, and the passphrase changes none of the keys. Output: local. Replacing it: both Keymasters change together, and a store of the old form is emptied and rebuilt from the controller index, which happens already when the fingerprint does not match.
- Wallet and identity backups are the same wallet data encrypted to the same master key, but published as asset DIDs (above), so they are public and permanent. The key they are encrypted to is always the master node's; the identity that controls the asset differs: the seed-bank DID (an agent whose key is the master node's key) for a wallet backup, and the identity itself for an identity backup.

### Wallet apps

The web and mobile wallet (`apps/react-wallet`, which stores the wallet with `WalletWeb` in `localStorage`) and the browser extension (`apps/browser-extension`, `WalletChrome` in `chrome.storage.local`) use the Keymaster and `@didcid/cipher` as above and add no cryptography of their own. The extension keeps the passphrase in plaintext in `chrome.storage.session`; the web wallet keeps it in a module variable (`apps/react-wallet/src/utils/sessionPassphrase.ts`). The standalone clients under `apps/` are the same.

### Cashu

`packages/keymaster/src/cashu.ts` uses `@cashu/cashu-ts`; `python/keymaster/src/keymaster/cashu.py` and `cashu_crypto.py` implement the same operations with `coincurve` and `bip-utils`. Both run `tests/fixtures/cashu-*-vectors.json`.

| Part | Algorithm |
| --- | --- |
| Blind signatures (NUT-00) | Blind Diffie-Hellman key exchange on secp256k1; `hash_to_curve` is SHA-256 with domain `Secp256k1_HashToCurve_Cashu_` and a counter |
| DLEQ proofs (NUT-12) | Verified on tokens received (`hasValidDleq`; `verify_dleq`) |
| Deterministic secrets (NUT-13) | From the BIP39 seed: HMAC-SHA-256 with domain `Cashu_KDF_HMAC_SHA256` for keysets whose IDs use that scheme, otherwise BIP32 `m/129372'/0'/{keyset}'/{counter}'` |
| Locked tokens (NUT-11 P2PK) | Locked to the recipient DID's `verificationMethod[0]` key (compressed secp256k1), with the sender's identity key as the refund key; spent with a BIP340 Schnorr witness over SHA-256 of the secret |
| Mint quote signatures (NUT-20) | A random secp256k1 key per quote, stored in the wallet; BIP340 Schnorr over SHA-256 of the quote and outputs |

Proofs and keys are local to the wallet. The mints' keys and signature scheme are the mints'. Drawbridge's Cashu payments (`services/drawbridge/server/src/cashu-payment.ts`) redeem through the node's Keymaster and add no cryptography.

### Lightning

Archon holds no Lightning node key. Core Lightning holds its own node key; the Lightning mediator reaches its REST API with a rune over HTTPS with certificate verification turned off (`rejectUnauthorized: false` in `services/mediators/lightning/src/lightning.ts`). LNbits `invoiceKey` and `adminKey` are API keys issued by LNbits and stored in the wallet. Payment hashes are SHA-256 of the preimage, checked by Drawbridge (below).

### Service secrets and sessions

Each service holds some secrets that never leave the server and hands out credentials to its clients. Most of these credentials are bearer values: whoever holds one can use it until it expires or the server forgets it. Poppy's access tokens are the exception: they are bound to a DPoP key, so the token alone is not enough.

| Use | Algorithm | Held by the server | Given to clients | Where |
| --- | --- | --- | --- | --- |
| Admin API key (`X-Archon-Admin-Key`) | Shared secret, compared in constant time | The configured key | The Keymaster's `POST /login` returns it to any caller that sends the Keymaster passphrase. Py compares the passphrase in constant time; TS with `!==`. | `v1-admin.ts` (Gatekeeper, Drawbridge), `keymaster-admin.ts`, `keymaster-public-router.ts`, Herald `oauth/index.ts`, wallet mediators, `lightning-mediator.ts`; Py `_secret_matches` and `login` in `keymaster_service/app.py`; Rust `check_admin_key` |
| Drawbridge L402 | Macaroons with first-party caveats: HMAC-SHA-256 chain (`macaroons.js`); the preimage must hash with SHA-256 to the `payment_hash` caveat, compared in constant time | Root secret `ARCHON_DRAWBRIDGE_MACAROON_SECRET` (at least 32 characters) | Macaroons with random 16-byte IDs, in the `WWW-Authenticate` challenge | `services/drawbridge/server/src/macaroon.ts`, `middleware/l402-auth.ts` |
| Herald OpenID Connect | ID tokens signed ES256 (ECDSA P-256, SHA-256) with `jose`; PKCE `S256` only | The ES256 private key, generated at first start and persisted as a JWK file; `ARCHON_HERALD_SESSION_SECRET`, which signs session cookies (`express-session`) | From `/oauth/token`: signed ID tokens and random bearer access tokens; random authorization codes; client secrets on registration; the signed session cookie | `services/herald/server/src/oauth/index.ts`, `index.ts` |
| Herald agent authorization (Poppy) | Client authentication at the token endpoint: client assertion JWTs (RFC 7523) signed by a key from the agent's `jwks_uri`, ES256, PS384 or RS256 (`assertions.ts`). Access tokens are DPoP-bound: each request needs a DPoP proof JWT (ES256 or RS256) whose key's SHA-256 JWK thumbprint matches the one stored with the token, whose `ath` is SHA-256 of the token, and whose `jti` is single-use (`dpop.ts`, `api.ts`). Requests also carry a Poppy-Session JWT, verified in two steps (`session-header.ts`): a delegation JWT (`poppy-delegation+jwt`, ES256 or PS384) signed by a key from the agent's `jwks_uri` vouches for a delegated key, and the Session JWT (`poppy-session+jwt`, ES256 only) is signed by that delegated key and names it by its SHA-256 thumbprint. Browser sign-in uses PKCE `S256`. | SHA-256 hashes of every secret it issues (access and refresh tokens, authorization and device codes, the browser sign-in secret and CSRF value), never the secrets themselves | Random secrets: DPoP-bound access tokens (`pat_`), refresh tokens (`prt_`), device codes (`pdc_`) and user codes; a browser sign-in cookie and CSRF value | `services/herald/server/src/poppy/` |
| Memepool sessions | Random 32-byte tokens | The tokens, in memory | The token as a cookie | `services/memepool/src/api.ts` |
| Node-runner | scrypt (N = 2¹⁵, r = 8, p = 1, 32 bytes, 16-byte salt) for the admin password; HMAC-SHA-256 with a per-process random key to fingerprint a reviewed `.env` | The password hash; the HMAC key | Random 32-byte session tokens (as a cookie); the `.env` fingerprint, which the client returns when it applies the change | `services/node-runner/server/src/auth.ts`, `node-config.ts`, `app.ts` |

### Chains

Archon anchors on chains whose signature schemes it does not control. The wallet services derive keys from the node mnemonic (see the derivation table) and sign locally.

| Chain | Transaction signatures | Where Archon signs |
| --- | --- | --- |
| Bitcoin | ECDSA secp256k1, P2WPKH | `satoshi-wallet`: Bitcoin Core (watch-only) or Alchemy builds the transaction; `bitcoinjs-lib` signs each input (`btc-wallet.ts`, `alchemy-wallet.ts`) |
| Zcash | ECDSA secp256k1, transparent P2PKH, `SIGHASH_ALL` | `zcash-wallet` with `@bitgo/utxo-lib` (`zcash-wallet.ts`); Zebra holds no keys |
| Ethereum | ECDSA secp256k1 (`ethers` `Wallet`) | `ethereum-wallet` |
| Solana | Ed25519 (`@solana/web3.js`) | `solana-wallet`. The registry marker signer is an Ed25519 key whose seed is SHA-256 of public strings (`archon-solana-registry-signer-v1`, the chain name and the Memo program ID), so anyone can compute its private key; it marks memos for discovery and authenticates nothing (`solana-wallet/src/wallet-service.ts`, `solana/src/config.ts`) |
| Filecoin | secp256k1 key with an Ethereum-style address (Keccak-256); signing is done by `filecoin-pin` | `filecoin-wallet` |

An anchor fixes the order and time of the operations in a batch. It does not replace their own signatures.

### Transport

| Link | Protection | Where |
| --- | --- | --- |
| Hyperswarm, between mediators | Noise `XX` handshake with Ed25519 keys (`Noise_XX_Ed25519_ChaChaPoly_BLAKE2b`), then libsodium secretstream (XChaCha20-Poly1305), from `@hyperswarm/secret-stream`. The key pair is generated by Hyperswarm, not stored, and authenticates a connection, not a node identity. Operations are verified on import regardless of the peer. | `services/mediators/hyperswarm` |
| Tor onion services (Drawbridge, CLN) and egress | Keys generated and held by the `tor` daemon in `data/tor-drawbridge` and the CLN data directory; no onion-service version is configured, so Tor's default applies. Not derived from the mnemonic. | `docker/tor/services.sh`, `docker/compose/drawbridge.yml` |
| TLS in front of a node | No Archon service terminates TLS; they serve plain HTTP. Operators put a reverse proxy in front (`docs/nginx-proxy.conf.example`, the Caddy setup in `deploy/claude-skill/archon-noderunner`, Herald's `services/herald/nginx/`). | — |
| Outbound HTTPS | Node's and the Python and Rust HTTP clients' TLS with default certificate verification, except the CLN REST call above | `@didcid/common/net`, `httpx`, `reqwest` (rustls) |
| IPFS | Kubo's own libp2p transport security; Archon does not configure it | — |

### Formal proofs

The Lean models under `proofs/agent-convergence` treat signature validity as an oracle (`validBy` in `AgentAuthorization.lean`) and prove nothing about any algorithm.

### What is public and permanent

Once created on any registry other than `local`, these are replicated by every node and cannot be re-protected:

- Every operation and its proof: the secp256k1 public key, the signed bytes and the signature, under both proof labels.
- Every public key in a DID document's history: secp256k1 identity keys, X25519 `keyAgreement` keys and Ed25519 assertion keys.
- Everything encrypted to an identity and stored as DID data or IPFS content: encrypted messages, issued credentials, challenge responses and presentations, vaults and their items, dmail, poll ballots, Memepool private feeds and settings, and wallet and identity backups. Each is ECDH-ES on secp256k1 with AES-256-GCM, and anyone holding a copy can decrypt it if that key agreement is broken.
- SHA-256 digests of plaintext stored beside ciphertext (`cipher_hash`, vault `sha256`).
- Whatever the registry, including `local`: vault item ciphertext added to IPFS by either Keymaster; every create, update and delete operation either Gatekeeper accepts through `POST /did`; and every operation either Gatekeeper receives through its import queue (from Hyperswarm, a mediator or a DID import), unless the event already names the operation by its ID or the node has already recorded it for that DID. A received operation is stored before it is authorized, so one that is then rejected is stored too. These can be fetched by CID from the node's IPFS daemon.
- Credentials, files and Memeplex objects published in the clear, and their proofs.
- Mediator batches and their chain anchors, under each chain's own signature scheme.

### What depends on one algorithm

These places assume one algorithm and have no way to name another:

- **Agent keys.** An agent create operation's `publicJwk` must be a secp256k1 JWK (`isWellFormedSecp256k1Jwk` in `gatekeeper.ts`; `public_jwk_to_sec1_bytes` in Rust), and both Gatekeepers resolve it as `EcdsaSecp256k1VerificationKey2019`.
- **Operation proofs.** Both Gatekeepers accept exactly two proof labels, both secp256k1 (`isOperationProofType`, `is_operation_proof_type`). The named verification method must carry a secp256k1 `publicKeyJwk`; a method with any other key fails or is refused (`operationKey`, `operation_key`). `proofValue` must be 64 bytes with scalars below the secp256k1 order (`proofSignatureHex`). Both Keymasters sign operations only with BIP32 secp256k1 keys (`fetchKeyPair`), and key rotation derives the next secp256k1 key.
- **Encryption to an identity.** The recipient key is always `verificationMethod[0]`, which must be a secp256k1 JWK (`getPublicKeyJwk`). The JWE header's ephemeral key is always secp256k1, and both Keymasters decrypt only `ECDH-ES` with `A256GCM`. Vault keys (`generateRandomJwk`) and the wallet's own encryption key (the BIP32 master node) are secp256k1.
- **DIDComm.** Key agreement accepts only X25519 (or Ed25519 converted to it); signed messages and relay mailbox access use only ES256K with `verificationMethod[0]`.
- **Cashu and Nostr.** P2PK locks name the recipient's `verificationMethod[0]` key as compressed secp256k1; Nostr keys are the secp256k1 identity key.
- **Types.** `EcdsaJwkPublic` in `packages/clients/src/gatekeeper-types.ts` fixes `crv: 'secp256k1'`, and `OkpJwkPublic` fixes `crv: 'X25519'`.
- **Hashes.** DIDs, operation IDs and both proof constructions use SHA-256 only (`generateCID`, `generate_json_cid`, `operationSigningBytes`, `operation_message_hash`).
- **Schemas.** No schema under `share/schema` names a key type or algorithm; the restrictions above are in code.

Credential proofs are the one place with a choice: a proof names its suite, and the Keymasters verify secp256k1 and Ed25519 suites side by side.
