# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# [0.6.0](https://github.com/archetech/archon/compare/@didcid/clients@0.5.0...@didcid/clients@0.6.0) (2027-01-01)


### Bug Fixes

* **herald:** act as Herald without changing the Keymaster's current identity ([#2378](https://github.com/archetech/archon/issues/2378)) ([2764c6d](https://github.com/archetech/archon/commit/2764c6da5ea9e93d5f8fc68e618f65fe7154d3a2))
* **herald:** create and verify sign-in challenges as Herald ([#2364](https://github.com/archetech/archon/issues/2364)) ([9113436](https://github.com/archetech/archon/commit/9113436463b1f05baadc39f860c70df9fc5711e1))
* **herald:** read only unread Dmail in the email poll ([#2424](https://github.com/archetech/archon/issues/2424)) ([12e020a](https://github.com/archetech/archon/commit/12e020a3f5c6bbbd5b7f4f92eac21a19b243bd30)), closes [#2408](https://github.com/archetech/archon/issues/2408)
* **keymaster:** add rotateVaultKey so a removed vault member cannot read later items ([#2370](https://github.com/archetech/archon/issues/2370)) ([ff2be87](https://github.com/archetech/archon/commit/ff2be87d9b5ebc5e348b6feadf7165c5ccd9cfac)), closes [#2361](https://github.com/archetech/archon/issues/2361)
* **keymaster:** keep wallet entries that do not resolve in fixWallet ([#2308](https://github.com/archetech/archon/issues/2308)) ([9cee4a5](https://github.com/archetech/archon/commit/9cee4a520c81a01872c886fae3e34f25248b6fc2)), closes [#2307](https://github.com/archetech/archon/issues/2307)
* **keymaster:** report owned assets the wallet is missing, and offer Fix for them ([#2330](https://github.com/archetech/archon/issues/2330)) ([4ccdd05](https://github.com/archetech/archon/commit/4ccdd05083f4d532a15699a53c8d5fe8d3e3d903)), closes [#2329](https://github.com/archetech/archon/issues/2329)
* **keymaster:** send the node mint the upstream key and bound what an added mint can charge and send ([#2255](https://github.com/archetech/archon/issues/2255)) ([b2bed06](https://github.com/archetech/archon/commit/b2bed06c87388e2431345ab047008a514f5586c3))


### Features

* **gatekeeper:** index assets by controller ([#2323](https://github.com/archetech/archon/issues/2323)) ([a3d8e1b](https://github.com/archetech/archon/commit/a3d8e1b868d8de749024f37be0f727d443c6977f))
* **keymaster:** add NIP-44 v2 encryption and decryption for Nostr identities ([#2341](https://github.com/archetech/archon/issues/2341)) ([e07e346](https://github.com/archetech/archon/commit/e07e346a874147617a73314099695ab00dbadd74)), closes [#239](https://github.com/archetech/archon/issues/239)
* **keymaster:** back up wallets without owned lists, and rebuild them on recovery ([#2325](https://github.com/archetech/archon/issues/2325)) ([0be7806](https://github.com/archetech/archon/commit/0be78061105cc5a63f005dbd727e5633ec67e96f)), closes [#2304](https://github.com/archetech/archon/issues/2304)
* **keymaster:** keep owned assets in a store of their own ([#2326](https://github.com/archetech/archon/issues/2326)) ([7c2037f](https://github.com/archetech/archon/commit/7c2037f116785b18a541b253476279400cfe407c)), closes [#2304](https://github.com/archetech/archon/issues/2304) [#2304](https://github.com/archetech/archon/issues/2304) [#2304](https://github.com/archetech/archon/issues/2304)
* **keymaster:** store a Memeplex paper's PDF and source ([#2353](https://github.com/archetech/archon/issues/2353)) ([9413042](https://github.com/archetech/archon/commit/94130420ff91595ac9f685f88c4abcf2ce905eca)), closes [#2351](https://github.com/archetech/archon/issues/2351)
* **memepool:** pass the pages' indexer and node reads through the service ([#2343](https://github.com/archetech/archon/issues/2343)) ([ddd569d](https://github.com/archetech/archon/commit/ddd569d1b76e4d520f275d5fcfa8f953ae9908d9)), closes [#2305](https://github.com/archetech/archon/issues/2305)





# [0.5.0](https://github.com/archetech/archon/compare/@didcid/clients@0.4.0...@didcid/clients@0.5.0) (2026-12-18)


### Bug Fixes

* **clients:** send the bytes of a stream upload given an async iterable ([#1863](https://github.com/archetech/archon/issues/1863)) ([b396a6d](https://github.com/archetech/archon/commit/b396a6d2aa96fe91c5ddc8c9ea2c10c36cd04657)), closes [#1855](https://github.com/archetech/archon/issues/1855)
* **gatekeeper:** bound the DIDs one versions request may name ([#2211](https://github.com/archetech/archon/issues/2211)) ([f7bb557](https://github.com/archetech/archon/commit/f7bb557ab487a3157064a6063388d20ce908030b))
* **gatekeeper:** refuse a full registry queue with 503 and keep the registry listed ([#2116](https://github.com/archetech/archon/issues/2116)) ([b9b791c](https://github.com/archetech/archon/commit/b9b791ca719659b77f8f1cf70643f2790e72536a)), closes [#2113](https://github.com/archetech/archon/issues/2113)
* **lightning:** require proof of DID control to publish a Lightning endpoint ([#2210](https://github.com/archetech/archon/issues/2210)) ([7d527ed](https://github.com/archetech/archon/commit/7d527ed197275dff8288d6c9c21741bddf9134bd))
* **mediators:** keep the admin key out of wallet logs ([#2213](https://github.com/archetech/archon/issues/2213)) ([3d6437b](https://github.com/archetech/archon/commit/3d6437b626ce4e074bfce9ba4c6f1ad922dfa677))


### Features

* **gatekeeper:** index each DID's head and serve it at /sync/heads ([#2151](https://github.com/archetech/archon/issues/2151)) ([63ca46f](https://github.com/archetech/archon/commit/63ca46f4562ed7cd47dc7bdac127cbb035f422ae)), closes [#1991](https://github.com/archetech/archon/issues/1991)
* **gatekeeper:** read a version by its version ID alone ([#1965](https://github.com/archetech/archon/issues/1965)) ([14837f1](https://github.com/archetech/archon/commit/14837f17dd67140cd1ba4357dec53a971ff7f109)), closes [#1962](https://github.com/archetech/archon/issues/1962)
* **gatekeeper:** serve part of a stored file ([#2043](https://github.com/archetech/archon/issues/2043)) ([233a479](https://github.com/archetech/archon/commit/233a4794b85f7960a0173cb3351bfb999d1fe76f))
* **keymaster:** act as a named identity in the Memeplex commands ([#2112](https://github.com/archetech/archon/issues/2112)) ([945e027](https://github.com/archetech/archon/commit/945e02754681fc5567a6f156f648bec18ee43b6f))
* **keymaster:** add Memeplex commands to the Keymaster, its CLI and the MCP server ([#1999](https://github.com/archetech/archon/issues/1999)) ([4e17ed7](https://github.com/archetech/archon/commit/4e17ed7d423bd6b5de33991435ff41beff349aa7))
* **keymaster:** continue a Memeplex publication ([#2026](https://github.com/archetech/archon/issues/2026)) ([71bd2a5](https://github.com/archetech/archon/commit/71bd2a5c61e78ef83177c62490493bb7e1d6bba7)), closes [#2022](https://github.com/archetech/archon/issues/2022)
* **keymaster:** let a client state its site address on its DID ([#2003](https://github.com/archetech/archon/issues/2003)) ([c7363e1](https://github.com/archetech/archon/commit/c7363e1641c43ba3612ee686b38f406c0f3e60ca))





# 0.4.0 (2026-11-27)


### Bug Fixes

* **cashu:** say why a mint cannot be read, and do not save one that cannot ([#1533](https://github.com/archetech/archon/issues/1533)) ([0f5d856](https://github.com/archetech/archon/commit/0f5d85682778fcb79c74c7f66a24f09e88f61a17))
* **clients:** make a value in a request's path one segment of it, whatever it holds ([#1756](https://github.com/archetech/archon/issues/1756)) ([940dc06](https://github.com/archetech/archon/commit/940dc0672c7cee29b779e4cb75bddd307a0e2bee))
* **keymaster:** protect Lightning funds when removing a wallet or identity ([#1548](https://github.com/archetech/archon/issues/1548)) ([e1f68b5](https://github.com/archetech/archon/commit/e1f68b58575ab6bf816f2510ab7d772f3cdea55a))
* **keymaster:** remember an asset whose deletion awaits anchoring, and show a grant's revocation after a reload ([#1708](https://github.com/archetech/archon/issues/1708)) ([a9d22ff](https://github.com/archetech/archon/commit/a9d22fffafdf34914073ee122afd9e9c9cdee5df)), closes [#1700](https://github.com/archetech/archon/issues/1700)


### Features

* **cashu:** add an optional node mint behind Drawbridge ([#1517](https://github.com/archetech/archon/issues/1517)) ([dd946bb](https://github.com/archetech/archon/commit/dd946bbd86307b3db26c21c85911348d94cf3cd5)), closes [#1058](https://github.com/archetech/archon/issues/1058)
* **cashu:** add the Cashu commands to the SDKs, CLIs and MCP ([#1525](https://github.com/archetech/archon/issues/1525)) ([0647109](https://github.com/archetech/archon/commit/06471097da6b012d50021774458fea75b3273086))
* **cashu:** add the Keymaster wallet and REST API in both ports ([#1520](https://github.com/archetech/archon/issues/1520)) ([e41272c](https://github.com/archetech/archon/commit/e41272ced5a6b1eaa850af4eaf9a44cf9e4ffafe))
* **cashu:** send ecash locked to a DID over DIDComm ([#1526](https://github.com/archetech/archon/issues/1526)) ([0c46631](https://github.com/archetech/archon/commit/0c46631a64703d0c9987bbce458cac6a71d47558))
* **drawbridge:** accept Cashu as HTTP 402 payment (NUT-24) ([#1598](https://github.com/archetech/archon/issues/1598)) ([85eebf9](https://github.com/archetech/archon/commit/85eebf969c3e8974e2f05daf39952b2f605d0efd)), closes [#1596](https://github.com/archetech/archon/issues/1596)
* **gatekeeper:** a change feed listing the DIDs whose histories changed since a sequence ([#1690](https://github.com/archetech/archon/issues/1690)) ([8b0ed8d](https://github.com/archetech/archon/commit/8b0ed8da23cd87493d9d84ef71902fe133ae0e89))
* **gatekeeper:** bound a read of a CID's content, by the node's limit or a lower one the caller asks for ([#1751](https://github.com/archetech/archon/issues/1751)) ([f41607d](https://github.com/archetech/archon/commit/f41607d885afc3242a4d365ef578a8b1b32ba067))
* **gatekeeper:** resolve every version of one or more DIDs in one request ([#1692](https://github.com/archetech/archon/issues/1692)) ([86b74d5](https://github.com/archetech/archon/commit/86b74d57e091ab843370d715001016ce05980a7d))
* **keymaster-ui:** give the standalone clients the wallets' Grants section, under Auth ([#1727](https://github.com/archetech/archon/issues/1727)) ([8e5eb01](https://github.com/archetech/archon/commit/8e5eb01255f29d02e377bd45d54897fe561cfe28))
* **keymaster:** make, list, change and revoke an app's grant from the command line and MCP ([#1716](https://github.com/archetech/archon/issues/1716)) ([0199e71](https://github.com/archetech/archon/commit/0199e716045dcd8d50cd17223c9943e924076165))
* **keymaster:** pay a Cashu payment request ([#1605](https://github.com/archetech/archon/issues/1605)) ([ee48af1](https://github.com/archetech/archon/commit/ee48af1ebd089c21180f4641a5a2f98f31bcc21c)), closes [#1596](https://github.com/archetech/archon/issues/1596)
* **memepool:** publish an article, whose body the service stores and pins ([#1724](https://github.com/archetech/archon/issues/1724)) ([a5b1797](https://github.com/archetech/archon/commit/a5b179705d511b8ddcd1af56626a6e38a9c4e5a5))
* **wallet-ui:** decode and pay a Cashu payment request from the Cashu view ([#1606](https://github.com/archetech/archon/issues/1606)) ([a84d5cf](https://github.com/archetech/archon/commit/a84d5cffda07607c7a8c951287168cee7b519a73)), closes [#1596](https://github.com/archetech/archon/issues/1596)



# 0.14.0 (2026-10-30)


### Bug Fixes

* **dmail:** Make cc optional, and name the field that was wrong ([#932](https://github.com/archetech/archon/issues/932)) ([7a25724](https://github.com/archetech/archon/commit/7a25724e068fdf044463053f49cb6c28671c6f6a)), closes [#424](https://github.com/archetech/archon/issues/424)
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* **gatekeeper:** require complete chain receipt metadata ([341a35f](https://github.com/archetech/archon/commit/341a35f2766bc52d42e2fdd20858f1641bb3b025))
* **gatekeeper:** require ordinals on chain receipts ([72d04b6](https://github.com/archetech/archon/commit/72d04b64becf2329ae3d56fcbb8f6c75c3878bc4))
* **herald:** Verify published credentials before showing them ([#946](https://github.com/archetech/archon/issues/946)) ([087800a](https://github.com/archetech/archon/commit/087800a40a08a1c4b2521ea171748e73918291a7)), closes [#676](https://github.com/archetech/archon/issues/676) [#945](https://github.com/archetech/archon/issues/945) [#947](https://github.com/archetech/archon/issues/947)
* **ipfs:** Replace the Helia backend with an in-memory store ([#1079](https://github.com/archetech/archon/issues/1079)) ([7239257](https://github.com/archetech/archon/commit/72392571e6bf3644595b989963705a880f1a766d)), closes [#1078](https://github.com/archetech/archon/issues/1078)
* **keymaster:** report Gatekeeper timeouts as 504 and outages as 503 ([#1389](https://github.com/archetech/archon/issues/1389)) ([852a494](https://github.com/archetech/archon/commit/852a494c2bceb904162989e67b0b49d78d5e922a)), closes [#1380](https://github.com/archetech/archon/issues/1380)
* **mediators:** distinguish batch and global import counts ([bfe98e7](https://github.com/archetech/archon/commit/bfe98e76e9ac51d771b3ad98401e7d54fe430f7b)), closes [#565](https://github.com/archetech/archon/issues/565)
* **mediators:** stop retrying batches for unrelated pending events ([#1169](https://github.com/archetech/archon/issues/1169)) ([9147291](https://github.com/archetech/archon/commit/914729144b10667ab5a883076d6f420dd446158c))
* Name the relationship an operation exercises, and the suite it signs under ([#1129](https://github.com/archetech/archon/issues/1129)) ([5d3d22b](https://github.com/archetech/archon/commit/5d3d22b435b0b11e6ad574a3965b2d82b95af0bc)), closes [#20](https://github.com/archetech/archon/issues/20) [#1127](https://github.com/archetech/archon/issues/1127)
* withdraw orphaned chain receipts during reorg recovery ([#1272](https://github.com/archetech/archon/issues/1272)) ([f0fa024](https://github.com/archetech/archon/commit/f0fa024df17b9d0e4332c9946fd2ac5b99209676))


### Features

* add immutable genesis document retrieval for anchored batches ([758fe72](https://github.com/archetech/archon/commit/758fe7249b8892e66fb713f1e74104e37e77af2f))
* Bind the proof configuration into DID operation proofs ([#1127](https://github.com/archetech/archon/issues/1127)) ([a2c894e](https://github.com/archetech/archon/commit/a2c894e95bd370a0a06ddc8a260d56b3903c6a78)), closes [#1085](https://github.com/archetech/archon/issues/1085) [#1087](https://github.com/archetech/archon/issues/1087)
* **didcomm:** Credential exchange over DIDComm (issue-credential 3.0) ([#919](https://github.com/archetech/archon/issues/919)) ([fce46f8](https://github.com/archetech/archon/commit/fce46f8d76f90f2614c1b05558b01c6a6d3a6848)), closes [#905](https://github.com/archetech/archon/issues/905) [#920](https://github.com/archetech/archon/issues/920)
* **gatekeeper:** page accepted events across DIDs with GET /api/v1/events ([#1335](https://github.com/archetech/archon/issues/1335)) ([d65b752](https://github.com/archetech/archon/commit/d65b752635e0cd53c857809cf797b088606f3aa8)), closes [#1332](https://github.com/archetech/archon/issues/1332)
* **gatekeeper:** resolve a DID at a versionId ([#1463](https://github.com/archetech/archon/issues/1463)) ([9c11b53](https://github.com/archetech/archon/commit/9c11b530a1b77d000eeb439147861bfa2f56356b))
* **keymaster:** add DID document check and repair commands ([#1259](https://github.com/archetech/archon/issues/1259)) ([8ba7113](https://github.com/archetech/archon/commit/8ba711342237b49bd072131dd28a1c230f1cb9c4))
* **keymaster:** Credentials other DID methods can verify ([#1085](https://github.com/archetech/archon/issues/1085)) ([d6eb9a0](https://github.com/archetech/archon/commit/d6eb9a05caf9c41733643f9a8fe73f86a495b4b2)), closes [#key-agreement-1](https://github.com/archetech/archon/issues/key-agreement-1) [#key-1](https://github.com/archetech/archon/issues/key-1) [#1052](https://github.com/archetech/archon/issues/1052) [123#key-1](https://github.com/123/issues/key-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1)
* **keymaster:** Let a credential name the asset that holds it ([#948](https://github.com/archetech/archon/issues/948)) ([6c92ce0](https://github.com/archetech/archon/commit/6c92ce0ad3a1441d11275f6f15c7ccd48dd4e2a5)), closes [#108](https://github.com/archetech/archon/issues/108)
* **keymaster:** Let a user publish the assertion key ([#1102](https://github.com/archetech/archon/issues/1102)) ([e76cab3](https://github.com/archetech/archon/commit/e76cab37adb8e65bda1dd5f7bd6cb55763958b8f)), closes [#1085](https://github.com/archetech/archon/issues/1085)
* **keymaster:** support historical verification of credential responses ([#1299](https://github.com/archetech/archon/issues/1299)) ([79b6606](https://github.com/archetech/archon/commit/79b660620ed0e5576337afbf63145b7f8609fd6a)), closes [#1290](https://github.com/archetech/archon/issues/1290) [#1300](https://github.com/archetech/archon/issues/1300)
* Separate acknowledging DIDComm messages from retrieving them ([#884](https://github.com/archetech/archon/issues/884)) ([56d095a](https://github.com/archetech/archon/commit/56d095a554093a6612dd5f7f212ddc3a24c1b848)), closes [#883](https://github.com/archetech/archon/issues/883)
* **wallet:** DIDComm messaging in the wallets ([#901](https://github.com/archetech/archon/issues/901)) ([befd33c](https://github.com/archetech/archon/commit/befd33c7df0eee64d5f39ec94c7034ff7373a9db)), closes [#646](https://github.com/archetech/archon/issues/646)





# 0.3.0 (2026-10-30)


### Bug Fixes

* **dmail:** Make cc optional, and name the field that was wrong ([#932](https://github.com/archetech/archon/issues/932)) ([7a25724](https://github.com/archetech/archon/commit/7a25724e068fdf044463053f49cb6c28671c6f6a)), closes [#424](https://github.com/archetech/archon/issues/424)
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* **gatekeeper:** require complete chain receipt metadata ([341a35f](https://github.com/archetech/archon/commit/341a35f2766bc52d42e2fdd20858f1641bb3b025))
* **gatekeeper:** require ordinals on chain receipts ([72d04b6](https://github.com/archetech/archon/commit/72d04b64becf2329ae3d56fcbb8f6c75c3878bc4))
* **herald:** Verify published credentials before showing them ([#946](https://github.com/archetech/archon/issues/946)) ([087800a](https://github.com/archetech/archon/commit/087800a40a08a1c4b2521ea171748e73918291a7)), closes [#676](https://github.com/archetech/archon/issues/676) [#945](https://github.com/archetech/archon/issues/945) [#947](https://github.com/archetech/archon/issues/947)
* **ipfs:** Replace the Helia backend with an in-memory store ([#1079](https://github.com/archetech/archon/issues/1079)) ([7239257](https://github.com/archetech/archon/commit/72392571e6bf3644595b989963705a880f1a766d)), closes [#1078](https://github.com/archetech/archon/issues/1078)
* **keymaster:** report Gatekeeper timeouts as 504 and outages as 503 ([#1389](https://github.com/archetech/archon/issues/1389)) ([852a494](https://github.com/archetech/archon/commit/852a494c2bceb904162989e67b0b49d78d5e922a)), closes [#1380](https://github.com/archetech/archon/issues/1380)
* **mediators:** distinguish batch and global import counts ([bfe98e7](https://github.com/archetech/archon/commit/bfe98e76e9ac51d771b3ad98401e7d54fe430f7b)), closes [#565](https://github.com/archetech/archon/issues/565)
* **mediators:** stop retrying batches for unrelated pending events ([#1169](https://github.com/archetech/archon/issues/1169)) ([9147291](https://github.com/archetech/archon/commit/914729144b10667ab5a883076d6f420dd446158c))
* Name the relationship an operation exercises, and the suite it signs under ([#1129](https://github.com/archetech/archon/issues/1129)) ([5d3d22b](https://github.com/archetech/archon/commit/5d3d22b435b0b11e6ad574a3965b2d82b95af0bc)), closes [#20](https://github.com/archetech/archon/issues/20) [#1127](https://github.com/archetech/archon/issues/1127)
* withdraw orphaned chain receipts during reorg recovery ([#1272](https://github.com/archetech/archon/issues/1272)) ([f0fa024](https://github.com/archetech/archon/commit/f0fa024df17b9d0e4332c9946fd2ac5b99209676))


### Features

* add immutable genesis document retrieval for anchored batches ([758fe72](https://github.com/archetech/archon/commit/758fe7249b8892e66fb713f1e74104e37e77af2f))
* Bind the proof configuration into DID operation proofs ([#1127](https://github.com/archetech/archon/issues/1127)) ([a2c894e](https://github.com/archetech/archon/commit/a2c894e95bd370a0a06ddc8a260d56b3903c6a78)), closes [#1085](https://github.com/archetech/archon/issues/1085) [#1087](https://github.com/archetech/archon/issues/1087)
* **didcomm:** Credential exchange over DIDComm (issue-credential 3.0) ([#919](https://github.com/archetech/archon/issues/919)) ([fce46f8](https://github.com/archetech/archon/commit/fce46f8d76f90f2614c1b05558b01c6a6d3a6848)), closes [#905](https://github.com/archetech/archon/issues/905) [#920](https://github.com/archetech/archon/issues/920)
* **gatekeeper:** page accepted events across DIDs with GET /api/v1/events ([#1335](https://github.com/archetech/archon/issues/1335)) ([d65b752](https://github.com/archetech/archon/commit/d65b752635e0cd53c857809cf797b088606f3aa8)), closes [#1332](https://github.com/archetech/archon/issues/1332)
* **gatekeeper:** resolve a DID at a versionId ([#1463](https://github.com/archetech/archon/issues/1463)) ([9c11b53](https://github.com/archetech/archon/commit/9c11b530a1b77d000eeb439147861bfa2f56356b))
* **keymaster:** add DID document check and repair commands ([#1259](https://github.com/archetech/archon/issues/1259)) ([8ba7113](https://github.com/archetech/archon/commit/8ba711342237b49bd072131dd28a1c230f1cb9c4))
* **keymaster:** Credentials other DID methods can verify ([#1085](https://github.com/archetech/archon/issues/1085)) ([d6eb9a0](https://github.com/archetech/archon/commit/d6eb9a05caf9c41733643f9a8fe73f86a495b4b2)), closes [#key-agreement-1](https://github.com/archetech/archon/issues/key-agreement-1) [#key-1](https://github.com/archetech/archon/issues/key-1) [#1052](https://github.com/archetech/archon/issues/1052) [123#key-1](https://github.com/123/issues/key-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1)
* **keymaster:** Let a credential name the asset that holds it ([#948](https://github.com/archetech/archon/issues/948)) ([6c92ce0](https://github.com/archetech/archon/commit/6c92ce0ad3a1441d11275f6f15c7ccd48dd4e2a5)), closes [#108](https://github.com/archetech/archon/issues/108)
* **keymaster:** Let a user publish the assertion key ([#1102](https://github.com/archetech/archon/issues/1102)) ([e76cab3](https://github.com/archetech/archon/commit/e76cab37adb8e65bda1dd5f7bd6cb55763958b8f)), closes [#1085](https://github.com/archetech/archon/issues/1085)
* **keymaster:** support historical verification of credential responses ([#1299](https://github.com/archetech/archon/issues/1299)) ([79b6606](https://github.com/archetech/archon/commit/79b660620ed0e5576337afbf63145b7f8609fd6a)), closes [#1290](https://github.com/archetech/archon/issues/1290) [#1300](https://github.com/archetech/archon/issues/1300)
* Separate acknowledging DIDComm messages from retrieving them ([#884](https://github.com/archetech/archon/issues/884)) ([56d095a](https://github.com/archetech/archon/commit/56d095a554093a6612dd5f7f212ddc3a24c1b848)), closes [#883](https://github.com/archetech/archon/issues/883)
* **wallet:** DIDComm messaging in the wallets ([#901](https://github.com/archetech/archon/issues/901)) ([befd33c](https://github.com/archetech/archon/commit/befd33c7df0eee64d5f39ec94c7034ff7373a9db)), closes [#646](https://github.com/archetech/archon/issues/646)





# 0.2.0 (2026-09-24)


### Bug Fixes

* **dmail:** Make cc optional, and name the field that was wrong ([#932](https://github.com/archetech/archon/issues/932)) ([7a25724](https://github.com/archetech/archon/commit/7a25724e068fdf044463053f49cb6c28671c6f6a)), closes [#424](https://github.com/archetech/archon/issues/424)
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* **gatekeeper:** require complete chain receipt metadata ([341a35f](https://github.com/archetech/archon/commit/341a35f2766bc52d42e2fdd20858f1641bb3b025))
* **gatekeeper:** require ordinals on chain receipts ([72d04b6](https://github.com/archetech/archon/commit/72d04b64becf2329ae3d56fcbb8f6c75c3878bc4))
* **herald:** Verify published credentials before showing them ([#946](https://github.com/archetech/archon/issues/946)) ([087800a](https://github.com/archetech/archon/commit/087800a40a08a1c4b2521ea171748e73918291a7)), closes [#676](https://github.com/archetech/archon/issues/676) [#945](https://github.com/archetech/archon/issues/945) [#947](https://github.com/archetech/archon/issues/947)
* **ipfs:** Replace the Helia backend with an in-memory store ([#1079](https://github.com/archetech/archon/issues/1079)) ([7239257](https://github.com/archetech/archon/commit/72392571e6bf3644595b989963705a880f1a766d)), closes [#1078](https://github.com/archetech/archon/issues/1078)
* **mediators:** distinguish batch and global import counts ([bfe98e7](https://github.com/archetech/archon/commit/bfe98e76e9ac51d771b3ad98401e7d54fe430f7b)), closes [#565](https://github.com/archetech/archon/issues/565)
* **mediators:** stop retrying batches for unrelated pending events ([#1169](https://github.com/archetech/archon/issues/1169)) ([9147291](https://github.com/archetech/archon/commit/914729144b10667ab5a883076d6f420dd446158c))
* Name the relationship an operation exercises, and the suite it signs under ([#1129](https://github.com/archetech/archon/issues/1129)) ([5d3d22b](https://github.com/archetech/archon/commit/5d3d22b435b0b11e6ad574a3965b2d82b95af0bc)), closes [#20](https://github.com/archetech/archon/issues/20) [#1127](https://github.com/archetech/archon/issues/1127)
* withdraw orphaned chain receipts during reorg recovery ([#1272](https://github.com/archetech/archon/issues/1272)) ([f0fa024](https://github.com/archetech/archon/commit/f0fa024df17b9d0e4332c9946fd2ac5b99209676))


### Features

* add immutable genesis document retrieval for anchored batches ([758fe72](https://github.com/archetech/archon/commit/758fe7249b8892e66fb713f1e74104e37e77af2f))
* Bind the proof configuration into DID operation proofs ([#1127](https://github.com/archetech/archon/issues/1127)) ([a2c894e](https://github.com/archetech/archon/commit/a2c894e95bd370a0a06ddc8a260d56b3903c6a78)), closes [#1085](https://github.com/archetech/archon/issues/1085) [#1087](https://github.com/archetech/archon/issues/1087)
* **didcomm:** Credential exchange over DIDComm (issue-credential 3.0) ([#919](https://github.com/archetech/archon/issues/919)) ([fce46f8](https://github.com/archetech/archon/commit/fce46f8d76f90f2614c1b05558b01c6a6d3a6848)), closes [#905](https://github.com/archetech/archon/issues/905) [#920](https://github.com/archetech/archon/issues/920)
* **keymaster:** add DID document check and repair commands ([#1259](https://github.com/archetech/archon/issues/1259)) ([8ba7113](https://github.com/archetech/archon/commit/8ba711342237b49bd072131dd28a1c230f1cb9c4))
* **keymaster:** Credentials other DID methods can verify ([#1085](https://github.com/archetech/archon/issues/1085)) ([d6eb9a0](https://github.com/archetech/archon/commit/d6eb9a05caf9c41733643f9a8fe73f86a495b4b2)), closes [#key-agreement-1](https://github.com/archetech/archon/issues/key-agreement-1) [#key-1](https://github.com/archetech/archon/issues/key-1) [#1052](https://github.com/archetech/archon/issues/1052) [123#key-1](https://github.com/123/issues/key-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1)
* **keymaster:** Let a credential name the asset that holds it ([#948](https://github.com/archetech/archon/issues/948)) ([6c92ce0](https://github.com/archetech/archon/commit/6c92ce0ad3a1441d11275f6f15c7ccd48dd4e2a5)), closes [#108](https://github.com/archetech/archon/issues/108)
* **keymaster:** Let a user publish the assertion key ([#1102](https://github.com/archetech/archon/issues/1102)) ([e76cab3](https://github.com/archetech/archon/commit/e76cab37adb8e65bda1dd5f7bd6cb55763958b8f)), closes [#1085](https://github.com/archetech/archon/issues/1085)
* Separate acknowledging DIDComm messages from retrieving them ([#884](https://github.com/archetech/archon/issues/884)) ([56d095a](https://github.com/archetech/archon/commit/56d095a554093a6612dd5f7f212ddc3a24c1b848)), closes [#883](https://github.com/archetech/archon/issues/883)
* **wallet:** DIDComm messaging in the wallets ([#901](https://github.com/archetech/archon/issues/901)) ([befd33c](https://github.com/archetech/archon/commit/befd33c7df0eee64d5f39ec94c7034ff7373a9db)), closes [#646](https://github.com/archetech/archon/issues/646)





## 0.1.3 (2026-08-26)


### Bug Fixes

* **dmail:** Make cc optional, and name the field that was wrong ([#932](https://github.com/archetech/archon/issues/932)) ([7a25724](https://github.com/archetech/archon/commit/7a25724e068fdf044463053f49cb6c28671c6f6a)), closes [#424](https://github.com/archetech/archon/issues/424)
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* **herald:** Verify published credentials before showing them ([#946](https://github.com/archetech/archon/issues/946)) ([087800a](https://github.com/archetech/archon/commit/087800a40a08a1c4b2521ea171748e73918291a7)), closes [#676](https://github.com/archetech/archon/issues/676) [#945](https://github.com/archetech/archon/issues/945) [#947](https://github.com/archetech/archon/issues/947)


### Features

* **didcomm:** Credential exchange over DIDComm (issue-credential 3.0) ([#919](https://github.com/archetech/archon/issues/919)) ([fce46f8](https://github.com/archetech/archon/commit/fce46f8d76f90f2614c1b05558b01c6a6d3a6848)), closes [#905](https://github.com/archetech/archon/issues/905) [#920](https://github.com/archetech/archon/issues/920)
* **keymaster:** Let a credential name the asset that holds it ([#948](https://github.com/archetech/archon/issues/948)) ([6c92ce0](https://github.com/archetech/archon/commit/6c92ce0ad3a1441d11275f6f15c7ccd48dd4e2a5)), closes [#108](https://github.com/archetech/archon/issues/108)
* Separate acknowledging DIDComm messages from retrieving them ([#884](https://github.com/archetech/archon/issues/884)) ([56d095a](https://github.com/archetech/archon/commit/56d095a554093a6612dd5f7f212ddc3a24c1b848)), closes [#883](https://github.com/archetech/archon/issues/883)
* **wallet:** DIDComm messaging in the wallets ([#901](https://github.com/archetech/archon/issues/901)) ([befd33c](https://github.com/archetech/archon/commit/befd33c7df0eee64d5f39ec94c7034ff7373a9db)), closes [#646](https://github.com/archetech/archon/issues/646)





## 0.1.2 (2026-07-31)


### Bug Fixes

* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))





## 0.1.1 (2026-07-20)


### Bug Fixes

* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
