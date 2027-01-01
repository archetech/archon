# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# [0.8.0](https://github.com/archetech/archon/compare/@didcid/common@0.7.0...@didcid/common@0.8.0) (2027-01-01)


### Bug Fixes

* **tor:** retry a failed onion probe on a new circuit ([#2294](https://github.com/archetech/archon/issues/2294)) ([e723d19](https://github.com/archetech/archon/commit/e723d19b1ac8f48019ddd50950e73e294fee8a15))





# [0.7.0](https://github.com/archetech/archon/compare/@didcid/common@0.6.0...@didcid/common@0.7.0) (2026-12-18)


### Bug Fixes

* **gatekeeper:** never serve stored bytes as a web page ([#2046](https://github.com/archetech/archon/issues/2046)) ([4ea2bba](https://github.com/archetech/archon/commit/4ea2bba35a45a24cfee5a0b385f6506c1405d1f4))
* **gatekeeper:** refuse a full registry queue with 503 and keep the registry listed ([#2116](https://github.com/archetech/archon/issues/2116)) ([b9b791c](https://github.com/archetech/archon/commit/b9b791ca719659b77f8f1cf70643f2790e72536a)), closes [#2113](https://github.com/archetech/archon/issues/2113)


### Features

* **keymaster:** add Memeplex commands to the Keymaster, its CLI and the MCP server ([#1999](https://github.com/archetech/archon/issues/1999)) ([4e17ed7](https://github.com/archetech/archon/commit/4e17ed7d423bd6b5de33991435ff41beff349aa7))





# [0.6.0](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.6.0) (2026-11-27)


### Bug Fixes

* **ipfs:** dial only public IP addresses a peer offers, and tighten the address guard ([#1674](https://github.com/archetech/archon/issues/1674)) ([56ee826](https://github.com/archetech/archon/commit/56ee826fcbe817ab112e7f21c8e0ad0ae236d559))
* **keymaster:** protect Lightning funds when removing a wallet or identity ([#1548](https://github.com/archetech/archon/issues/1548)) ([e1f68b5](https://github.com/archetech/archon/commit/e1f68b58575ab6bf816f2510ab7d772f3cdea55a))
* **keymaster:** write the Python address guard's ranges out, as the TypeScript one does ([#1675](https://github.com/archetech/archon/issues/1675)) ([0189280](https://github.com/archetech/archon/commit/0189280aafc36659c2d6ccf0379b166c5a0ff88f))


### Features

* **cashu:** add the Keymaster wallet and REST API in both ports ([#1520](https://github.com/archetech/archon/issues/1520)) ([e41272c](https://github.com/archetech/archon/commit/e41272ced5a6b1eaa850af4eaf9a44cf9e4ffafe))
* **cashu:** send ecash locked to a DID over DIDComm ([#1526](https://github.com/archetech/archon/issues/1526)) ([0c46631](https://github.com/archetech/archon/commit/0c46631a64703d0c9987bbce458cac6a71d47558))
* **gatekeeper:** bound a read of a CID's content, by the node's limit or a lower one the caller asks for ([#1751](https://github.com/archetech/archon/issues/1751)) ([f41607d](https://github.com/archetech/archon/commit/f41607d885afc3242a4d365ef578a8b1b32ba067))



# 0.14.0 (2026-10-30)


### Bug Fixes

* **keymaster:** Check the target of remote name lookups, on every path ([#943](https://github.com/archetech/archon/issues/943)) ([fba693b](https://github.com/archetech/archon/commit/fba693bb63d1ed856ce1d2ef5ca3509c7699ed4c)), closes [#252](https://github.com/archetech/archon/issues/252)
* **keymaster:** Make wallet creation a decision, not a side effect of reading ([#1050](https://github.com/archetech/archon/issues/1050)) ([2890125](https://github.com/archetech/archon/commit/2890125ed2fac4c908c30d1a897caccfc78c5807)), closes [#1037](https://github.com/archetech/archon/issues/1037) [#1037](https://github.com/archetech/archon/issues/1037) [#1051](https://github.com/archetech/archon/issues/1051)
* **network:** pin public HTTPS lookups to validated DNS destinations ([7a28c37](https://github.com/archetech/archon/commit/7a28c371af95f2db58c998657498d2d3393378a2))
* **services:** Make a failed startup fatal instead of a logged line ([#1057](https://github.com/archetech/archon/issues/1057)) ([59ce2bf](https://github.com/archetech/archon/commit/59ce2bf44da8ebdef629aebb0a1c97b458756f1a)), closes [#1048](https://github.com/archetech/archon/issues/1048) [#1050](https://github.com/archetech/archon/issues/1050) [#1053](https://github.com/archetech/archon/issues/1053)
* **tor:** detect unreachable published onion endpoints ([be76c6c](https://github.com/archetech/archon/commit/be76c6c297cf29decc729a7f3834ca72a5d466f4))


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **keymaster:** Credentials other DID methods can verify ([#1085](https://github.com/archetech/archon/issues/1085)) ([d6eb9a0](https://github.com/archetech/archon/commit/d6eb9a05caf9c41733643f9a8fe73f86a495b4b2)), closes [#key-agreement-1](https://github.com/archetech/archon/issues/key-agreement-1) [#key-1](https://github.com/archetech/archon/issues/key-1) [#1052](https://github.com/archetech/archon/issues/1052) [123#key-1](https://github.com/123/issues/key-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1)





# [0.5.0](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.5.0) (2026-10-30)


### Bug Fixes

* **keymaster:** Check the target of remote name lookups, on every path ([#943](https://github.com/archetech/archon/issues/943)) ([fba693b](https://github.com/archetech/archon/commit/fba693bb63d1ed856ce1d2ef5ca3509c7699ed4c)), closes [#252](https://github.com/archetech/archon/issues/252)
* **keymaster:** Make wallet creation a decision, not a side effect of reading ([#1050](https://github.com/archetech/archon/issues/1050)) ([2890125](https://github.com/archetech/archon/commit/2890125ed2fac4c908c30d1a897caccfc78c5807)), closes [#1037](https://github.com/archetech/archon/issues/1037) [#1037](https://github.com/archetech/archon/issues/1037) [#1051](https://github.com/archetech/archon/issues/1051)
* **network:** pin public HTTPS lookups to validated DNS destinations ([7a28c37](https://github.com/archetech/archon/commit/7a28c371af95f2db58c998657498d2d3393378a2))
* **services:** Make a failed startup fatal instead of a logged line ([#1057](https://github.com/archetech/archon/issues/1057)) ([59ce2bf](https://github.com/archetech/archon/commit/59ce2bf44da8ebdef629aebb0a1c97b458756f1a)), closes [#1048](https://github.com/archetech/archon/issues/1048) [#1050](https://github.com/archetech/archon/issues/1050) [#1053](https://github.com/archetech/archon/issues/1053)
* **tor:** detect unreachable published onion endpoints ([be76c6c](https://github.com/archetech/archon/commit/be76c6c297cf29decc729a7f3834ca72a5d466f4))


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **keymaster:** Credentials other DID methods can verify ([#1085](https://github.com/archetech/archon/issues/1085)) ([d6eb9a0](https://github.com/archetech/archon/commit/d6eb9a05caf9c41733643f9a8fe73f86a495b4b2)), closes [#key-agreement-1](https://github.com/archetech/archon/issues/key-agreement-1) [#key-1](https://github.com/archetech/archon/issues/key-1) [#1052](https://github.com/archetech/archon/issues/1052) [123#key-1](https://github.com/123/issues/key-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1)





# [0.4.0](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.4.0) (2026-09-24)


### Bug Fixes

* **keymaster:** Check the target of remote name lookups, on every path ([#943](https://github.com/archetech/archon/issues/943)) ([fba693b](https://github.com/archetech/archon/commit/fba693bb63d1ed856ce1d2ef5ca3509c7699ed4c)), closes [#252](https://github.com/archetech/archon/issues/252)
* **keymaster:** Make wallet creation a decision, not a side effect of reading ([#1050](https://github.com/archetech/archon/issues/1050)) ([2890125](https://github.com/archetech/archon/commit/2890125ed2fac4c908c30d1a897caccfc78c5807)), closes [#1037](https://github.com/archetech/archon/issues/1037) [#1037](https://github.com/archetech/archon/issues/1037) [#1051](https://github.com/archetech/archon/issues/1051)
* **network:** pin public HTTPS lookups to validated DNS destinations ([7a28c37](https://github.com/archetech/archon/commit/7a28c371af95f2db58c998657498d2d3393378a2))
* **services:** Make a failed startup fatal instead of a logged line ([#1057](https://github.com/archetech/archon/issues/1057)) ([59ce2bf](https://github.com/archetech/archon/commit/59ce2bf44da8ebdef629aebb0a1c97b458756f1a)), closes [#1048](https://github.com/archetech/archon/issues/1048) [#1050](https://github.com/archetech/archon/issues/1050) [#1053](https://github.com/archetech/archon/issues/1053)
* **tor:** detect unreachable published onion endpoints ([be76c6c](https://github.com/archetech/archon/commit/be76c6c297cf29decc729a7f3834ca72a5d466f4))


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **keymaster:** Credentials other DID methods can verify ([#1085](https://github.com/archetech/archon/issues/1085)) ([d6eb9a0](https://github.com/archetech/archon/commit/d6eb9a05caf9c41733643f9a8fe73f86a495b4b2)), closes [#key-agreement-1](https://github.com/archetech/archon/issues/key-agreement-1) [#key-1](https://github.com/archetech/archon/issues/key-1) [#1052](https://github.com/archetech/archon/issues/1052) [123#key-1](https://github.com/123/issues/key-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1)





## [0.3.3](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.3.3) (2026-08-26)


### Bug Fixes

* **keymaster:** Check the target of remote name lookups, on every path ([#943](https://github.com/archetech/archon/issues/943)) ([fba693b](https://github.com/archetech/archon/commit/fba693bb63d1ed856ce1d2ef5ca3509c7699ed4c)), closes [#252](https://github.com/archetech/archon/issues/252)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))





## [0.3.2](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.3.2) (2026-07-31)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))





## [0.3.1](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.3.1) (2026-07-20)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))





# [0.3.0](https://github.com/archetech/archon/compare/@didcid/common@0.2.0...@didcid/common@0.3.0) (2026-06-26)

**Note:** Version bump only for package @didcid/common





# [0.2.0](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.2.0) (2026-06-26)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))





## [0.1.15](https://github.com/archetech/archon/compare/@didcid/common@0.1.14...@didcid/common@0.1.15) (2026-06-06)

**Note:** Version bump only for package @didcid/common





## [0.1.14](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.1.14) (2026-06-06)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))





## [0.1.13](https://github.com/archetech/archon/compare/@didcid/common@0.1.12...@didcid/common@0.1.13) (2026-05-29)

**Note:** Version bump only for package @didcid/common





## [0.1.12](https://github.com/archetech/archon/compare/@didcid/common@0.1.11...@didcid/common@0.1.12) (2026-05-29)

**Note:** Version bump only for package @didcid/common





## [0.1.11](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.1.11) (2026-05-29)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))





## [0.1.10](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.1.10) (2026-04-17)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))





## [0.1.9](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.1.9) (2026-04-06)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))





## [0.1.8](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.1.8) (2026-04-03)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))





## [0.1.7](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.1.7) (2026-03-23)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))





## [0.1.6](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.1.6) (2026-03-20)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))





## [0.1.5](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.1.5) (2026-03-05)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))





## [0.1.4](https://github.com/archetech/archon/compare/@didcid/common@0.1.3...@didcid/common@0.1.4) (2026-03-04)


### Features

* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))





## 0.1.3 (2026-01-21)


### Bug Fixes

* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* Reject bad DIDs in importEvent ([#616](https://github.com/archetech/archon/issues/616)) ([d0ca77b](https://github.com/archetech/archon/commit/d0ca77b92b8320c7018cb7abb03977e1cb74c263))
* satoshi-mediator scans for all valid MDIP DIDs ([#603](https://github.com/archetech/archon/issues/603)) ([a3454ed](https://github.com/archetech/archon/commit/a3454edb333f6d11be5834bd6cda62cb71691703))


### Features

* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))





## 0.1.2 (2026-01-21)


### Bug Fixes

* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* Reject bad DIDs in importEvent ([#616](https://github.com/archetech/archon/issues/616)) ([d0ca77b](https://github.com/archetech/archon/commit/d0ca77b92b8320c7018cb7abb03977e1cb74c263))
* satoshi-mediator scans for all valid MDIP DIDs ([#603](https://github.com/archetech/archon/issues/603)) ([a3454ed](https://github.com/archetech/archon/commit/a3454edb333f6d11be5834bd6cda62cb71691703))


### Features

* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))





## 0.1.1 (2026-01-21)


### Bug Fixes

* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* Reject bad DIDs in importEvent ([#616](https://github.com/archetech/archon/issues/616)) ([d0ca77b](https://github.com/archetech/archon/commit/d0ca77b92b8320c7018cb7abb03977e1cb74c263))
* satoshi-mediator scans for all valid MDIP DIDs ([#603](https://github.com/archetech/archon/issues/603)) ([a3454ed](https://github.com/archetech/archon/commit/a3454edb333f6d11be5834bd6cda62cb71691703))


### Features

* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
