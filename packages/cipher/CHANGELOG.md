# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# [0.9.0](https://github.com/archetech/archon/compare/@didcid/cipher@0.8.0...@didcid/cipher@0.9.0) (2027-01-01)


### Bug Fixes

* **keymaster:** encrypt wallets with at least 100,000 PBKDF2 iterations outside test mode ([#2269](https://github.com/archetech/archon/issues/2269)) ([eab2087](https://github.com/archetech/archon/commit/eab2087c2e598a27da5281dd9c73868a4838fe1f))


### Features

* **herald:** support Nostr zaps (NIP-57) to name@domain ([#2335](https://github.com/archetech/archon/issues/2335)) ([49aa0bc](https://github.com/archetech/archon/commit/49aa0bc54742a80a5a11cae18a01bc9db80860b3)), closes [#2332](https://github.com/archetech/archon/issues/2332)


### Performance Improvements

* **gatekeeper:** remember recent signature verification results ([#2285](https://github.com/archetech/archon/issues/2285)) ([5ab797f](https://github.com/archetech/archon/commit/5ab797fc3ed422e5e784d325c74b2e937614a4b5)), closes [#1651](https://github.com/archetech/archon/issues/1651)





# [0.8.0](https://github.com/archetech/archon/compare/@didcid/cipher@0.7.0...@didcid/cipher@0.8.0) (2026-12-18)

**Note:** Version bump only for package @didcid/cipher





# [0.7.0](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.7.0) (2026-11-27)



# 0.14.0 (2026-10-30)


### Bug Fixes

* **cipher:** Pin and document the Ed25519 verification rule (ports diverge on torsion keys) ([#1113](https://github.com/archetech/archon/issues/1113)) ([5aae3b3](https://github.com/archetech/archon/commit/5aae3b3d12e90338f30cdfa37d78bce6b7f7ed95)), closes [#1091](https://github.com/archetech/archon/issues/1091)
* **didcomm:** resolve did:peer:4 locally and route via a mediator DID uri ([#1470](https://github.com/archetech/archon/issues/1470)) ([a28ab3b](https://github.com/archetech/archon/commit/a28ab3bd63b7fa6a50da5e2ad6292af6d9327f59)), closes [#1469](https://github.com/archetech/archon/issues/1469)
* **gatekeeper:** accelerate startup history recovery ([#1173](https://github.com/archetech/archon/issues/1173)) ([0418f40](https://github.com/archetech/archon/commit/0418f40f2f311ca7276e21b1554e9f24a02f5f15))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* **services:** Make a failed startup fatal instead of a logged line ([#1057](https://github.com/archetech/archon/issues/1057)) ([59ce2bf](https://github.com/archetech/archon/commit/59ce2bf44da8ebdef629aebb0a1c97b458756f1a)), closes [#1048](https://github.com/archetech/archon/issues/1048) [#1050](https://github.com/archetech/archon/issues/1050) [#1053](https://github.com/archetech/archon/issues/1053)


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* **didcomm:** resolve did:peer:2 locally for DIDComm ([#1418](https://github.com/archetech/archon/issues/1418)) ([3433cc8](https://github.com/archetech/archon/commit/3433cc8889cc55ce6806b6c3894e12783053bc02)), closes [#1416](https://github.com/archetech/archon/issues/1416)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **keymaster:** Credentials other DID methods can verify ([#1085](https://github.com/archetech/archon/issues/1085)) ([d6eb9a0](https://github.com/archetech/archon/commit/d6eb9a05caf9c41733643f9a8fe73f86a495b4b2)), closes [#key-agreement-1](https://github.com/archetech/archon/issues/key-agreement-1) [#key-1](https://github.com/archetech/archon/issues/key-1) [#1052](https://github.com/archetech/archon/issues/1052) [123#key-1](https://github.com/123/issues/key-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1)
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))





# [0.6.0](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.6.0) (2026-10-30)


### Bug Fixes

* **cipher:** Pin and document the Ed25519 verification rule (ports diverge on torsion keys) ([#1113](https://github.com/archetech/archon/issues/1113)) ([5aae3b3](https://github.com/archetech/archon/commit/5aae3b3d12e90338f30cdfa37d78bce6b7f7ed95)), closes [#1091](https://github.com/archetech/archon/issues/1091)
* **didcomm:** resolve did:peer:4 locally and route via a mediator DID uri ([#1470](https://github.com/archetech/archon/issues/1470)) ([a28ab3b](https://github.com/archetech/archon/commit/a28ab3bd63b7fa6a50da5e2ad6292af6d9327f59)), closes [#1469](https://github.com/archetech/archon/issues/1469)
* **gatekeeper:** accelerate startup history recovery ([#1173](https://github.com/archetech/archon/issues/1173)) ([0418f40](https://github.com/archetech/archon/commit/0418f40f2f311ca7276e21b1554e9f24a02f5f15))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* **services:** Make a failed startup fatal instead of a logged line ([#1057](https://github.com/archetech/archon/issues/1057)) ([59ce2bf](https://github.com/archetech/archon/commit/59ce2bf44da8ebdef629aebb0a1c97b458756f1a)), closes [#1048](https://github.com/archetech/archon/issues/1048) [#1050](https://github.com/archetech/archon/issues/1050) [#1053](https://github.com/archetech/archon/issues/1053)


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* **didcomm:** resolve did:peer:2 locally for DIDComm ([#1418](https://github.com/archetech/archon/issues/1418)) ([3433cc8](https://github.com/archetech/archon/commit/3433cc8889cc55ce6806b6c3894e12783053bc02)), closes [#1416](https://github.com/archetech/archon/issues/1416)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **keymaster:** Credentials other DID methods can verify ([#1085](https://github.com/archetech/archon/issues/1085)) ([d6eb9a0](https://github.com/archetech/archon/commit/d6eb9a05caf9c41733643f9a8fe73f86a495b4b2)), closes [#key-agreement-1](https://github.com/archetech/archon/issues/key-agreement-1) [#key-1](https://github.com/archetech/archon/issues/key-1) [#1052](https://github.com/archetech/archon/issues/1052) [123#key-1](https://github.com/123/issues/key-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1)
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))





# [0.5.0](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.5.0) (2026-09-24)


### Bug Fixes

* **cipher:** Pin and document the Ed25519 verification rule (ports diverge on torsion keys) ([#1113](https://github.com/archetech/archon/issues/1113)) ([5aae3b3](https://github.com/archetech/archon/commit/5aae3b3d12e90338f30cdfa37d78bce6b7f7ed95)), closes [#1091](https://github.com/archetech/archon/issues/1091)
* **gatekeeper:** accelerate startup history recovery ([#1173](https://github.com/archetech/archon/issues/1173)) ([0418f40](https://github.com/archetech/archon/commit/0418f40f2f311ca7276e21b1554e9f24a02f5f15))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* **services:** Make a failed startup fatal instead of a logged line ([#1057](https://github.com/archetech/archon/issues/1057)) ([59ce2bf](https://github.com/archetech/archon/commit/59ce2bf44da8ebdef629aebb0a1c97b458756f1a)), closes [#1048](https://github.com/archetech/archon/issues/1048) [#1050](https://github.com/archetech/archon/issues/1050) [#1053](https://github.com/archetech/archon/issues/1053)


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **keymaster:** Credentials other DID methods can verify ([#1085](https://github.com/archetech/archon/issues/1085)) ([d6eb9a0](https://github.com/archetech/archon/commit/d6eb9a05caf9c41733643f9a8fe73f86a495b4b2)), closes [#key-agreement-1](https://github.com/archetech/archon/issues/key-agreement-1) [#key-1](https://github.com/archetech/archon/issues/key-1) [#1052](https://github.com/archetech/archon/issues/1052) [123#key-1](https://github.com/123/issues/key-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1)
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))





## [0.4.3](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.4.3) (2026-08-26)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))





## [0.4.2](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.4.2) (2026-07-31)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))





## [0.4.1](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.4.1) (2026-07-20)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))





# [0.4.0](https://github.com/archetech/archon/compare/@didcid/cipher@0.3.0...@didcid/cipher@0.4.0) (2026-06-26)

**Note:** Version bump only for package @didcid/cipher





# [0.3.0](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.3.0) (2026-06-26)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))





## [0.2.13](https://github.com/archetech/archon/compare/@didcid/cipher@0.2.12...@didcid/cipher@0.2.13) (2026-06-06)

**Note:** Version bump only for package @didcid/cipher





## [0.2.12](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.2.12) (2026-06-06)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))





## [0.2.11](https://github.com/archetech/archon/compare/@didcid/cipher@0.2.10...@didcid/cipher@0.2.11) (2026-05-29)

**Note:** Version bump only for package @didcid/cipher





## [0.2.10](https://github.com/archetech/archon/compare/@didcid/cipher@0.2.9...@didcid/cipher@0.2.10) (2026-05-29)

**Note:** Version bump only for package @didcid/cipher





## [0.2.9](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.2.9) (2026-05-29)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))





## [0.2.8](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.2.8) (2026-04-17)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))





## [0.2.7](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.2.7) (2026-04-06)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))





## [0.2.6](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.2.6) (2026-04-03)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))





## [0.2.5](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.2.5) (2026-03-23)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))





## [0.2.4](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.2.4) (2026-03-20)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))





## [0.2.3](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.2.3) (2026-03-05)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))





## [0.2.2](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.2.2) (2026-03-04)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))





## [0.2.1](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.2.1) (2026-02-21)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))





# [0.2.0](https://github.com/archetech/archon/compare/@didcid/cipher@0.1.3...@didcid/cipher@0.2.0) (2026-02-20)


### Bug Fixes

* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))





## 0.1.3 (2026-01-21)


### Bug Fixes

* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* remove non-types entries from types export ([#891](https://github.com/archetech/archon/issues/891)) ([0a42aad](https://github.com/archetech/archon/commit/0a42aad175aee3804857d08737f0bbb315353d05))


### Features

* Added canonicalizeJSON ([#873](https://github.com/archetech/archon/issues/873)) ([c584499](https://github.com/archetech/archon/commit/c584499fe529c37d523347b32ca536ff0083cdb0))
* Added CipherBase class ([#879](https://github.com/archetech/archon/issues/879)) ([b638c11](https://github.com/archetech/archon/commit/b638c115cb95b2d9b0e4110454041af070d3cc39))
* Added npm packages ([#323](https://github.com/archetech/archon/issues/323)) ([0c97b0e](https://github.com/archetech/archon/commit/0c97b0ece69000263aebfa73a1dca3b4403f18d0))
* Adds GroupVault DID type ([#827](https://github.com/archetech/archon/issues/827)) ([7ae9a7e](https://github.com/archetech/archon/commit/7ae9a7e3f0d642050b10cfeb5d139a223999fc4b)), closes [#823](https://github.com/archetech/archon/issues/823) [#825](https://github.com/archetech/archon/issues/825)
* Adds PoW primitives to Cipher classes ([#877](https://github.com/archetech/archon/issues/877)) ([4c1cf83](https://github.com/archetech/archon/commit/4c1cf8309009d55c314d71c914ab5a679affd639))
* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* convert GatekeeperClient to TypeScript ([#691](https://github.com/archetech/archon/issues/691)) ([5ceaf09](https://github.com/archetech/archon/commit/5ceaf0910e549f14bb931f72aa5e40658bdf9fa9))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
* publish [@mdip](https://github.com/mdip) packages ([#327](https://github.com/archetech/archon/issues/327)) ([493161c](https://github.com/archetech/archon/commit/493161c05f777defd92278d35443b402e46a571f))





## 0.1.2 (2026-01-21)


### Bug Fixes

* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* remove non-types entries from types export ([#891](https://github.com/archetech/archon/issues/891)) ([0a42aad](https://github.com/archetech/archon/commit/0a42aad175aee3804857d08737f0bbb315353d05))


### Features

* Added canonicalizeJSON ([#873](https://github.com/archetech/archon/issues/873)) ([c584499](https://github.com/archetech/archon/commit/c584499fe529c37d523347b32ca536ff0083cdb0))
* Added CipherBase class ([#879](https://github.com/archetech/archon/issues/879)) ([b638c11](https://github.com/archetech/archon/commit/b638c115cb95b2d9b0e4110454041af070d3cc39))
* Added npm packages ([#323](https://github.com/archetech/archon/issues/323)) ([0c97b0e](https://github.com/archetech/archon/commit/0c97b0ece69000263aebfa73a1dca3b4403f18d0))
* Adds GroupVault DID type ([#827](https://github.com/archetech/archon/issues/827)) ([7ae9a7e](https://github.com/archetech/archon/commit/7ae9a7e3f0d642050b10cfeb5d139a223999fc4b)), closes [#823](https://github.com/archetech/archon/issues/823) [#825](https://github.com/archetech/archon/issues/825)
* Adds PoW primitives to Cipher classes ([#877](https://github.com/archetech/archon/issues/877)) ([4c1cf83](https://github.com/archetech/archon/commit/4c1cf8309009d55c314d71c914ab5a679affd639))
* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* convert GatekeeperClient to TypeScript ([#691](https://github.com/archetech/archon/issues/691)) ([5ceaf09](https://github.com/archetech/archon/commit/5ceaf0910e549f14bb931f72aa5e40658bdf9fa9))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
* publish [@mdip](https://github.com/mdip) packages ([#327](https://github.com/archetech/archon/issues/327)) ([493161c](https://github.com/archetech/archon/commit/493161c05f777defd92278d35443b402e46a571f))





## 0.1.1 (2026-01-21)


### Bug Fixes

* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* remove non-types entries from types export ([#891](https://github.com/archetech/archon/issues/891)) ([0a42aad](https://github.com/archetech/archon/commit/0a42aad175aee3804857d08737f0bbb315353d05))


### Features

* Added canonicalizeJSON ([#873](https://github.com/archetech/archon/issues/873)) ([c584499](https://github.com/archetech/archon/commit/c584499fe529c37d523347b32ca536ff0083cdb0))
* Added CipherBase class ([#879](https://github.com/archetech/archon/issues/879)) ([b638c11](https://github.com/archetech/archon/commit/b638c115cb95b2d9b0e4110454041af070d3cc39))
* Added npm packages ([#323](https://github.com/archetech/archon/issues/323)) ([0c97b0e](https://github.com/archetech/archon/commit/0c97b0ece69000263aebfa73a1dca3b4403f18d0))
* Adds GroupVault DID type ([#827](https://github.com/archetech/archon/issues/827)) ([7ae9a7e](https://github.com/archetech/archon/commit/7ae9a7e3f0d642050b10cfeb5d139a223999fc4b)), closes [#823](https://github.com/archetech/archon/issues/823) [#825](https://github.com/archetech/archon/issues/825)
* Adds PoW primitives to Cipher classes ([#877](https://github.com/archetech/archon/issues/877)) ([4c1cf83](https://github.com/archetech/archon/commit/4c1cf8309009d55c314d71c914ab5a679affd639))
* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* convert GatekeeperClient to TypeScript ([#691](https://github.com/archetech/archon/issues/691)) ([5ceaf09](https://github.com/archetech/archon/commit/5ceaf0910e549f14bb931f72aa5e40658bdf9fa9))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
* publish [@mdip](https://github.com/mdip) packages ([#327](https://github.com/archetech/archon/issues/327)) ([493161c](https://github.com/archetech/archon/commit/493161c05f777defd92278d35443b402e46a571f))
