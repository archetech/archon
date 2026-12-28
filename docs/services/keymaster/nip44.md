# Private Nostr operations (#239)

Use the full local DID, its expected 64-character lowercase hex Nostr public key
and the peer's hex key. The stored Nostr key (including an imported key) wins.
Without one, Keymaster uses the confirmed DID key just as it does for signing.
Neither operation selects the current identity, changes the DID, publishes data
or returns private key material. Pin the public key from a trusted record.
A rotation or changed import should require a new review.

Call nip44Encrypt(did, pubkey, peer, data) or nip44Decrypt with the same
arguments on Keymaster or KeymasterClient. Python uses nip44_encrypt and
nip44_decrypt. Both services accept POST /api/v1/nostr/nip44/encrypt and
/decrypt with the four named JSON fields and return a result string.
Use X-Archon-Admin-Key on a private connection. An administrator controls
the whole wallet, including legacy export functions. DID and key matching
protect against selection errors. Never give that credential to an agent.

This profile supports NIP-44 v2 with 1–65535 UTF-8 bytes. Do not treat
decryption as sender authentication. Verify signed envelopes first.
Disable request/response tracing and keep plaintext out of logs, arguments
and shell history. For trusted local operators with ARCHON_ADMIN_API_KEY
injected and ARCHON_KEYMASTER_URL pointing to http://127.0.0.1:4226,
pipe input through this utility with a private output destination.

    umask 077
    node scripts/nip44.mjs encrypt "$DID" "$PUBKEY" "$PEER" < input > ciphertext
    node scripts/nip44.mjs decrypt "$DID" "$PUBKEY" "$PEER" < ciphertext > output

The standalone pipe avoids generic CLI and MCP result logging. No wallet
migration is needed. Stop callers before rolling back the service and clients.

The shared fixture is the v2.valid.encrypt_decrypt array from
https://github.com/paulmillr/nip44/blob/main/nip44.vectors.json
(SHA-256 269ed0f69e4c192512cc779e78c555090cebc7c785b609e338a62afc3ce25040
for the original file). Its keys are public test material only. Run
tests/keymaster/nostr.test.ts and python/keymaster/tests/test_nostr.py
against the same fixture to catch interop drift.
