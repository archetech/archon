# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# [0.8.0](https://github.com/archetech/archon/compare/@didcid/ipfs@0.7.0...@didcid/ipfs@0.8.0) (2027-01-01)


### Bug Fixes

* **gatekeeper:** abort a stream of unknown size that sends nothing within 10 seconds ([#2254](https://github.com/archetech/archon/issues/2254)) ([a20f52d](https://github.com/archetech/archon/commit/a20f52d8f9ca6ea144636429d0f80ef56743ff13))
* **hyperswarm:** bound the import queue, seen batches, connections and announced peers ([#2248](https://github.com/archetech/archon/issues/2248)) ([f7fa4c6](https://github.com/archetech/archon/commit/f7fa4c6c6b8ff13aabe019bf79a981b1cb8c823d))





# [0.7.0](https://github.com/archetech/archon/compare/@didcid/ipfs@0.6.0...@didcid/ipfs@0.7.0) (2026-12-18)


### Features

* **gatekeeper:** serve part of a stored file ([#2043](https://github.com/archetech/archon/issues/2043)) ([233a479](https://github.com/archetech/archon/commit/233a4794b85f7960a0173cb3351bfb999d1fe76f))





# [0.6.0](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.6.0) (2026-11-27)


### Bug Fixes

* **ipfs:** dial only public IP addresses a peer offers, and tighten the address guard ([#1674](https://github.com/archetech/archon/issues/1674)) ([56ee826](https://github.com/archetech/archon/commit/56ee826fcbe817ab112e7f21c8e0ad0ae236d559))


### Features

* **gatekeeper:** bound a read of a CID's content, by the node's limit or a lower one the caller asks for ([#1751](https://github.com/archetech/archon/issues/1751)) ([f41607d](https://github.com/archetech/archon/commit/f41607d885afc3242a4d365ef578a8b1b32ba067))



# 0.14.0 (2026-10-30)


### Bug Fixes

* **gatekeeper:** align operation CIDs with RFC 8785 ([84c65e9](https://github.com/archetech/archon/commit/84c65e9c80ff76bff06b5d5981a40358c9fb3713))
* **hyperswarm:** retry IPFS peers after transient failures ([#1388](https://github.com/archetech/archon/issues/1388)) ([6911612](https://github.com/archetech/archon/commit/6911612371b47426760cf9e76b94982dde5de415)), closes [#994](https://github.com/archetech/archon/issues/994) [#1378](https://github.com/archetech/archon/issues/1378)
* **ipfs:** Replace the Helia backend with an in-memory store ([#1079](https://github.com/archetech/archon/issues/1079)) ([7239257](https://github.com/archetech/archon/commit/72392571e6bf3644595b989963705a880f1a766d)), closes [#1078](https://github.com/archetech/archon/issues/1078)


### Features

* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





# [0.5.0](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.5.0) (2026-10-30)


### Bug Fixes

* **gatekeeper:** align operation CIDs with RFC 8785 ([84c65e9](https://github.com/archetech/archon/commit/84c65e9c80ff76bff06b5d5981a40358c9fb3713))
* **hyperswarm:** retry IPFS peers after transient failures ([#1388](https://github.com/archetech/archon/issues/1388)) ([6911612](https://github.com/archetech/archon/commit/6911612371b47426760cf9e76b94982dde5de415)), closes [#994](https://github.com/archetech/archon/issues/994) [#1378](https://github.com/archetech/archon/issues/1378)
* **ipfs:** Replace the Helia backend with an in-memory store ([#1079](https://github.com/archetech/archon/issues/1079)) ([7239257](https://github.com/archetech/archon/commit/72392571e6bf3644595b989963705a880f1a766d)), closes [#1078](https://github.com/archetech/archon/issues/1078)


### Features

* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





# [0.4.0](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.4.0) (2026-09-24)


### Bug Fixes

* **gatekeeper:** align operation CIDs with RFC 8785 ([84c65e9](https://github.com/archetech/archon/commit/84c65e9c80ff76bff06b5d5981a40358c9fb3713))
* **ipfs:** Replace the Helia backend with an in-memory store ([#1079](https://github.com/archetech/archon/issues/1079)) ([7239257](https://github.com/archetech/archon/commit/72392571e6bf3644595b989963705a880f1a766d)), closes [#1078](https://github.com/archetech/archon/issues/1078)


### Features

* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





## [0.3.3](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.3.3) (2026-08-26)


### Features

* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





## [0.3.2](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.3.2) (2026-07-31)


### Features

* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





## [0.3.1](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.3.1) (2026-07-20)


### Features

* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





# [0.3.0](https://github.com/archetech/archon/compare/@didcid/ipfs@0.2.0...@didcid/ipfs@0.3.0) (2026-06-26)

**Note:** Version bump only for package @didcid/ipfs





# [0.2.0](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.2.0) (2026-06-26)


### Features

* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





## [0.1.15](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.14...@didcid/ipfs@0.1.15) (2026-06-06)

**Note:** Version bump only for package @didcid/ipfs





## [0.1.14](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.1.14) (2026-06-06)


### Features

* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





## [0.1.13](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.12...@didcid/ipfs@0.1.13) (2026-05-29)

**Note:** Version bump only for package @didcid/ipfs





## [0.1.12](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.11...@didcid/ipfs@0.1.12) (2026-05-29)

**Note:** Version bump only for package @didcid/ipfs





## [0.1.11](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.1.11) (2026-05-29)


### Features

* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





## [0.1.10](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.1.10) (2026-04-17)


### Features

* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





## [0.1.9](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.1.9) (2026-04-06)


### Features

* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





## [0.1.8](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.1.8) (2026-04-03)


### Features

* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





## [0.1.7](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.1.7) (2026-03-23)


### Features

* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





## [0.1.6](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.1.6) (2026-03-20)


### Features

* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)





## [0.1.5](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.1.5) (2026-03-05)

**Note:** Version bump only for package @didcid/ipfs





## [0.1.4](https://github.com/archetech/archon/compare/@didcid/ipfs@0.1.3...@didcid/ipfs@0.1.4) (2026-03-04)

**Note:** Version bump only for package @didcid/ipfs





## 0.1.3 (2026-01-21)


### Bug Fixes

* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* remove non-types entries from types export ([#891](https://github.com/archetech/archon/issues/891)) ([0a42aad](https://github.com/archetech/archon/commit/0a42aad175aee3804857d08737f0bbb315353d05))
* satoshi-mediator scans for all valid MDIP DIDs ([#603](https://github.com/archetech/archon/issues/603)) ([a3454ed](https://github.com/archetech/archon/commit/a3454edb333f6d11be5834bd6cda62cb71691703))


### Features

* Add image assets to keymaster ([#699](https://github.com/archetech/archon/issues/699)) ([304b159](https://github.com/archetech/archon/commit/304b1598b9c243a3503bb5389db9947bfb2fb0c3))
* Adds CAS (IPFS) support to Gatekeeper service ([#696](https://github.com/archetech/archon/issues/696)) ([e3408bd](https://github.com/archetech/archon/commit/e3408bd62834948a79aa6788211718fe1c1bd1b5))
* Adds dmail to the web wallet ([#886](https://github.com/archetech/archon/issues/886)) ([2255631](https://github.com/archetech/archon/commit/2255631dbe7e8722725e9bb6a8c0eaee0416c080))
* Adds IPFS package and service ([#398](https://github.com/archetech/archon/issues/398)) ([e12f4d5](https://github.com/archetech/archon/commit/e12f4d56610926261df6e91fd63a1443a88a7219))
* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* convert IPFS package to TypeScript ([#661](https://github.com/archetech/archon/issues/661)) ([1a4f6c4](https://github.com/archetech/archon/commit/1a4f6c4129114faf0dd6ce429b80b929a0861cf9))
* convert Keymaster to TypeScript ([#709](https://github.com/archetech/archon/issues/709)) ([8381e89](https://github.com/archetech/archon/commit/8381e89f7ca7275df89da04a4962d80acf5e642d))
* convert keymaster-api and getkeeper-api to TypeScript ([#720](https://github.com/archetech/archon/issues/720)) ([ceee7fe](https://github.com/archetech/archon/commit/ceee7fe735a6d5d160dedf881cac0b696d15eb63))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
* IPFS peer network ([#753](https://github.com/archetech/archon/issues/753)) ([c3bc54b](https://github.com/archetech/archon/commit/c3bc54b35a57569fc29ed38d6eeda42754fa1553))
* Limits growth of IPFS peering peers ([#871](https://github.com/archetech/archon/issues/871)) ([d5f5434](https://github.com/archetech/archon/commit/d5f543482601a14d7204bd6e3d0aa3c06dbf0dd2))





## 0.1.2 (2026-01-21)


### Bug Fixes

* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* remove non-types entries from types export ([#891](https://github.com/archetech/archon/issues/891)) ([0a42aad](https://github.com/archetech/archon/commit/0a42aad175aee3804857d08737f0bbb315353d05))
* satoshi-mediator scans for all valid MDIP DIDs ([#603](https://github.com/archetech/archon/issues/603)) ([a3454ed](https://github.com/archetech/archon/commit/a3454edb333f6d11be5834bd6cda62cb71691703))


### Features

* Add image assets to keymaster ([#699](https://github.com/archetech/archon/issues/699)) ([304b159](https://github.com/archetech/archon/commit/304b1598b9c243a3503bb5389db9947bfb2fb0c3))
* Adds CAS (IPFS) support to Gatekeeper service ([#696](https://github.com/archetech/archon/issues/696)) ([e3408bd](https://github.com/archetech/archon/commit/e3408bd62834948a79aa6788211718fe1c1bd1b5))
* Adds dmail to the web wallet ([#886](https://github.com/archetech/archon/issues/886)) ([2255631](https://github.com/archetech/archon/commit/2255631dbe7e8722725e9bb6a8c0eaee0416c080))
* Adds IPFS package and service ([#398](https://github.com/archetech/archon/issues/398)) ([e12f4d5](https://github.com/archetech/archon/commit/e12f4d56610926261df6e91fd63a1443a88a7219))
* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* convert IPFS package to TypeScript ([#661](https://github.com/archetech/archon/issues/661)) ([1a4f6c4](https://github.com/archetech/archon/commit/1a4f6c4129114faf0dd6ce429b80b929a0861cf9))
* convert Keymaster to TypeScript ([#709](https://github.com/archetech/archon/issues/709)) ([8381e89](https://github.com/archetech/archon/commit/8381e89f7ca7275df89da04a4962d80acf5e642d))
* convert keymaster-api and getkeeper-api to TypeScript ([#720](https://github.com/archetech/archon/issues/720)) ([ceee7fe](https://github.com/archetech/archon/commit/ceee7fe735a6d5d160dedf881cac0b696d15eb63))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
* IPFS peer network ([#753](https://github.com/archetech/archon/issues/753)) ([c3bc54b](https://github.com/archetech/archon/commit/c3bc54b35a57569fc29ed38d6eeda42754fa1553))
* Limits growth of IPFS peering peers ([#871](https://github.com/archetech/archon/issues/871)) ([d5f5434](https://github.com/archetech/archon/commit/d5f543482601a14d7204bd6e3d0aa3c06dbf0dd2))





## 0.1.1 (2026-01-21)


### Bug Fixes

* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* remove non-types entries from types export ([#891](https://github.com/archetech/archon/issues/891)) ([0a42aad](https://github.com/archetech/archon/commit/0a42aad175aee3804857d08737f0bbb315353d05))
* satoshi-mediator scans for all valid MDIP DIDs ([#603](https://github.com/archetech/archon/issues/603)) ([a3454ed](https://github.com/archetech/archon/commit/a3454edb333f6d11be5834bd6cda62cb71691703))


### Features

* Add image assets to keymaster ([#699](https://github.com/archetech/archon/issues/699)) ([304b159](https://github.com/archetech/archon/commit/304b1598b9c243a3503bb5389db9947bfb2fb0c3))
* Adds CAS (IPFS) support to Gatekeeper service ([#696](https://github.com/archetech/archon/issues/696)) ([e3408bd](https://github.com/archetech/archon/commit/e3408bd62834948a79aa6788211718fe1c1bd1b5))
* Adds dmail to the web wallet ([#886](https://github.com/archetech/archon/issues/886)) ([2255631](https://github.com/archetech/archon/commit/2255631dbe7e8722725e9bb6a8c0eaee0416c080))
* Adds IPFS package and service ([#398](https://github.com/archetech/archon/issues/398)) ([e12f4d5](https://github.com/archetech/archon/commit/e12f4d56610926261df6e91fd63a1443a88a7219))
* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* convert IPFS package to TypeScript ([#661](https://github.com/archetech/archon/issues/661)) ([1a4f6c4](https://github.com/archetech/archon/commit/1a4f6c4129114faf0dd6ce429b80b929a0861cf9))
* convert Keymaster to TypeScript ([#709](https://github.com/archetech/archon/issues/709)) ([8381e89](https://github.com/archetech/archon/commit/8381e89f7ca7275df89da04a4962d80acf5e642d))
* convert keymaster-api and getkeeper-api to TypeScript ([#720](https://github.com/archetech/archon/issues/720)) ([ceee7fe](https://github.com/archetech/archon/commit/ceee7fe735a6d5d160dedf881cac0b696d15eb63))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
* IPFS peer network ([#753](https://github.com/archetech/archon/issues/753)) ([c3bc54b](https://github.com/archetech/archon/commit/c3bc54b35a57569fc29ed38d6eeda42754fa1553))
* Limits growth of IPFS peering peers ([#871](https://github.com/archetech/archon/issues/871)) ([d5f5434](https://github.com/archetech/archon/commit/d5f543482601a14d7204bd6e3d0aa3c06dbf0dd2))
