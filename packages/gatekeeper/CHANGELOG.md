# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# [0.11.0](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.10.0...@didcid/gatekeeper@0.11.0) (2027-01-01)


### Bug Fixes

* **gatekeeper:** abort a stream of unknown size that sends nothing within 10 seconds ([#2254](https://github.com/archetech/archon/issues/2254)) ([a20f52d](https://github.com/archetech/archon/commit/a20f52d8f9ca6ea144636429d0f80ef56743ff13))


### Features

* **gatekeeper:** index assets by controller ([#2323](https://github.com/archetech/archon/issues/2323)) ([a3d8e1b](https://github.com/archetech/archon/commit/a3d8e1b868d8de749024f37be0f727d443c6977f))


### Performance Improvements

* **gatekeeper:** remember recent signature verification results ([#2285](https://github.com/archetech/archon/issues/2285)) ([5ab797f](https://github.com/archetech/archon/commit/5ab797fc3ed422e5e784d325c74b2e937614a4b5)), closes [#1651](https://github.com/archetech/archon/issues/1651)
* **gatekeeper:** skip dependent replay for an unanchored creation receipt ([#2246](https://github.com/archetech/archon/issues/2246)) ([4bc48d3](https://github.com/archetech/archon/commit/4bc48d36317ca98eda7d8150a05ea930b60addbf)), closes [#1652](https://github.com/archetech/archon/issues/1652)





# [0.10.0](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.9.0...@didcid/gatekeeper@0.10.0) (2026-12-18)


### Bug Fixes

* **gatekeeper:** bound the DIDs one versions request may name ([#2211](https://github.com/archetech/archon/issues/2211)) ([f7bb557](https://github.com/archetech/archon/commit/f7bb557ab487a3157064a6063388d20ce908030b))
* **gatekeeper:** defer an event with an unusable signature or key, as the Rust port does ([#1829](https://github.com/archetech/archon/issues/1829)) ([dfd7d70](https://github.com/archetech/archon/commit/dfd7d705a74b2c343996c54979957b4c74bf5f61)), closes [#1825](https://github.com/archetech/archon/issues/1825)
* **gatekeeper:** read a DID's events once when verifying its history ([#1925](https://github.com/archetech/archon/issues/1925)) ([73ab51a](https://github.com/archetech/archon/commit/73ab51a79984f4fc794dfafb7fc3f4c1571cdce6)), closes [#1924](https://github.com/archetech/archon/issues/1924)
* **gatekeeper:** refuse a full registry queue with 503 and keep the registry listed ([#2116](https://github.com/archetech/archon/issues/2116)) ([b9b791c](https://github.com/archetech/archon/commit/b9b791ca719659b77f8f1cf70643f2790e72536a)), closes [#2113](https://github.com/archetech/archon/issues/2113)
* **gatekeeper:** release the history lock between DIDs during garbage collection ([#1916](https://github.com/archetech/archon/issues/1916)) ([3733a2a](https://github.com/archetech/archon/commit/3733a2a555e82f1e88f93828da8c41295932949f)), closes [#1914](https://github.com/archetech/archon/issues/1914)
* **gatekeeper:** store each queued operation as its own MongoDB document ([#2117](https://github.com/archetech/archon/issues/2117)) ([599caaa](https://github.com/archetech/archon/commit/599caaa0fa905c1060f031c69f74e79973624aff))


### Features

* **gatekeeper:** index each DID's head and serve it at /sync/heads ([#2151](https://github.com/archetech/archon/issues/2151)) ([63ca46f](https://github.com/archetech/archon/commit/63ca46f4562ed7cd47dc7bdac127cbb035f422ae)), closes [#1991](https://github.com/archetech/archon/issues/1991)
* **gatekeeper:** read a version by its version ID alone ([#1965](https://github.com/archetech/archon/issues/1965)) ([14837f1](https://github.com/archetech/archon/commit/14837f17dd67140cd1ba4357dec53a971ff7f109)), closes [#1962](https://github.com/archetech/archon/issues/1962)
* **gatekeeper:** serve part of a stored file ([#2043](https://github.com/archetech/archon/issues/2043)) ([233a479](https://github.com/archetech/archon/commit/233a4794b85f7960a0173cb3351bfb999d1fe76f))


### Performance Improvements

* **gatekeeper:** halve startup replay time in both ports ([#2055](https://github.com/archetech/archon/issues/2055)) ([b960b3c](https://github.com/archetech/archon/commit/b960b3c844fd97c8fced61cd7419a885aa105602)), closes [#2050](https://github.com/archetech/archon/issues/2050)





# [0.9.0](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.9.0) (2026-11-27)


### Bug Fixes

* **gatekeeper:** answer a versionSequence the history does not reach with notFound ([#1672](https://github.com/archetech/archon/issues/1672)) ([25aa693](https://github.com/archetech/archon/commit/25aa693cba800fcfc97739f248803e08044dcbb6))
* **gatekeeper:** apply one rule to an update's components on every path ([#1666](https://github.com/archetech/archon/issues/1666)) ([018a536](https://github.com/archetech/archon/commit/018a53603e538ee27687cd783afaefc28283e93e))
* **gatekeeper:** give a version an upper bound only from a receipt on its own registry ([#1695](https://github.com/archetech/archon/issues/1695)) ([9994af2](https://github.com/archetech/archon/commit/9994af204671367c22777ff12dc2b62732f55151))
* **gatekeeper:** refuse a resolution option that cannot be used ([#1670](https://github.com/archetech/archon/issues/1670)) ([0bc5651](https://github.com/archetech/archon/commit/0bc5651ff48ab30062abe54c5d42a95f676389ea))
* **gatekeeper:** refuse padded base64url in proofs and keys ([#1667](https://github.com/archetech/archon/issues/1667)) ([9a5b44f](https://github.com/archetech/archon/commit/9a5b44f179c8365eddfa72316002883eb7ec4057))
* **gatekeeper:** report an unreadable proofValue as an invalid operation ([#1673](https://github.com/archetech/archon/issues/1673)) ([a9cf7e3](https://github.com/archetech/archon/commit/a9cf7e376d1b9287351cd90010d095bcc69ab9c6))
* **hyperswarm:** clear and send the outbound queue in bounded parts ([#1650](https://github.com/archetech/archon/issues/1650)) ([f6fec7a](https://github.com/archetech/archon/commit/f6fec7a6c7de5fa23bb4eebada91d8ed313678ff))


### Features

* **gatekeeper:** a change feed listing the DIDs whose histories changed since a sequence ([#1690](https://github.com/archetech/archon/issues/1690)) ([8b0ed8d](https://github.com/archetech/archon/commit/8b0ed8da23cd87493d9d84ef71902fe133ae0e89))
* **gatekeeper:** bound a read of a CID's content, by the node's limit or a lower one the caller asks for ([#1751](https://github.com/archetech/archon/issues/1751)) ([f41607d](https://github.com/archetech/archon/commit/f41607d885afc3242a4d365ef578a8b1b32ba067))
* **gatekeeper:** resolve every version of one or more DIDs in one request ([#1692](https://github.com/archetech/archon/issues/1692)) ([86b74d5](https://github.com/archetech/archon/commit/86b74d57e091ab843370d715001016ce05980a7d))


### Performance Improvements

* **gatekeeper:** answer queries from a lookup table for each queried path ([#1649](https://github.com/archetech/archon/issues/1649)) ([8f051cf](https://github.com/archetech/archon/commit/8f051cf5e5060ca1598f8f3c119af32dbf6186c4))
* **gatekeeper:** hold fewer copies of the database during startup replay ([#1647](https://github.com/archetech/archon/issues/1647)) ([d9a9d9c](https://github.com/archetech/archon/commit/d9a9d9c615513e9739457c23b73b1ad5158d3cfe))
* **gatekeeper:** read candidate journals from the store instead of holding them ([#1648](https://github.com/archetech/archon/issues/1648)) ([5e7acfd](https://github.com/archetech/archon/commit/5e7acfd036b805fe7d9bcdd77e4858d47d80d83b))



# 0.14.0 (2026-10-30)


### Bug Fixes

* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* **gatekeeper:** accelerate startup history recovery ([#1173](https://github.com/archetech/archon/issues/1173)) ([0418f40](https://github.com/archetech/archon/commit/0418f40f2f311ca7276e21b1554e9f24a02f5f15))
* **gatekeeper:** Agree on field presence across both ports ([#1120](https://github.com/archetech/archon/issues/1120)) ([6e57ce7](https://github.com/archetech/archon/commit/6e57ce7f32234f028d643b953ef8e7c6fcdeb717))
* **gatekeeper:** align operation CIDs with RFC 8785 ([84c65e9](https://github.com/archetech/archon/commit/84c65e9c80ff76bff06b5d5981a40358c9fb3713))
* **gatekeeper:** Apply one timestamp grammar in both ports ([#1117](https://github.com/archetech/archon/issues/1117)) ([0aba9b8](https://github.com/archetech/archon/commit/0aba9b8b427d956615b4c7e2e9b3f14630033f6f))
* **gatekeeper:** Authorize against the key the proof names ([#1132](https://github.com/archetech/archon/issues/1132)) ([319d0e5](https://github.com/archetech/archon/commit/319d0e5070d9f52e2bb506ac71944f689a2e18a1)), closes [#1130](https://github.com/archetech/archon/issues/1130)
* **gatekeeper:** avoid repeated startup history reconstruction ([#1165](https://github.com/archetech/archon/issues/1165)) ([264e832](https://github.com/archetech/archon/commit/264e8320bfa8713356486ba7c396a63eb8febe9c))
* **gatekeeper:** bind event targets to signed operations ([#1251](https://github.com/archetech/archon/issues/1251)) ([a3189da](https://github.com/archetech/archon/commit/a3189daf709b3a44720ef43f92f0a74933663b56))
* **gatekeeper:** break equal anchored ordinal ties by operation CID ([1b71932](https://github.com/archetech/archon/commit/1b71932d238bec52f485e5f490fe0f2656a91ef7))
* **gatekeeper:** cancel the save timer when stop() fails, and close the last coverage gaps ([#825](https://github.com/archetech/archon/issues/825)) ([d0bf91b](https://github.com/archetech/archon/commit/d0bf91bdfb68d5c3f7b2ca08cea8dc57d0d0ce6b)), closes [#822](https://github.com/archetech/archon/issues/822)
* **gatekeeper:** derive controller anchoring from confirmed history ([1ba7ba7](https://github.com/archetech/archon/commit/1ba7ba710f684a524ef2b9966e89e98a9f259100))
* **gatekeeper:** exportBatch includes DIDs promoted off `local` ([#799](https://github.com/archetech/archon/issues/799)) ([9f00cb8](https://github.com/archetech/archon/commit/9f00cb89ba6c7a2d575524c0005ab438519b6a15))
* **gatekeeper:** Keep non-operations out of the operation store ([#1119](https://github.com/archetech/archon/issues/1119)) ([03683b6](https://github.com/archetech/archon/commit/03683b6d85b2202527a6909b187bc6a2c5c646ed))
* **gatekeeper:** keep runtime replay and status scans responsive ([f3cc6be](https://github.com/archetech/archon/commit/f3cc6be901e3de20cefaf7db357a9b1d6bbe326a))
* **gatekeeper:** reconsider earlier valid chain anchors ([#1217](https://github.com/archetech/archon/issues/1217)) ([2a20f50](https://github.com/archetech/archon/commit/2a20f504dc04d2ec4bc77f3f292e799ab4e2953f))
* **gatekeeper:** Reject a backdated proof once the chain has committed the operation ([#1145](https://github.com/archetech/archon/issues/1145)) ([4ea2e8f](https://github.com/archetech/archon/commit/4ea2e8f87ce79a55db071cf96b977a6ae91a5ecb)), closes [#1131](https://github.com/archetech/archon/issues/1131) [#1136](https://github.com/archetech/archon/issues/1136) [#1134](https://github.com/archetech/archon/issues/1134) [#1148](https://github.com/archetech/archon/issues/1148)
* **gatekeeper:** reject duplicate verification-method IDs ([be2a07b](https://github.com/archetech/archon/commit/be2a07bba030392ea35d19eceed26e19f4f88e24))
* **gatekeeper:** reject updates that add expiry to a permanent DID ([#1467](https://github.com/archetech/archon/issues/1467)) ([7a3b632](https://github.com/archetech/archon/commit/7a3b632bf0f0b5ffa986945b00f2c0e50811a679))
* **gatekeeper:** require complete chain receipt metadata ([341a35f](https://github.com/archetech/archon/commit/341a35f2766bc52d42e2fdd20858f1641bb3b025))
* **gatekeeper:** require ordinals on chain receipts ([72d04b6](https://github.com/archetech/archon/commit/72d04b64becf2329ae3d56fcbb8f6c75c3878bc4))
* **gatekeeper:** Resolve the controller at the time an operation arrived ([#1134](https://github.com/archetech/archon/issues/1134)) ([93ede4e](https://github.com/archetech/archon/commit/93ede4e2ee102fdc5fc6a7f49e2138ccb0cc35f6)), closes [#1135](https://github.com/archetech/archon/issues/1135) [#1136](https://github.com/archetech/archon/issues/1136) [#1131](https://github.com/archetech/archon/issues/1131)
* **gatekeeper:** revalidate authorization as controller history arrives ([#1155](https://github.com/archetech/archon/issues/1155)) ([8a5c9d7](https://github.com/archetech/archon/commit/8a5c9d79a77b999d6ae2cb92ba12b0b9a5054785))
* **gatekeeper:** skip replay for unchanged sync duplicates ([#1167](https://github.com/archetech/archon/issues/1167)) ([24dcb13](https://github.com/archetech/archon/commit/24dcb13f90f1c5ab8d539b045b5ed55d31be1a2d))
* **gatekeeper:** validate predecessors before submitting operations ([#1174](https://github.com/archetech/archon/issues/1174)) ([f205615](https://github.com/archetech/archon/commit/f205615d913f0331d97c661ce71719bcc6c197ea))
* **gatekeeper:** validate registration transitions before acceptance ([#1181](https://github.com/archetech/archon/issues/1181)) ([b2a680e](https://github.com/archetech/archon/commit/b2a680e6f3fb6a82633d996f3051a1755c7daa95))
* **hyperswarm:** use proof time for event timestamps ([#1186](https://github.com/archetech/archon/issues/1186)) ([70b1fe1](https://github.com/archetech/archon/commit/70b1fe13ca36845cd07d6ba9f8b45de9c697e184))
* list Redis DIDs with SCAN instead of KEYS ([#1408](https://github.com/archetech/archon/issues/1408)) ([95195a8](https://github.com/archetech/archon/commit/95195a805de21155f5fb51cfc3d897bcde414eea)), closes [#1407](https://github.com/archetech/archon/issues/1407)
* **mediators:** skip unavailable batches and retry later ([#1154](https://github.com/archetech/archon/issues/1154)) ([701bcca](https://github.com/archetech/archon/commit/701bccac17bd0beae983ddb2fa40b2706c38fd34))
* **mediators:** stop retrying batches for unrelated pending events ([#1169](https://github.com/archetech/archon/issues/1169)) ([9147291](https://github.com/archetech/archon/commit/914729144b10667ab5a883076d6f420dd446158c))
* Name the relationship an operation exercises, and the suite it signs under ([#1129](https://github.com/archetech/archon/issues/1129)) ([5d3d22b](https://github.com/archetech/archon/commit/5d3d22b435b0b11e6ad574a3965b2d82b95af0bc)), closes [#20](https://github.com/archetech/archon/issues/20) [#1127](https://github.com/archetech/archon/issues/1127)
* **protocol:** select provisional successors by canonical CID ([#1198](https://github.com/archetech/archon/issues/1198)) ([d0bc7e5](https://github.com/archetech/archon/commit/d0bc7e5fff39f4c49ff7d70e18fcdf4e2f2bbb8d))
* withdraw orphaned chain receipts during reorg recovery ([#1272](https://github.com/archetech/archon/issues/1272)) ([f0fa024](https://github.com/archetech/archon/commit/f0fa024df17b9d0e4332c9946fd2ac5b99209676))


### Features

* add Filecoin storage mediator ([#555](https://github.com/archetech/archon/issues/555)) ([50e1265](https://github.com/archetech/archon/commit/50e1265f939de089f22a4d0bea9b7745ef3eb8e1))
* add immutable genesis document retrieval for anchored batches ([758fe72](https://github.com/archetech/archon/commit/758fe7249b8892e66fb713f1e74104e37e77af2f))
* Allow pin as a DID registry ([#561](https://github.com/archetech/archon/issues/561)) ([fb90d66](https://github.com/archetech/archon/commit/fb90d6664ec9cf8a56f2a207a6652c6753b23fe8))
* Bind the proof configuration into DID operation proofs ([#1127](https://github.com/archetech/archon/issues/1127)) ([a2c894e](https://github.com/archetech/archon/commit/a2c894e95bd370a0a06ddc8a260d56b3903c6a78)), closes [#1085](https://github.com/archetech/archon/issues/1085) [#1087](https://github.com/archetech/archon/issues/1087)
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **gatekeeper:** page accepted events across DIDs with GET /api/v1/events ([#1335](https://github.com/archetech/archon/issues/1335)) ([d65b752](https://github.com/archetech/archon/commit/d65b752635e0cd53c857809cf797b088606f3aa8)), closes [#1332](https://github.com/archetech/archon/issues/1332)
* **gatekeeper:** resolve a DID at a versionId ([#1463](https://github.com/archetech/archon/issues/1463)) ([9c11b53](https://github.com/archetech/archon/commit/9c11b530a1b77d000eeb439147861bfa2f56356b))
* **proofs:** complete agent convergence with pin proof time ([#1237](https://github.com/archetech/archon/issues/1237)) ([3be1f7e](https://github.com/archetech/archon/commit/3be1f7ed37d3dafc62339421987affb129534182))
* **proofs:** complete protocol convergence model and receipt hardening ([561a443](https://github.com/archetech/archon/commit/561a44354314075ee3d808ad41c3fb0a8cbb473d))


### Performance Improvements

* **gatekeeper:** reuse replay snapshots during startup ([#1189](https://github.com/archetech/archon/issues/1189)) ([644b920](https://github.com/archetech/archon/commit/644b9208ac62f4512d637c15dad91ddb43dca3f5))


### Reverts

* Revert "fix(gatekeeper): Resolve the controller at the time an operation arrived (#1134)" (#1143) ([992e5b8](https://github.com/archetech/archon/commit/992e5b894b16be7fce038dd11a47e8df8aa5fde4)), closes [#1134](https://github.com/archetech/archon/issues/1134) [#1143](https://github.com/archetech/archon/issues/1143)



# 0.8.0 (2026-05-15)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* add zcash wallet and mediator services ([#517](https://github.com/archetech/archon/issues/517)) ([d898fab](https://github.com/archetech/archon/commit/d898fab47f71cdc4c718d977b007b51410da8b19))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





# [0.8.0](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.8.0) (2026-10-30)


### Bug Fixes

* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* **gatekeeper:** accelerate startup history recovery ([#1173](https://github.com/archetech/archon/issues/1173)) ([0418f40](https://github.com/archetech/archon/commit/0418f40f2f311ca7276e21b1554e9f24a02f5f15))
* **gatekeeper:** Agree on field presence across both ports ([#1120](https://github.com/archetech/archon/issues/1120)) ([6e57ce7](https://github.com/archetech/archon/commit/6e57ce7f32234f028d643b953ef8e7c6fcdeb717))
* **gatekeeper:** align operation CIDs with RFC 8785 ([84c65e9](https://github.com/archetech/archon/commit/84c65e9c80ff76bff06b5d5981a40358c9fb3713))
* **gatekeeper:** Apply one timestamp grammar in both ports ([#1117](https://github.com/archetech/archon/issues/1117)) ([0aba9b8](https://github.com/archetech/archon/commit/0aba9b8b427d956615b4c7e2e9b3f14630033f6f))
* **gatekeeper:** Authorize against the key the proof names ([#1132](https://github.com/archetech/archon/issues/1132)) ([319d0e5](https://github.com/archetech/archon/commit/319d0e5070d9f52e2bb506ac71944f689a2e18a1)), closes [#1130](https://github.com/archetech/archon/issues/1130)
* **gatekeeper:** avoid repeated startup history reconstruction ([#1165](https://github.com/archetech/archon/issues/1165)) ([264e832](https://github.com/archetech/archon/commit/264e8320bfa8713356486ba7c396a63eb8febe9c))
* **gatekeeper:** bind event targets to signed operations ([#1251](https://github.com/archetech/archon/issues/1251)) ([a3189da](https://github.com/archetech/archon/commit/a3189daf709b3a44720ef43f92f0a74933663b56))
* **gatekeeper:** break equal anchored ordinal ties by operation CID ([1b71932](https://github.com/archetech/archon/commit/1b71932d238bec52f485e5f490fe0f2656a91ef7))
* **gatekeeper:** cancel the save timer when stop() fails, and close the last coverage gaps ([#825](https://github.com/archetech/archon/issues/825)) ([d0bf91b](https://github.com/archetech/archon/commit/d0bf91bdfb68d5c3f7b2ca08cea8dc57d0d0ce6b)), closes [#822](https://github.com/archetech/archon/issues/822)
* **gatekeeper:** derive controller anchoring from confirmed history ([1ba7ba7](https://github.com/archetech/archon/commit/1ba7ba710f684a524ef2b9966e89e98a9f259100))
* **gatekeeper:** exportBatch includes DIDs promoted off `local` ([#799](https://github.com/archetech/archon/issues/799)) ([9f00cb8](https://github.com/archetech/archon/commit/9f00cb89ba6c7a2d575524c0005ab438519b6a15))
* **gatekeeper:** Keep non-operations out of the operation store ([#1119](https://github.com/archetech/archon/issues/1119)) ([03683b6](https://github.com/archetech/archon/commit/03683b6d85b2202527a6909b187bc6a2c5c646ed))
* **gatekeeper:** keep runtime replay and status scans responsive ([f3cc6be](https://github.com/archetech/archon/commit/f3cc6be901e3de20cefaf7db357a9b1d6bbe326a))
* **gatekeeper:** reconsider earlier valid chain anchors ([#1217](https://github.com/archetech/archon/issues/1217)) ([2a20f50](https://github.com/archetech/archon/commit/2a20f504dc04d2ec4bc77f3f292e799ab4e2953f))
* **gatekeeper:** Reject a backdated proof once the chain has committed the operation ([#1145](https://github.com/archetech/archon/issues/1145)) ([4ea2e8f](https://github.com/archetech/archon/commit/4ea2e8f87ce79a55db071cf96b977a6ae91a5ecb)), closes [#1131](https://github.com/archetech/archon/issues/1131) [#1136](https://github.com/archetech/archon/issues/1136) [#1134](https://github.com/archetech/archon/issues/1134) [#1148](https://github.com/archetech/archon/issues/1148)
* **gatekeeper:** reject duplicate verification-method IDs ([be2a07b](https://github.com/archetech/archon/commit/be2a07bba030392ea35d19eceed26e19f4f88e24))
* **gatekeeper:** reject updates that add expiry to a permanent DID ([#1467](https://github.com/archetech/archon/issues/1467)) ([7a3b632](https://github.com/archetech/archon/commit/7a3b632bf0f0b5ffa986945b00f2c0e50811a679))
* **gatekeeper:** require complete chain receipt metadata ([341a35f](https://github.com/archetech/archon/commit/341a35f2766bc52d42e2fdd20858f1641bb3b025))
* **gatekeeper:** require ordinals on chain receipts ([72d04b6](https://github.com/archetech/archon/commit/72d04b64becf2329ae3d56fcbb8f6c75c3878bc4))
* **gatekeeper:** Resolve the controller at the time an operation arrived ([#1134](https://github.com/archetech/archon/issues/1134)) ([93ede4e](https://github.com/archetech/archon/commit/93ede4e2ee102fdc5fc6a7f49e2138ccb0cc35f6)), closes [#1135](https://github.com/archetech/archon/issues/1135) [#1136](https://github.com/archetech/archon/issues/1136) [#1131](https://github.com/archetech/archon/issues/1131)
* **gatekeeper:** revalidate authorization as controller history arrives ([#1155](https://github.com/archetech/archon/issues/1155)) ([8a5c9d7](https://github.com/archetech/archon/commit/8a5c9d79a77b999d6ae2cb92ba12b0b9a5054785))
* **gatekeeper:** skip replay for unchanged sync duplicates ([#1167](https://github.com/archetech/archon/issues/1167)) ([24dcb13](https://github.com/archetech/archon/commit/24dcb13f90f1c5ab8d539b045b5ed55d31be1a2d))
* **gatekeeper:** validate predecessors before submitting operations ([#1174](https://github.com/archetech/archon/issues/1174)) ([f205615](https://github.com/archetech/archon/commit/f205615d913f0331d97c661ce71719bcc6c197ea))
* **gatekeeper:** validate registration transitions before acceptance ([#1181](https://github.com/archetech/archon/issues/1181)) ([b2a680e](https://github.com/archetech/archon/commit/b2a680e6f3fb6a82633d996f3051a1755c7daa95))
* **hyperswarm:** use proof time for event timestamps ([#1186](https://github.com/archetech/archon/issues/1186)) ([70b1fe1](https://github.com/archetech/archon/commit/70b1fe13ca36845cd07d6ba9f8b45de9c697e184))
* list Redis DIDs with SCAN instead of KEYS ([#1408](https://github.com/archetech/archon/issues/1408)) ([95195a8](https://github.com/archetech/archon/commit/95195a805de21155f5fb51cfc3d897bcde414eea)), closes [#1407](https://github.com/archetech/archon/issues/1407)
* **mediators:** skip unavailable batches and retry later ([#1154](https://github.com/archetech/archon/issues/1154)) ([701bcca](https://github.com/archetech/archon/commit/701bccac17bd0beae983ddb2fa40b2706c38fd34))
* **mediators:** stop retrying batches for unrelated pending events ([#1169](https://github.com/archetech/archon/issues/1169)) ([9147291](https://github.com/archetech/archon/commit/914729144b10667ab5a883076d6f420dd446158c))
* Name the relationship an operation exercises, and the suite it signs under ([#1129](https://github.com/archetech/archon/issues/1129)) ([5d3d22b](https://github.com/archetech/archon/commit/5d3d22b435b0b11e6ad574a3965b2d82b95af0bc)), closes [#20](https://github.com/archetech/archon/issues/20) [#1127](https://github.com/archetech/archon/issues/1127)
* **protocol:** select provisional successors by canonical CID ([#1198](https://github.com/archetech/archon/issues/1198)) ([d0bc7e5](https://github.com/archetech/archon/commit/d0bc7e5fff39f4c49ff7d70e18fcdf4e2f2bbb8d))
* withdraw orphaned chain receipts during reorg recovery ([#1272](https://github.com/archetech/archon/issues/1272)) ([f0fa024](https://github.com/archetech/archon/commit/f0fa024df17b9d0e4332c9946fd2ac5b99209676))


### Features

* add Filecoin storage mediator ([#555](https://github.com/archetech/archon/issues/555)) ([50e1265](https://github.com/archetech/archon/commit/50e1265f939de089f22a4d0bea9b7745ef3eb8e1))
* add immutable genesis document retrieval for anchored batches ([758fe72](https://github.com/archetech/archon/commit/758fe7249b8892e66fb713f1e74104e37e77af2f))
* Allow pin as a DID registry ([#561](https://github.com/archetech/archon/issues/561)) ([fb90d66](https://github.com/archetech/archon/commit/fb90d6664ec9cf8a56f2a207a6652c6753b23fe8))
* Bind the proof configuration into DID operation proofs ([#1127](https://github.com/archetech/archon/issues/1127)) ([a2c894e](https://github.com/archetech/archon/commit/a2c894e95bd370a0a06ddc8a260d56b3903c6a78)), closes [#1085](https://github.com/archetech/archon/issues/1085) [#1087](https://github.com/archetech/archon/issues/1087)
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **gatekeeper:** page accepted events across DIDs with GET /api/v1/events ([#1335](https://github.com/archetech/archon/issues/1335)) ([d65b752](https://github.com/archetech/archon/commit/d65b752635e0cd53c857809cf797b088606f3aa8)), closes [#1332](https://github.com/archetech/archon/issues/1332)
* **gatekeeper:** resolve a DID at a versionId ([#1463](https://github.com/archetech/archon/issues/1463)) ([9c11b53](https://github.com/archetech/archon/commit/9c11b530a1b77d000eeb439147861bfa2f56356b))
* **proofs:** complete agent convergence with pin proof time ([#1237](https://github.com/archetech/archon/issues/1237)) ([3be1f7e](https://github.com/archetech/archon/commit/3be1f7ed37d3dafc62339421987affb129534182))
* **proofs:** complete protocol convergence model and receipt hardening ([561a443](https://github.com/archetech/archon/commit/561a44354314075ee3d808ad41c3fb0a8cbb473d))


### Performance Improvements

* **gatekeeper:** reuse replay snapshots during startup ([#1189](https://github.com/archetech/archon/issues/1189)) ([644b920](https://github.com/archetech/archon/commit/644b9208ac62f4512d637c15dad91ddb43dca3f5))


### Reverts

* Revert "fix(gatekeeper): Resolve the controller at the time an operation arrived (#1134)" (#1143) ([992e5b8](https://github.com/archetech/archon/commit/992e5b894b16be7fce038dd11a47e8df8aa5fde4)), closes [#1134](https://github.com/archetech/archon/issues/1134) [#1143](https://github.com/archetech/archon/issues/1143)



# 0.8.0 (2026-05-15)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* add zcash wallet and mediator services ([#517](https://github.com/archetech/archon/issues/517)) ([d898fab](https://github.com/archetech/archon/commit/d898fab47f71cdc4c718d977b007b51410da8b19))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





# [0.7.0](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.7.0) (2026-09-24)


### Bug Fixes

* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* **gatekeeper:** accelerate startup history recovery ([#1173](https://github.com/archetech/archon/issues/1173)) ([0418f40](https://github.com/archetech/archon/commit/0418f40f2f311ca7276e21b1554e9f24a02f5f15))
* **gatekeeper:** Agree on field presence across both ports ([#1120](https://github.com/archetech/archon/issues/1120)) ([6e57ce7](https://github.com/archetech/archon/commit/6e57ce7f32234f028d643b953ef8e7c6fcdeb717))
* **gatekeeper:** align operation CIDs with RFC 8785 ([84c65e9](https://github.com/archetech/archon/commit/84c65e9c80ff76bff06b5d5981a40358c9fb3713))
* **gatekeeper:** Apply one timestamp grammar in both ports ([#1117](https://github.com/archetech/archon/issues/1117)) ([0aba9b8](https://github.com/archetech/archon/commit/0aba9b8b427d956615b4c7e2e9b3f14630033f6f))
* **gatekeeper:** Authorize against the key the proof names ([#1132](https://github.com/archetech/archon/issues/1132)) ([319d0e5](https://github.com/archetech/archon/commit/319d0e5070d9f52e2bb506ac71944f689a2e18a1)), closes [#1130](https://github.com/archetech/archon/issues/1130)
* **gatekeeper:** avoid repeated startup history reconstruction ([#1165](https://github.com/archetech/archon/issues/1165)) ([264e832](https://github.com/archetech/archon/commit/264e8320bfa8713356486ba7c396a63eb8febe9c))
* **gatekeeper:** bind event targets to signed operations ([#1251](https://github.com/archetech/archon/issues/1251)) ([a3189da](https://github.com/archetech/archon/commit/a3189daf709b3a44720ef43f92f0a74933663b56))
* **gatekeeper:** break equal anchored ordinal ties by operation CID ([1b71932](https://github.com/archetech/archon/commit/1b71932d238bec52f485e5f490fe0f2656a91ef7))
* **gatekeeper:** cancel the save timer when stop() fails, and close the last coverage gaps ([#825](https://github.com/archetech/archon/issues/825)) ([d0bf91b](https://github.com/archetech/archon/commit/d0bf91bdfb68d5c3f7b2ca08cea8dc57d0d0ce6b)), closes [#822](https://github.com/archetech/archon/issues/822)
* **gatekeeper:** derive controller anchoring from confirmed history ([1ba7ba7](https://github.com/archetech/archon/commit/1ba7ba710f684a524ef2b9966e89e98a9f259100))
* **gatekeeper:** exportBatch includes DIDs promoted off `local` ([#799](https://github.com/archetech/archon/issues/799)) ([9f00cb8](https://github.com/archetech/archon/commit/9f00cb89ba6c7a2d575524c0005ab438519b6a15))
* **gatekeeper:** Keep non-operations out of the operation store ([#1119](https://github.com/archetech/archon/issues/1119)) ([03683b6](https://github.com/archetech/archon/commit/03683b6d85b2202527a6909b187bc6a2c5c646ed))
* **gatekeeper:** keep runtime replay and status scans responsive ([f3cc6be](https://github.com/archetech/archon/commit/f3cc6be901e3de20cefaf7db357a9b1d6bbe326a))
* **gatekeeper:** reconsider earlier valid chain anchors ([#1217](https://github.com/archetech/archon/issues/1217)) ([2a20f50](https://github.com/archetech/archon/commit/2a20f504dc04d2ec4bc77f3f292e799ab4e2953f))
* **gatekeeper:** Reject a backdated proof once the chain has committed the operation ([#1145](https://github.com/archetech/archon/issues/1145)) ([4ea2e8f](https://github.com/archetech/archon/commit/4ea2e8f87ce79a55db071cf96b977a6ae91a5ecb)), closes [#1131](https://github.com/archetech/archon/issues/1131) [#1136](https://github.com/archetech/archon/issues/1136) [#1134](https://github.com/archetech/archon/issues/1134) [#1148](https://github.com/archetech/archon/issues/1148)
* **gatekeeper:** reject duplicate verification-method IDs ([be2a07b](https://github.com/archetech/archon/commit/be2a07bba030392ea35d19eceed26e19f4f88e24))
* **gatekeeper:** require complete chain receipt metadata ([341a35f](https://github.com/archetech/archon/commit/341a35f2766bc52d42e2fdd20858f1641bb3b025))
* **gatekeeper:** require ordinals on chain receipts ([72d04b6](https://github.com/archetech/archon/commit/72d04b64becf2329ae3d56fcbb8f6c75c3878bc4))
* **gatekeeper:** Resolve the controller at the time an operation arrived ([#1134](https://github.com/archetech/archon/issues/1134)) ([93ede4e](https://github.com/archetech/archon/commit/93ede4e2ee102fdc5fc6a7f49e2138ccb0cc35f6)), closes [#1135](https://github.com/archetech/archon/issues/1135) [#1136](https://github.com/archetech/archon/issues/1136) [#1131](https://github.com/archetech/archon/issues/1131)
* **gatekeeper:** revalidate authorization as controller history arrives ([#1155](https://github.com/archetech/archon/issues/1155)) ([8a5c9d7](https://github.com/archetech/archon/commit/8a5c9d79a77b999d6ae2cb92ba12b0b9a5054785))
* **gatekeeper:** skip replay for unchanged sync duplicates ([#1167](https://github.com/archetech/archon/issues/1167)) ([24dcb13](https://github.com/archetech/archon/commit/24dcb13f90f1c5ab8d539b045b5ed55d31be1a2d))
* **gatekeeper:** validate predecessors before submitting operations ([#1174](https://github.com/archetech/archon/issues/1174)) ([f205615](https://github.com/archetech/archon/commit/f205615d913f0331d97c661ce71719bcc6c197ea))
* **gatekeeper:** validate registration transitions before acceptance ([#1181](https://github.com/archetech/archon/issues/1181)) ([b2a680e](https://github.com/archetech/archon/commit/b2a680e6f3fb6a82633d996f3051a1755c7daa95))
* **hyperswarm:** use proof time for event timestamps ([#1186](https://github.com/archetech/archon/issues/1186)) ([70b1fe1](https://github.com/archetech/archon/commit/70b1fe13ca36845cd07d6ba9f8b45de9c697e184))
* **mediators:** skip unavailable batches and retry later ([#1154](https://github.com/archetech/archon/issues/1154)) ([701bcca](https://github.com/archetech/archon/commit/701bccac17bd0beae983ddb2fa40b2706c38fd34))
* **mediators:** stop retrying batches for unrelated pending events ([#1169](https://github.com/archetech/archon/issues/1169)) ([9147291](https://github.com/archetech/archon/commit/914729144b10667ab5a883076d6f420dd446158c))
* Name the relationship an operation exercises, and the suite it signs under ([#1129](https://github.com/archetech/archon/issues/1129)) ([5d3d22b](https://github.com/archetech/archon/commit/5d3d22b435b0b11e6ad574a3965b2d82b95af0bc)), closes [#20](https://github.com/archetech/archon/issues/20) [#1127](https://github.com/archetech/archon/issues/1127)
* **protocol:** select provisional successors by canonical CID ([#1198](https://github.com/archetech/archon/issues/1198)) ([d0bc7e5](https://github.com/archetech/archon/commit/d0bc7e5fff39f4c49ff7d70e18fcdf4e2f2bbb8d))
* withdraw orphaned chain receipts during reorg recovery ([#1272](https://github.com/archetech/archon/issues/1272)) ([f0fa024](https://github.com/archetech/archon/commit/f0fa024df17b9d0e4332c9946fd2ac5b99209676))


### Features

* add Filecoin storage mediator ([#555](https://github.com/archetech/archon/issues/555)) ([50e1265](https://github.com/archetech/archon/commit/50e1265f939de089f22a4d0bea9b7745ef3eb8e1))
* add immutable genesis document retrieval for anchored batches ([758fe72](https://github.com/archetech/archon/commit/758fe7249b8892e66fb713f1e74104e37e77af2f))
* Allow pin as a DID registry ([#561](https://github.com/archetech/archon/issues/561)) ([fb90d66](https://github.com/archetech/archon/commit/fb90d6664ec9cf8a56f2a207a6652c6753b23fe8))
* Bind the proof configuration into DID operation proofs ([#1127](https://github.com/archetech/archon/issues/1127)) ([a2c894e](https://github.com/archetech/archon/commit/a2c894e95bd370a0a06ddc8a260d56b3903c6a78)), closes [#1085](https://github.com/archetech/archon/issues/1085) [#1087](https://github.com/archetech/archon/issues/1087)
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **proofs:** complete agent convergence with pin proof time ([#1237](https://github.com/archetech/archon/issues/1237)) ([3be1f7e](https://github.com/archetech/archon/commit/3be1f7ed37d3dafc62339421987affb129534182))
* **proofs:** complete protocol convergence model and receipt hardening ([561a443](https://github.com/archetech/archon/commit/561a44354314075ee3d808ad41c3fb0a8cbb473d))


### Performance Improvements

* **gatekeeper:** reuse replay snapshots during startup ([#1189](https://github.com/archetech/archon/issues/1189)) ([644b920](https://github.com/archetech/archon/commit/644b9208ac62f4512d637c15dad91ddb43dca3f5))


### Reverts

* Revert "fix(gatekeeper): Resolve the controller at the time an operation arrived (#1134)" (#1143) ([992e5b8](https://github.com/archetech/archon/commit/992e5b894b16be7fce038dd11a47e8df8aa5fde4)), closes [#1134](https://github.com/archetech/archon/issues/1134) [#1143](https://github.com/archetech/archon/issues/1143)



# 0.8.0 (2026-05-15)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* add zcash wallet and mediator services ([#517](https://github.com/archetech/archon/issues/517)) ([d898fab](https://github.com/archetech/archon/commit/d898fab47f71cdc4c718d977b007b51410da8b19))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.6.3](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.6.3) (2026-08-26)


### Bug Fixes

* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* **gatekeeper:** cancel the save timer when stop() fails, and close the last coverage gaps ([#825](https://github.com/archetech/archon/issues/825)) ([d0bf91b](https://github.com/archetech/archon/commit/d0bf91bdfb68d5c3f7b2ca08cea8dc57d0d0ce6b)), closes [#822](https://github.com/archetech/archon/issues/822)
* **gatekeeper:** exportBatch includes DIDs promoted off `local` ([#799](https://github.com/archetech/archon/issues/799)) ([9f00cb8](https://github.com/archetech/archon/commit/9f00cb89ba6c7a2d575524c0005ab438519b6a15))


### Features

* add Filecoin storage mediator ([#555](https://github.com/archetech/archon/issues/555)) ([50e1265](https://github.com/archetech/archon/commit/50e1265f939de089f22a4d0bea9b7745ef3eb8e1))
* Allow pin as a DID registry ([#561](https://github.com/archetech/archon/issues/561)) ([fb90d66](https://github.com/archetech/archon/commit/fb90d6664ec9cf8a56f2a207a6652c6753b23fe8))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))



# 0.8.0 (2026-05-15)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* add zcash wallet and mediator services ([#517](https://github.com/archetech/archon/issues/517)) ([d898fab](https://github.com/archetech/archon/commit/d898fab47f71cdc4c718d977b007b51410da8b19))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.6.2](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.6.2) (2026-07-31)


### Bug Fixes

* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* **gatekeeper:** exportBatch includes DIDs promoted off `local` ([#799](https://github.com/archetech/archon/issues/799)) ([9f00cb8](https://github.com/archetech/archon/commit/9f00cb89ba6c7a2d575524c0005ab438519b6a15))


### Features

* add Filecoin storage mediator ([#555](https://github.com/archetech/archon/issues/555)) ([50e1265](https://github.com/archetech/archon/commit/50e1265f939de089f22a4d0bea9b7745ef3eb8e1))
* Allow pin as a DID registry ([#561](https://github.com/archetech/archon/issues/561)) ([fb90d66](https://github.com/archetech/archon/commit/fb90d6664ec9cf8a56f2a207a6652c6753b23fe8))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))



# 0.8.0 (2026-05-15)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* add zcash wallet and mediator services ([#517](https://github.com/archetech/archon/issues/517)) ([d898fab](https://github.com/archetech/archon/commit/d898fab47f71cdc4c718d977b007b51410da8b19))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.6.1](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.6.1) (2026-07-20)


### Bug Fixes

* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))


### Features

* add Filecoin storage mediator ([#555](https://github.com/archetech/archon/issues/555)) ([50e1265](https://github.com/archetech/archon/commit/50e1265f939de089f22a4d0bea9b7745ef3eb8e1))
* Allow pin as a DID registry ([#561](https://github.com/archetech/archon/issues/561)) ([fb90d66](https://github.com/archetech/archon/commit/fb90d6664ec9cf8a56f2a207a6652c6753b23fe8))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))



# 0.8.0 (2026-05-15)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* add zcash wallet and mediator services ([#517](https://github.com/archetech/archon/issues/517)) ([d898fab](https://github.com/archetech/archon/commit/d898fab47f71cdc4c718d977b007b51410da8b19))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





# [0.6.0](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.5.0...@didcid/gatekeeper@0.6.0) (2026-06-26)

**Note:** Version bump only for package @didcid/gatekeeper





# [0.5.0](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.5.0) (2026-06-26)


### Features

* add Filecoin storage mediator ([#555](https://github.com/archetech/archon/issues/555)) ([50e1265](https://github.com/archetech/archon/commit/50e1265f939de089f22a4d0bea9b7745ef3eb8e1))
* Allow pin as a DID registry ([#561](https://github.com/archetech/archon/issues/561)) ([fb90d66](https://github.com/archetech/archon/commit/fb90d6664ec9cf8a56f2a207a6652c6753b23fe8))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))



# 0.8.0 (2026-05-15)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* add zcash wallet and mediator services ([#517](https://github.com/archetech/archon/issues/517)) ([d898fab](https://github.com/archetech/archon/commit/d898fab47f71cdc4c718d977b007b51410da8b19))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.4.13](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.4.12...@didcid/gatekeeper@0.4.13) (2026-06-06)

**Note:** Version bump only for package @didcid/gatekeeper





## [0.4.12](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.4.12) (2026-06-06)


### Features

* add Filecoin storage mediator ([#555](https://github.com/archetech/archon/issues/555)) ([50e1265](https://github.com/archetech/archon/commit/50e1265f939de089f22a4d0bea9b7745ef3eb8e1))
* Allow pin as a DID registry ([#561](https://github.com/archetech/archon/issues/561)) ([fb90d66](https://github.com/archetech/archon/commit/fb90d6664ec9cf8a56f2a207a6652c6753b23fe8))



# 0.8.0 (2026-05-15)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* add zcash wallet and mediator services ([#517](https://github.com/archetech/archon/issues/517)) ([d898fab](https://github.com/archetech/archon/commit/d898fab47f71cdc4c718d977b007b51410da8b19))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.4.11](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.4.10...@didcid/gatekeeper@0.4.11) (2026-05-29)

**Note:** Version bump only for package @didcid/gatekeeper





## [0.4.10](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.4.9...@didcid/gatekeeper@0.4.10) (2026-05-29)

**Note:** Version bump only for package @didcid/gatekeeper





## [0.4.9](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.4.9) (2026-05-29)


### Features

* add Filecoin storage mediator ([#555](https://github.com/archetech/archon/issues/555)) ([50e1265](https://github.com/archetech/archon/commit/50e1265f939de089f22a4d0bea9b7745ef3eb8e1))
* Allow pin as a DID registry ([#561](https://github.com/archetech/archon/issues/561)) ([fb90d66](https://github.com/archetech/archon/commit/fb90d6664ec9cf8a56f2a207a6652c6753b23fe8))



# 0.8.0 (2026-05-15)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* add zcash wallet and mediator services ([#517](https://github.com/archetech/archon/issues/517)) ([d898fab](https://github.com/archetech/archon/commit/d898fab47f71cdc4c718d977b007b51410da8b19))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.4.8](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.4.8) (2026-04-17)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.4.7](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.4.7) (2026-04-06)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.4.6](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.4.6) (2026-04-03)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.4.5](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.4.5) (2026-03-23)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.4.4](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.4.4) (2026-03-20)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* move lightning payment filtering to client with full state display ([#237](https://github.com/archetech/archon/issues/237)) ([0eee4c0](https://github.com/archetech/archon/commit/0eee4c0987513d689a2a4eec3b7b088556be53b2)), closes [#236](https://github.com/archetech/archon/issues/236)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.4.3](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.4.3) (2026-03-05)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.4.2](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.4.2) (2026-03-04)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add Lightning Zap tab and Publish toggle to web clients ([#161](https://github.com/archetech/archon/issues/161)) ([6357451](https://github.com/archetech/archon/commit/6357451083f464120b01348c889deb5c80bed05f)), closes [#159](https://github.com/archetech/archon/issues/159)
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.4.1](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.4.1) (2026-02-21)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





# [0.4.0](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.4.0) (2026-02-20)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.3.7](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.3.7) (2026-02-16)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.3.6](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.3.6) (2026-02-13)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.3.5](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.3.5) (2026-02-12)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.3.4](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.3.4) (2026-02-11)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.3.3](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.3.3) (2026-02-09)


### Bug Fixes

* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.3.2](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.3.2) (2026-02-02)


### Features

* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





## [0.3.1](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.3.0...@didcid/gatekeeper@0.3.1) (2026-01-30)

**Note:** Version bump only for package @didcid/gatekeeper





# [0.3.0](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.2.0...@didcid/gatekeeper@0.3.0) (2026-01-30)


### Features

* Support mainnet registries ([#34](https://github.com/archetech/archon/issues/34)) ([a206c9e](https://github.com/archetech/archon/commit/a206c9e24f29fabec45f3cb239b8ba88f0525e6d))





# [0.2.0](https://github.com/archetech/archon/compare/@didcid/gatekeeper@0.1.3...@didcid/gatekeeper@0.2.0) (2026-01-22)

**Note:** Version bump only for package @didcid/gatekeeper





## 0.1.3 (2026-01-21)


### Bug Fixes

* Add registry queue size limit ([#608](https://github.com/archetech/archon/issues/608)) ([9fcf252](https://github.com/archetech/archon/commit/9fcf25293794ef9243350912ec1dc367bf5f16b8))
* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* Added op size test to import ([#595](https://github.com/archetech/archon/issues/595)) ([607ec09](https://github.com/archetech/archon/commit/607ec096efea740a709b5682967df5cf0007338f))
* gatekeeper.start() handles multiple calls ([#485](https://github.com/archetech/archon/issues/485)) ([32d3cb5](https://github.com/archetech/archon/commit/32d3cb593ce76cf29ef5883e6870aa7459d74f47))
* Generate canonicalid metadata ([#540](https://github.com/archetech/archon/issues/540)) ([29736f6](https://github.com/archetech/archon/commit/29736f665f8f7ac12612e70b634e92c9f5b18494))
* Improve batch import tracking ([#405](https://github.com/archetech/archon/issues/405)) ([350b479](https://github.com/archetech/archon/commit/350b4790dad918785eb08f9d28c9a0a4f32f3eb5))
* improve verifyDb ([#388](https://github.com/archetech/archon/issues/388)) ([b404e7d](https://github.com/archetech/archon/commit/b404e7d6a5f48ae8e22d0cb92e4b32cdda6e7cab))
* Keymaster service now creates node ID ([#772](https://github.com/archetech/archon/issues/772)) ([418118c](https://github.com/archetech/archon/commit/418118c6d59afd4115fe62aa73f52f47ebe98dec))
* mongodb queueOperation ([#621](https://github.com/archetech/archon/issues/621)) ([3846fe1](https://github.com/archetech/archon/commit/3846fe11969d60eb452bea68dd8447948f7e698f))
* Node sync with mongodb ([#442](https://github.com/archetech/archon/issues/442)) ([f0a42e2](https://github.com/archetech/archon/commit/f0a42e264323149843b5ffad34c666ba4243a26b))
* Node sync with sqlite ([#445](https://github.com/archetech/archon/issues/445)) ([0ca9f1b](https://github.com/archetech/archon/commit/0ca9f1b194568c0028579aac9d9a0946a2bc0535))
* Prevent DID creation on unsupported registry ([#537](https://github.com/archetech/archon/issues/537)) ([c72361c](https://github.com/archetech/archon/commit/c72361ca408f79b85fbf3efc6267c59fac2820a7))
* Reject bad DIDs in importEvent ([#616](https://github.com/archetech/archon/issues/616)) ([d0ca77b](https://github.com/archetech/archon/commit/d0ca77b92b8320c7018cb7abb03977e1cb74c263))
* remove non-types entries from types export ([#891](https://github.com/archetech/archon/issues/891)) ([0a42aad](https://github.com/archetech/archon/commit/0a42aad175aee3804857d08737f0bbb315353d05))
* Reset corrupted json db files ([#458](https://github.com/archetech/archon/issues/458)) ([70d7083](https://github.com/archetech/archon/commit/70d70838e78bba9b73b422ed236c35bc4e7eae01))
* resolveDID returns requested DID in docs ([#998](https://github.com/archetech/archon/issues/998)) ([b9ee5c2](https://github.com/archetech/archon/commit/b9ee5c2fe2cef1823703892d16c1e591323c8bc4))
* response DIDs should be ephemeral ([#340](https://github.com/archetech/archon/issues/340)) ([5eadb49](https://github.com/archetech/archon/commit/5eadb49135739d5e05e4768c326a015afe2dc7d1))
* Revert overwriting id ([#572](https://github.com/archetech/archon/issues/572)) ([80441cd](https://github.com/archetech/archon/commit/80441cd838df6579ad4bbbe99e26361feaa86f55))
* satoshi-mediator scans for all valid MDIP DIDs ([#603](https://github.com/archetech/archon/issues/603)) ([a3454ed](https://github.com/archetech/archon/commit/a3454edb333f6d11be5834bd6cda62cb71691703))
* Update versions for current ID ([#544](https://github.com/archetech/archon/issues/544)) ([7a175f2](https://github.com/archetech/archon/commit/7a175f2fb9a5e65575b78deb5d314c04730da1be))


### Code Refactoring

* keymaster API ([#533](https://github.com/archetech/archon/issues/533)) ([6be419b](https://github.com/archetech/archon/commit/6be419bb4ef4437d1b0773e612b1ebce50ac7490))


### Features

* add bitcoin-inscription mainnet mediator ([#1120](https://github.com/archetech/archon/issues/1120)) ([a643a02](https://github.com/archetech/archon/commit/a643a02a6e12ffd1f9d0823816063073a854a6bd))
* add DID list to extension ([#561](https://github.com/archetech/archon/issues/561)) ([4193ac0](https://github.com/archetech/archon/commit/4193ac00df1fdda6209437f9b71ee334966a27dd))
* add explorer to services folder ([#760](https://github.com/archetech/archon/issues/760)) ([d0e215b](https://github.com/archetech/archon/commit/d0e215b2bedb295b355b6fecc70085f8963c8b7f))
* Add image assets to keymaster ([#699](https://github.com/archetech/archon/issues/699)) ([304b159](https://github.com/archetech/archon/commit/304b1598b9c243a3503bb5389db9947bfb2fb0c3))
* Add redis support for gatekeeper ([#369](https://github.com/archetech/archon/issues/369)) ([76b5ef4](https://github.com/archetech/archon/commit/76b5ef43f38a0512fd9c534fef2e87bf8efd0262))
* add update, delete to POST /did endpoint ([#628](https://github.com/archetech/archon/issues/628)) ([bc369bd](https://github.com/archetech/archon/commit/bc369bdc21d844d0f992a9470518bf4a83373d1e))
* Added canonicalizeJSON ([#873](https://github.com/archetech/archon/issues/873)) ([c584499](https://github.com/archetech/archon/commit/c584499fe529c37d523347b32ca536ff0083cdb0))
* Added db and versions to status ([#497](https://github.com/archetech/archon/issues/497)) ([03c4599](https://github.com/archetech/archon/commit/03c4599c58cb36391c366e0bdb154b3f3970ddb6))
* Added didResolutionMetadata ([#1104](https://github.com/archetech/archon/issues/1104)) ([4e831e7](https://github.com/archetech/archon/commit/4e831e7825571a57d9afa6a0aee43e475c506481))
* Added events queue to server status ([#598](https://github.com/archetech/archon/issues/598)) ([406fe9c](https://github.com/archetech/archon/commit/406fe9c85457d38f8ebb4148db975855f61772ac))
* Added gatekeeper status ([#491](https://github.com/archetech/archon/issues/491)) ([ffbe989](https://github.com/archetech/archon/commit/ffbe9892b07be91825a28c59a7f76a0e7d0ffa7a))
* Added gatekeeper status interval to config ([#500](https://github.com/archetech/archon/issues/500)) ([4dc6fb5](https://github.com/archetech/archon/commit/4dc6fb5ca46487b75d7a8d3cbbdb0e27caa05fab))
* Added includeHash option to encryptMessage ([#450](https://github.com/archetech/archon/issues/450)) ([26e0048](https://github.com/archetech/archon/commit/26e00486fcb164af6780beca8dd914b0ef9d9c1c))
* Added KC_MDIP_PROTOCOL to config ([#489](https://github.com/archetech/archon/issues/489)) ([e0da84e](https://github.com/archetech/archon/commit/e0da84e8b421fa2112352bbb7857c491fb2006c6))
* Added npm packages ([#323](https://github.com/archetech/archon/issues/323)) ([0c97b0e](https://github.com/archetech/archon/commit/0c97b0ece69000263aebfa73a1dca3b4403f18d0))
* Added operation size limit ([#588](https://github.com/archetech/archon/issues/588)) ([c33fcbc](https://github.com/archetech/archon/commit/c33fcbc92e2cc20f93b730fb93cbcf719a2ac268))
* Added versionId to metadata ([#527](https://github.com/archetech/archon/issues/527)) ([d715502](https://github.com/archetech/archon/commit/d715502f95977b20da8b09bf48f74700280c82d2))
* Adds BTC Signet registry ([#823](https://github.com/archetech/archon/issues/823)) ([4490198](https://github.com/archetech/archon/commit/44901980da2a8f1d2b9f4969f33eb4282c46ce43))
* Adds CAS (IPFS) support to Gatekeeper service ([#696](https://github.com/archetech/archon/issues/696)) ([e3408bd](https://github.com/archetech/archon/commit/e3408bd62834948a79aa6788211718fe1c1bd1b5))
* Adds create ops to registry queue ([#990](https://github.com/archetech/archon/issues/990)) ([9f6cfa2](https://github.com/archetech/archon/commit/9f6cfa2eab70777dd18a0205ce41116d357a4df1))
* Adds custom headers to GatekeeperClient ([#993](https://github.com/archetech/archon/issues/993)) ([fea7789](https://github.com/archetech/archon/commit/fea778920ed978a424c45d5ee2cd8583c75fabcf))
* Adds IPFS package and service ([#398](https://github.com/archetech/archon/issues/398)) ([e12f4d5](https://github.com/archetech/archon/commit/e12f4d56610926261df6e91fd63a1443a88a7219))
* Adds timestamps to DID metadata ([#786](https://github.com/archetech/archon/issues/786)) ([3a6dc7a](https://github.com/archetech/archon/commit/3a6dc7aa067792123f0f0fcf22e7b79191404807))
* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper DB libs to TypeScript ([#678](https://github.com/archetech/archon/issues/678)) ([f34c62a](https://github.com/archetech/archon/commit/f34c62a8ddcaaab97fb8d13fcd1c12aabe088682))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* convert GatekeeperClient to TypeScript ([#691](https://github.com/archetech/archon/issues/691)) ([5ceaf09](https://github.com/archetech/archon/commit/5ceaf0910e549f14bb931f72aa5e40658bdf9fa9))
* convert Keymaster to TypeScript ([#709](https://github.com/archetech/archon/issues/709)) ([8381e89](https://github.com/archetech/archon/commit/8381e89f7ca7275df89da04a4962d80acf5e642d))
* convert keymaster-api and getkeeper-api to TypeScript ([#720](https://github.com/archetech/archon/issues/720)) ([ceee7fe](https://github.com/archetech/archon/commit/ceee7fe735a6d5d160dedf881cac0b696d15eb63))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
* publish [@mdip](https://github.com/mdip) packages ([#327](https://github.com/archetech/archon/issues/327)) ([493161c](https://github.com/archetech/archon/commit/493161c05f777defd92278d35443b402e46a571f))
* Re-enable hash check on operations ([#463](https://github.com/archetech/archon/issues/463)) ([9159d7a](https://github.com/archetech/archon/commit/9159d7a0631c039cce09f558ae2a52de27baff1f))
* Revised update operation spec ([#1](https://github.com/archetech/archon/issues/1)) ([19aa56c](https://github.com/archetech/archon/commit/19aa56c8d4ffd08e07cbc63c98681085b6127573))


### BREAKING CHANGES

* keymaster /names/:name now returns DID instead of resolving to docs





## 0.1.2 (2026-01-21)


### Bug Fixes

* Add registry queue size limit ([#608](https://github.com/archetech/archon/issues/608)) ([9fcf252](https://github.com/archetech/archon/commit/9fcf25293794ef9243350912ec1dc367bf5f16b8))
* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* Added op size test to import ([#595](https://github.com/archetech/archon/issues/595)) ([607ec09](https://github.com/archetech/archon/commit/607ec096efea740a709b5682967df5cf0007338f))
* gatekeeper.start() handles multiple calls ([#485](https://github.com/archetech/archon/issues/485)) ([32d3cb5](https://github.com/archetech/archon/commit/32d3cb593ce76cf29ef5883e6870aa7459d74f47))
* Generate canonicalid metadata ([#540](https://github.com/archetech/archon/issues/540)) ([29736f6](https://github.com/archetech/archon/commit/29736f665f8f7ac12612e70b634e92c9f5b18494))
* Improve batch import tracking ([#405](https://github.com/archetech/archon/issues/405)) ([350b479](https://github.com/archetech/archon/commit/350b4790dad918785eb08f9d28c9a0a4f32f3eb5))
* improve verifyDb ([#388](https://github.com/archetech/archon/issues/388)) ([b404e7d](https://github.com/archetech/archon/commit/b404e7d6a5f48ae8e22d0cb92e4b32cdda6e7cab))
* Keymaster service now creates node ID ([#772](https://github.com/archetech/archon/issues/772)) ([418118c](https://github.com/archetech/archon/commit/418118c6d59afd4115fe62aa73f52f47ebe98dec))
* mongodb queueOperation ([#621](https://github.com/archetech/archon/issues/621)) ([3846fe1](https://github.com/archetech/archon/commit/3846fe11969d60eb452bea68dd8447948f7e698f))
* Node sync with mongodb ([#442](https://github.com/archetech/archon/issues/442)) ([f0a42e2](https://github.com/archetech/archon/commit/f0a42e264323149843b5ffad34c666ba4243a26b))
* Node sync with sqlite ([#445](https://github.com/archetech/archon/issues/445)) ([0ca9f1b](https://github.com/archetech/archon/commit/0ca9f1b194568c0028579aac9d9a0946a2bc0535))
* Prevent DID creation on unsupported registry ([#537](https://github.com/archetech/archon/issues/537)) ([c72361c](https://github.com/archetech/archon/commit/c72361ca408f79b85fbf3efc6267c59fac2820a7))
* Reject bad DIDs in importEvent ([#616](https://github.com/archetech/archon/issues/616)) ([d0ca77b](https://github.com/archetech/archon/commit/d0ca77b92b8320c7018cb7abb03977e1cb74c263))
* remove non-types entries from types export ([#891](https://github.com/archetech/archon/issues/891)) ([0a42aad](https://github.com/archetech/archon/commit/0a42aad175aee3804857d08737f0bbb315353d05))
* Reset corrupted json db files ([#458](https://github.com/archetech/archon/issues/458)) ([70d7083](https://github.com/archetech/archon/commit/70d70838e78bba9b73b422ed236c35bc4e7eae01))
* resolveDID returns requested DID in docs ([#998](https://github.com/archetech/archon/issues/998)) ([b9ee5c2](https://github.com/archetech/archon/commit/b9ee5c2fe2cef1823703892d16c1e591323c8bc4))
* response DIDs should be ephemeral ([#340](https://github.com/archetech/archon/issues/340)) ([5eadb49](https://github.com/archetech/archon/commit/5eadb49135739d5e05e4768c326a015afe2dc7d1))
* Revert overwriting id ([#572](https://github.com/archetech/archon/issues/572)) ([80441cd](https://github.com/archetech/archon/commit/80441cd838df6579ad4bbbe99e26361feaa86f55))
* satoshi-mediator scans for all valid MDIP DIDs ([#603](https://github.com/archetech/archon/issues/603)) ([a3454ed](https://github.com/archetech/archon/commit/a3454edb333f6d11be5834bd6cda62cb71691703))
* Update versions for current ID ([#544](https://github.com/archetech/archon/issues/544)) ([7a175f2](https://github.com/archetech/archon/commit/7a175f2fb9a5e65575b78deb5d314c04730da1be))


### Code Refactoring

* keymaster API ([#533](https://github.com/archetech/archon/issues/533)) ([6be419b](https://github.com/archetech/archon/commit/6be419bb4ef4437d1b0773e612b1ebce50ac7490))


### Features

* add bitcoin-inscription mainnet mediator ([#1120](https://github.com/archetech/archon/issues/1120)) ([a643a02](https://github.com/archetech/archon/commit/a643a02a6e12ffd1f9d0823816063073a854a6bd))
* add DID list to extension ([#561](https://github.com/archetech/archon/issues/561)) ([4193ac0](https://github.com/archetech/archon/commit/4193ac00df1fdda6209437f9b71ee334966a27dd))
* add explorer to services folder ([#760](https://github.com/archetech/archon/issues/760)) ([d0e215b](https://github.com/archetech/archon/commit/d0e215b2bedb295b355b6fecc70085f8963c8b7f))
* Add image assets to keymaster ([#699](https://github.com/archetech/archon/issues/699)) ([304b159](https://github.com/archetech/archon/commit/304b1598b9c243a3503bb5389db9947bfb2fb0c3))
* Add redis support for gatekeeper ([#369](https://github.com/archetech/archon/issues/369)) ([76b5ef4](https://github.com/archetech/archon/commit/76b5ef43f38a0512fd9c534fef2e87bf8efd0262))
* add update, delete to POST /did endpoint ([#628](https://github.com/archetech/archon/issues/628)) ([bc369bd](https://github.com/archetech/archon/commit/bc369bdc21d844d0f992a9470518bf4a83373d1e))
* Added canonicalizeJSON ([#873](https://github.com/archetech/archon/issues/873)) ([c584499](https://github.com/archetech/archon/commit/c584499fe529c37d523347b32ca536ff0083cdb0))
* Added db and versions to status ([#497](https://github.com/archetech/archon/issues/497)) ([03c4599](https://github.com/archetech/archon/commit/03c4599c58cb36391c366e0bdb154b3f3970ddb6))
* Added didResolutionMetadata ([#1104](https://github.com/archetech/archon/issues/1104)) ([4e831e7](https://github.com/archetech/archon/commit/4e831e7825571a57d9afa6a0aee43e475c506481))
* Added events queue to server status ([#598](https://github.com/archetech/archon/issues/598)) ([406fe9c](https://github.com/archetech/archon/commit/406fe9c85457d38f8ebb4148db975855f61772ac))
* Added gatekeeper status ([#491](https://github.com/archetech/archon/issues/491)) ([ffbe989](https://github.com/archetech/archon/commit/ffbe9892b07be91825a28c59a7f76a0e7d0ffa7a))
* Added gatekeeper status interval to config ([#500](https://github.com/archetech/archon/issues/500)) ([4dc6fb5](https://github.com/archetech/archon/commit/4dc6fb5ca46487b75d7a8d3cbbdb0e27caa05fab))
* Added includeHash option to encryptMessage ([#450](https://github.com/archetech/archon/issues/450)) ([26e0048](https://github.com/archetech/archon/commit/26e00486fcb164af6780beca8dd914b0ef9d9c1c))
* Added KC_MDIP_PROTOCOL to config ([#489](https://github.com/archetech/archon/issues/489)) ([e0da84e](https://github.com/archetech/archon/commit/e0da84e8b421fa2112352bbb7857c491fb2006c6))
* Added npm packages ([#323](https://github.com/archetech/archon/issues/323)) ([0c97b0e](https://github.com/archetech/archon/commit/0c97b0ece69000263aebfa73a1dca3b4403f18d0))
* Added operation size limit ([#588](https://github.com/archetech/archon/issues/588)) ([c33fcbc](https://github.com/archetech/archon/commit/c33fcbc92e2cc20f93b730fb93cbcf719a2ac268))
* Added versionId to metadata ([#527](https://github.com/archetech/archon/issues/527)) ([d715502](https://github.com/archetech/archon/commit/d715502f95977b20da8b09bf48f74700280c82d2))
* Adds BTC Signet registry ([#823](https://github.com/archetech/archon/issues/823)) ([4490198](https://github.com/archetech/archon/commit/44901980da2a8f1d2b9f4969f33eb4282c46ce43))
* Adds CAS (IPFS) support to Gatekeeper service ([#696](https://github.com/archetech/archon/issues/696)) ([e3408bd](https://github.com/archetech/archon/commit/e3408bd62834948a79aa6788211718fe1c1bd1b5))
* Adds create ops to registry queue ([#990](https://github.com/archetech/archon/issues/990)) ([9f6cfa2](https://github.com/archetech/archon/commit/9f6cfa2eab70777dd18a0205ce41116d357a4df1))
* Adds custom headers to GatekeeperClient ([#993](https://github.com/archetech/archon/issues/993)) ([fea7789](https://github.com/archetech/archon/commit/fea778920ed978a424c45d5ee2cd8583c75fabcf))
* Adds IPFS package and service ([#398](https://github.com/archetech/archon/issues/398)) ([e12f4d5](https://github.com/archetech/archon/commit/e12f4d56610926261df6e91fd63a1443a88a7219))
* Adds timestamps to DID metadata ([#786](https://github.com/archetech/archon/issues/786)) ([3a6dc7a](https://github.com/archetech/archon/commit/3a6dc7aa067792123f0f0fcf22e7b79191404807))
* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper DB libs to TypeScript ([#678](https://github.com/archetech/archon/issues/678)) ([f34c62a](https://github.com/archetech/archon/commit/f34c62a8ddcaaab97fb8d13fcd1c12aabe088682))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* convert GatekeeperClient to TypeScript ([#691](https://github.com/archetech/archon/issues/691)) ([5ceaf09](https://github.com/archetech/archon/commit/5ceaf0910e549f14bb931f72aa5e40658bdf9fa9))
* convert Keymaster to TypeScript ([#709](https://github.com/archetech/archon/issues/709)) ([8381e89](https://github.com/archetech/archon/commit/8381e89f7ca7275df89da04a4962d80acf5e642d))
* convert keymaster-api and getkeeper-api to TypeScript ([#720](https://github.com/archetech/archon/issues/720)) ([ceee7fe](https://github.com/archetech/archon/commit/ceee7fe735a6d5d160dedf881cac0b696d15eb63))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
* publish [@mdip](https://github.com/mdip) packages ([#327](https://github.com/archetech/archon/issues/327)) ([493161c](https://github.com/archetech/archon/commit/493161c05f777defd92278d35443b402e46a571f))
* Re-enable hash check on operations ([#463](https://github.com/archetech/archon/issues/463)) ([9159d7a](https://github.com/archetech/archon/commit/9159d7a0631c039cce09f558ae2a52de27baff1f))
* Revised update operation spec ([#1](https://github.com/archetech/archon/issues/1)) ([19aa56c](https://github.com/archetech/archon/commit/19aa56c8d4ffd08e07cbc63c98681085b6127573))


### BREAKING CHANGES

* keymaster /names/:name now returns DID instead of resolving to docs





## 0.1.1 (2026-01-21)


### Bug Fixes

* Add registry queue size limit ([#608](https://github.com/archetech/archon/issues/608)) ([9fcf252](https://github.com/archetech/archon/commit/9fcf25293794ef9243350912ec1dc367bf5f16b8))
* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* Added op size test to import ([#595](https://github.com/archetech/archon/issues/595)) ([607ec09](https://github.com/archetech/archon/commit/607ec096efea740a709b5682967df5cf0007338f))
* gatekeeper.start() handles multiple calls ([#485](https://github.com/archetech/archon/issues/485)) ([32d3cb5](https://github.com/archetech/archon/commit/32d3cb593ce76cf29ef5883e6870aa7459d74f47))
* Generate canonicalid metadata ([#540](https://github.com/archetech/archon/issues/540)) ([29736f6](https://github.com/archetech/archon/commit/29736f665f8f7ac12612e70b634e92c9f5b18494))
* Improve batch import tracking ([#405](https://github.com/archetech/archon/issues/405)) ([350b479](https://github.com/archetech/archon/commit/350b4790dad918785eb08f9d28c9a0a4f32f3eb5))
* improve verifyDb ([#388](https://github.com/archetech/archon/issues/388)) ([b404e7d](https://github.com/archetech/archon/commit/b404e7d6a5f48ae8e22d0cb92e4b32cdda6e7cab))
* Keymaster service now creates node ID ([#772](https://github.com/archetech/archon/issues/772)) ([418118c](https://github.com/archetech/archon/commit/418118c6d59afd4115fe62aa73f52f47ebe98dec))
* mongodb queueOperation ([#621](https://github.com/archetech/archon/issues/621)) ([3846fe1](https://github.com/archetech/archon/commit/3846fe11969d60eb452bea68dd8447948f7e698f))
* Node sync with mongodb ([#442](https://github.com/archetech/archon/issues/442)) ([f0a42e2](https://github.com/archetech/archon/commit/f0a42e264323149843b5ffad34c666ba4243a26b))
* Node sync with sqlite ([#445](https://github.com/archetech/archon/issues/445)) ([0ca9f1b](https://github.com/archetech/archon/commit/0ca9f1b194568c0028579aac9d9a0946a2bc0535))
* Prevent DID creation on unsupported registry ([#537](https://github.com/archetech/archon/issues/537)) ([c72361c](https://github.com/archetech/archon/commit/c72361ca408f79b85fbf3efc6267c59fac2820a7))
* Reject bad DIDs in importEvent ([#616](https://github.com/archetech/archon/issues/616)) ([d0ca77b](https://github.com/archetech/archon/commit/d0ca77b92b8320c7018cb7abb03977e1cb74c263))
* remove non-types entries from types export ([#891](https://github.com/archetech/archon/issues/891)) ([0a42aad](https://github.com/archetech/archon/commit/0a42aad175aee3804857d08737f0bbb315353d05))
* Reset corrupted json db files ([#458](https://github.com/archetech/archon/issues/458)) ([70d7083](https://github.com/archetech/archon/commit/70d70838e78bba9b73b422ed236c35bc4e7eae01))
* resolveDID returns requested DID in docs ([#998](https://github.com/archetech/archon/issues/998)) ([b9ee5c2](https://github.com/archetech/archon/commit/b9ee5c2fe2cef1823703892d16c1e591323c8bc4))
* response DIDs should be ephemeral ([#340](https://github.com/archetech/archon/issues/340)) ([5eadb49](https://github.com/archetech/archon/commit/5eadb49135739d5e05e4768c326a015afe2dc7d1))
* Revert overwriting id ([#572](https://github.com/archetech/archon/issues/572)) ([80441cd](https://github.com/archetech/archon/commit/80441cd838df6579ad4bbbe99e26361feaa86f55))
* satoshi-mediator scans for all valid MDIP DIDs ([#603](https://github.com/archetech/archon/issues/603)) ([a3454ed](https://github.com/archetech/archon/commit/a3454edb333f6d11be5834bd6cda62cb71691703))
* Update versions for current ID ([#544](https://github.com/archetech/archon/issues/544)) ([7a175f2](https://github.com/archetech/archon/commit/7a175f2fb9a5e65575b78deb5d314c04730da1be))


### Code Refactoring

* keymaster API ([#533](https://github.com/archetech/archon/issues/533)) ([6be419b](https://github.com/archetech/archon/commit/6be419bb4ef4437d1b0773e612b1ebce50ac7490))


### Features

* add bitcoin-inscription mainnet mediator ([#1120](https://github.com/archetech/archon/issues/1120)) ([a643a02](https://github.com/archetech/archon/commit/a643a02a6e12ffd1f9d0823816063073a854a6bd))
* add DID list to extension ([#561](https://github.com/archetech/archon/issues/561)) ([4193ac0](https://github.com/archetech/archon/commit/4193ac00df1fdda6209437f9b71ee334966a27dd))
* add explorer to services folder ([#760](https://github.com/archetech/archon/issues/760)) ([d0e215b](https://github.com/archetech/archon/commit/d0e215b2bedb295b355b6fecc70085f8963c8b7f))
* Add image assets to keymaster ([#699](https://github.com/archetech/archon/issues/699)) ([304b159](https://github.com/archetech/archon/commit/304b1598b9c243a3503bb5389db9947bfb2fb0c3))
* Add redis support for gatekeeper ([#369](https://github.com/archetech/archon/issues/369)) ([76b5ef4](https://github.com/archetech/archon/commit/76b5ef43f38a0512fd9c534fef2e87bf8efd0262))
* add update, delete to POST /did endpoint ([#628](https://github.com/archetech/archon/issues/628)) ([bc369bd](https://github.com/archetech/archon/commit/bc369bdc21d844d0f992a9470518bf4a83373d1e))
* Added canonicalizeJSON ([#873](https://github.com/archetech/archon/issues/873)) ([c584499](https://github.com/archetech/archon/commit/c584499fe529c37d523347b32ca536ff0083cdb0))
* Added db and versions to status ([#497](https://github.com/archetech/archon/issues/497)) ([03c4599](https://github.com/archetech/archon/commit/03c4599c58cb36391c366e0bdb154b3f3970ddb6))
* Added didResolutionMetadata ([#1104](https://github.com/archetech/archon/issues/1104)) ([4e831e7](https://github.com/archetech/archon/commit/4e831e7825571a57d9afa6a0aee43e475c506481))
* Added events queue to server status ([#598](https://github.com/archetech/archon/issues/598)) ([406fe9c](https://github.com/archetech/archon/commit/406fe9c85457d38f8ebb4148db975855f61772ac))
* Added gatekeeper status ([#491](https://github.com/archetech/archon/issues/491)) ([ffbe989](https://github.com/archetech/archon/commit/ffbe9892b07be91825a28c59a7f76a0e7d0ffa7a))
* Added gatekeeper status interval to config ([#500](https://github.com/archetech/archon/issues/500)) ([4dc6fb5](https://github.com/archetech/archon/commit/4dc6fb5ca46487b75d7a8d3cbbdb0e27caa05fab))
* Added includeHash option to encryptMessage ([#450](https://github.com/archetech/archon/issues/450)) ([26e0048](https://github.com/archetech/archon/commit/26e00486fcb164af6780beca8dd914b0ef9d9c1c))
* Added KC_MDIP_PROTOCOL to config ([#489](https://github.com/archetech/archon/issues/489)) ([e0da84e](https://github.com/archetech/archon/commit/e0da84e8b421fa2112352bbb7857c491fb2006c6))
* Added npm packages ([#323](https://github.com/archetech/archon/issues/323)) ([0c97b0e](https://github.com/archetech/archon/commit/0c97b0ece69000263aebfa73a1dca3b4403f18d0))
* Added operation size limit ([#588](https://github.com/archetech/archon/issues/588)) ([c33fcbc](https://github.com/archetech/archon/commit/c33fcbc92e2cc20f93b730fb93cbcf719a2ac268))
* Added versionId to metadata ([#527](https://github.com/archetech/archon/issues/527)) ([d715502](https://github.com/archetech/archon/commit/d715502f95977b20da8b09bf48f74700280c82d2))
* Adds BTC Signet registry ([#823](https://github.com/archetech/archon/issues/823)) ([4490198](https://github.com/archetech/archon/commit/44901980da2a8f1d2b9f4969f33eb4282c46ce43))
* Adds CAS (IPFS) support to Gatekeeper service ([#696](https://github.com/archetech/archon/issues/696)) ([e3408bd](https://github.com/archetech/archon/commit/e3408bd62834948a79aa6788211718fe1c1bd1b5))
* Adds create ops to registry queue ([#990](https://github.com/archetech/archon/issues/990)) ([9f6cfa2](https://github.com/archetech/archon/commit/9f6cfa2eab70777dd18a0205ce41116d357a4df1))
* Adds custom headers to GatekeeperClient ([#993](https://github.com/archetech/archon/issues/993)) ([fea7789](https://github.com/archetech/archon/commit/fea778920ed978a424c45d5ee2cd8583c75fabcf))
* Adds IPFS package and service ([#398](https://github.com/archetech/archon/issues/398)) ([e12f4d5](https://github.com/archetech/archon/commit/e12f4d56610926261df6e91fd63a1443a88a7219))
* Adds timestamps to DID metadata ([#786](https://github.com/archetech/archon/issues/786)) ([3a6dc7a](https://github.com/archetech/archon/commit/3a6dc7aa067792123f0f0fcf22e7b79191404807))
* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper DB libs to TypeScript ([#678](https://github.com/archetech/archon/issues/678)) ([f34c62a](https://github.com/archetech/archon/commit/f34c62a8ddcaaab97fb8d13fcd1c12aabe088682))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* convert GatekeeperClient to TypeScript ([#691](https://github.com/archetech/archon/issues/691)) ([5ceaf09](https://github.com/archetech/archon/commit/5ceaf0910e549f14bb931f72aa5e40658bdf9fa9))
* convert Keymaster to TypeScript ([#709](https://github.com/archetech/archon/issues/709)) ([8381e89](https://github.com/archetech/archon/commit/8381e89f7ca7275df89da04a4962d80acf5e642d))
* convert keymaster-api and getkeeper-api to TypeScript ([#720](https://github.com/archetech/archon/issues/720)) ([ceee7fe](https://github.com/archetech/archon/commit/ceee7fe735a6d5d160dedf881cac0b696d15eb63))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
* publish [@mdip](https://github.com/mdip) packages ([#327](https://github.com/archetech/archon/issues/327)) ([493161c](https://github.com/archetech/archon/commit/493161c05f777defd92278d35443b402e46a571f))
* Re-enable hash check on operations ([#463](https://github.com/archetech/archon/issues/463)) ([9159d7a](https://github.com/archetech/archon/commit/9159d7a0631c039cce09f558ae2a52de27baff1f))
* Revised update operation spec ([#1](https://github.com/archetech/archon/issues/1)) ([19aa56c](https://github.com/archetech/archon/commit/19aa56c8d4ffd08e07cbc63c98681085b6127573))


### BREAKING CHANGES

* keymaster /names/:name now returns DID instead of resolving to docs
