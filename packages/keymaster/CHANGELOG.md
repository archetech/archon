# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# [0.11.0](https://github.com/archetech/archon/compare/@didcid/keymaster@0.10.0...@didcid/keymaster@0.11.0) (2027-01-01)


### Bug Fixes

* **herald:** act as Herald without changing the Keymaster's current identity ([#2378](https://github.com/archetech/archon/issues/2378)) ([2764c6d](https://github.com/archetech/archon/commit/2764c6da5ea9e93d5f8fc68e618f65fe7154d3a2))
* **herald:** create and verify sign-in challenges as Herald ([#2364](https://github.com/archetech/archon/issues/2364)) ([9113436](https://github.com/archetech/archon/commit/9113436463b1f05baadc39f860c70df9fc5711e1))
* **herald:** read only unread Dmail in the email poll ([#2424](https://github.com/archetech/archon/issues/2424)) ([12e020a](https://github.com/archetech/archon/commit/12e020a3f5c6bbbd5b7f4f92eac21a19b243bd30)), closes [#2408](https://github.com/archetech/archon/issues/2408)
* **keymaster:** add rotateVaultKey so a removed vault member cannot read later items ([#2370](https://github.com/archetech/archon/issues/2370)) ([ff2be87](https://github.com/archetech/archon/commit/ff2be87d9b5ebc5e348b6feadf7165c5ccd9cfac)), closes [#2361](https://github.com/archetech/archon/issues/2361)
* **keymaster:** count only the ballots of a poll's current voters ([#2453](https://github.com/archetech/archon/issues/2453)) ([249e331](https://github.com/archetech/archon/commit/249e331cfb90e06c30c60549a8e75b082674ca85))
* **keymaster:** decode a Cashu payment request's bytes alike in both ports ([#2247](https://github.com/archetech/archon/issues/2247)) ([4e403d8](https://github.com/archetech/archon/commit/4e403d8263577c729faa14964e45339d77f47d1d)), closes [#1902](https://github.com/archetech/archon/issues/1902)
* **keymaster:** give each identity a Nostr key of its own, derived by NIP-06 ([#2449](https://github.com/archetech/archon/issues/2449)) ([36df483](https://github.com/archetech/archon/commit/36df4836a2a5b8ad36378fd6d8ed75efa7020414)), closes [#2434](https://github.com/archetech/archon/issues/2434)
* **keymaster:** keep wallet entries that do not resolve in fixWallet ([#2308](https://github.com/archetech/archon/issues/2308)) ([9cee4a5](https://github.com/archetech/archon/commit/9cee4a520c81a01872c886fae3e34f25248b6fc2)), closes [#2307](https://github.com/archetech/archon/issues/2307)
* **keymaster:** refuse a NIP-44 plaintext with a lone surrogate ([#2347](https://github.com/archetech/archon/issues/2347)) ([40afd1e](https://github.com/archetech/archon/commit/40afd1e0c74e73686ec82ecab8b57d56b55c6fa4))
* **keymaster:** refuse an expired challenge ([#2450](https://github.com/archetech/archon/issues/2450)) ([b1b69ec](https://github.com/archetech/archon/commit/b1b69ec640c668fe9363041de3dcc9ed09af9186)), closes [#2431](https://github.com/archetech/archon/issues/2431)
* **keymaster:** reject a signed DIDComm message whose sender is not its signer ([#2258](https://github.com/archetech/archon/issues/2258)) ([ccc6514](https://github.com/archetech/archon/commit/ccc6514fe9af3124ebd4a8f93f520fbabce5f6e7))
* **keymaster:** report owned assets the wallet is missing, and offer Fix for them ([#2330](https://github.com/archetech/archon/issues/2330)) ([4ccdd05](https://github.com/archetech/archon/commit/4ccdd05083f4d532a15699a53c8d5fe8d3e3d903)), closes [#2329](https://github.com/archetech/archon/issues/2329)
* **keymaster:** report why a wallet recovery failed, and find keys rotated after the backup ([#2452](https://github.com/archetech/archon/issues/2452)) ([429894f](https://github.com/archetech/archon/commit/429894fdc2e6efbc6df76af7553705c74c3e25b5)), closes [#2432](https://github.com/archetech/archon/issues/2432) [#2433](https://github.com/archetech/archon/issues/2433)
* **keymaster:** save wallets atomically, and limit request bodies ([#2322](https://github.com/archetech/archon/issues/2322)) ([99d1d06](https://github.com/archetech/archon/commit/99d1d068cf31fde66dee71242a801203ca5cbe6e)), closes [#2304](https://github.com/archetech/archon/issues/2304)
* **keymaster:** send the node mint the upstream key and bound what an added mint can charge and send ([#2255](https://github.com/archetech/archon/issues/2255)) ([b2bed06](https://github.com/archetech/archon/commit/b2bed06c87388e2431345ab047008a514f5586c3))
* **keymaster:** take a Dmail's sender and a ballot's voter from the asset's creator, and check a credential's subject ([#2447](https://github.com/archetech/archon/issues/2447)) ([42ee328](https://github.com/archetech/archon/commit/42ee328e0e4f14478334645d281ec73245bf213f))


### Features

* **gatekeeper:** index assets by controller ([#2323](https://github.com/archetech/archon/issues/2323)) ([a3d8e1b](https://github.com/archetech/archon/commit/a3d8e1b868d8de749024f37be0f727d443c6977f))
* **keymaster:** add NIP-44 v2 encryption and decryption for Nostr identities ([#2341](https://github.com/archetech/archon/issues/2341)) ([e07e346](https://github.com/archetech/archon/commit/e07e346a874147617a73314099695ab00dbadd74)), closes [#239](https://github.com/archetech/archon/issues/239)
* **keymaster:** back up wallets without owned lists, and rebuild them on recovery ([#2325](https://github.com/archetech/archon/issues/2325)) ([0be7806](https://github.com/archetech/archon/commit/0be78061105cc5a63f005dbd727e5633ec67e96f)), closes [#2304](https://github.com/archetech/archon/issues/2304)
* **keymaster:** keep browser wallets' owned assets in IndexedDB ([#2327](https://github.com/archetech/archon/issues/2327)) ([8eceb6f](https://github.com/archetech/archon/commit/8eceb6f87fe4eeb74f7efdb09bbf856ee92e8912))
* **keymaster:** keep owned assets in a store of their own ([#2326](https://github.com/archetech/archon/issues/2326)) ([7c2037f](https://github.com/archetech/archon/commit/7c2037f116785b18a541b253476279400cfe407c)), closes [#2304](https://github.com/archetech/archon/issues/2304) [#2304](https://github.com/archetech/archon/issues/2304) [#2304](https://github.com/archetech/archon/issues/2304)
* **keymaster:** publish Memeplex collections and feeds ([#2352](https://github.com/archetech/archon/issues/2352)) ([28c41d8](https://github.com/archetech/archon/commit/28c41d8cb5d5f94cc76b6266f35c4e62fe960c63))
* **keymaster:** store a Memeplex paper's PDF and source ([#2353](https://github.com/archetech/archon/issues/2353)) ([9413042](https://github.com/archetech/archon/commit/94130420ff91595ac9f685f88c4abcf2ce905eca)), closes [#2351](https://github.com/archetech/archon/issues/2351)





# [0.10.0](https://github.com/archetech/archon/compare/@didcid/keymaster@0.9.0...@didcid/keymaster@0.10.0) (2026-12-18)


### Bug Fixes

* **cashu:** say a claim is pending when the quote was paid and the ecash is not ready ([#1834](https://github.com/archetech/archon/issues/1834)) ([84382de](https://github.com/archetech/archon/commit/84382de6f04a7c996183d74f4df917aecafb5ae9)), closes [#1818](https://github.com/archetech/archon/issues/1818)
* **keymaster-py:** refuse the malformed Cashu payment requests that cashu-ts refuses ([#1899](https://github.com/archetech/archon/issues/1899)) ([3fdfcc9](https://github.com/archetech/archon/commit/3fdfcc96a8b21ae980e22e2319d07ef9f2150f61)), closes [#1898](https://github.com/archetech/archon/issues/1898)
* **keymaster:** don't add empty authentication and assertionMethod lists when rotating keys ([#1845](https://github.com/archetech/archon/issues/1845)) ([4bdea70](https://github.com/archetech/archon/commit/4bdea7089d59c5e6a98e4c293f548a6016244bfb)), closes [#1823](https://github.com/archetech/archon/issues/1823)
* **keymaster:** record the size of a file stored from a stream ([#1848](https://github.com/archetech/archon/issues/1848)) ([0087cea](https://github.com/archetech/archon/commit/0087cea87ceb73314f99672f1105f4ff139f8d3d)), closes [#1822](https://github.com/archetech/archon/issues/1822)
* **keymaster:** refuse an empty alias ([#1844](https://github.com/archetech/archon/issues/1844)) ([369307e](https://github.com/archetech/archon/commit/369307e36119d5d2146d429f7efdfaaed0d8059d)), closes [#1837](https://github.com/archetech/archon/issues/1837)
* **keymaster:** report an empty --alias given to accept-credential ([#1872](https://github.com/archetech/archon/issues/1872)) ([f3bc2d5](https://github.com/archetech/archon/commit/f3bc2d5985a20b697e3db34baeb8571127d65c42))
* **lightning:** require proof of DID control to publish a Lightning endpoint ([#2210](https://github.com/archetech/archon/issues/2210)) ([7d527ed](https://github.com/archetech/archon/commit/7d527ed197275dff8288d6c9c21741bddf9134bd))


### Features

* **keymaster:** act as a named identity in the Memeplex commands ([#2112](https://github.com/archetech/archon/issues/2112)) ([945e027](https://github.com/archetech/archon/commit/945e02754681fc5567a6f156f648bec18ee43b6f))
* **keymaster:** add Memeplex commands to the Keymaster, its CLI and the MCP server ([#1999](https://github.com/archetech/archon/issues/1999)) ([4e17ed7](https://github.com/archetech/archon/commit/4e17ed7d423bd6b5de33991435ff41beff349aa7))
* **keymaster:** continue a Memeplex publication ([#2026](https://github.com/archetech/archon/issues/2026)) ([71bd2a5](https://github.com/archetech/archon/commit/71bd2a5c61e78ef83177c62490493bb7e1d6bba7)), closes [#2022](https://github.com/archetech/archon/issues/2022)
* **keymaster:** let a client state its site address on its DID ([#2003](https://github.com/archetech/archon/issues/2003)) ([c7363e1](https://github.com/archetech/archon/commit/c7363e1641c43ba3612ee686b38f406c0f3e60ca))
* **memeplex:** add collections, for books, periodicals and lists ([#2033](https://github.com/archetech/archon/issues/2033)) ([4929edb](https://github.com/archetech/archon/commit/4929edb3917422dc16824762f7a72c3aac46d1be))





# [0.9.0](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.9.0) (2026-11-27)


### Bug Fixes

* **cashu:** lock less on a stuck melt, and check a melt quote's amount ([#1528](https://github.com/archetech/archon/issues/1528)) ([a90b3e9](https://github.com/archetech/archon/commit/a90b3e917963d534b53014a60ca7deaaf95861fc))
* **cashu:** say why a mint cannot be read, and do not save one that cannot ([#1533](https://github.com/archetech/archon/issues/1533)) ([0f5d856](https://github.com/archetech/archon/commit/0f5d85682778fcb79c74c7f66a24f09e88f61a17))
* **gatekeeper:** answer a versionSequence the history does not reach with notFound ([#1672](https://github.com/archetech/archon/issues/1672)) ([25aa693](https://github.com/archetech/archon/commit/25aa693cba800fcfc97739f248803e08044dcbb6))
* **keymaster:** exit nonzero when the node refuses a CLI write ([#1726](https://github.com/archetech/archon/issues/1726)) ([c88f23a](https://github.com/archetech/archon/commit/c88f23a02b3d30f26f655473032d825f69f0585e)), closes [#1722](https://github.com/archetech/archon/issues/1722)
* **keymaster:** give a new identity or alias no slash in its name, and read a vault item's name with one ([#1759](https://github.com/archetech/archon/issues/1759)) ([df97884](https://github.com/archetech/archon/commit/df978841b716751be9facd020b8041699f024b34))
* **keymaster:** handle a missing body or field on Lightning routes ([#1545](https://github.com/archetech/archon/issues/1545)) ([50be5d4](https://github.com/archetech/archon/commit/50be5d4a2e2586a146c70c7700b3d0fe3063d6dc)), closes [#1521](https://github.com/archetech/archon/issues/1521)
* **keymaster:** look up wallet names as own properties ([#1580](https://github.com/archetech/archon/issues/1580)) ([f7ce3b2](https://github.com/archetech/archon/commit/f7ce3b2f8273d5bc9bce1280570c6cc53250a35b)), closes [#1579](https://github.com/archetech/archon/issues/1579)
* **keymaster:** name the creator of a challenge response as its responder, not its current controller ([#1704](https://github.com/archetech/archon/issues/1704)) ([8138a45](https://github.com/archetech/archon/commit/8138a454ee1c607f792a7d31cf778b08647fe19e))
* **keymaster:** protect Lightning funds when removing a wallet or identity ([#1548](https://github.com/archetech/archon/issues/1548)) ([e1f68b5](https://github.com/archetech/archon/commit/e1f68b58575ab6bf816f2510ab7d772f3cdea55a))
* **keymaster:** remember an asset whose deletion awaits anchoring, and show a grant's revocation after a reload ([#1708](https://github.com/archetech/archon/issues/1708)) ([a9d22ff](https://github.com/archetech/archon/commit/a9d22fffafdf34914073ee122afd9e9c9cdee5df)), closes [#1700](https://github.com/archetech/archon/issues/1700)
* **keymaster:** retry node capabilities after a failed read ([#1558](https://github.com/archetech/archon/issues/1558)) ([9a9e436](https://github.com/archetech/archon/commit/9a9e436a85f75507ef0513a25e9ef1aec4a0888f)), closes [#1551](https://github.com/archetech/archon/issues/1551)
* **keymaster:** treat a refused Lightning unpublish reply as a failure ([#1556](https://github.com/archetech/archon/issues/1556)) ([0e2b839](https://github.com/archetech/archon/commit/0e2b8396d1aa1ff3f421633de438179cbe6a24d9)), closes [#1553](https://github.com/archetech/archon/issues/1553)
* **wallet-ui:** bind Lightning views to the reviewed invoice and identity ([#1547](https://github.com/archetech/archon/issues/1547)) ([7668485](https://github.com/archetech/archon/commit/7668485cea1d2e01db1eb14fc28ba7ecdde81f04))


### Features

* **cashu:** add the Cashu commands to the SDKs, CLIs and MCP ([#1525](https://github.com/archetech/archon/issues/1525)) ([0647109](https://github.com/archetech/archon/commit/06471097da6b012d50021774458fea75b3273086))
* **cashu:** add the Keymaster wallet and REST API in both ports ([#1520](https://github.com/archetech/archon/issues/1520)) ([e41272c](https://github.com/archetech/archon/commit/e41272ced5a6b1eaa850af4eaf9a44cf9e4ffafe))
* **cashu:** offer to add a token's mint when receiving it ([#1537](https://github.com/archetech/archon/issues/1537)) ([379c84c](https://github.com/archetech/archon/commit/379c84c8c9be59617fb8dd430b776617af5f95e5))
* **cashu:** send ecash locked to a DID over DIDComm ([#1526](https://github.com/archetech/archon/issues/1526)) ([0c46631](https://github.com/archetech/archon/commit/0c46631a64703d0c9987bbce458cac6a71d47558))
* **keymaster:** make, list, change and revoke an app's grant from the command line and MCP ([#1716](https://github.com/archetech/archon/issues/1716)) ([0199e71](https://github.com/archetech/archon/commit/0199e716045dcd8d50cd17223c9943e924076165))
* **keymaster:** pay a Cashu payment request ([#1605](https://github.com/archetech/archon/issues/1605)) ([ee48af1](https://github.com/archetech/archon/commit/ee48af1ebd089c21180f4641a5a2f98f31bcc21c)), closes [#1596](https://github.com/archetech/archon/issues/1596)
* **wallet-ui:** decode and pay a Cashu payment request from the Cashu view ([#1606](https://github.com/archetech/archon/issues/1606)) ([a84d5cf](https://github.com/archetech/archon/commit/a84d5cffda07607c7a8c951287168cee7b519a73)), closes [#1596](https://github.com/archetech/archon/issues/1596)
* **wallet:** grant a client from a grant link, and list, change and revoke grants ([#1699](https://github.com/archetech/archon/issues/1699)) ([f00a683](https://github.com/archetech/archon/commit/f00a683e639de0a04c1eadd7cf574b3bacfb0a3b))
* **wallet:** name a grant request by archon://auth?grant=, and open it in every wallet ([#1720](https://github.com/archetech/archon/issues/1720)) ([a1ac285](https://github.com/archetech/archon/commit/a1ac2859e45e169e13f4ff175e7111a107fcc393))
* **wallet:** put grants in the Auth tab, for any app's client ([#1719](https://github.com/archetech/archon/issues/1719)) ([ec20263](https://github.com/archetech/archon/commit/ec20263a3db671df3e004493f95f2ba66bd5d568))



# 0.14.0 (2026-10-30)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Check zap status in CLI ([#255](https://github.com/archetech/archon/issues/255)) ([634196a](https://github.com/archetech/archon/commit/634196a8e6a627bcf49b11a568be8a363eb18bc2))
* **cli:** Exit non-zero when a command fails ([#1062](https://github.com/archetech/archon/issues/1062)) ([736c724](https://github.com/archetech/archon/commit/736c724c8b5e68bb391c134248bb706793f1fed0)), closes [#1054](https://github.com/archetech/archon/issues/1054)
* **cli:** Stop printing Lightning keys to stdout ([#998](https://github.com/archetech/archon/issues/998)) ([bb65ea8](https://github.com/archetech/archon/commit/bb65ea8562c916859e4e9e3669dfa57c68256564)), closes [#978](https://github.com/archetech/archon/issues/978)
* **didcomm:** accept deliveries from spec-following DIDComm senders ([#1415](https://github.com/archetech/archon/issues/1415)) ([f9f7e4d](https://github.com/archetech/archon/commit/f9f7e4d57ab2c76fb5058817d11cd4953ec59a28)), closes [#1414](https://github.com/archetech/archon/issues/1414)
* **didcomm:** resolve did:peer:4 locally and route via a mediator DID uri ([#1470](https://github.com/archetech/archon/issues/1470)) ([a28ab3b](https://github.com/archetech/archon/commit/a28ab3bd63b7fa6a50da5e2ad6292af6d9327f59)), closes [#1469](https://github.com/archetech/archon/issues/1469)
* **dmail:** Make cc optional, and name the field that was wrong ([#932](https://github.com/archetech/archon/issues/932)) ([7a25724](https://github.com/archetech/archon/commit/7a25724e068fdf044463053f49cb6c28671c6f6a)), closes [#424](https://github.com/archetech/archon/issues/424)
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* **keymaster:** Check the target of remote name lookups, on every path ([#943](https://github.com/archetech/archon/issues/943)) ([fba693b](https://github.com/archetech/archon/commit/fba693bb63d1ed856ce1d2ef5ca3509c7699ed4c)), closes [#252](https://github.com/archetech/archon/issues/252)
* **keymaster:** Make a wallet path mean a path under both backends ([#1074](https://github.com/archetech/archon/issues/1074)) ([93bc05d](https://github.com/archetech/archon/commit/93bc05dcb947d67f0be1f3e58ccb4fd3c3b69c6b)), closes [#1073](https://github.com/archetech/archon/issues/1073)
* **keymaster:** make Python challenge responses interoperable with TypeScript ([#1301](https://github.com/archetech/archon/issues/1301)) ([1fd01da](https://github.com/archetech/archon/commit/1fd01daa98b00a6ac490ada9207758b6c3e2f02a)), closes [#1300](https://github.com/archetech/archon/issues/1300)
* **keymaster:** Make the HD-key cache and its identity one value ([#1056](https://github.com/archetech/archon/issues/1056)) ([87dc98e](https://github.com/archetech/archon/commit/87dc98e0fea5e2a4fd2ad987e303ef206220bdd8)), closes [#1052](https://github.com/archetech/archon/issues/1052)
* **keymaster:** Make wallet creation a decision, not a side effect of reading ([#1050](https://github.com/archetech/archon/issues/1050)) ([2890125](https://github.com/archetech/archon/commit/2890125ed2fac4c908c30d1a897caccfc78c5807)), closes [#1037](https://github.com/archetech/archon/issues/1037) [#1037](https://github.com/archetech/archon/issues/1037) [#1051](https://github.com/archetech/archon/issues/1051)
* **keymaster:** narrow chrome.storage value instead of trusting its type ([#860](https://github.com/archetech/archon/issues/860)) ([01b4cba](https://github.com/archetech/archon/commit/01b4cbaf2b78aa114cb139846711d33edcebcb5d))
* Name the relationship an operation exercises, and the suite it signs under ([#1129](https://github.com/archetech/archon/issues/1129)) ([5d3d22b](https://github.com/archetech/archon/commit/5d3d22b435b0b11e6ad574a3965b2d82b95af0bc)), closes [#20](https://github.com/archetech/archon/issues/20) [#1127](https://github.com/archetech/archon/issues/1127)
* re-derive HD key when saving a different wallet than the cache ([#733](https://github.com/archetech/archon/issues/733)) ([#757](https://github.com/archetech/archon/issues/757)) ([8181fa8](https://github.com/archetech/archon/commit/8181fa8841b2c918fb905440e4291cba795048c1))
* read DIDComm mailbox via the local gateway, not the public endpoint ([#646](https://github.com/archetech/archon/issues/646)) ([f109c41](https://github.com/archetech/archon/commit/f109c410840a5a15a43b953ea7f3bb6fd647e3f3))
* route server Keymaster through Drawbridge for DIDComm ([#696](https://github.com/archetech/archon/issues/696)) ([41d82d3](https://github.com/archetech/archon/commit/41d82d3f8e9b7da7f703f30b987f856fc6fadfd2))
* send binary responses for image/file API routes ([#444](https://github.com/archetech/archon/issues/444)) ([3317c72](https://github.com/archetech/archon/commit/3317c7210f041fa84097a1a9efac377cb1942b00))
* **services:** Make a failed startup fatal instead of a logged line ([#1057](https://github.com/archetech/archon/issues/1057)) ([59ce2bf](https://github.com/archetech/archon/commit/59ce2bf44da8ebdef629aebb0a1c97b458756f1a)), closes [#1048](https://github.com/archetech/archon/issues/1048) [#1050](https://github.com/archetech/archon/issues/1050) [#1053](https://github.com/archetech/archon/issues/1053)
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))
* **test:** Typecheck tests in CI, and clear the 416 errors hiding there ([#924](https://github.com/archetech/archon/issues/924)) ([2750660](https://github.com/archetech/archon/commit/2750660081e6cda26dfef43def1a20f7b523b6fd)), closes [#923](https://github.com/archetech/archon/issues/923) [#922](https://github.com/archetech/archon/issues/922)


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add CLI command to list supported registries ([#576](https://github.com/archetech/archon/issues/576)) ([e3debcf](https://github.com/archetech/archon/commit/e3debcf9b24396f9edc498e4fa9765692e001fa6))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add guided Keymaster installer ([#259](https://github.com/archetech/archon/issues/259)) ([8f139d4](https://github.com/archetech/archon/commit/8f139d4280adbe6f9575ad56f516d9814f04aea0))
* Add keymaster address CLI commands ([#378](https://github.com/archetech/archon/issues/378)) ([35dc407](https://github.com/archetech/archon/commit/35dc407f6d6c45fd0b9293f31218667d7d212f33))
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Bind the proof configuration into DID operation proofs ([#1127](https://github.com/archetech/archon/issues/1127)) ([a2c894e](https://github.com/archetech/archon/commit/a2c894e95bd370a0a06ddc8a260d56b3903c6a78)), closes [#1085](https://github.com/archetech/archon/issues/1085) [#1087](https://github.com/archetech/archon/issues/1087)
* **cli:** Ask for the wallet passphrase instead of teaching people to export it ([#1071](https://github.com/archetech/archon/issues/1071)) ([cbb90cb](https://github.com/archetech/archon/commit/cbb90cb2cc83de21708417b7c7efb7cb758aabea)), closes [#977](https://github.com/archetech/archon/issues/977) [#1054](https://github.com/archetech/archon/issues/1054)
* **cli:** Keep the wallet where the CLI can find it from any directory ([#1072](https://github.com/archetech/archon/issues/1072)) ([e5c8189](https://github.com/archetech/archon/commit/e5c8189558ff538af6afb963cf300defe63d3cb9)), closes [#980](https://github.com/archetech/archon/issues/980) [#980](https://github.com/archetech/archon/issues/980)
* **config:** Move the wallet passphrase to ARCHON_PASSPHRASE everywhere ([#1070](https://github.com/archetech/archon/issues/1070)) ([42e4db9](https://github.com/archetech/archon/commit/42e4db9b7890c6f1e53432020a519db6ec02804e)), closes [#1020](https://github.com/archetech/archon/issues/1020)
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* DIDComm Phase 8 — route all sends through the service (Tor egress) ([#643](https://github.com/archetech/archon/issues/643)) ([7110f42](https://github.com/archetech/archon/commit/7110f4210d5c8bae85a02d99ec2d72497072b42e)), closes [#644](https://github.com/archetech/archon/issues/644)
* **didcomm:** Credential exchange over DIDComm (issue-credential 3.0) ([#919](https://github.com/archetech/archon/issues/919)) ([fce46f8](https://github.com/archetech/archon/commit/fce46f8d76f90f2614c1b05558b01c6a6d3a6848)), closes [#905](https://github.com/archetech/archon/issues/905) [#920](https://github.com/archetech/archon/issues/920)
* **didcomm:** resolve did:peer:2 locally for DIDComm ([#1418](https://github.com/archetech/archon/issues/1418)) ([3433cc8](https://github.com/archetech/archon/commit/3433cc8889cc55ce6806b6c3894e12783053bc02)), closes [#1416](https://github.com/archetech/archon/issues/1416)
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **keymaster:** add DID document check and repair commands ([#1259](https://github.com/archetech/archon/issues/1259)) ([8ba7113](https://github.com/archetech/archon/commit/8ba711342237b49bd072131dd28a1c230f1cb9c4))
* **keymaster:** Credentials other DID methods can verify ([#1085](https://github.com/archetech/archon/issues/1085)) ([d6eb9a0](https://github.com/archetech/archon/commit/d6eb9a05caf9c41733643f9a8fe73f86a495b4b2)), closes [#key-agreement-1](https://github.com/archetech/archon/issues/key-agreement-1) [#key-1](https://github.com/archetech/archon/issues/key-1) [#1052](https://github.com/archetech/archon/issues/1052) [123#key-1](https://github.com/123/issues/key-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1)
* **keymaster:** Let a credential name the asset that holds it ([#948](https://github.com/archetech/archon/issues/948)) ([6c92ce0](https://github.com/archetech/archon/commit/6c92ce0ad3a1441d11275f6f15c7ccd48dd4e2a5)), closes [#108](https://github.com/archetech/archon/issues/108)
* **keymaster:** Let a user publish the assertion key ([#1102](https://github.com/archetech/archon/issues/1102)) ([e76cab3](https://github.com/archetech/archon/commit/e76cab37adb8e65bda1dd5f7bd6cb55763958b8f)), closes [#1085](https://github.com/archetech/archon/issues/1085)
* **keymaster:** support historical verification of credential responses ([#1299](https://github.com/archetech/archon/issues/1299)) ([79b6606](https://github.com/archetech/archon/commit/79b660620ed0e5576337afbf63145b7f8609fd6a)), closes [#1290](https://github.com/archetech/archon/issues/1290) [#1300](https://github.com/archetech/archon/issues/1300)
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* node capability manifest + client gating for optional services (Option C) ([#648](https://github.com/archetech/archon/issues/648)) ([1cec3d1](https://github.com/archetech/archon/commit/1cec3d1fc57e3327ff94a66c2afb435366cba3d4))
* Publish addresses with optional Herald email service ([#491](https://github.com/archetech/archon/issues/491)) ([11938bd](https://github.com/archetech/archon/commit/11938bdfc12f3edad201f21b5fb16c26328de02d))
* **python-cli:** Open the same SQLite wallet the TypeScript CLI does ([#1076](https://github.com/archetech/archon/issues/1076)) ([5da2722](https://github.com/archetech/archon/commit/5da27225c7e4a81376bcaa64f11e64d00ae864d7)), closes [#1072](https://github.com/archetech/archon/issues/1072) [#1075](https://github.com/archetech/archon/issues/1075)
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Rename user-facing URL labels to Node URL ([#260](https://github.com/archetech/archon/issues/260)) ([5b5082c](https://github.com/archetech/archon/commit/5b5082cf5360edf29973e80b9e37a6190cace57a))
* Separate acknowledging DIDComm messages from retrieving them ([#884](https://github.com/archetech/archon/issues/884)) ([56d095a](https://github.com/archetech/archon/commit/56d095a554093a6612dd5f7f212ddc3a24c1b848)), closes [#883](https://github.com/archetech/archon/issues/883)
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* Update identity views across client apps ([#379](https://github.com/archetech/archon/issues/379)) ([4944281](https://github.com/archetech/archon/commit/49442810dd08a0b6e36221fbc93ccb0d89ca9f13))
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))
* **wallet:** DIDComm messaging in the wallets ([#901](https://github.com/archetech/archon/issues/901)) ([befd33c](https://github.com/archetech/archon/commit/befd33c7df0eee64d5f39ec94c7034ff7373a9db)), closes [#646](https://github.com/archetech/archon/issues/646)



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





# [0.8.0](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.8.0) (2026-10-30)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Check zap status in CLI ([#255](https://github.com/archetech/archon/issues/255)) ([634196a](https://github.com/archetech/archon/commit/634196a8e6a627bcf49b11a568be8a363eb18bc2))
* **cli:** Exit non-zero when a command fails ([#1062](https://github.com/archetech/archon/issues/1062)) ([736c724](https://github.com/archetech/archon/commit/736c724c8b5e68bb391c134248bb706793f1fed0)), closes [#1054](https://github.com/archetech/archon/issues/1054)
* **cli:** Stop printing Lightning keys to stdout ([#998](https://github.com/archetech/archon/issues/998)) ([bb65ea8](https://github.com/archetech/archon/commit/bb65ea8562c916859e4e9e3669dfa57c68256564)), closes [#978](https://github.com/archetech/archon/issues/978)
* **didcomm:** accept deliveries from spec-following DIDComm senders ([#1415](https://github.com/archetech/archon/issues/1415)) ([f9f7e4d](https://github.com/archetech/archon/commit/f9f7e4d57ab2c76fb5058817d11cd4953ec59a28)), closes [#1414](https://github.com/archetech/archon/issues/1414)
* **didcomm:** resolve did:peer:4 locally and route via a mediator DID uri ([#1470](https://github.com/archetech/archon/issues/1470)) ([a28ab3b](https://github.com/archetech/archon/commit/a28ab3bd63b7fa6a50da5e2ad6292af6d9327f59)), closes [#1469](https://github.com/archetech/archon/issues/1469)
* **dmail:** Make cc optional, and name the field that was wrong ([#932](https://github.com/archetech/archon/issues/932)) ([7a25724](https://github.com/archetech/archon/commit/7a25724e068fdf044463053f49cb6c28671c6f6a)), closes [#424](https://github.com/archetech/archon/issues/424)
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* **keymaster:** Check the target of remote name lookups, on every path ([#943](https://github.com/archetech/archon/issues/943)) ([fba693b](https://github.com/archetech/archon/commit/fba693bb63d1ed856ce1d2ef5ca3509c7699ed4c)), closes [#252](https://github.com/archetech/archon/issues/252)
* **keymaster:** Make a wallet path mean a path under both backends ([#1074](https://github.com/archetech/archon/issues/1074)) ([93bc05d](https://github.com/archetech/archon/commit/93bc05dcb947d67f0be1f3e58ccb4fd3c3b69c6b)), closes [#1073](https://github.com/archetech/archon/issues/1073)
* **keymaster:** make Python challenge responses interoperable with TypeScript ([#1301](https://github.com/archetech/archon/issues/1301)) ([1fd01da](https://github.com/archetech/archon/commit/1fd01daa98b00a6ac490ada9207758b6c3e2f02a)), closes [#1300](https://github.com/archetech/archon/issues/1300)
* **keymaster:** Make the HD-key cache and its identity one value ([#1056](https://github.com/archetech/archon/issues/1056)) ([87dc98e](https://github.com/archetech/archon/commit/87dc98e0fea5e2a4fd2ad987e303ef206220bdd8)), closes [#1052](https://github.com/archetech/archon/issues/1052)
* **keymaster:** Make wallet creation a decision, not a side effect of reading ([#1050](https://github.com/archetech/archon/issues/1050)) ([2890125](https://github.com/archetech/archon/commit/2890125ed2fac4c908c30d1a897caccfc78c5807)), closes [#1037](https://github.com/archetech/archon/issues/1037) [#1037](https://github.com/archetech/archon/issues/1037) [#1051](https://github.com/archetech/archon/issues/1051)
* **keymaster:** narrow chrome.storage value instead of trusting its type ([#860](https://github.com/archetech/archon/issues/860)) ([01b4cba](https://github.com/archetech/archon/commit/01b4cbaf2b78aa114cb139846711d33edcebcb5d))
* Name the relationship an operation exercises, and the suite it signs under ([#1129](https://github.com/archetech/archon/issues/1129)) ([5d3d22b](https://github.com/archetech/archon/commit/5d3d22b435b0b11e6ad574a3965b2d82b95af0bc)), closes [#20](https://github.com/archetech/archon/issues/20) [#1127](https://github.com/archetech/archon/issues/1127)
* re-derive HD key when saving a different wallet than the cache ([#733](https://github.com/archetech/archon/issues/733)) ([#757](https://github.com/archetech/archon/issues/757)) ([8181fa8](https://github.com/archetech/archon/commit/8181fa8841b2c918fb905440e4291cba795048c1))
* read DIDComm mailbox via the local gateway, not the public endpoint ([#646](https://github.com/archetech/archon/issues/646)) ([f109c41](https://github.com/archetech/archon/commit/f109c410840a5a15a43b953ea7f3bb6fd647e3f3))
* route server Keymaster through Drawbridge for DIDComm ([#696](https://github.com/archetech/archon/issues/696)) ([41d82d3](https://github.com/archetech/archon/commit/41d82d3f8e9b7da7f703f30b987f856fc6fadfd2))
* send binary responses for image/file API routes ([#444](https://github.com/archetech/archon/issues/444)) ([3317c72](https://github.com/archetech/archon/commit/3317c7210f041fa84097a1a9efac377cb1942b00))
* **services:** Make a failed startup fatal instead of a logged line ([#1057](https://github.com/archetech/archon/issues/1057)) ([59ce2bf](https://github.com/archetech/archon/commit/59ce2bf44da8ebdef629aebb0a1c97b458756f1a)), closes [#1048](https://github.com/archetech/archon/issues/1048) [#1050](https://github.com/archetech/archon/issues/1050) [#1053](https://github.com/archetech/archon/issues/1053)
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))
* **test:** Typecheck tests in CI, and clear the 416 errors hiding there ([#924](https://github.com/archetech/archon/issues/924)) ([2750660](https://github.com/archetech/archon/commit/2750660081e6cda26dfef43def1a20f7b523b6fd)), closes [#923](https://github.com/archetech/archon/issues/923) [#922](https://github.com/archetech/archon/issues/922)


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add CLI command to list supported registries ([#576](https://github.com/archetech/archon/issues/576)) ([e3debcf](https://github.com/archetech/archon/commit/e3debcf9b24396f9edc498e4fa9765692e001fa6))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add guided Keymaster installer ([#259](https://github.com/archetech/archon/issues/259)) ([8f139d4](https://github.com/archetech/archon/commit/8f139d4280adbe6f9575ad56f516d9814f04aea0))
* Add keymaster address CLI commands ([#378](https://github.com/archetech/archon/issues/378)) ([35dc407](https://github.com/archetech/archon/commit/35dc407f6d6c45fd0b9293f31218667d7d212f33))
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Bind the proof configuration into DID operation proofs ([#1127](https://github.com/archetech/archon/issues/1127)) ([a2c894e](https://github.com/archetech/archon/commit/a2c894e95bd370a0a06ddc8a260d56b3903c6a78)), closes [#1085](https://github.com/archetech/archon/issues/1085) [#1087](https://github.com/archetech/archon/issues/1087)
* **cli:** Ask for the wallet passphrase instead of teaching people to export it ([#1071](https://github.com/archetech/archon/issues/1071)) ([cbb90cb](https://github.com/archetech/archon/commit/cbb90cb2cc83de21708417b7c7efb7cb758aabea)), closes [#977](https://github.com/archetech/archon/issues/977) [#1054](https://github.com/archetech/archon/issues/1054)
* **cli:** Keep the wallet where the CLI can find it from any directory ([#1072](https://github.com/archetech/archon/issues/1072)) ([e5c8189](https://github.com/archetech/archon/commit/e5c8189558ff538af6afb963cf300defe63d3cb9)), closes [#980](https://github.com/archetech/archon/issues/980) [#980](https://github.com/archetech/archon/issues/980)
* **config:** Move the wallet passphrase to ARCHON_PASSPHRASE everywhere ([#1070](https://github.com/archetech/archon/issues/1070)) ([42e4db9](https://github.com/archetech/archon/commit/42e4db9b7890c6f1e53432020a519db6ec02804e)), closes [#1020](https://github.com/archetech/archon/issues/1020)
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* DIDComm Phase 8 — route all sends through the service (Tor egress) ([#643](https://github.com/archetech/archon/issues/643)) ([7110f42](https://github.com/archetech/archon/commit/7110f4210d5c8bae85a02d99ec2d72497072b42e)), closes [#644](https://github.com/archetech/archon/issues/644)
* **didcomm:** Credential exchange over DIDComm (issue-credential 3.0) ([#919](https://github.com/archetech/archon/issues/919)) ([fce46f8](https://github.com/archetech/archon/commit/fce46f8d76f90f2614c1b05558b01c6a6d3a6848)), closes [#905](https://github.com/archetech/archon/issues/905) [#920](https://github.com/archetech/archon/issues/920)
* **didcomm:** resolve did:peer:2 locally for DIDComm ([#1418](https://github.com/archetech/archon/issues/1418)) ([3433cc8](https://github.com/archetech/archon/commit/3433cc8889cc55ce6806b6c3894e12783053bc02)), closes [#1416](https://github.com/archetech/archon/issues/1416)
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **keymaster:** add DID document check and repair commands ([#1259](https://github.com/archetech/archon/issues/1259)) ([8ba7113](https://github.com/archetech/archon/commit/8ba711342237b49bd072131dd28a1c230f1cb9c4))
* **keymaster:** Credentials other DID methods can verify ([#1085](https://github.com/archetech/archon/issues/1085)) ([d6eb9a0](https://github.com/archetech/archon/commit/d6eb9a05caf9c41733643f9a8fe73f86a495b4b2)), closes [#key-agreement-1](https://github.com/archetech/archon/issues/key-agreement-1) [#key-1](https://github.com/archetech/archon/issues/key-1) [#1052](https://github.com/archetech/archon/issues/1052) [123#key-1](https://github.com/123/issues/key-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1)
* **keymaster:** Let a credential name the asset that holds it ([#948](https://github.com/archetech/archon/issues/948)) ([6c92ce0](https://github.com/archetech/archon/commit/6c92ce0ad3a1441d11275f6f15c7ccd48dd4e2a5)), closes [#108](https://github.com/archetech/archon/issues/108)
* **keymaster:** Let a user publish the assertion key ([#1102](https://github.com/archetech/archon/issues/1102)) ([e76cab3](https://github.com/archetech/archon/commit/e76cab37adb8e65bda1dd5f7bd6cb55763958b8f)), closes [#1085](https://github.com/archetech/archon/issues/1085)
* **keymaster:** support historical verification of credential responses ([#1299](https://github.com/archetech/archon/issues/1299)) ([79b6606](https://github.com/archetech/archon/commit/79b660620ed0e5576337afbf63145b7f8609fd6a)), closes [#1290](https://github.com/archetech/archon/issues/1290) [#1300](https://github.com/archetech/archon/issues/1300)
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* node capability manifest + client gating for optional services (Option C) ([#648](https://github.com/archetech/archon/issues/648)) ([1cec3d1](https://github.com/archetech/archon/commit/1cec3d1fc57e3327ff94a66c2afb435366cba3d4))
* Publish addresses with optional Herald email service ([#491](https://github.com/archetech/archon/issues/491)) ([11938bd](https://github.com/archetech/archon/commit/11938bdfc12f3edad201f21b5fb16c26328de02d))
* **python-cli:** Open the same SQLite wallet the TypeScript CLI does ([#1076](https://github.com/archetech/archon/issues/1076)) ([5da2722](https://github.com/archetech/archon/commit/5da27225c7e4a81376bcaa64f11e64d00ae864d7)), closes [#1072](https://github.com/archetech/archon/issues/1072) [#1075](https://github.com/archetech/archon/issues/1075)
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Rename user-facing URL labels to Node URL ([#260](https://github.com/archetech/archon/issues/260)) ([5b5082c](https://github.com/archetech/archon/commit/5b5082cf5360edf29973e80b9e37a6190cace57a))
* Separate acknowledging DIDComm messages from retrieving them ([#884](https://github.com/archetech/archon/issues/884)) ([56d095a](https://github.com/archetech/archon/commit/56d095a554093a6612dd5f7f212ddc3a24c1b848)), closes [#883](https://github.com/archetech/archon/issues/883)
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* Update identity views across client apps ([#379](https://github.com/archetech/archon/issues/379)) ([4944281](https://github.com/archetech/archon/commit/49442810dd08a0b6e36221fbc93ccb0d89ca9f13))
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))
* **wallet:** DIDComm messaging in the wallets ([#901](https://github.com/archetech/archon/issues/901)) ([befd33c](https://github.com/archetech/archon/commit/befd33c7df0eee64d5f39ec94c7034ff7373a9db)), closes [#646](https://github.com/archetech/archon/issues/646)



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





# [0.7.0](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.7.0) (2026-09-24)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Check zap status in CLI ([#255](https://github.com/archetech/archon/issues/255)) ([634196a](https://github.com/archetech/archon/commit/634196a8e6a627bcf49b11a568be8a363eb18bc2))
* **cli:** Exit non-zero when a command fails ([#1062](https://github.com/archetech/archon/issues/1062)) ([736c724](https://github.com/archetech/archon/commit/736c724c8b5e68bb391c134248bb706793f1fed0)), closes [#1054](https://github.com/archetech/archon/issues/1054)
* **cli:** Stop printing Lightning keys to stdout ([#998](https://github.com/archetech/archon/issues/998)) ([bb65ea8](https://github.com/archetech/archon/commit/bb65ea8562c916859e4e9e3669dfa57c68256564)), closes [#978](https://github.com/archetech/archon/issues/978)
* **dmail:** Make cc optional, and name the field that was wrong ([#932](https://github.com/archetech/archon/issues/932)) ([7a25724](https://github.com/archetech/archon/commit/7a25724e068fdf044463053f49cb6c28671c6f6a)), closes [#424](https://github.com/archetech/archon/issues/424)
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* **keymaster:** Check the target of remote name lookups, on every path ([#943](https://github.com/archetech/archon/issues/943)) ([fba693b](https://github.com/archetech/archon/commit/fba693bb63d1ed856ce1d2ef5ca3509c7699ed4c)), closes [#252](https://github.com/archetech/archon/issues/252)
* **keymaster:** Make a wallet path mean a path under both backends ([#1074](https://github.com/archetech/archon/issues/1074)) ([93bc05d](https://github.com/archetech/archon/commit/93bc05dcb947d67f0be1f3e58ccb4fd3c3b69c6b)), closes [#1073](https://github.com/archetech/archon/issues/1073)
* **keymaster:** Make the HD-key cache and its identity one value ([#1056](https://github.com/archetech/archon/issues/1056)) ([87dc98e](https://github.com/archetech/archon/commit/87dc98e0fea5e2a4fd2ad987e303ef206220bdd8)), closes [#1052](https://github.com/archetech/archon/issues/1052)
* **keymaster:** Make wallet creation a decision, not a side effect of reading ([#1050](https://github.com/archetech/archon/issues/1050)) ([2890125](https://github.com/archetech/archon/commit/2890125ed2fac4c908c30d1a897caccfc78c5807)), closes [#1037](https://github.com/archetech/archon/issues/1037) [#1037](https://github.com/archetech/archon/issues/1037) [#1051](https://github.com/archetech/archon/issues/1051)
* **keymaster:** narrow chrome.storage value instead of trusting its type ([#860](https://github.com/archetech/archon/issues/860)) ([01b4cba](https://github.com/archetech/archon/commit/01b4cbaf2b78aa114cb139846711d33edcebcb5d))
* Name the relationship an operation exercises, and the suite it signs under ([#1129](https://github.com/archetech/archon/issues/1129)) ([5d3d22b](https://github.com/archetech/archon/commit/5d3d22b435b0b11e6ad574a3965b2d82b95af0bc)), closes [#20](https://github.com/archetech/archon/issues/20) [#1127](https://github.com/archetech/archon/issues/1127)
* re-derive HD key when saving a different wallet than the cache ([#733](https://github.com/archetech/archon/issues/733)) ([#757](https://github.com/archetech/archon/issues/757)) ([8181fa8](https://github.com/archetech/archon/commit/8181fa8841b2c918fb905440e4291cba795048c1))
* read DIDComm mailbox via the local gateway, not the public endpoint ([#646](https://github.com/archetech/archon/issues/646)) ([f109c41](https://github.com/archetech/archon/commit/f109c410840a5a15a43b953ea7f3bb6fd647e3f3))
* route server Keymaster through Drawbridge for DIDComm ([#696](https://github.com/archetech/archon/issues/696)) ([41d82d3](https://github.com/archetech/archon/commit/41d82d3f8e9b7da7f703f30b987f856fc6fadfd2))
* send binary responses for image/file API routes ([#444](https://github.com/archetech/archon/issues/444)) ([3317c72](https://github.com/archetech/archon/commit/3317c7210f041fa84097a1a9efac377cb1942b00))
* **services:** Make a failed startup fatal instead of a logged line ([#1057](https://github.com/archetech/archon/issues/1057)) ([59ce2bf](https://github.com/archetech/archon/commit/59ce2bf44da8ebdef629aebb0a1c97b458756f1a)), closes [#1048](https://github.com/archetech/archon/issues/1048) [#1050](https://github.com/archetech/archon/issues/1050) [#1053](https://github.com/archetech/archon/issues/1053)
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))
* **test:** Typecheck tests in CI, and clear the 416 errors hiding there ([#924](https://github.com/archetech/archon/issues/924)) ([2750660](https://github.com/archetech/archon/commit/2750660081e6cda26dfef43def1a20f7b523b6fd)), closes [#923](https://github.com/archetech/archon/issues/923) [#922](https://github.com/archetech/archon/issues/922)


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add CLI command to list supported registries ([#576](https://github.com/archetech/archon/issues/576)) ([e3debcf](https://github.com/archetech/archon/commit/e3debcf9b24396f9edc498e4fa9765692e001fa6))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add guided Keymaster installer ([#259](https://github.com/archetech/archon/issues/259)) ([8f139d4](https://github.com/archetech/archon/commit/8f139d4280adbe6f9575ad56f516d9814f04aea0))
* Add keymaster address CLI commands ([#378](https://github.com/archetech/archon/issues/378)) ([35dc407](https://github.com/archetech/archon/commit/35dc407f6d6c45fd0b9293f31218667d7d212f33))
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Bind the proof configuration into DID operation proofs ([#1127](https://github.com/archetech/archon/issues/1127)) ([a2c894e](https://github.com/archetech/archon/commit/a2c894e95bd370a0a06ddc8a260d56b3903c6a78)), closes [#1085](https://github.com/archetech/archon/issues/1085) [#1087](https://github.com/archetech/archon/issues/1087)
* **cli:** Ask for the wallet passphrase instead of teaching people to export it ([#1071](https://github.com/archetech/archon/issues/1071)) ([cbb90cb](https://github.com/archetech/archon/commit/cbb90cb2cc83de21708417b7c7efb7cb758aabea)), closes [#977](https://github.com/archetech/archon/issues/977) [#1054](https://github.com/archetech/archon/issues/1054)
* **cli:** Keep the wallet where the CLI can find it from any directory ([#1072](https://github.com/archetech/archon/issues/1072)) ([e5c8189](https://github.com/archetech/archon/commit/e5c8189558ff538af6afb963cf300defe63d3cb9)), closes [#980](https://github.com/archetech/archon/issues/980) [#980](https://github.com/archetech/archon/issues/980)
* **config:** Move the wallet passphrase to ARCHON_PASSPHRASE everywhere ([#1070](https://github.com/archetech/archon/issues/1070)) ([42e4db9](https://github.com/archetech/archon/commit/42e4db9b7890c6f1e53432020a519db6ec02804e)), closes [#1020](https://github.com/archetech/archon/issues/1020)
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* DIDComm Phase 8 — route all sends through the service (Tor egress) ([#643](https://github.com/archetech/archon/issues/643)) ([7110f42](https://github.com/archetech/archon/commit/7110f4210d5c8bae85a02d99ec2d72497072b42e)), closes [#644](https://github.com/archetech/archon/issues/644)
* **didcomm:** Credential exchange over DIDComm (issue-credential 3.0) ([#919](https://github.com/archetech/archon/issues/919)) ([fce46f8](https://github.com/archetech/archon/commit/fce46f8d76f90f2614c1b05558b01c6a6d3a6848)), closes [#905](https://github.com/archetech/archon/issues/905) [#920](https://github.com/archetech/archon/issues/920)
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **keymaster:** add DID document check and repair commands ([#1259](https://github.com/archetech/archon/issues/1259)) ([8ba7113](https://github.com/archetech/archon/commit/8ba711342237b49bd072131dd28a1c230f1cb9c4))
* **keymaster:** Credentials other DID methods can verify ([#1085](https://github.com/archetech/archon/issues/1085)) ([d6eb9a0](https://github.com/archetech/archon/commit/d6eb9a05caf9c41733643f9a8fe73f86a495b4b2)), closes [#key-agreement-1](https://github.com/archetech/archon/issues/key-agreement-1) [#key-1](https://github.com/archetech/archon/issues/key-1) [#1052](https://github.com/archetech/archon/issues/1052) [123#key-1](https://github.com/123/issues/key-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1) [#key-assertion-1](https://github.com/archetech/archon/issues/key-assertion-1)
* **keymaster:** Let a credential name the asset that holds it ([#948](https://github.com/archetech/archon/issues/948)) ([6c92ce0](https://github.com/archetech/archon/commit/6c92ce0ad3a1441d11275f6f15c7ccd48dd4e2a5)), closes [#108](https://github.com/archetech/archon/issues/108)
* **keymaster:** Let a user publish the assertion key ([#1102](https://github.com/archetech/archon/issues/1102)) ([e76cab3](https://github.com/archetech/archon/commit/e76cab37adb8e65bda1dd5f7bd6cb55763958b8f)), closes [#1085](https://github.com/archetech/archon/issues/1085)
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* node capability manifest + client gating for optional services (Option C) ([#648](https://github.com/archetech/archon/issues/648)) ([1cec3d1](https://github.com/archetech/archon/commit/1cec3d1fc57e3327ff94a66c2afb435366cba3d4))
* Publish addresses with optional Herald email service ([#491](https://github.com/archetech/archon/issues/491)) ([11938bd](https://github.com/archetech/archon/commit/11938bdfc12f3edad201f21b5fb16c26328de02d))
* **python-cli:** Open the same SQLite wallet the TypeScript CLI does ([#1076](https://github.com/archetech/archon/issues/1076)) ([5da2722](https://github.com/archetech/archon/commit/5da27225c7e4a81376bcaa64f11e64d00ae864d7)), closes [#1072](https://github.com/archetech/archon/issues/1072) [#1075](https://github.com/archetech/archon/issues/1075)
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Rename user-facing URL labels to Node URL ([#260](https://github.com/archetech/archon/issues/260)) ([5b5082c](https://github.com/archetech/archon/commit/5b5082cf5360edf29973e80b9e37a6190cace57a))
* Separate acknowledging DIDComm messages from retrieving them ([#884](https://github.com/archetech/archon/issues/884)) ([56d095a](https://github.com/archetech/archon/commit/56d095a554093a6612dd5f7f212ddc3a24c1b848)), closes [#883](https://github.com/archetech/archon/issues/883)
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* Update identity views across client apps ([#379](https://github.com/archetech/archon/issues/379)) ([4944281](https://github.com/archetech/archon/commit/49442810dd08a0b6e36221fbc93ccb0d89ca9f13))
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))
* **wallet:** DIDComm messaging in the wallets ([#901](https://github.com/archetech/archon/issues/901)) ([befd33c](https://github.com/archetech/archon/commit/befd33c7df0eee64d5f39ec94c7034ff7373a9db)), closes [#646](https://github.com/archetech/archon/issues/646)



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.6.3](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.6.3) (2026-08-26)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Check zap status in CLI ([#255](https://github.com/archetech/archon/issues/255)) ([634196a](https://github.com/archetech/archon/commit/634196a8e6a627bcf49b11a568be8a363eb18bc2))
* **dmail:** Make cc optional, and name the field that was wrong ([#932](https://github.com/archetech/archon/issues/932)) ([7a25724](https://github.com/archetech/archon/commit/7a25724e068fdf044463053f49cb6c28671c6f6a)), closes [#424](https://github.com/archetech/archon/issues/424)
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* **keymaster:** Check the target of remote name lookups, on every path ([#943](https://github.com/archetech/archon/issues/943)) ([fba693b](https://github.com/archetech/archon/commit/fba693bb63d1ed856ce1d2ef5ca3509c7699ed4c)), closes [#252](https://github.com/archetech/archon/issues/252)
* **keymaster:** narrow chrome.storage value instead of trusting its type ([#860](https://github.com/archetech/archon/issues/860)) ([01b4cba](https://github.com/archetech/archon/commit/01b4cbaf2b78aa114cb139846711d33edcebcb5d))
* re-derive HD key when saving a different wallet than the cache ([#733](https://github.com/archetech/archon/issues/733)) ([#757](https://github.com/archetech/archon/issues/757)) ([8181fa8](https://github.com/archetech/archon/commit/8181fa8841b2c918fb905440e4291cba795048c1))
* read DIDComm mailbox via the local gateway, not the public endpoint ([#646](https://github.com/archetech/archon/issues/646)) ([f109c41](https://github.com/archetech/archon/commit/f109c410840a5a15a43b953ea7f3bb6fd647e3f3))
* route server Keymaster through Drawbridge for DIDComm ([#696](https://github.com/archetech/archon/issues/696)) ([41d82d3](https://github.com/archetech/archon/commit/41d82d3f8e9b7da7f703f30b987f856fc6fadfd2))
* send binary responses for image/file API routes ([#444](https://github.com/archetech/archon/issues/444)) ([3317c72](https://github.com/archetech/archon/commit/3317c7210f041fa84097a1a9efac377cb1942b00))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))
* **test:** Typecheck tests in CI, and clear the 416 errors hiding there ([#924](https://github.com/archetech/archon/issues/924)) ([2750660](https://github.com/archetech/archon/commit/2750660081e6cda26dfef43def1a20f7b523b6fd)), closes [#923](https://github.com/archetech/archon/issues/923) [#922](https://github.com/archetech/archon/issues/922)


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add CLI command to list supported registries ([#576](https://github.com/archetech/archon/issues/576)) ([e3debcf](https://github.com/archetech/archon/commit/e3debcf9b24396f9edc498e4fa9765692e001fa6))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add guided Keymaster installer ([#259](https://github.com/archetech/archon/issues/259)) ([8f139d4](https://github.com/archetech/archon/commit/8f139d4280adbe6f9575ad56f516d9814f04aea0))
* Add keymaster address CLI commands ([#378](https://github.com/archetech/archon/issues/378)) ([35dc407](https://github.com/archetech/archon/commit/35dc407f6d6c45fd0b9293f31218667d7d212f33))
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* DIDComm Phase 8 — route all sends through the service (Tor egress) ([#643](https://github.com/archetech/archon/issues/643)) ([7110f42](https://github.com/archetech/archon/commit/7110f4210d5c8bae85a02d99ec2d72497072b42e)), closes [#644](https://github.com/archetech/archon/issues/644)
* **didcomm:** Credential exchange over DIDComm (issue-credential 3.0) ([#919](https://github.com/archetech/archon/issues/919)) ([fce46f8](https://github.com/archetech/archon/commit/fce46f8d76f90f2614c1b05558b01c6a6d3a6848)), closes [#905](https://github.com/archetech/archon/issues/905) [#920](https://github.com/archetech/archon/issues/920)
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* **keymaster:** Let a credential name the asset that holds it ([#948](https://github.com/archetech/archon/issues/948)) ([6c92ce0](https://github.com/archetech/archon/commit/6c92ce0ad3a1441d11275f6f15c7ccd48dd4e2a5)), closes [#108](https://github.com/archetech/archon/issues/108)
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* node capability manifest + client gating for optional services (Option C) ([#648](https://github.com/archetech/archon/issues/648)) ([1cec3d1](https://github.com/archetech/archon/commit/1cec3d1fc57e3327ff94a66c2afb435366cba3d4))
* Publish addresses with optional Herald email service ([#491](https://github.com/archetech/archon/issues/491)) ([11938bd](https://github.com/archetech/archon/commit/11938bdfc12f3edad201f21b5fb16c26328de02d))
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Rename user-facing URL labels to Node URL ([#260](https://github.com/archetech/archon/issues/260)) ([5b5082c](https://github.com/archetech/archon/commit/5b5082cf5360edf29973e80b9e37a6190cace57a))
* Separate acknowledging DIDComm messages from retrieving them ([#884](https://github.com/archetech/archon/issues/884)) ([56d095a](https://github.com/archetech/archon/commit/56d095a554093a6612dd5f7f212ddc3a24c1b848)), closes [#883](https://github.com/archetech/archon/issues/883)
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* Update identity views across client apps ([#379](https://github.com/archetech/archon/issues/379)) ([4944281](https://github.com/archetech/archon/commit/49442810dd08a0b6e36221fbc93ccb0d89ca9f13))
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))
* **wallet:** DIDComm messaging in the wallets ([#901](https://github.com/archetech/archon/issues/901)) ([befd33c](https://github.com/archetech/archon/commit/befd33c7df0eee64d5f39ec94c7034ff7373a9db)), closes [#646](https://github.com/archetech/archon/issues/646)



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.6.2](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.6.2) (2026-07-31)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Check zap status in CLI ([#255](https://github.com/archetech/archon/issues/255)) ([634196a](https://github.com/archetech/archon/commit/634196a8e6a627bcf49b11a568be8a363eb18bc2))
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* re-derive HD key when saving a different wallet than the cache ([#733](https://github.com/archetech/archon/issues/733)) ([#757](https://github.com/archetech/archon/issues/757)) ([8181fa8](https://github.com/archetech/archon/commit/8181fa8841b2c918fb905440e4291cba795048c1))
* read DIDComm mailbox via the local gateway, not the public endpoint ([#646](https://github.com/archetech/archon/issues/646)) ([f109c41](https://github.com/archetech/archon/commit/f109c410840a5a15a43b953ea7f3bb6fd647e3f3))
* route server Keymaster through Drawbridge for DIDComm ([#696](https://github.com/archetech/archon/issues/696)) ([41d82d3](https://github.com/archetech/archon/commit/41d82d3f8e9b7da7f703f30b987f856fc6fadfd2))
* send binary responses for image/file API routes ([#444](https://github.com/archetech/archon/issues/444)) ([3317c72](https://github.com/archetech/archon/commit/3317c7210f041fa84097a1a9efac377cb1942b00))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add CLI command to list supported registries ([#576](https://github.com/archetech/archon/issues/576)) ([e3debcf](https://github.com/archetech/archon/commit/e3debcf9b24396f9edc498e4fa9765692e001fa6))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add guided Keymaster installer ([#259](https://github.com/archetech/archon/issues/259)) ([8f139d4](https://github.com/archetech/archon/commit/8f139d4280adbe6f9575ad56f516d9814f04aea0))
* Add keymaster address CLI commands ([#378](https://github.com/archetech/archon/issues/378)) ([35dc407](https://github.com/archetech/archon/commit/35dc407f6d6c45fd0b9293f31218667d7d212f33))
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* DIDComm Phase 8 — route all sends through the service (Tor egress) ([#643](https://github.com/archetech/archon/issues/643)) ([7110f42](https://github.com/archetech/archon/commit/7110f4210d5c8bae85a02d99ec2d72497072b42e)), closes [#644](https://github.com/archetech/archon/issues/644)
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* node capability manifest + client gating for optional services (Option C) ([#648](https://github.com/archetech/archon/issues/648)) ([1cec3d1](https://github.com/archetech/archon/commit/1cec3d1fc57e3327ff94a66c2afb435366cba3d4))
* Publish addresses with optional Herald email service ([#491](https://github.com/archetech/archon/issues/491)) ([11938bd](https://github.com/archetech/archon/commit/11938bdfc12f3edad201f21b5fb16c26328de02d))
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Rename user-facing URL labels to Node URL ([#260](https://github.com/archetech/archon/issues/260)) ([5b5082c](https://github.com/archetech/archon/commit/5b5082cf5360edf29973e80b9e37a6190cace57a))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* Update identity views across client apps ([#379](https://github.com/archetech/archon/issues/379)) ([4944281](https://github.com/archetech/archon/commit/49442810dd08a0b6e36221fbc93ccb0d89ca9f13))
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.6.1](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.6.1) (2026-07-20)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Check zap status in CLI ([#255](https://github.com/archetech/archon/issues/255)) ([634196a](https://github.com/archetech/archon/commit/634196a8e6a627bcf49b11a568be8a363eb18bc2))
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* re-derive HD key when saving a different wallet than the cache ([#733](https://github.com/archetech/archon/issues/733)) ([#757](https://github.com/archetech/archon/issues/757)) ([8181fa8](https://github.com/archetech/archon/commit/8181fa8841b2c918fb905440e4291cba795048c1))
* read DIDComm mailbox via the local gateway, not the public endpoint ([#646](https://github.com/archetech/archon/issues/646)) ([f109c41](https://github.com/archetech/archon/commit/f109c410840a5a15a43b953ea7f3bb6fd647e3f3))
* route server Keymaster through Drawbridge for DIDComm ([#696](https://github.com/archetech/archon/issues/696)) ([41d82d3](https://github.com/archetech/archon/commit/41d82d3f8e9b7da7f703f30b987f856fc6fadfd2))
* send binary responses for image/file API routes ([#444](https://github.com/archetech/archon/issues/444)) ([3317c72](https://github.com/archetech/archon/commit/3317c7210f041fa84097a1a9efac377cb1942b00))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add CLI command to list supported registries ([#576](https://github.com/archetech/archon/issues/576)) ([e3debcf](https://github.com/archetech/archon/commit/e3debcf9b24396f9edc498e4fa9765692e001fa6))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add guided Keymaster installer ([#259](https://github.com/archetech/archon/issues/259)) ([8f139d4](https://github.com/archetech/archon/commit/8f139d4280adbe6f9575ad56f516d9814f04aea0))
* Add keymaster address CLI commands ([#378](https://github.com/archetech/archon/issues/378)) ([35dc407](https://github.com/archetech/archon/commit/35dc407f6d6c45fd0b9293f31218667d7d212f33))
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* DIDComm Phase 8 — route all sends through the service (Tor egress) ([#643](https://github.com/archetech/archon/issues/643)) ([7110f42](https://github.com/archetech/archon/commit/7110f4210d5c8bae85a02d99ec2d72497072b42e)), closes [#644](https://github.com/archetech/archon/issues/644)
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* node capability manifest + client gating for optional services (Option C) ([#648](https://github.com/archetech/archon/issues/648)) ([1cec3d1](https://github.com/archetech/archon/commit/1cec3d1fc57e3327ff94a66c2afb435366cba3d4))
* Publish addresses with optional Herald email service ([#491](https://github.com/archetech/archon/issues/491)) ([11938bd](https://github.com/archetech/archon/commit/11938bdfc12f3edad201f21b5fb16c26328de02d))
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Rename user-facing URL labels to Node URL ([#260](https://github.com/archetech/archon/issues/260)) ([5b5082c](https://github.com/archetech/archon/commit/5b5082cf5360edf29973e80b9e37a6190cace57a))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* Update identity views across client apps ([#379](https://github.com/archetech/archon/issues/379)) ([4944281](https://github.com/archetech/archon/commit/49442810dd08a0b6e36221fbc93ccb0d89ca9f13))
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





# [0.6.0](https://github.com/archetech/archon/compare/@didcid/keymaster@0.5.0...@didcid/keymaster@0.6.0) (2026-06-26)

**Note:** Version bump only for package @didcid/keymaster





# [0.5.0](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.5.0) (2026-06-26)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Check zap status in CLI ([#255](https://github.com/archetech/archon/issues/255)) ([634196a](https://github.com/archetech/archon/commit/634196a8e6a627bcf49b11a568be8a363eb18bc2))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* read DIDComm mailbox via the local gateway, not the public endpoint ([#646](https://github.com/archetech/archon/issues/646)) ([f109c41](https://github.com/archetech/archon/commit/f109c410840a5a15a43b953ea7f3bb6fd647e3f3))
* send binary responses for image/file API routes ([#444](https://github.com/archetech/archon/issues/444)) ([3317c72](https://github.com/archetech/archon/commit/3317c7210f041fa84097a1a9efac377cb1942b00))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add CLI command to list supported registries ([#576](https://github.com/archetech/archon/issues/576)) ([e3debcf](https://github.com/archetech/archon/commit/e3debcf9b24396f9edc498e4fa9765692e001fa6))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add guided Keymaster installer ([#259](https://github.com/archetech/archon/issues/259)) ([8f139d4](https://github.com/archetech/archon/commit/8f139d4280adbe6f9575ad56f516d9814f04aea0))
* Add keymaster address CLI commands ([#378](https://github.com/archetech/archon/issues/378)) ([35dc407](https://github.com/archetech/archon/commit/35dc407f6d6c45fd0b9293f31218667d7d212f33))
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* DIDComm Phase 8 — route all sends through the service (Tor egress) ([#643](https://github.com/archetech/archon/issues/643)) ([7110f42](https://github.com/archetech/archon/commit/7110f4210d5c8bae85a02d99ec2d72497072b42e)), closes [#644](https://github.com/archetech/archon/issues/644)
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* node capability manifest + client gating for optional services (Option C) ([#648](https://github.com/archetech/archon/issues/648)) ([1cec3d1](https://github.com/archetech/archon/commit/1cec3d1fc57e3327ff94a66c2afb435366cba3d4))
* Publish addresses with optional Herald email service ([#491](https://github.com/archetech/archon/issues/491)) ([11938bd](https://github.com/archetech/archon/commit/11938bdfc12f3edad201f21b5fb16c26328de02d))
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Rename user-facing URL labels to Node URL ([#260](https://github.com/archetech/archon/issues/260)) ([5b5082c](https://github.com/archetech/archon/commit/5b5082cf5360edf29973e80b9e37a6190cace57a))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* Update identity views across client apps ([#379](https://github.com/archetech/archon/issues/379)) ([4944281](https://github.com/archetech/archon/commit/49442810dd08a0b6e36221fbc93ccb0d89ca9f13))
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.4.13](https://github.com/archetech/archon/compare/@didcid/keymaster@0.4.12...@didcid/keymaster@0.4.13) (2026-06-06)

**Note:** Version bump only for package @didcid/keymaster





## [0.4.12](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.4.12) (2026-06-06)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Check zap status in CLI ([#255](https://github.com/archetech/archon/issues/255)) ([634196a](https://github.com/archetech/archon/commit/634196a8e6a627bcf49b11a568be8a363eb18bc2))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* send binary responses for image/file API routes ([#444](https://github.com/archetech/archon/issues/444)) ([3317c72](https://github.com/archetech/archon/commit/3317c7210f041fa84097a1a9efac377cb1942b00))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add CLI command to list supported registries ([#576](https://github.com/archetech/archon/issues/576)) ([e3debcf](https://github.com/archetech/archon/commit/e3debcf9b24396f9edc498e4fa9765692e001fa6))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add guided Keymaster installer ([#259](https://github.com/archetech/archon/issues/259)) ([8f139d4](https://github.com/archetech/archon/commit/8f139d4280adbe6f9575ad56f516d9814f04aea0))
* Add keymaster address CLI commands ([#378](https://github.com/archetech/archon/issues/378)) ([35dc407](https://github.com/archetech/archon/commit/35dc407f6d6c45fd0b9293f31218667d7d212f33))
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* Publish addresses with optional Herald email service ([#491](https://github.com/archetech/archon/issues/491)) ([11938bd](https://github.com/archetech/archon/commit/11938bdfc12f3edad201f21b5fb16c26328de02d))
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Rename user-facing URL labels to Node URL ([#260](https://github.com/archetech/archon/issues/260)) ([5b5082c](https://github.com/archetech/archon/commit/5b5082cf5360edf29973e80b9e37a6190cace57a))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* Update identity views across client apps ([#379](https://github.com/archetech/archon/issues/379)) ([4944281](https://github.com/archetech/archon/commit/49442810dd08a0b6e36221fbc93ccb0d89ca9f13))
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.4.11](https://github.com/archetech/archon/compare/@didcid/keymaster@0.4.10...@didcid/keymaster@0.4.11) (2026-05-29)

**Note:** Version bump only for package @didcid/keymaster





## [0.4.10](https://github.com/archetech/archon/compare/@didcid/keymaster@0.4.9...@didcid/keymaster@0.4.10) (2026-05-29)

**Note:** Version bump only for package @didcid/keymaster





## [0.4.9](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.4.9) (2026-05-29)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Check zap status in CLI ([#255](https://github.com/archetech/archon/issues/255)) ([634196a](https://github.com/archetech/archon/commit/634196a8e6a627bcf49b11a568be8a363eb18bc2))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* send binary responses for image/file API routes ([#444](https://github.com/archetech/archon/issues/444)) ([3317c72](https://github.com/archetech/archon/commit/3317c7210f041fa84097a1a9efac377cb1942b00))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add CLI command to list supported registries ([#576](https://github.com/archetech/archon/issues/576)) ([e3debcf](https://github.com/archetech/archon/commit/e3debcf9b24396f9edc498e4fa9765692e001fa6))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add guided Keymaster installer ([#259](https://github.com/archetech/archon/issues/259)) ([8f139d4](https://github.com/archetech/archon/commit/8f139d4280adbe6f9575ad56f516d9814f04aea0))
* Add keymaster address CLI commands ([#378](https://github.com/archetech/archon/issues/378)) ([35dc407](https://github.com/archetech/archon/commit/35dc407f6d6c45fd0b9293f31218667d7d212f33))
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* Publish addresses with optional Herald email service ([#491](https://github.com/archetech/archon/issues/491)) ([11938bd](https://github.com/archetech/archon/commit/11938bdfc12f3edad201f21b5fb16c26328de02d))
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Rename user-facing URL labels to Node URL ([#260](https://github.com/archetech/archon/issues/260)) ([5b5082c](https://github.com/archetech/archon/commit/5b5082cf5360edf29973e80b9e37a6190cace57a))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* Update identity views across client apps ([#379](https://github.com/archetech/archon/issues/379)) ([4944281](https://github.com/archetech/archon/commit/49442810dd08a0b6e36221fbc93ccb0d89ca9f13))
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.4.8](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.4.8) (2026-04-17)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Check zap status in CLI ([#255](https://github.com/archetech/archon/issues/255)) ([634196a](https://github.com/archetech/archon/commit/634196a8e6a627bcf49b11a568be8a363eb18bc2))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* send binary responses for image/file API routes ([#444](https://github.com/archetech/archon/issues/444)) ([3317c72](https://github.com/archetech/archon/commit/3317c7210f041fa84097a1a9efac377cb1942b00))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add guided Keymaster installer ([#259](https://github.com/archetech/archon/issues/259)) ([8f139d4](https://github.com/archetech/archon/commit/8f139d4280adbe6f9575ad56f516d9814f04aea0))
* Add keymaster address CLI commands ([#378](https://github.com/archetech/archon/issues/378)) ([35dc407](https://github.com/archetech/archon/commit/35dc407f6d6c45fd0b9293f31218667d7d212f33))
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Rename user-facing URL labels to Node URL ([#260](https://github.com/archetech/archon/issues/260)) ([5b5082c](https://github.com/archetech/archon/commit/5b5082cf5360edf29973e80b9e37a6190cace57a))
* Store imported nostr nsec in wallet ([#397](https://github.com/archetech/archon/issues/397)) ([7a0a919](https://github.com/archetech/archon/commit/7a0a919f34ba9161dce25eaa528dccf3443840a4))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* Update identity views across client apps ([#379](https://github.com/archetech/archon/issues/379)) ([4944281](https://github.com/archetech/archon/commit/49442810dd08a0b6e36221fbc93ccb0d89ca9f13))
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.4.7](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.4.7) (2026-04-06)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Check zap status in CLI ([#255](https://github.com/archetech/archon/issues/255)) ([634196a](https://github.com/archetech/archon/commit/634196a8e6a627bcf49b11a568be8a363eb18bc2))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))
* Show failed lightning payments ([#376](https://github.com/archetech/archon/issues/376)) ([7d3b24f](https://github.com/archetech/archon/commit/7d3b24faff2cf8a1800143079a3367f2cf1e873e))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add guided Keymaster installer ([#259](https://github.com/archetech/archon/issues/259)) ([8f139d4](https://github.com/archetech/archon/commit/8f139d4280adbe6f9575ad56f516d9814f04aea0))
* Add keymaster address CLI commands ([#378](https://github.com/archetech/archon/issues/378)) ([35dc407](https://github.com/archetech/archon/commit/35dc407f6d6c45fd0b9293f31218667d7d212f33))
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Rename user-facing URL labels to Node URL ([#260](https://github.com/archetech/archon/issues/260)) ([5b5082c](https://github.com/archetech/archon/commit/5b5082cf5360edf29973e80b9e37a6190cace57a))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* Update identity views across client apps ([#379](https://github.com/archetech/archon/issues/379)) ([4944281](https://github.com/archetech/archon/commit/49442810dd08a0b6e36221fbc93ccb0d89ca9f13))
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.4.6](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.4.6) (2026-04-03)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Check zap status in CLI ([#255](https://github.com/archetech/archon/issues/255)) ([634196a](https://github.com/archetech/archon/commit/634196a8e6a627bcf49b11a568be8a363eb18bc2))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add guided Keymaster installer ([#259](https://github.com/archetech/archon/issues/259)) ([8f139d4](https://github.com/archetech/archon/commit/8f139d4280adbe6f9575ad56f516d9814f04aea0))
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Rename user-facing URL labels to Node URL ([#260](https://github.com/archetech/archon/issues/260)) ([5b5082c](https://github.com/archetech/archon/commit/5b5082cf5360edf29973e80b9e37a6190cace57a))
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.4.5](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.4.5) (2026-03-23)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Add remote dmail name resolution ([#251](https://github.com/archetech/archon/issues/251)) ([157b0b0](https://github.com/archetech/archon/commit/157b0b036cf933d4385fa13007967fcc9e170f78))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.4.4](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.4.4) (2026-03-20)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add change-registry command to change a DID's registry ([#194](https://github.com/archetech/archon/issues/194)) ([0d258de](https://github.com/archetech/archon/commit/0d258def464394a9c49b6d07f7681c35cfda5721)), closes [#153](https://github.com/archetech/archon/issues/153)
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add getVersion() to KeymasterClient ([#219](https://github.com/archetech/archon/issues/219)) ([f06d89c](https://github.com/archetech/archon/commit/f06d89c8047d60c00611eef4b2a577b54ca6d6a6)), closes [#205](https://github.com/archetech/archon/issues/205)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* stream large file uploads/downloads for multi-GB video support ([#238](https://github.com/archetech/archon/issues/238)) ([eca94a0](https://github.com/archetech/archon/commit/eca94a06c041849a181a5a072728b9fe0c22bfae)), closes [#208](https://github.com/archetech/archon/issues/208)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.4.3](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.4.3) (2026-03-05)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Display Lightning payment history ([#164](https://github.com/archetech/archon/issues/164)) ([#165](https://github.com/archetech/archon/issues/165)) ([c8ec283](https://github.com/archetech/archon/commit/c8ec2835b0cde542c71e02fdb7fc55c3d46a81d1))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* Support LUD-16 Lightning Addresses in zapLightning ([#168](https://github.com/archetech/archon/issues/168)) ([f81457e](https://github.com/archetech/archon/commit/f81457e058c1ed99b54dafa463c48353a95d99b0)), closes [#160](https://github.com/archetech/archon/issues/160) [#160](https://github.com/archetech/archon/issues/160)
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.4.2](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.4.2) (2026-03-04)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add ARCHON_ADMIN_API_KEY support to CLI docker container ([#128](https://github.com/archetech/archon/issues/128)) ([#131](https://github.com/archetech/archon/issues/131)) ([8526717](https://github.com/archetech/archon/commit/8526717c50b6fb71b3812fe9cd7867051d134c53))
* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Add decodeLightningInvoice to Keymaster ([#146](https://github.com/archetech/archon/issues/146)) ([2ed4139](https://github.com/archetech/archon/commit/2ed4139f3ae548b21ca509877f3b05d3ce68f1b6)), closes [#145](https://github.com/archetech/archon/issues/145)
* Add Lightning tab to web clients ([#148](https://github.com/archetech/archon/issues/148)) ([73ed52e](https://github.com/archetech/archon/commit/73ed52ea0da92b391fa53a92ba2c671f91912bbd)), closes [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147) [#147](https://github.com/archetech/archon/issues/147)
* Add Lightning wallet support via LNbits integration ([#136](https://github.com/archetech/archon/issues/136)) ([#140](https://github.com/archetech/archon/issues/140)) ([4d99d5a](https://github.com/archetech/archon/commit/4d99d5ab8da20897e5aecf8557b271c3b1779d45))
* Add nostr support ([#133](https://github.com/archetech/archon/issues/133)) ([3591d62](https://github.com/archetech/archon/commit/3591d6281bf29c5e98e761e7ad56a7abf78a4106)), closes [#87](https://github.com/archetech/archon/issues/87)
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Lightning zap — send sats to a DID ([#155](https://github.com/archetech/archon/issues/155)) ([39d7ee3](https://github.com/archetech/archon/commit/39d7ee3242973ace494e45f636ca12fe78d911ab)), closes [#154](https://github.com/archetech/archon/issues/154)
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)
* V2 groups — promote name, add version field ([#109](https://github.com/archetech/archon/issues/109)) ([#132](https://github.com/archetech/archon/issues/132)) ([f04855d](https://github.com/archetech/archon/commit/f04855dac48a9a040c10143305029fb2d9c4c9ee))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.4.1](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.4.1) (2026-02-21)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Add change-passphrase command ([#111](https://github.com/archetech/archon/issues/111)) ([#112](https://github.com/archetech/archon/issues/112)) ([b6b24bb](https://github.com/archetech/archon/commit/b6b24bb6c32da91edebcf85e1212420975da70ed))
* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





# [0.4.0](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.4.0) (2026-02-20)


### Bug Fixes

* Allow create-id to auto-create wallet ([#102](https://github.com/archetech/archon/issues/102)) ([#103](https://github.com/archetech/archon/issues/103)) ([bb6bc7a](https://github.com/archetech/archon/commit/bb6bc7a57d6bcfed679812b8489ab43ab9f10731)), closes [#53](https://github.com/archetech/archon/issues/53)
* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* Incorrect passphrase on react-wallet ([#97](https://github.com/archetech/archon/issues/97)) ([5ce0523](https://github.com/archetech/archon/commit/5ce05238ecb2dd6e5a4a647ab0429a9cf9bdb6a4))


### Features

* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))
* Adds view-credential command ([#96](https://github.com/archetech/archon/issues/96)) ([560a472](https://github.com/archetech/archon/commit/560a4727679a2b0e7154e26aef6ff3370b616d6c))
* Adopt W3C JWE standard for encryption ([#90](https://github.com/archetech/archon/issues/90)) ([2321ca7](https://github.com/archetech/archon/commit/2321ca7fd6e074bac1f4b8fa7c12e58d4b45b181))
* Allow any URI as credentialSubject.id per W3C VC Data Model v2 ([#92](https://github.com/archetech/archon/issues/92)) ([80d9f29](https://github.com/archetech/archon/commit/80d9f29a9653a93c19356c499512682794d270ce))
* Refactor polls to use vault-based architecture ([#88](https://github.com/archetech/archon/issues/88)) ([#100](https://github.com/archetech/archon/issues/100)) ([8fa9eef](https://github.com/archetech/archon/commit/8fa9eef5230daf853c6f29194b72bbbec5de041a)), closes [#1](https://github.com/archetech/archon/issues/1) [#7](https://github.com/archetech/archon/issues/7) [#8](https://github.com/archetech/archon/issues/8) [#6](https://github.com/archetech/archon/issues/6) [#5](https://github.com/archetech/archon/issues/5) [#9](https://github.com/archetech/archon/issues/9)



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.3.10](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.3.10) (2026-02-16)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))


### Features

* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))
* Adds get-property command to CLI ([#73](https://github.com/archetech/archon/issues/73)) ([310d7fe](https://github.com/archetech/archon/commit/310d7fe5d95976b8ca37ec12b7d6dc16cc52f65a))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.3.9](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.3.9) (2026-02-13)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))
* get/set-property now works on any DID, not just assets ([9ace363](https://github.com/archetech/archon/commit/9ace363d20f3b009d948aa6c5f0cb104ba6ff771))


### Features

* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))
* Adds dmail commands to agent CLI ([#67](https://github.com/archetech/archon/issues/67)) ([c5648b3](https://github.com/archetech/archon/commit/c5648b32b9c468e7dd2ead8225cbfc8ba28f929b))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.3.8](https://github.com/archetech/archon/compare/@didcid/keymaster@0.3.7...@didcid/keymaster@0.3.8) (2026-02-12)


### Features

* Added update-credential to agent CLI ([#66](https://github.com/archetech/archon/issues/66)) ([002fce1](https://github.com/archetech/archon/commit/002fce1dcf2edb8c621eb77501cdf0abeed90484))





## [0.3.7](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.3.7) (2026-02-12)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.3.6](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.3.6) (2026-02-11)


### Bug Fixes

* Better error message for missing wallet ([#53](https://github.com/archetech/archon/issues/53)) ([1a8dad0](https://github.com/archetech/archon/commit/1a8dad05a8a1eafb5d89e88224b913657d1f0530))



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.3.5](https://github.com/archetech/archon/compare/@didcid/keymaster@0.3.4...@didcid/keymaster@0.3.5) (2026-02-09)

**Note:** Version bump only for package @didcid/keymaster





## [0.3.4](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.3.4) (2026-02-09)



# 0.2.0 (2026-02-04)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))
* getVaultItem failed for small vault items ([#45](https://github.com/archetech/archon/issues/45)) ([a6fdd52](https://github.com/archetech/archon/commit/a6fdd5233ae2013879b28252d322e392211a59c2))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))
* Improve DTG credential support ([#48](https://github.com/archetech/archon/issues/48)) ([fb7e245](https://github.com/archetech/archon/commit/fb7e24538d93f36a310a36040e1608052969aba6))





## [0.3.3](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.3.3) (2026-02-02)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))
* Adds CLI to keymaster package ([#39](https://github.com/archetech/archon/issues/39)) ([894ce73](https://github.com/archetech/archon/commit/894ce732f5beaca37bb90ace6b760b8e80aba3e9))





## [0.3.2](https://github.com/archetech/archon/compare/@didcid/keymaster@0.3.1...@didcid/keymaster@0.3.2) (2026-01-30)

**Note:** Version bump only for package @didcid/keymaster





## [0.3.1](https://github.com/archetech/archon/compare/@didcid/keymaster@0.3.0...@didcid/keymaster@0.3.1) (2026-01-30)

**Note:** Version bump only for package @didcid/keymaster





# [0.3.0](https://github.com/archetech/archon/compare/@didcid/keymaster@0.2.0...@didcid/keymaster@0.3.0) (2026-01-30)


### Bug Fixes

* Fix for duplicate credential types ([#37](https://github.com/archetech/archon/issues/37)) ([9613c46](https://github.com/archetech/archon/commit/9613c469a69b8c610df12bd64bea264a7cb6f8a9))


### Features

* Added import schema pack ([#29](https://github.com/archetech/archon/issues/29)) ([4af8acf](https://github.com/archetech/archon/commit/4af8acf4e9c15b36319f65f6a5b59a0c2c4bf2df))





# [0.2.0](https://github.com/archetech/archon/compare/@didcid/keymaster@0.1.3...@didcid/keymaster@0.2.0) (2026-01-22)

**Note:** Version bump only for package @didcid/keymaster





## 0.1.3 (2026-01-21)


### Bug Fixes

* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* Added GroupVault versioning ([#865](https://github.com/archetech/archon/issues/865)) ([f7c4e25](https://github.com/archetech/archon/commit/f7c4e25e4ca8670ed0106916672b140b0f38a874))
* Adds error handling to getGroupVaultItem ([#863](https://github.com/archetech/archon/issues/863)) ([a4303fd](https://github.com/archetech/archon/commit/a4303fd8e8ef477d0a9c523b2d4fbaf671c7f370))
* backup-id CLI command ([#727](https://github.com/archetech/archon/issues/727)) ([5b37959](https://github.com/archetech/archon/commit/5b37959a61d64bde4b0a437f1541599269e7180f))
* CLI rotate-keys command ([#743](https://github.com/archetech/archon/issues/743)) ([1ee7233](https://github.com/archetech/archon/commit/1ee72333241c45aab3d802637c1d959965b4f594))
* Confirmation delay on hyperswarm registry ([#490](https://github.com/archetech/archon/issues/490)) ([9ce8d7f](https://github.com/archetech/archon/commit/9ce8d7ff89581e00395e191db6bfa7d9ff39459e))
* correct option arg type ([#848](https://github.com/archetech/archon/issues/848)) ([c0371c8](https://github.com/archetech/archon/commit/c0371c8a6fe95adf4d998d903cacee368c493438))
* create-schema-template command ([#738](https://github.com/archetech/archon/issues/738)) ([9ae586d](https://github.com/archetech/archon/commit/9ae586d431111c27cebf9791c304f4c43a53e1da))
* Distinguish group name and DID name in createGroup ([#783](https://github.com/archetech/archon/issues/783)) ([6d7c68e](https://github.com/archetech/archon/commit/6d7c68ef934766431f712f446018a1d5f28dc259))
* Don't add ephemeral DIDs to wallet ([#509](https://github.com/archetech/archon/issues/509)) ([0a156fb](https://github.com/archetech/archon/commit/0a156fbb98a7c44b7b7dfbcb76a52d9cdcd365d7))
* GroupVault handles key rotation ([#849](https://github.com/archetech/archon/issues/849)) ([c367990](https://github.com/archetech/archon/commit/c367990ba59d33a73bf8bb6478c5ef3719d3ba9c))
* Improve keymaster test performance ([#10](https://github.com/archetech/archon/issues/10)) ([e004624](https://github.com/archetech/archon/commit/e0046242f42ba2362417f8eecb7dc876899b2ba6))
* Recover ID for server wallet ([#570](https://github.com/archetech/archon/issues/570)) ([76feaad](https://github.com/archetech/archon/commit/76feaad2812d3cdc87fb13e941fb7ed112c66304))
* Reject bad DIDs in importEvent ([#616](https://github.com/archetech/archon/issues/616)) ([d0ca77b](https://github.com/archetech/archon/commit/d0ca77b92b8320c7018cb7abb03977e1cb74c263))
* remove non-types entries from types export ([#891](https://github.com/archetech/archon/issues/891)) ([0a42aad](https://github.com/archetech/archon/commit/0a42aad175aee3804857d08737f0bbb315353d05))
* response DIDs should be ephemeral ([#340](https://github.com/archetech/archon/issues/340)) ([5eadb49](https://github.com/archetech/archon/commit/5eadb49135739d5e05e4768c326a015afe2dc7d1))


### Code Refactoring

* keymaster API ([#533](https://github.com/archetech/archon/issues/533)) ([6be419b](https://github.com/archetech/archon/commit/6be419bb4ef4437d1b0773e612b1ebce50ac7490))


### Features

* add DID list to extension ([#561](https://github.com/archetech/archon/issues/561)) ([4193ac0](https://github.com/archetech/archon/commit/4193ac00df1fdda6209437f9b71ee334966a27dd))
* add group tab to Chrome browser extension ([#654](https://github.com/archetech/archon/issues/654)) ([3362fa6](https://github.com/archetech/archon/commit/3362fa6b74f5228a0a603e9933a8a5341fc6b663))
* Add image assets to keymaster ([#699](https://github.com/archetech/archon/issues/699)) ([304b159](https://github.com/archetech/archon/commit/304b1598b9c243a3503bb5389db9947bfb2fb0c3))
* Add image assets to server wallet ([#716](https://github.com/archetech/archon/issues/716)) ([180a120](https://github.com/archetech/archon/commit/180a120e6d67c3274b5cd30f28be7247ae59172f))
* Add images to web wallet ([#710](https://github.com/archetech/archon/issues/710)) ([b312f1c](https://github.com/archetech/archon/commit/b312f1c4da459d5ec9e1c7858310fb1a7d7e697b))
* Add keymaster server wallet database support ([#559](https://github.com/archetech/archon/issues/559)) ([74a66f3](https://github.com/archetech/archon/commit/74a66f37eef678a419a7954ad3e0fdc7aece08c0))
* Add MIME types to image and document assets ([#875](https://github.com/archetech/archon/issues/875)) ([5aeb1ff](https://github.com/archetech/archon/commit/5aeb1ff7ac000baec6f07d972c2d4d49a45fb079))
* add polls to web wallet ([#944](https://github.com/archetech/archon/issues/944)) ([6fcc3f2](https://github.com/archetech/archon/commit/6fcc3f214e03a55b15c3e5aef97c73b00c5b9a25))
* Add shared logins to group vaults ([#867](https://github.com/archetech/archon/issues/867)) ([b732d76](https://github.com/archetech/archon/commit/b732d76ee64830e559a1f88604d83b1a38609c01))
* Added didResolutionMetadata ([#1104](https://github.com/archetech/archon/issues/1104)) ([4e831e7](https://github.com/archetech/archon/commit/4e831e7825571a57d9afa6a0aee43e475c506481))
* Added includeHash option to encryptMessage ([#450](https://github.com/archetech/archon/issues/450)) ([26e0048](https://github.com/archetech/archon/commit/26e00486fcb164af6780beca8dd914b0ef9d9c1c))
* Added KC_DEFAULT_REGISTRY to config ([#519](https://github.com/archetech/archon/issues/519)) ([821ab78](https://github.com/archetech/archon/commit/821ab7825ca98e6da3129403fe8de340df33aee9))
* Added name to createAsset options ([#741](https://github.com/archetech/archon/issues/741)) ([ba4f3ca](https://github.com/archetech/archon/commit/ba4f3cac540ca4254679ae02bb540104f925cbdd))
* Added npm packages ([#323](https://github.com/archetech/archon/issues/323)) ([0c97b0e](https://github.com/archetech/archon/commit/0c97b0ece69000263aebfa73a1dca3b4403f18d0))
* Added poll methods to KeymasterClient ([#529](https://github.com/archetech/archon/issues/529)) ([5f4ffcd](https://github.com/archetech/archon/commit/5f4ffcd9255382972c61866b875f5fe67631d68b))
* Added renameId ([#578](https://github.com/archetech/archon/issues/578)) ([23ec981](https://github.com/archetech/archon/commit/23ec981ba57c726fc8cc3d12cfd18631d0a13637))
* Added retries to create/verifyResponse ([#333](https://github.com/archetech/archon/issues/333)) ([81d130d](https://github.com/archetech/archon/commit/81d130d6bf3ef3cebbb492db2675210a45d9019e))
* Added support for notices including credentials ([#1061](https://github.com/archetech/archon/issues/1061)) ([068cbce](https://github.com/archetech/archon/commit/068cbce13adc82e6ad1a544106d59fc1d7516023))
* Added updateAsset to keymaster API ([#585](https://github.com/archetech/archon/issues/585)) ([856555d](https://github.com/archetech/archon/commit/856555d03fda429ff7452c457fef8b9a313e1aa8))
* Added versionId to metadata ([#527](https://github.com/archetech/archon/issues/527)) ([d715502](https://github.com/archetech/archon/commit/d715502f95977b20da8b09bf48f74700280c82d2))
* Added wallet cache ([#477](https://github.com/archetech/archon/issues/477)) ([e81f71c](https://github.com/archetech/archon/commit/e81f71c9d34933e5a9fd6b2a69f3e06531c08ae3))
* Adds ability to mark dmails as read or unread ([#967](https://github.com/archetech/archon/issues/967)) ([b6af9ab](https://github.com/archetech/archon/commit/b6af9ab7321556e96364c051b0dba130cd1d7785))
* Adds ability to send credential ([#1064](https://github.com/archetech/archon/issues/1064)) ([ebb39d2](https://github.com/archetech/archon/commit/ebb39d26f98ac42cd3b7c39415d95a654716cc6e))
* Adds cc list to dmail ([#927](https://github.com/archetech/archon/issues/927)) ([accacd9](https://github.com/archetech/archon/commit/accacd95ac22f0dfe3cfc9f683e856a961da5dc0))
* Adds clone-asset command ([#730](https://github.com/archetech/archon/issues/730)) ([6e9f609](https://github.com/archetech/archon/commit/6e9f609354c8974d154c6dc6514881136be7950a))
* Adds dmail attachments ([#949](https://github.com/archetech/archon/issues/949)) ([e758177](https://github.com/archetech/archon/commit/e758177a352acdab3e34dcee7db84bbeec7debaa))
* Adds dmail folders ([#933](https://github.com/archetech/archon/issues/933)) ([7a7d175](https://github.com/archetech/archon/commit/7a7d1755c7576da7640fe91a5183d3865c20d6b0))
* Adds dmail forward, reply, reply-all ([#934](https://github.com/archetech/archon/issues/934)) ([842d572](https://github.com/archetech/archon/commit/842d57254f4b0f0193871d98f14d5053fa1ce4d9))
* Adds dmail reply links ([#988](https://github.com/archetech/archon/issues/988)) ([023e651](https://github.com/archetech/archon/commit/023e651bb6b931ba4528e93180719e7374fc8e5d))
* Adds dmail revocation ([#961](https://github.com/archetech/archon/issues/961)) ([efb3371](https://github.com/archetech/archon/commit/efb3371f2ffcbf2deb3e3fe84c8ce3aa68e7759f))
* Adds dmail to the web wallet ([#886](https://github.com/archetech/archon/issues/886)) ([2255631](https://github.com/archetech/archon/commit/2255631dbe7e8722725e9bb6a8c0eaee0416c080))
* Adds document assets to keymaster ([#775](https://github.com/archetech/archon/issues/775)) ([f87ceae](https://github.com/archetech/archon/commit/f87ceaec8e584e41ff19d352970dbeff64e089f5))
* Adds GroupVault DID type ([#827](https://github.com/archetech/archon/issues/827)) ([7ae9a7e](https://github.com/archetech/archon/commit/7ae9a7e3f0d642050b10cfeb5d139a223999fc4b)), closes [#823](https://github.com/archetech/archon/issues/823) [#825](https://github.com/archetech/archon/issues/825)
* Adds GroupVault option for secret members ([#850](https://github.com/archetech/archon/issues/850)) ([19cb01b](https://github.com/archetech/archon/commit/19cb01b322f50a5038102ac45daa6e2704b5506b))
* Adds IPFS package and service ([#398](https://github.com/archetech/archon/issues/398)) ([e12f4d5](https://github.com/archetech/archon/commit/e12f4d56610926261df6e91fd63a1443a88a7219))
* Adds local storage for GroupVaults ([#920](https://github.com/archetech/archon/issues/920)) ([5cec685](https://github.com/archetech/archon/commit/5cec6857dc8cec2e1ba073904711097e8f1716ba))
* Adds notice asset type ([#901](https://github.com/archetech/archon/issues/901)) ([664d2e8](https://github.com/archetech/archon/commit/664d2e87e2ff5462ba6300cd60929ba5ac2e22f5))
* Adds timestamps to DID metadata ([#786](https://github.com/archetech/archon/issues/786)) ([3a6dc7a](https://github.com/archetech/archon/commit/3a6dc7aa067792123f0f0fcf22e7b79191404807))
* Adds transfer-asset command ([#722](https://github.com/archetech/archon/issues/722)) ([ab1c48b](https://github.com/archetech/archon/commit/ab1c48b1d792a1c225140376f8b3a8131f36507c))
* Adds update-image command to CLI ([#745](https://github.com/archetech/archon/issues/745)) ([e346b8f](https://github.com/archetech/archon/commit/e346b8fdc609959acd716c6f8e0d6821083b9f46))
* Adds vaults to web wallet assets ([#858](https://github.com/archetech/archon/issues/858)) ([6d8bc44](https://github.com/archetech/archon/commit/6d8bc44e1dba9f575632d3f705f225552d1b1bb4))
* Adds version navigation to web wallet ([#532](https://github.com/archetech/archon/issues/532)) ([6f14f0e](https://github.com/archetech/archon/commit/6f14f0e89c986b01b647c81586537f29231a2d2c))
* browser extension add polls ([#925](https://github.com/archetech/archon/issues/925)) ([dfb9436](https://github.com/archetech/archon/commit/dfb943629f0bfec66d52609e7928292b11f6db45))
* Changed updateAsset to merge data ([#768](https://github.com/archetech/archon/issues/768)) ([5df6d26](https://github.com/archetech/archon/commit/5df6d26b4d728e54b90aff27f94156f4b042606a))
* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* Chrome extension complete wallet tab ([#644](https://github.com/archetech/archon/issues/644)) ([78c460b](https://github.com/archetech/archon/commit/78c460b94af1d8a3cf40d56e2ab80ffb8082f980))
* complete identity tab in Chrome browser extension ([#657](https://github.com/archetech/archon/issues/657)) ([4dbb2d0](https://github.com/archetech/archon/commit/4dbb2d062e32a76191ad6d91c33cf9c451635c73))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper DB libs to TypeScript ([#678](https://github.com/archetech/archon/issues/678)) ([f34c62a](https://github.com/archetech/archon/commit/f34c62a8ddcaaab97fb8d13fcd1c12aabe088682))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* convert Keymaster to TypeScript ([#709](https://github.com/archetech/archon/issues/709)) ([8381e89](https://github.com/archetech/archon/commit/8381e89f7ca7275df89da04a4962d80acf5e642d))
* convert KeymasterClient to TypeScript ([#714](https://github.com/archetech/archon/issues/714)) ([6d242fa](https://github.com/archetech/archon/commit/6d242fae2f3044c5f091acb1b908372e7c61a604))
* Enabled revoke did in web wallets ([#807](https://github.com/archetech/archon/issues/807)) ([ae1fde0](https://github.com/archetech/archon/commit/ae1fde0755d66e5c53be90d823eb74747f032066))
* Enables wallet metadata ([#1046](https://github.com/archetech/archon/issues/1046)) ([924d43c](https://github.com/archetech/archon/commit/924d43c1732bf26506d784a32de7b7e2c15c0d32))
* Enables web wallet to transfer asset ([#763](https://github.com/archetech/archon/issues/763)) ([2708dfc](https://github.com/archetech/archon/commit/2708dfca806578feae07c7516634574527bea2fb))
* encrypt web wallet ([#483](https://github.com/archetech/archon/issues/483)) ([db35216](https://github.com/archetech/archon/commit/db35216e095a139671150973e7985a1b75c1e146))
* extension add upload wallet feature ([#542](https://github.com/archetech/archon/issues/542)) ([4cdad2e](https://github.com/archetech/archon/commit/4cdad2e1c49c81d0136acce34af6047a8aeb84c0))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
* Integrates search into refreshNotices ([#911](https://github.com/archetech/archon/issues/911)) ([580ccaf](https://github.com/archetech/archon/commit/580ccaff0fa659cbf544c167c3c9b61d20f470b1))
* issue credentials via the browser extension ([#577](https://github.com/archetech/archon/issues/577)) ([6d94b4d](https://github.com/archetech/archon/commit/6d94b4d4e84b4793028c855d0e67618694f87062))
* **issue-1107:** Return Valid MDIP Operation ([#1108](https://github.com/archetech/archon/issues/1108)) ([0e3d5b9](https://github.com/archetech/archon/commit/0e3d5b91e78ed07a8b2aa7104ffb2561c2a6ba0e))
* publish [@mdip](https://github.com/mdip) packages ([#327](https://github.com/archetech/archon/issues/327)) ([493161c](https://github.com/archetech/archon/commit/493161c05f777defd92278d35443b402e46a571f))
* Re-enable hash check on operations ([#463](https://github.com/archetech/archon/issues/463)) ([9159d7a](https://github.com/archetech/archon/commit/9159d7a0631c039cce09f558ae2a52de27baff1f))
* refactor wallet to use decorator pattern for optional encryption ([#479](https://github.com/archetech/archon/issues/479)) ([1318582](https://github.com/archetech/archon/commit/1318582c159a8f5735e070fa32f583500a8cfd8a))
* Revised update operation spec ([#1](https://github.com/archetech/archon/issues/1)) ([19aa56c](https://github.com/archetech/archon/commit/19aa56c8d4ffd08e07cbc63c98681085b6127573))
* **sapp858:** add gereateDID and return it from createIdOperation ([#1144](https://github.com/archetech/archon/issues/1144)) ([a6ffb11](https://github.com/archetech/archon/commit/a6ffb11a03fbd9cf5383a81f4aa25f820a35e753))
* Validate GroupVault item names ([#845](https://github.com/archetech/archon/issues/845)) ([beb8e33](https://github.com/archetech/archon/commit/beb8e33e3895a55b14138118f729fb3bec18802d))
* Web wallet checks ownership of asset before updating ([#761](https://github.com/archetech/archon/issues/761)) ([e20e6d7](https://github.com/archetech/archon/commit/e20e6d7feec100decdedf8a65c6f3f3df827c188))


### BREAKING CHANGES

* keymaster /names/:name now returns DID instead of resolving to docs





## 0.1.2 (2026-01-21)


### Bug Fixes

* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* Added GroupVault versioning ([#865](https://github.com/archetech/archon/issues/865)) ([f7c4e25](https://github.com/archetech/archon/commit/f7c4e25e4ca8670ed0106916672b140b0f38a874))
* Adds error handling to getGroupVaultItem ([#863](https://github.com/archetech/archon/issues/863)) ([a4303fd](https://github.com/archetech/archon/commit/a4303fd8e8ef477d0a9c523b2d4fbaf671c7f370))
* backup-id CLI command ([#727](https://github.com/archetech/archon/issues/727)) ([5b37959](https://github.com/archetech/archon/commit/5b37959a61d64bde4b0a437f1541599269e7180f))
* CLI rotate-keys command ([#743](https://github.com/archetech/archon/issues/743)) ([1ee7233](https://github.com/archetech/archon/commit/1ee72333241c45aab3d802637c1d959965b4f594))
* Confirmation delay on hyperswarm registry ([#490](https://github.com/archetech/archon/issues/490)) ([9ce8d7f](https://github.com/archetech/archon/commit/9ce8d7ff89581e00395e191db6bfa7d9ff39459e))
* correct option arg type ([#848](https://github.com/archetech/archon/issues/848)) ([c0371c8](https://github.com/archetech/archon/commit/c0371c8a6fe95adf4d998d903cacee368c493438))
* create-schema-template command ([#738](https://github.com/archetech/archon/issues/738)) ([9ae586d](https://github.com/archetech/archon/commit/9ae586d431111c27cebf9791c304f4c43a53e1da))
* Distinguish group name and DID name in createGroup ([#783](https://github.com/archetech/archon/issues/783)) ([6d7c68e](https://github.com/archetech/archon/commit/6d7c68ef934766431f712f446018a1d5f28dc259))
* Don't add ephemeral DIDs to wallet ([#509](https://github.com/archetech/archon/issues/509)) ([0a156fb](https://github.com/archetech/archon/commit/0a156fbb98a7c44b7b7dfbcb76a52d9cdcd365d7))
* GroupVault handles key rotation ([#849](https://github.com/archetech/archon/issues/849)) ([c367990](https://github.com/archetech/archon/commit/c367990ba59d33a73bf8bb6478c5ef3719d3ba9c))
* Improve keymaster test performance ([#10](https://github.com/archetech/archon/issues/10)) ([e004624](https://github.com/archetech/archon/commit/e0046242f42ba2362417f8eecb7dc876899b2ba6))
* Recover ID for server wallet ([#570](https://github.com/archetech/archon/issues/570)) ([76feaad](https://github.com/archetech/archon/commit/76feaad2812d3cdc87fb13e941fb7ed112c66304))
* Reject bad DIDs in importEvent ([#616](https://github.com/archetech/archon/issues/616)) ([d0ca77b](https://github.com/archetech/archon/commit/d0ca77b92b8320c7018cb7abb03977e1cb74c263))
* remove non-types entries from types export ([#891](https://github.com/archetech/archon/issues/891)) ([0a42aad](https://github.com/archetech/archon/commit/0a42aad175aee3804857d08737f0bbb315353d05))
* response DIDs should be ephemeral ([#340](https://github.com/archetech/archon/issues/340)) ([5eadb49](https://github.com/archetech/archon/commit/5eadb49135739d5e05e4768c326a015afe2dc7d1))


### Code Refactoring

* keymaster API ([#533](https://github.com/archetech/archon/issues/533)) ([6be419b](https://github.com/archetech/archon/commit/6be419bb4ef4437d1b0773e612b1ebce50ac7490))


### Features

* add DID list to extension ([#561](https://github.com/archetech/archon/issues/561)) ([4193ac0](https://github.com/archetech/archon/commit/4193ac00df1fdda6209437f9b71ee334966a27dd))
* add group tab to Chrome browser extension ([#654](https://github.com/archetech/archon/issues/654)) ([3362fa6](https://github.com/archetech/archon/commit/3362fa6b74f5228a0a603e9933a8a5341fc6b663))
* Add image assets to keymaster ([#699](https://github.com/archetech/archon/issues/699)) ([304b159](https://github.com/archetech/archon/commit/304b1598b9c243a3503bb5389db9947bfb2fb0c3))
* Add image assets to server wallet ([#716](https://github.com/archetech/archon/issues/716)) ([180a120](https://github.com/archetech/archon/commit/180a120e6d67c3274b5cd30f28be7247ae59172f))
* Add images to web wallet ([#710](https://github.com/archetech/archon/issues/710)) ([b312f1c](https://github.com/archetech/archon/commit/b312f1c4da459d5ec9e1c7858310fb1a7d7e697b))
* Add keymaster server wallet database support ([#559](https://github.com/archetech/archon/issues/559)) ([74a66f3](https://github.com/archetech/archon/commit/74a66f37eef678a419a7954ad3e0fdc7aece08c0))
* Add MIME types to image and document assets ([#875](https://github.com/archetech/archon/issues/875)) ([5aeb1ff](https://github.com/archetech/archon/commit/5aeb1ff7ac000baec6f07d972c2d4d49a45fb079))
* add polls to web wallet ([#944](https://github.com/archetech/archon/issues/944)) ([6fcc3f2](https://github.com/archetech/archon/commit/6fcc3f214e03a55b15c3e5aef97c73b00c5b9a25))
* Add shared logins to group vaults ([#867](https://github.com/archetech/archon/issues/867)) ([b732d76](https://github.com/archetech/archon/commit/b732d76ee64830e559a1f88604d83b1a38609c01))
* Added didResolutionMetadata ([#1104](https://github.com/archetech/archon/issues/1104)) ([4e831e7](https://github.com/archetech/archon/commit/4e831e7825571a57d9afa6a0aee43e475c506481))
* Added includeHash option to encryptMessage ([#450](https://github.com/archetech/archon/issues/450)) ([26e0048](https://github.com/archetech/archon/commit/26e00486fcb164af6780beca8dd914b0ef9d9c1c))
* Added KC_DEFAULT_REGISTRY to config ([#519](https://github.com/archetech/archon/issues/519)) ([821ab78](https://github.com/archetech/archon/commit/821ab7825ca98e6da3129403fe8de340df33aee9))
* Added name to createAsset options ([#741](https://github.com/archetech/archon/issues/741)) ([ba4f3ca](https://github.com/archetech/archon/commit/ba4f3cac540ca4254679ae02bb540104f925cbdd))
* Added npm packages ([#323](https://github.com/archetech/archon/issues/323)) ([0c97b0e](https://github.com/archetech/archon/commit/0c97b0ece69000263aebfa73a1dca3b4403f18d0))
* Added poll methods to KeymasterClient ([#529](https://github.com/archetech/archon/issues/529)) ([5f4ffcd](https://github.com/archetech/archon/commit/5f4ffcd9255382972c61866b875f5fe67631d68b))
* Added renameId ([#578](https://github.com/archetech/archon/issues/578)) ([23ec981](https://github.com/archetech/archon/commit/23ec981ba57c726fc8cc3d12cfd18631d0a13637))
* Added retries to create/verifyResponse ([#333](https://github.com/archetech/archon/issues/333)) ([81d130d](https://github.com/archetech/archon/commit/81d130d6bf3ef3cebbb492db2675210a45d9019e))
* Added support for notices including credentials ([#1061](https://github.com/archetech/archon/issues/1061)) ([068cbce](https://github.com/archetech/archon/commit/068cbce13adc82e6ad1a544106d59fc1d7516023))
* Added updateAsset to keymaster API ([#585](https://github.com/archetech/archon/issues/585)) ([856555d](https://github.com/archetech/archon/commit/856555d03fda429ff7452c457fef8b9a313e1aa8))
* Added versionId to metadata ([#527](https://github.com/archetech/archon/issues/527)) ([d715502](https://github.com/archetech/archon/commit/d715502f95977b20da8b09bf48f74700280c82d2))
* Added wallet cache ([#477](https://github.com/archetech/archon/issues/477)) ([e81f71c](https://github.com/archetech/archon/commit/e81f71c9d34933e5a9fd6b2a69f3e06531c08ae3))
* Adds ability to mark dmails as read or unread ([#967](https://github.com/archetech/archon/issues/967)) ([b6af9ab](https://github.com/archetech/archon/commit/b6af9ab7321556e96364c051b0dba130cd1d7785))
* Adds ability to send credential ([#1064](https://github.com/archetech/archon/issues/1064)) ([ebb39d2](https://github.com/archetech/archon/commit/ebb39d26f98ac42cd3b7c39415d95a654716cc6e))
* Adds cc list to dmail ([#927](https://github.com/archetech/archon/issues/927)) ([accacd9](https://github.com/archetech/archon/commit/accacd95ac22f0dfe3cfc9f683e856a961da5dc0))
* Adds clone-asset command ([#730](https://github.com/archetech/archon/issues/730)) ([6e9f609](https://github.com/archetech/archon/commit/6e9f609354c8974d154c6dc6514881136be7950a))
* Adds dmail attachments ([#949](https://github.com/archetech/archon/issues/949)) ([e758177](https://github.com/archetech/archon/commit/e758177a352acdab3e34dcee7db84bbeec7debaa))
* Adds dmail folders ([#933](https://github.com/archetech/archon/issues/933)) ([7a7d175](https://github.com/archetech/archon/commit/7a7d1755c7576da7640fe91a5183d3865c20d6b0))
* Adds dmail forward, reply, reply-all ([#934](https://github.com/archetech/archon/issues/934)) ([842d572](https://github.com/archetech/archon/commit/842d57254f4b0f0193871d98f14d5053fa1ce4d9))
* Adds dmail reply links ([#988](https://github.com/archetech/archon/issues/988)) ([023e651](https://github.com/archetech/archon/commit/023e651bb6b931ba4528e93180719e7374fc8e5d))
* Adds dmail revocation ([#961](https://github.com/archetech/archon/issues/961)) ([efb3371](https://github.com/archetech/archon/commit/efb3371f2ffcbf2deb3e3fe84c8ce3aa68e7759f))
* Adds dmail to the web wallet ([#886](https://github.com/archetech/archon/issues/886)) ([2255631](https://github.com/archetech/archon/commit/2255631dbe7e8722725e9bb6a8c0eaee0416c080))
* Adds document assets to keymaster ([#775](https://github.com/archetech/archon/issues/775)) ([f87ceae](https://github.com/archetech/archon/commit/f87ceaec8e584e41ff19d352970dbeff64e089f5))
* Adds GroupVault DID type ([#827](https://github.com/archetech/archon/issues/827)) ([7ae9a7e](https://github.com/archetech/archon/commit/7ae9a7e3f0d642050b10cfeb5d139a223999fc4b)), closes [#823](https://github.com/archetech/archon/issues/823) [#825](https://github.com/archetech/archon/issues/825)
* Adds GroupVault option for secret members ([#850](https://github.com/archetech/archon/issues/850)) ([19cb01b](https://github.com/archetech/archon/commit/19cb01b322f50a5038102ac45daa6e2704b5506b))
* Adds IPFS package and service ([#398](https://github.com/archetech/archon/issues/398)) ([e12f4d5](https://github.com/archetech/archon/commit/e12f4d56610926261df6e91fd63a1443a88a7219))
* Adds local storage for GroupVaults ([#920](https://github.com/archetech/archon/issues/920)) ([5cec685](https://github.com/archetech/archon/commit/5cec6857dc8cec2e1ba073904711097e8f1716ba))
* Adds notice asset type ([#901](https://github.com/archetech/archon/issues/901)) ([664d2e8](https://github.com/archetech/archon/commit/664d2e87e2ff5462ba6300cd60929ba5ac2e22f5))
* Adds timestamps to DID metadata ([#786](https://github.com/archetech/archon/issues/786)) ([3a6dc7a](https://github.com/archetech/archon/commit/3a6dc7aa067792123f0f0fcf22e7b79191404807))
* Adds transfer-asset command ([#722](https://github.com/archetech/archon/issues/722)) ([ab1c48b](https://github.com/archetech/archon/commit/ab1c48b1d792a1c225140376f8b3a8131f36507c))
* Adds update-image command to CLI ([#745](https://github.com/archetech/archon/issues/745)) ([e346b8f](https://github.com/archetech/archon/commit/e346b8fdc609959acd716c6f8e0d6821083b9f46))
* Adds vaults to web wallet assets ([#858](https://github.com/archetech/archon/issues/858)) ([6d8bc44](https://github.com/archetech/archon/commit/6d8bc44e1dba9f575632d3f705f225552d1b1bb4))
* Adds version navigation to web wallet ([#532](https://github.com/archetech/archon/issues/532)) ([6f14f0e](https://github.com/archetech/archon/commit/6f14f0e89c986b01b647c81586537f29231a2d2c))
* browser extension add polls ([#925](https://github.com/archetech/archon/issues/925)) ([dfb9436](https://github.com/archetech/archon/commit/dfb943629f0bfec66d52609e7928292b11f6db45))
* Changed updateAsset to merge data ([#768](https://github.com/archetech/archon/issues/768)) ([5df6d26](https://github.com/archetech/archon/commit/5df6d26b4d728e54b90aff27f94156f4b042606a))
* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* Chrome extension complete wallet tab ([#644](https://github.com/archetech/archon/issues/644)) ([78c460b](https://github.com/archetech/archon/commit/78c460b94af1d8a3cf40d56e2ab80ffb8082f980))
* complete identity tab in Chrome browser extension ([#657](https://github.com/archetech/archon/issues/657)) ([4dbb2d0](https://github.com/archetech/archon/commit/4dbb2d062e32a76191ad6d91c33cf9c451635c73))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper DB libs to TypeScript ([#678](https://github.com/archetech/archon/issues/678)) ([f34c62a](https://github.com/archetech/archon/commit/f34c62a8ddcaaab97fb8d13fcd1c12aabe088682))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* convert Keymaster to TypeScript ([#709](https://github.com/archetech/archon/issues/709)) ([8381e89](https://github.com/archetech/archon/commit/8381e89f7ca7275df89da04a4962d80acf5e642d))
* convert KeymasterClient to TypeScript ([#714](https://github.com/archetech/archon/issues/714)) ([6d242fa](https://github.com/archetech/archon/commit/6d242fae2f3044c5f091acb1b908372e7c61a604))
* Enabled revoke did in web wallets ([#807](https://github.com/archetech/archon/issues/807)) ([ae1fde0](https://github.com/archetech/archon/commit/ae1fde0755d66e5c53be90d823eb74747f032066))
* Enables wallet metadata ([#1046](https://github.com/archetech/archon/issues/1046)) ([924d43c](https://github.com/archetech/archon/commit/924d43c1732bf26506d784a32de7b7e2c15c0d32))
* Enables web wallet to transfer asset ([#763](https://github.com/archetech/archon/issues/763)) ([2708dfc](https://github.com/archetech/archon/commit/2708dfca806578feae07c7516634574527bea2fb))
* encrypt web wallet ([#483](https://github.com/archetech/archon/issues/483)) ([db35216](https://github.com/archetech/archon/commit/db35216e095a139671150973e7985a1b75c1e146))
* extension add upload wallet feature ([#542](https://github.com/archetech/archon/issues/542)) ([4cdad2e](https://github.com/archetech/archon/commit/4cdad2e1c49c81d0136acce34af6047a8aeb84c0))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
* Integrates search into refreshNotices ([#911](https://github.com/archetech/archon/issues/911)) ([580ccaf](https://github.com/archetech/archon/commit/580ccaff0fa659cbf544c167c3c9b61d20f470b1))
* issue credentials via the browser extension ([#577](https://github.com/archetech/archon/issues/577)) ([6d94b4d](https://github.com/archetech/archon/commit/6d94b4d4e84b4793028c855d0e67618694f87062))
* **issue-1107:** Return Valid MDIP Operation ([#1108](https://github.com/archetech/archon/issues/1108)) ([0e3d5b9](https://github.com/archetech/archon/commit/0e3d5b91e78ed07a8b2aa7104ffb2561c2a6ba0e))
* publish [@mdip](https://github.com/mdip) packages ([#327](https://github.com/archetech/archon/issues/327)) ([493161c](https://github.com/archetech/archon/commit/493161c05f777defd92278d35443b402e46a571f))
* Re-enable hash check on operations ([#463](https://github.com/archetech/archon/issues/463)) ([9159d7a](https://github.com/archetech/archon/commit/9159d7a0631c039cce09f558ae2a52de27baff1f))
* refactor wallet to use decorator pattern for optional encryption ([#479](https://github.com/archetech/archon/issues/479)) ([1318582](https://github.com/archetech/archon/commit/1318582c159a8f5735e070fa32f583500a8cfd8a))
* Revised update operation spec ([#1](https://github.com/archetech/archon/issues/1)) ([19aa56c](https://github.com/archetech/archon/commit/19aa56c8d4ffd08e07cbc63c98681085b6127573))
* **sapp858:** add gereateDID and return it from createIdOperation ([#1144](https://github.com/archetech/archon/issues/1144)) ([a6ffb11](https://github.com/archetech/archon/commit/a6ffb11a03fbd9cf5383a81f4aa25f820a35e753))
* Validate GroupVault item names ([#845](https://github.com/archetech/archon/issues/845)) ([beb8e33](https://github.com/archetech/archon/commit/beb8e33e3895a55b14138118f729fb3bec18802d))
* Web wallet checks ownership of asset before updating ([#761](https://github.com/archetech/archon/issues/761)) ([e20e6d7](https://github.com/archetech/archon/commit/e20e6d7feec100decdedf8a65c6f3f3df827c188))


### BREAKING CHANGES

* keymaster /names/:name now returns DID instead of resolving to docs





## 0.1.1 (2026-01-21)


### Bug Fixes

* add typings for CommonJS ([#852](https://github.com/archetech/archon/issues/852)) ([736f817](https://github.com/archetech/archon/commit/736f81727fb9ec09512cfccab486ec3686843e35))
* Added GroupVault versioning ([#865](https://github.com/archetech/archon/issues/865)) ([f7c4e25](https://github.com/archetech/archon/commit/f7c4e25e4ca8670ed0106916672b140b0f38a874))
* Adds error handling to getGroupVaultItem ([#863](https://github.com/archetech/archon/issues/863)) ([a4303fd](https://github.com/archetech/archon/commit/a4303fd8e8ef477d0a9c523b2d4fbaf671c7f370))
* backup-id CLI command ([#727](https://github.com/archetech/archon/issues/727)) ([5b37959](https://github.com/archetech/archon/commit/5b37959a61d64bde4b0a437f1541599269e7180f))
* CLI rotate-keys command ([#743](https://github.com/archetech/archon/issues/743)) ([1ee7233](https://github.com/archetech/archon/commit/1ee72333241c45aab3d802637c1d959965b4f594))
* Confirmation delay on hyperswarm registry ([#490](https://github.com/archetech/archon/issues/490)) ([9ce8d7f](https://github.com/archetech/archon/commit/9ce8d7ff89581e00395e191db6bfa7d9ff39459e))
* correct option arg type ([#848](https://github.com/archetech/archon/issues/848)) ([c0371c8](https://github.com/archetech/archon/commit/c0371c8a6fe95adf4d998d903cacee368c493438))
* create-schema-template command ([#738](https://github.com/archetech/archon/issues/738)) ([9ae586d](https://github.com/archetech/archon/commit/9ae586d431111c27cebf9791c304f4c43a53e1da))
* Distinguish group name and DID name in createGroup ([#783](https://github.com/archetech/archon/issues/783)) ([6d7c68e](https://github.com/archetech/archon/commit/6d7c68ef934766431f712f446018a1d5f28dc259))
* Don't add ephemeral DIDs to wallet ([#509](https://github.com/archetech/archon/issues/509)) ([0a156fb](https://github.com/archetech/archon/commit/0a156fbb98a7c44b7b7dfbcb76a52d9cdcd365d7))
* GroupVault handles key rotation ([#849](https://github.com/archetech/archon/issues/849)) ([c367990](https://github.com/archetech/archon/commit/c367990ba59d33a73bf8bb6478c5ef3719d3ba9c))
* Improve keymaster test performance ([#10](https://github.com/archetech/archon/issues/10)) ([e004624](https://github.com/archetech/archon/commit/e0046242f42ba2362417f8eecb7dc876899b2ba6))
* Recover ID for server wallet ([#570](https://github.com/archetech/archon/issues/570)) ([76feaad](https://github.com/archetech/archon/commit/76feaad2812d3cdc87fb13e941fb7ed112c66304))
* Reject bad DIDs in importEvent ([#616](https://github.com/archetech/archon/issues/616)) ([d0ca77b](https://github.com/archetech/archon/commit/d0ca77b92b8320c7018cb7abb03977e1cb74c263))
* remove non-types entries from types export ([#891](https://github.com/archetech/archon/issues/891)) ([0a42aad](https://github.com/archetech/archon/commit/0a42aad175aee3804857d08737f0bbb315353d05))
* response DIDs should be ephemeral ([#340](https://github.com/archetech/archon/issues/340)) ([5eadb49](https://github.com/archetech/archon/commit/5eadb49135739d5e05e4768c326a015afe2dc7d1))


### Code Refactoring

* keymaster API ([#533](https://github.com/archetech/archon/issues/533)) ([6be419b](https://github.com/archetech/archon/commit/6be419bb4ef4437d1b0773e612b1ebce50ac7490))


### Features

* add DID list to extension ([#561](https://github.com/archetech/archon/issues/561)) ([4193ac0](https://github.com/archetech/archon/commit/4193ac00df1fdda6209437f9b71ee334966a27dd))
* add group tab to Chrome browser extension ([#654](https://github.com/archetech/archon/issues/654)) ([3362fa6](https://github.com/archetech/archon/commit/3362fa6b74f5228a0a603e9933a8a5341fc6b663))
* Add image assets to keymaster ([#699](https://github.com/archetech/archon/issues/699)) ([304b159](https://github.com/archetech/archon/commit/304b1598b9c243a3503bb5389db9947bfb2fb0c3))
* Add image assets to server wallet ([#716](https://github.com/archetech/archon/issues/716)) ([180a120](https://github.com/archetech/archon/commit/180a120e6d67c3274b5cd30f28be7247ae59172f))
* Add images to web wallet ([#710](https://github.com/archetech/archon/issues/710)) ([b312f1c](https://github.com/archetech/archon/commit/b312f1c4da459d5ec9e1c7858310fb1a7d7e697b))
* Add keymaster server wallet database support ([#559](https://github.com/archetech/archon/issues/559)) ([74a66f3](https://github.com/archetech/archon/commit/74a66f37eef678a419a7954ad3e0fdc7aece08c0))
* Add MIME types to image and document assets ([#875](https://github.com/archetech/archon/issues/875)) ([5aeb1ff](https://github.com/archetech/archon/commit/5aeb1ff7ac000baec6f07d972c2d4d49a45fb079))
* add polls to web wallet ([#944](https://github.com/archetech/archon/issues/944)) ([6fcc3f2](https://github.com/archetech/archon/commit/6fcc3f214e03a55b15c3e5aef97c73b00c5b9a25))
* Add shared logins to group vaults ([#867](https://github.com/archetech/archon/issues/867)) ([b732d76](https://github.com/archetech/archon/commit/b732d76ee64830e559a1f88604d83b1a38609c01))
* Added didResolutionMetadata ([#1104](https://github.com/archetech/archon/issues/1104)) ([4e831e7](https://github.com/archetech/archon/commit/4e831e7825571a57d9afa6a0aee43e475c506481))
* Added includeHash option to encryptMessage ([#450](https://github.com/archetech/archon/issues/450)) ([26e0048](https://github.com/archetech/archon/commit/26e00486fcb164af6780beca8dd914b0ef9d9c1c))
* Added KC_DEFAULT_REGISTRY to config ([#519](https://github.com/archetech/archon/issues/519)) ([821ab78](https://github.com/archetech/archon/commit/821ab7825ca98e6da3129403fe8de340df33aee9))
* Added name to createAsset options ([#741](https://github.com/archetech/archon/issues/741)) ([ba4f3ca](https://github.com/archetech/archon/commit/ba4f3cac540ca4254679ae02bb540104f925cbdd))
* Added npm packages ([#323](https://github.com/archetech/archon/issues/323)) ([0c97b0e](https://github.com/archetech/archon/commit/0c97b0ece69000263aebfa73a1dca3b4403f18d0))
* Added poll methods to KeymasterClient ([#529](https://github.com/archetech/archon/issues/529)) ([5f4ffcd](https://github.com/archetech/archon/commit/5f4ffcd9255382972c61866b875f5fe67631d68b))
* Added renameId ([#578](https://github.com/archetech/archon/issues/578)) ([23ec981](https://github.com/archetech/archon/commit/23ec981ba57c726fc8cc3d12cfd18631d0a13637))
* Added retries to create/verifyResponse ([#333](https://github.com/archetech/archon/issues/333)) ([81d130d](https://github.com/archetech/archon/commit/81d130d6bf3ef3cebbb492db2675210a45d9019e))
* Added support for notices including credentials ([#1061](https://github.com/archetech/archon/issues/1061)) ([068cbce](https://github.com/archetech/archon/commit/068cbce13adc82e6ad1a544106d59fc1d7516023))
* Added updateAsset to keymaster API ([#585](https://github.com/archetech/archon/issues/585)) ([856555d](https://github.com/archetech/archon/commit/856555d03fda429ff7452c457fef8b9a313e1aa8))
* Added versionId to metadata ([#527](https://github.com/archetech/archon/issues/527)) ([d715502](https://github.com/archetech/archon/commit/d715502f95977b20da8b09bf48f74700280c82d2))
* Added wallet cache ([#477](https://github.com/archetech/archon/issues/477)) ([e81f71c](https://github.com/archetech/archon/commit/e81f71c9d34933e5a9fd6b2a69f3e06531c08ae3))
* Adds ability to mark dmails as read or unread ([#967](https://github.com/archetech/archon/issues/967)) ([b6af9ab](https://github.com/archetech/archon/commit/b6af9ab7321556e96364c051b0dba130cd1d7785))
* Adds ability to send credential ([#1064](https://github.com/archetech/archon/issues/1064)) ([ebb39d2](https://github.com/archetech/archon/commit/ebb39d26f98ac42cd3b7c39415d95a654716cc6e))
* Adds cc list to dmail ([#927](https://github.com/archetech/archon/issues/927)) ([accacd9](https://github.com/archetech/archon/commit/accacd95ac22f0dfe3cfc9f683e856a961da5dc0))
* Adds clone-asset command ([#730](https://github.com/archetech/archon/issues/730)) ([6e9f609](https://github.com/archetech/archon/commit/6e9f609354c8974d154c6dc6514881136be7950a))
* Adds dmail attachments ([#949](https://github.com/archetech/archon/issues/949)) ([e758177](https://github.com/archetech/archon/commit/e758177a352acdab3e34dcee7db84bbeec7debaa))
* Adds dmail folders ([#933](https://github.com/archetech/archon/issues/933)) ([7a7d175](https://github.com/archetech/archon/commit/7a7d1755c7576da7640fe91a5183d3865c20d6b0))
* Adds dmail forward, reply, reply-all ([#934](https://github.com/archetech/archon/issues/934)) ([842d572](https://github.com/archetech/archon/commit/842d57254f4b0f0193871d98f14d5053fa1ce4d9))
* Adds dmail reply links ([#988](https://github.com/archetech/archon/issues/988)) ([023e651](https://github.com/archetech/archon/commit/023e651bb6b931ba4528e93180719e7374fc8e5d))
* Adds dmail revocation ([#961](https://github.com/archetech/archon/issues/961)) ([efb3371](https://github.com/archetech/archon/commit/efb3371f2ffcbf2deb3e3fe84c8ce3aa68e7759f))
* Adds dmail to the web wallet ([#886](https://github.com/archetech/archon/issues/886)) ([2255631](https://github.com/archetech/archon/commit/2255631dbe7e8722725e9bb6a8c0eaee0416c080))
* Adds document assets to keymaster ([#775](https://github.com/archetech/archon/issues/775)) ([f87ceae](https://github.com/archetech/archon/commit/f87ceaec8e584e41ff19d352970dbeff64e089f5))
* Adds GroupVault DID type ([#827](https://github.com/archetech/archon/issues/827)) ([7ae9a7e](https://github.com/archetech/archon/commit/7ae9a7e3f0d642050b10cfeb5d139a223999fc4b)), closes [#823](https://github.com/archetech/archon/issues/823) [#825](https://github.com/archetech/archon/issues/825)
* Adds GroupVault option for secret members ([#850](https://github.com/archetech/archon/issues/850)) ([19cb01b](https://github.com/archetech/archon/commit/19cb01b322f50a5038102ac45daa6e2704b5506b))
* Adds IPFS package and service ([#398](https://github.com/archetech/archon/issues/398)) ([e12f4d5](https://github.com/archetech/archon/commit/e12f4d56610926261df6e91fd63a1443a88a7219))
* Adds local storage for GroupVaults ([#920](https://github.com/archetech/archon/issues/920)) ([5cec685](https://github.com/archetech/archon/commit/5cec6857dc8cec2e1ba073904711097e8f1716ba))
* Adds notice asset type ([#901](https://github.com/archetech/archon/issues/901)) ([664d2e8](https://github.com/archetech/archon/commit/664d2e87e2ff5462ba6300cd60929ba5ac2e22f5))
* Adds timestamps to DID metadata ([#786](https://github.com/archetech/archon/issues/786)) ([3a6dc7a](https://github.com/archetech/archon/commit/3a6dc7aa067792123f0f0fcf22e7b79191404807))
* Adds transfer-asset command ([#722](https://github.com/archetech/archon/issues/722)) ([ab1c48b](https://github.com/archetech/archon/commit/ab1c48b1d792a1c225140376f8b3a8131f36507c))
* Adds update-image command to CLI ([#745](https://github.com/archetech/archon/issues/745)) ([e346b8f](https://github.com/archetech/archon/commit/e346b8fdc609959acd716c6f8e0d6821083b9f46))
* Adds vaults to web wallet assets ([#858](https://github.com/archetech/archon/issues/858)) ([6d8bc44](https://github.com/archetech/archon/commit/6d8bc44e1dba9f575632d3f705f225552d1b1bb4))
* Adds version navigation to web wallet ([#532](https://github.com/archetech/archon/issues/532)) ([6f14f0e](https://github.com/archetech/archon/commit/6f14f0e89c986b01b647c81586537f29231a2d2c))
* browser extension add polls ([#925](https://github.com/archetech/archon/issues/925)) ([dfb9436](https://github.com/archetech/archon/commit/dfb943629f0bfec66d52609e7928292b11f6db45))
* Changed updateAsset to merge data ([#768](https://github.com/archetech/archon/issues/768)) ([5df6d26](https://github.com/archetech/archon/commit/5df6d26b4d728e54b90aff27f94156f4b042606a))
* Chrome browser extension ([#524](https://github.com/archetech/archon/issues/524)) ([32c2727](https://github.com/archetech/archon/commit/32c2727b8a91555273768bf20eafcb7a2b8e5f37))
* Chrome extension add image and rename DID support ([#734](https://github.com/archetech/archon/issues/734)) ([96ccd51](https://github.com/archetech/archon/commit/96ccd5123da92b4e4ddf2b8bbd72f302efc0b461))
* Chrome extension complete wallet tab ([#644](https://github.com/archetech/archon/issues/644)) ([78c460b](https://github.com/archetech/archon/commit/78c460b94af1d8a3cf40d56e2ab80ffb8082f980))
* complete identity tab in Chrome browser extension ([#657](https://github.com/archetech/archon/issues/657)) ([4dbb2d0](https://github.com/archetech/archon/commit/4dbb2d062e32a76191ad6d91c33cf9c451635c73))
* convert Cipher and common libs to TypeScript ([#680](https://github.com/archetech/archon/issues/680)) ([1af22d0](https://github.com/archetech/archon/commit/1af22d07770388d6f4f613fac4eecf37a6f4c6b8))
* convert Gatekeeper DB libs to TypeScript ([#678](https://github.com/archetech/archon/issues/678)) ([f34c62a](https://github.com/archetech/archon/commit/f34c62a8ddcaaab97fb8d13fcd1c12aabe088682))
* convert Gatekeeper lib to TypeScript ([#689](https://github.com/archetech/archon/issues/689)) ([f78b299](https://github.com/archetech/archon/commit/f78b2999e98890b968d0567ba09d47e08d159a18))
* convert Keymaster to TypeScript ([#709](https://github.com/archetech/archon/issues/709)) ([8381e89](https://github.com/archetech/archon/commit/8381e89f7ca7275df89da04a4962d80acf5e642d))
* convert KeymasterClient to TypeScript ([#714](https://github.com/archetech/archon/issues/714)) ([6d242fa](https://github.com/archetech/archon/commit/6d242fae2f3044c5f091acb1b908372e7c61a604))
* Enabled revoke did in web wallets ([#807](https://github.com/archetech/archon/issues/807)) ([ae1fde0](https://github.com/archetech/archon/commit/ae1fde0755d66e5c53be90d823eb74747f032066))
* Enables wallet metadata ([#1046](https://github.com/archetech/archon/issues/1046)) ([924d43c](https://github.com/archetech/archon/commit/924d43c1732bf26506d784a32de7b7e2c15c0d32))
* Enables web wallet to transfer asset ([#763](https://github.com/archetech/archon/issues/763)) ([2708dfc](https://github.com/archetech/archon/commit/2708dfca806578feae07c7516634574527bea2fb))
* encrypt web wallet ([#483](https://github.com/archetech/archon/issues/483)) ([db35216](https://github.com/archetech/archon/commit/db35216e095a139671150973e7985a1b75c1e146))
* extension add upload wallet feature ([#542](https://github.com/archetech/archon/issues/542)) ([4cdad2e](https://github.com/archetech/archon/commit/4cdad2e1c49c81d0136acce34af6047a8aeb84c0))
* implement CJS and ESM dual build in packages ([#831](https://github.com/archetech/archon/issues/831)) ([1488744](https://github.com/archetech/archon/commit/1488744146f4f6bef0b23a5a649ad0af2011a99d))
* Integrates search into refreshNotices ([#911](https://github.com/archetech/archon/issues/911)) ([580ccaf](https://github.com/archetech/archon/commit/580ccaff0fa659cbf544c167c3c9b61d20f470b1))
* issue credentials via the browser extension ([#577](https://github.com/archetech/archon/issues/577)) ([6d94b4d](https://github.com/archetech/archon/commit/6d94b4d4e84b4793028c855d0e67618694f87062))
* **issue-1107:** Return Valid MDIP Operation ([#1108](https://github.com/archetech/archon/issues/1108)) ([0e3d5b9](https://github.com/archetech/archon/commit/0e3d5b91e78ed07a8b2aa7104ffb2561c2a6ba0e))
* publish [@mdip](https://github.com/mdip) packages ([#327](https://github.com/archetech/archon/issues/327)) ([493161c](https://github.com/archetech/archon/commit/493161c05f777defd92278d35443b402e46a571f))
* Re-enable hash check on operations ([#463](https://github.com/archetech/archon/issues/463)) ([9159d7a](https://github.com/archetech/archon/commit/9159d7a0631c039cce09f558ae2a52de27baff1f))
* refactor wallet to use decorator pattern for optional encryption ([#479](https://github.com/archetech/archon/issues/479)) ([1318582](https://github.com/archetech/archon/commit/1318582c159a8f5735e070fa32f583500a8cfd8a))
* Revised update operation spec ([#1](https://github.com/archetech/archon/issues/1)) ([19aa56c](https://github.com/archetech/archon/commit/19aa56c8d4ffd08e07cbc63c98681085b6127573))
* **sapp858:** add gereateDID and return it from createIdOperation ([#1144](https://github.com/archetech/archon/issues/1144)) ([a6ffb11](https://github.com/archetech/archon/commit/a6ffb11a03fbd9cf5383a81f4aa25f820a35e753))
* Validate GroupVault item names ([#845](https://github.com/archetech/archon/issues/845)) ([beb8e33](https://github.com/archetech/archon/commit/beb8e33e3895a55b14138118f729fb3bec18802d))
* Web wallet checks ownership of asset before updating ([#761](https://github.com/archetech/archon/issues/761)) ([e20e6d7](https://github.com/archetech/archon/commit/e20e6d7feec100decdedf8a65c6f3f3df827c188))


### BREAKING CHANGES

* keymaster /names/:name now returns DID instead of resolving to docs
