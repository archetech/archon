# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# [0.8.0](https://github.com/archetech/archon/compare/@didcid/mcp-server@0.7.0...@didcid/mcp-server@0.8.0) (2027-01-01)


### Bug Fixes

* **keymaster:** add rotateVaultKey so a removed vault member cannot read later items ([#2370](https://github.com/archetech/archon/issues/2370)) ([ff2be87](https://github.com/archetech/archon/commit/ff2be87d9b5ebc5e348b6feadf7165c5ccd9cfac)), closes [#2361](https://github.com/archetech/archon/issues/2361)
* **keymaster:** keep wallet entries that do not resolve in fixWallet ([#2308](https://github.com/archetech/archon/issues/2308)) ([9cee4a5](https://github.com/archetech/archon/commit/9cee4a520c81a01872c886fae3e34f25248b6fc2)), closes [#2307](https://github.com/archetech/archon/issues/2307)
* **keymaster:** report owned assets the wallet is missing, and offer Fix for them ([#2330](https://github.com/archetech/archon/issues/2330)) ([4ccdd05](https://github.com/archetech/archon/commit/4ccdd05083f4d532a15699a53c8d5fe8d3e3d903)), closes [#2329](https://github.com/archetech/archon/issues/2329)
* **mcp-server:** leave out only tools that change, sign or reveal keys in read-only mode ([#2451](https://github.com/archetech/archon/issues/2451)) ([c2f278b](https://github.com/archetech/archon/commit/c2f278b902f0f9c44220bc7879d7fc6c73b0733f)), closes [#2442](https://github.com/archetech/archon/issues/2442)
* **mcp:** leave tools that reveal secrets out of read-only mode ([#2427](https://github.com/archetech/archon/issues/2427)) ([310ce73](https://github.com/archetech/archon/commit/310ce7369ef4477c9e7e4b03cd4134c16fa89761))


### Features

* **keymaster:** back up wallets without owned lists, and rebuild them on recovery ([#2325](https://github.com/archetech/archon/issues/2325)) ([0be7806](https://github.com/archetech/archon/commit/0be78061105cc5a63f005dbd727e5633ec67e96f)), closes [#2304](https://github.com/archetech/archon/issues/2304)
* **keymaster:** keep owned assets in a store of their own ([#2326](https://github.com/archetech/archon/issues/2326)) ([7c2037f](https://github.com/archetech/archon/commit/7c2037f116785b18a541b253476279400cfe407c)), closes [#2304](https://github.com/archetech/archon/issues/2304) [#2304](https://github.com/archetech/archon/issues/2304) [#2304](https://github.com/archetech/archon/issues/2304)
* **keymaster:** publish Memeplex collections and feeds ([#2352](https://github.com/archetech/archon/issues/2352)) ([28c41d8](https://github.com/archetech/archon/commit/28c41d8cb5d5f94cc76b6266f35c4e62fe960c63))
* **keymaster:** store a Memeplex paper's PDF and source ([#2353](https://github.com/archetech/archon/issues/2353)) ([9413042](https://github.com/archetech/archon/commit/94130420ff91595ac9f685f88c4abcf2ce905eca)), closes [#2351](https://github.com/archetech/archon/issues/2351)





# [0.7.0](https://github.com/archetech/archon/compare/@didcid/mcp-server@0.6.0...@didcid/mcp-server@0.7.0) (2026-12-18)


### Bug Fixes

* **keymaster:** report an empty --alias given to accept-credential ([#1872](https://github.com/archetech/archon/issues/1872)) ([f3bc2d5](https://github.com/archetech/archon/commit/f3bc2d5985a20b697e3db34baeb8571127d65c42))


### Features

* **keymaster:** act as a named identity in the Memeplex commands ([#2112](https://github.com/archetech/archon/issues/2112)) ([945e027](https://github.com/archetech/archon/commit/945e02754681fc5567a6f156f648bec18ee43b6f))
* **keymaster:** add Memeplex commands to the Keymaster, its CLI and the MCP server ([#1999](https://github.com/archetech/archon/issues/1999)) ([4e17ed7](https://github.com/archetech/archon/commit/4e17ed7d423bd6b5de33991435ff41beff349aa7))
* **keymaster:** continue a Memeplex publication ([#2026](https://github.com/archetech/archon/issues/2026)) ([71bd2a5](https://github.com/archetech/archon/commit/71bd2a5c61e78ef83177c62490493bb7e1d6bba7)), closes [#2022](https://github.com/archetech/archon/issues/2022)
* **keymaster:** let a client state its site address on its DID ([#2003](https://github.com/archetech/archon/issues/2003)) ([c7363e1](https://github.com/archetech/archon/commit/c7363e1641c43ba3612ee686b38f406c0f3e60ca))
* **memeplex:** add collections, for books, periodicals and lists ([#2033](https://github.com/archetech/archon/issues/2033)) ([4929edb](https://github.com/archetech/archon/commit/4929edb3917422dc16824762f7a72c3aac46d1be))





# 0.6.0 (2026-11-27)


### Bug Fixes

* **keymaster:** give a new identity or alias no slash in its name, and read a vault item's name with one ([#1759](https://github.com/archetech/archon/issues/1759)) ([df97884](https://github.com/archetech/archon/commit/df978841b716751be9facd020b8041699f024b34))
* **keymaster:** protect Lightning funds when removing a wallet or identity ([#1548](https://github.com/archetech/archon/issues/1548)) ([e1f68b5](https://github.com/archetech/archon/commit/e1f68b58575ab6bf816f2510ab7d772f3cdea55a))


### Features

* **cashu:** add the Cashu commands to the SDKs, CLIs and MCP ([#1525](https://github.com/archetech/archon/issues/1525)) ([0647109](https://github.com/archetech/archon/commit/06471097da6b012d50021774458fea75b3273086))
* **cashu:** send ecash locked to a DID over DIDComm ([#1526](https://github.com/archetech/archon/issues/1526)) ([0c46631](https://github.com/archetech/archon/commit/0c46631a64703d0c9987bbce458cac6a71d47558))
* **keymaster:** make, list, change and revoke an app's grant from the command line and MCP ([#1716](https://github.com/archetech/archon/issues/1716)) ([0199e71](https://github.com/archetech/archon/commit/0199e716045dcd8d50cd17223c9943e924076165))
* **keymaster:** pay a Cashu payment request ([#1605](https://github.com/archetech/archon/issues/1605)) ([ee48af1](https://github.com/archetech/archon/commit/ee48af1ebd089c21180f4641a5a2f98f31bcc21c)), closes [#1596](https://github.com/archetech/archon/issues/1596)
* **wallet-ui:** decode and pay a Cashu payment request from the Cashu view ([#1606](https://github.com/archetech/archon/issues/1606)) ([a84d5cf](https://github.com/archetech/archon/commit/a84d5cffda07607c7a8c951287168cee7b519a73)), closes [#1596](https://github.com/archetech/archon/issues/1596)
* **wallet:** name a grant request by archon://auth?grant=, and open it in every wallet ([#1720](https://github.com/archetech/archon/issues/1720)) ([a1ac285](https://github.com/archetech/archon/commit/a1ac2859e45e169e13f4ff175e7111a107fcc393))



# 0.14.0 (2026-10-30)


### Bug Fixes

* **dmail:** Make cc optional, and name the field that was wrong ([#932](https://github.com/archetech/archon/issues/932)) ([7a25724](https://github.com/archetech/archon/commit/7a25724e068fdf044463053f49cb6c28671c6f6a)), closes [#424](https://github.com/archetech/archon/issues/424)
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* **keymaster:** Make a wallet path mean a path under both backends ([#1074](https://github.com/archetech/archon/issues/1074)) ([93bc05d](https://github.com/archetech/archon/commit/93bc05dcb947d67f0be1f3e58ccb4fd3c3b69c6b)), closes [#1073](https://github.com/archetech/archon/issues/1073)
* **keymaster:** Make wallet creation a decision, not a side effect of reading ([#1050](https://github.com/archetech/archon/issues/1050)) ([2890125](https://github.com/archetech/archon/commit/2890125ed2fac4c908c30d1a897caccfc78c5807)), closes [#1037](https://github.com/archetech/archon/issues/1037) [#1037](https://github.com/archetech/archon/issues/1037) [#1051](https://github.com/archetech/archon/issues/1051)
* report unfetchable asset bytes as an error, not as null ([#738](https://github.com/archetech/archon/issues/738)) ([#739](https://github.com/archetech/archon/issues/739)) ([0fd3cfc](https://github.com/archetech/archon/commit/0fd3cfcb961c0057800c547407a63bd11ba534cd)), closes [#734](https://github.com/archetech/archon/issues/734) [#737](https://github.com/archetech/archon/issues/737)
* return asset image/file tools as MCP content blocks ([#721](https://github.com/archetech/archon/issues/721)) ([#724](https://github.com/archetech/archon/issues/724)) ([3d6189a](https://github.com/archetech/archon/commit/3d6189a9b2448b6b49ee126490a8f1999a74bdeb))
* return MCP-spec tool results (isError, structuredContent) ([#719](https://github.com/archetech/archon/issues/719)) ([8242c99](https://github.com/archetech/archon/commit/8242c99c34386b7e1cb825a17b62b396d592e7ca)), closes [#691](https://github.com/archetech/archon/issues/691)


### Features

* add Archon MCP server ([#605](https://github.com/archetech/archon/issues/605)) ([7cb9b34](https://github.com/archetech/archon/commit/7cb9b340c4ea5fa9bc353f680f06ef05a38c49d5))
* author real input schemas for structured-object tools ([#727](https://github.com/archetech/archon/issues/727)) ([#732](https://github.com/archetech/archon/issues/732)) ([2ac744b](https://github.com/archetech/archon/commit/2ac744b91ad174219e5102087785d7043557f97d)), closes [#728](https://github.com/archetech/archon/issues/728)
* **cli:** Keep the wallet where the CLI can find it from any directory ([#1072](https://github.com/archetech/archon/issues/1072)) ([e5c8189](https://github.com/archetech/archon/commit/e5c8189558ff538af6afb963cf300defe63d3cb9)), closes [#980](https://github.com/archetech/archon/issues/980) [#980](https://github.com/archetech/archon/issues/980)
* **config:** Move the wallet passphrase to ARCHON_PASSPHRASE everywhere ([#1070](https://github.com/archetech/archon/issues/1070)) ([42e4db9](https://github.com/archetech/archon/commit/42e4db9b7890c6f1e53432020a519db6ec02804e)), closes [#1020](https://github.com/archetech/archon/issues/1020)
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* **didcomm:** Credential exchange over DIDComm (issue-credential 3.0) ([#919](https://github.com/archetech/archon/issues/919)) ([fce46f8](https://github.com/archetech/archon/commit/fce46f8d76f90f2614c1b05558b01c6a6d3a6848)), closes [#905](https://github.com/archetech/archon/issues/905) [#920](https://github.com/archetech/archon/issues/920)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* implement the MCP resources capability ([#725](https://github.com/archetech/archon/issues/725)) ([#734](https://github.com/archetech/archon/issues/734)) ([1ba5d0d](https://github.com/archetech/archon/commit/1ba5d0dd8345f75b8f9ca231f217c63d744bba4d)), closes [#721](https://github.com/archetech/archon/issues/721)
* **keymaster:** add DID document check and repair commands ([#1259](https://github.com/archetech/archon/issues/1259)) ([8ba7113](https://github.com/archetech/archon/commit/8ba711342237b49bd072131dd28a1c230f1cb9c4))
* **keymaster:** Let a user publish the assertion key ([#1102](https://github.com/archetech/archon/issues/1102)) ([e76cab3](https://github.com/archetech/archon/commit/e76cab37adb8e65bda1dd5f7bd6cb55763958b8f)), closes [#1085](https://github.com/archetech/archon/issues/1085)
* **keymaster:** support historical verification of credential responses ([#1299](https://github.com/archetech/archon/issues/1299)) ([79b6606](https://github.com/archetech/archon/commit/79b660620ed0e5576337afbf63145b7f8609fd6a)), closes [#1290](https://github.com/archetech/archon/issues/1290) [#1300](https://github.com/archetech/archon/issues/1300)
* link large file assets instead of inlining base64 ([#735](https://github.com/archetech/archon/issues/735)) ([#737](https://github.com/archetech/archon/issues/737)) ([affdc35](https://github.com/archetech/archon/commit/affdc3554b9c172e61d1b64e5e4cb37510a760c9)), closes [#725](https://github.com/archetech/archon/issues/725) [#734](https://github.com/archetech/archon/issues/734)
* **python-cli:** Open the same SQLite wallet the TypeScript CLI does ([#1076](https://github.com/archetech/archon/issues/1076)) ([5da2722](https://github.com/archetech/archon/commit/5da27225c7e4a81376bcaa64f11e64d00ae864d7)), closes [#1072](https://github.com/archetech/archon/issues/1072) [#1075](https://github.com/archetech/archon/issues/1075)
* return vault items and dmail attachments as resource blocks ([#726](https://github.com/archetech/archon/issues/726)) ([#736](https://github.com/archetech/archon/issues/736)) ([44fad35](https://github.com/archetech/archon/commit/44fad354bc3d0176b8054b601597c38fbc7bad93)), closes [#725](https://github.com/archetech/archon/issues/725)
* Separate acknowledging DIDComm messages from retrieving them ([#884](https://github.com/archetech/archon/issues/884)) ([56d095a](https://github.com/archetech/archon/commit/56d095a554093a6612dd5f7f212ddc3a24c1b848)), closes [#883](https://github.com/archetech/archon/issues/883)
* type MCP tool handlers and declare selective output schemas ([#720](https://github.com/archetech/archon/issues/720)) ([#728](https://github.com/archetech/archon/issues/728)) ([c52586f](https://github.com/archetech/archon/commit/c52586f25a24d01b2faf9e49752bf01799b1fded)), closes [#727](https://github.com/archetech/archon/issues/727) [#724](https://github.com/archetech/archon/issues/724)


### BREAKING CHANGES

* MCP tool results no longer use the `{ ok, result }` /
`{ ok, error }` envelope. Failures set `isError: true` with the message as text;
successes return the payload as JSON text plus `structuredContent` for objects.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>

* fix: gate structuredContent on the serialized payload

A JS object can serialize to a JSON scalar -- a Date, or anything with a
toJSON() returning a non-object -- so testing the raw result let a string
through as structuredContent, which MCP requires to be a JSON object. Gate on
the parsed payload instead, so the object guarantee holds by construction.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>





# 0.5.0 (2026-10-30)


### Bug Fixes

* **dmail:** Make cc optional, and name the field that was wrong ([#932](https://github.com/archetech/archon/issues/932)) ([7a25724](https://github.com/archetech/archon/commit/7a25724e068fdf044463053f49cb6c28671c6f6a)), closes [#424](https://github.com/archetech/archon/issues/424)
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* **keymaster:** Make a wallet path mean a path under both backends ([#1074](https://github.com/archetech/archon/issues/1074)) ([93bc05d](https://github.com/archetech/archon/commit/93bc05dcb947d67f0be1f3e58ccb4fd3c3b69c6b)), closes [#1073](https://github.com/archetech/archon/issues/1073)
* **keymaster:** Make wallet creation a decision, not a side effect of reading ([#1050](https://github.com/archetech/archon/issues/1050)) ([2890125](https://github.com/archetech/archon/commit/2890125ed2fac4c908c30d1a897caccfc78c5807)), closes [#1037](https://github.com/archetech/archon/issues/1037) [#1037](https://github.com/archetech/archon/issues/1037) [#1051](https://github.com/archetech/archon/issues/1051)
* report unfetchable asset bytes as an error, not as null ([#738](https://github.com/archetech/archon/issues/738)) ([#739](https://github.com/archetech/archon/issues/739)) ([0fd3cfc](https://github.com/archetech/archon/commit/0fd3cfcb961c0057800c547407a63bd11ba534cd)), closes [#734](https://github.com/archetech/archon/issues/734) [#737](https://github.com/archetech/archon/issues/737)
* return asset image/file tools as MCP content blocks ([#721](https://github.com/archetech/archon/issues/721)) ([#724](https://github.com/archetech/archon/issues/724)) ([3d6189a](https://github.com/archetech/archon/commit/3d6189a9b2448b6b49ee126490a8f1999a74bdeb))
* return MCP-spec tool results (isError, structuredContent) ([#719](https://github.com/archetech/archon/issues/719)) ([8242c99](https://github.com/archetech/archon/commit/8242c99c34386b7e1cb825a17b62b396d592e7ca)), closes [#691](https://github.com/archetech/archon/issues/691)


### Features

* add Archon MCP server ([#605](https://github.com/archetech/archon/issues/605)) ([7cb9b34](https://github.com/archetech/archon/commit/7cb9b340c4ea5fa9bc353f680f06ef05a38c49d5))
* author real input schemas for structured-object tools ([#727](https://github.com/archetech/archon/issues/727)) ([#732](https://github.com/archetech/archon/issues/732)) ([2ac744b](https://github.com/archetech/archon/commit/2ac744b91ad174219e5102087785d7043557f97d)), closes [#728](https://github.com/archetech/archon/issues/728)
* **cli:** Keep the wallet where the CLI can find it from any directory ([#1072](https://github.com/archetech/archon/issues/1072)) ([e5c8189](https://github.com/archetech/archon/commit/e5c8189558ff538af6afb963cf300defe63d3cb9)), closes [#980](https://github.com/archetech/archon/issues/980) [#980](https://github.com/archetech/archon/issues/980)
* **config:** Move the wallet passphrase to ARCHON_PASSPHRASE everywhere ([#1070](https://github.com/archetech/archon/issues/1070)) ([42e4db9](https://github.com/archetech/archon/commit/42e4db9b7890c6f1e53432020a519db6ec02804e)), closes [#1020](https://github.com/archetech/archon/issues/1020)
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* **didcomm:** Credential exchange over DIDComm (issue-credential 3.0) ([#919](https://github.com/archetech/archon/issues/919)) ([fce46f8](https://github.com/archetech/archon/commit/fce46f8d76f90f2614c1b05558b01c6a6d3a6848)), closes [#905](https://github.com/archetech/archon/issues/905) [#920](https://github.com/archetech/archon/issues/920)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* implement the MCP resources capability ([#725](https://github.com/archetech/archon/issues/725)) ([#734](https://github.com/archetech/archon/issues/734)) ([1ba5d0d](https://github.com/archetech/archon/commit/1ba5d0dd8345f75b8f9ca231f217c63d744bba4d)), closes [#721](https://github.com/archetech/archon/issues/721)
* **keymaster:** add DID document check and repair commands ([#1259](https://github.com/archetech/archon/issues/1259)) ([8ba7113](https://github.com/archetech/archon/commit/8ba711342237b49bd072131dd28a1c230f1cb9c4))
* **keymaster:** Let a user publish the assertion key ([#1102](https://github.com/archetech/archon/issues/1102)) ([e76cab3](https://github.com/archetech/archon/commit/e76cab37adb8e65bda1dd5f7bd6cb55763958b8f)), closes [#1085](https://github.com/archetech/archon/issues/1085)
* **keymaster:** support historical verification of credential responses ([#1299](https://github.com/archetech/archon/issues/1299)) ([79b6606](https://github.com/archetech/archon/commit/79b660620ed0e5576337afbf63145b7f8609fd6a)), closes [#1290](https://github.com/archetech/archon/issues/1290) [#1300](https://github.com/archetech/archon/issues/1300)
* link large file assets instead of inlining base64 ([#735](https://github.com/archetech/archon/issues/735)) ([#737](https://github.com/archetech/archon/issues/737)) ([affdc35](https://github.com/archetech/archon/commit/affdc3554b9c172e61d1b64e5e4cb37510a760c9)), closes [#725](https://github.com/archetech/archon/issues/725) [#734](https://github.com/archetech/archon/issues/734)
* **python-cli:** Open the same SQLite wallet the TypeScript CLI does ([#1076](https://github.com/archetech/archon/issues/1076)) ([5da2722](https://github.com/archetech/archon/commit/5da27225c7e4a81376bcaa64f11e64d00ae864d7)), closes [#1072](https://github.com/archetech/archon/issues/1072) [#1075](https://github.com/archetech/archon/issues/1075)
* return vault items and dmail attachments as resource blocks ([#726](https://github.com/archetech/archon/issues/726)) ([#736](https://github.com/archetech/archon/issues/736)) ([44fad35](https://github.com/archetech/archon/commit/44fad354bc3d0176b8054b601597c38fbc7bad93)), closes [#725](https://github.com/archetech/archon/issues/725)
* Separate acknowledging DIDComm messages from retrieving them ([#884](https://github.com/archetech/archon/issues/884)) ([56d095a](https://github.com/archetech/archon/commit/56d095a554093a6612dd5f7f212ddc3a24c1b848)), closes [#883](https://github.com/archetech/archon/issues/883)
* type MCP tool handlers and declare selective output schemas ([#720](https://github.com/archetech/archon/issues/720)) ([#728](https://github.com/archetech/archon/issues/728)) ([c52586f](https://github.com/archetech/archon/commit/c52586f25a24d01b2faf9e49752bf01799b1fded)), closes [#727](https://github.com/archetech/archon/issues/727) [#724](https://github.com/archetech/archon/issues/724)


### BREAKING CHANGES

* MCP tool results no longer use the `{ ok, result }` /
`{ ok, error }` envelope. Failures set `isError: true` with the message as text;
successes return the payload as JSON text plus `structuredContent` for objects.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>

* fix: gate structuredContent on the serialized payload

A JS object can serialize to a JSON scalar -- a Date, or anything with a
toJSON() returning a non-object -- so testing the raw result let a string
through as structuredContent, which MCP requires to be a JSON object. Gate on
the parsed payload instead, so the object guarantee holds by construction.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>





# 0.4.0 (2026-09-24)


### Bug Fixes

* **dmail:** Make cc optional, and name the field that was wrong ([#932](https://github.com/archetech/archon/issues/932)) ([7a25724](https://github.com/archetech/archon/commit/7a25724e068fdf044463053f49cb6c28671c6f6a)), closes [#424](https://github.com/archetech/archon/issues/424)
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* **keymaster:** Make a wallet path mean a path under both backends ([#1074](https://github.com/archetech/archon/issues/1074)) ([93bc05d](https://github.com/archetech/archon/commit/93bc05dcb947d67f0be1f3e58ccb4fd3c3b69c6b)), closes [#1073](https://github.com/archetech/archon/issues/1073)
* **keymaster:** Make wallet creation a decision, not a side effect of reading ([#1050](https://github.com/archetech/archon/issues/1050)) ([2890125](https://github.com/archetech/archon/commit/2890125ed2fac4c908c30d1a897caccfc78c5807)), closes [#1037](https://github.com/archetech/archon/issues/1037) [#1037](https://github.com/archetech/archon/issues/1037) [#1051](https://github.com/archetech/archon/issues/1051)
* report unfetchable asset bytes as an error, not as null ([#738](https://github.com/archetech/archon/issues/738)) ([#739](https://github.com/archetech/archon/issues/739)) ([0fd3cfc](https://github.com/archetech/archon/commit/0fd3cfcb961c0057800c547407a63bd11ba534cd)), closes [#734](https://github.com/archetech/archon/issues/734) [#737](https://github.com/archetech/archon/issues/737)
* return asset image/file tools as MCP content blocks ([#721](https://github.com/archetech/archon/issues/721)) ([#724](https://github.com/archetech/archon/issues/724)) ([3d6189a](https://github.com/archetech/archon/commit/3d6189a9b2448b6b49ee126490a8f1999a74bdeb))
* return MCP-spec tool results (isError, structuredContent) ([#719](https://github.com/archetech/archon/issues/719)) ([8242c99](https://github.com/archetech/archon/commit/8242c99c34386b7e1cb825a17b62b396d592e7ca)), closes [#691](https://github.com/archetech/archon/issues/691)


### Features

* add Archon MCP server ([#605](https://github.com/archetech/archon/issues/605)) ([7cb9b34](https://github.com/archetech/archon/commit/7cb9b340c4ea5fa9bc353f680f06ef05a38c49d5))
* author real input schemas for structured-object tools ([#727](https://github.com/archetech/archon/issues/727)) ([#732](https://github.com/archetech/archon/issues/732)) ([2ac744b](https://github.com/archetech/archon/commit/2ac744b91ad174219e5102087785d7043557f97d)), closes [#728](https://github.com/archetech/archon/issues/728)
* **cli:** Keep the wallet where the CLI can find it from any directory ([#1072](https://github.com/archetech/archon/issues/1072)) ([e5c8189](https://github.com/archetech/archon/commit/e5c8189558ff538af6afb963cf300defe63d3cb9)), closes [#980](https://github.com/archetech/archon/issues/980) [#980](https://github.com/archetech/archon/issues/980)
* **config:** Move the wallet passphrase to ARCHON_PASSPHRASE everywhere ([#1070](https://github.com/archetech/archon/issues/1070)) ([42e4db9](https://github.com/archetech/archon/commit/42e4db9b7890c6f1e53432020a519db6ec02804e)), closes [#1020](https://github.com/archetech/archon/issues/1020)
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* **didcomm:** Credential exchange over DIDComm (issue-credential 3.0) ([#919](https://github.com/archetech/archon/issues/919)) ([fce46f8](https://github.com/archetech/archon/commit/fce46f8d76f90f2614c1b05558b01c6a6d3a6848)), closes [#905](https://github.com/archetech/archon/issues/905) [#920](https://github.com/archetech/archon/issues/920)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* implement the MCP resources capability ([#725](https://github.com/archetech/archon/issues/725)) ([#734](https://github.com/archetech/archon/issues/734)) ([1ba5d0d](https://github.com/archetech/archon/commit/1ba5d0dd8345f75b8f9ca231f217c63d744bba4d)), closes [#721](https://github.com/archetech/archon/issues/721)
* **keymaster:** add DID document check and repair commands ([#1259](https://github.com/archetech/archon/issues/1259)) ([8ba7113](https://github.com/archetech/archon/commit/8ba711342237b49bd072131dd28a1c230f1cb9c4))
* **keymaster:** Let a user publish the assertion key ([#1102](https://github.com/archetech/archon/issues/1102)) ([e76cab3](https://github.com/archetech/archon/commit/e76cab37adb8e65bda1dd5f7bd6cb55763958b8f)), closes [#1085](https://github.com/archetech/archon/issues/1085)
* link large file assets instead of inlining base64 ([#735](https://github.com/archetech/archon/issues/735)) ([#737](https://github.com/archetech/archon/issues/737)) ([affdc35](https://github.com/archetech/archon/commit/affdc3554b9c172e61d1b64e5e4cb37510a760c9)), closes [#725](https://github.com/archetech/archon/issues/725) [#734](https://github.com/archetech/archon/issues/734)
* **python-cli:** Open the same SQLite wallet the TypeScript CLI does ([#1076](https://github.com/archetech/archon/issues/1076)) ([5da2722](https://github.com/archetech/archon/commit/5da27225c7e4a81376bcaa64f11e64d00ae864d7)), closes [#1072](https://github.com/archetech/archon/issues/1072) [#1075](https://github.com/archetech/archon/issues/1075)
* return vault items and dmail attachments as resource blocks ([#726](https://github.com/archetech/archon/issues/726)) ([#736](https://github.com/archetech/archon/issues/736)) ([44fad35](https://github.com/archetech/archon/commit/44fad354bc3d0176b8054b601597c38fbc7bad93)), closes [#725](https://github.com/archetech/archon/issues/725)
* Separate acknowledging DIDComm messages from retrieving them ([#884](https://github.com/archetech/archon/issues/884)) ([56d095a](https://github.com/archetech/archon/commit/56d095a554093a6612dd5f7f212ddc3a24c1b848)), closes [#883](https://github.com/archetech/archon/issues/883)
* type MCP tool handlers and declare selective output schemas ([#720](https://github.com/archetech/archon/issues/720)) ([#728](https://github.com/archetech/archon/issues/728)) ([c52586f](https://github.com/archetech/archon/commit/c52586f25a24d01b2faf9e49752bf01799b1fded)), closes [#727](https://github.com/archetech/archon/issues/727) [#724](https://github.com/archetech/archon/issues/724)


### BREAKING CHANGES

* MCP tool results no longer use the `{ ok, result }` /
`{ ok, error }` envelope. Failures set `isError: true` with the message as text;
successes return the payload as JSON text plus `structuredContent` for objects.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>

* fix: gate structuredContent on the serialized payload

A JS object can serialize to a JSON scalar -- a Date, or anything with a
toJSON() returning a non-object -- so testing the raw result let a string
through as structuredContent, which MCP requires to be a JSON object. Gate on
the parsed payload instead, so the object guarantee holds by construction.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>





## 0.3.3 (2026-08-26)


### Bug Fixes

* **dmail:** Make cc optional, and name the field that was wrong ([#932](https://github.com/archetech/archon/issues/932)) ([7a25724](https://github.com/archetech/archon/commit/7a25724e068fdf044463053f49cb6c28671c6f6a)), closes [#424](https://github.com/archetech/archon/issues/424)
* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* report unfetchable asset bytes as an error, not as null ([#738](https://github.com/archetech/archon/issues/738)) ([#739](https://github.com/archetech/archon/issues/739)) ([0fd3cfc](https://github.com/archetech/archon/commit/0fd3cfcb961c0057800c547407a63bd11ba534cd)), closes [#734](https://github.com/archetech/archon/issues/734) [#737](https://github.com/archetech/archon/issues/737)
* return asset image/file tools as MCP content blocks ([#721](https://github.com/archetech/archon/issues/721)) ([#724](https://github.com/archetech/archon/issues/724)) ([3d6189a](https://github.com/archetech/archon/commit/3d6189a9b2448b6b49ee126490a8f1999a74bdeb))
* return MCP-spec tool results (isError, structuredContent) ([#719](https://github.com/archetech/archon/issues/719)) ([8242c99](https://github.com/archetech/archon/commit/8242c99c34386b7e1cb825a17b62b396d592e7ca)), closes [#691](https://github.com/archetech/archon/issues/691)


### Features

* add Archon MCP server ([#605](https://github.com/archetech/archon/issues/605)) ([7cb9b34](https://github.com/archetech/archon/commit/7cb9b340c4ea5fa9bc353f680f06ef05a38c49d5))
* author real input schemas for structured-object tools ([#727](https://github.com/archetech/archon/issues/727)) ([#732](https://github.com/archetech/archon/issues/732)) ([2ac744b](https://github.com/archetech/archon/commit/2ac744b91ad174219e5102087785d7043557f97d)), closes [#728](https://github.com/archetech/archon/issues/728)
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* **didcomm:** Credential exchange over DIDComm (issue-credential 3.0) ([#919](https://github.com/archetech/archon/issues/919)) ([fce46f8](https://github.com/archetech/archon/commit/fce46f8d76f90f2614c1b05558b01c6a6d3a6848)), closes [#905](https://github.com/archetech/archon/issues/905) [#920](https://github.com/archetech/archon/issues/920)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* implement the MCP resources capability ([#725](https://github.com/archetech/archon/issues/725)) ([#734](https://github.com/archetech/archon/issues/734)) ([1ba5d0d](https://github.com/archetech/archon/commit/1ba5d0dd8345f75b8f9ca231f217c63d744bba4d)), closes [#721](https://github.com/archetech/archon/issues/721)
* link large file assets instead of inlining base64 ([#735](https://github.com/archetech/archon/issues/735)) ([#737](https://github.com/archetech/archon/issues/737)) ([affdc35](https://github.com/archetech/archon/commit/affdc3554b9c172e61d1b64e5e4cb37510a760c9)), closes [#725](https://github.com/archetech/archon/issues/725) [#734](https://github.com/archetech/archon/issues/734)
* return vault items and dmail attachments as resource blocks ([#726](https://github.com/archetech/archon/issues/726)) ([#736](https://github.com/archetech/archon/issues/736)) ([44fad35](https://github.com/archetech/archon/commit/44fad354bc3d0176b8054b601597c38fbc7bad93)), closes [#725](https://github.com/archetech/archon/issues/725)
* Separate acknowledging DIDComm messages from retrieving them ([#884](https://github.com/archetech/archon/issues/884)) ([56d095a](https://github.com/archetech/archon/commit/56d095a554093a6612dd5f7f212ddc3a24c1b848)), closes [#883](https://github.com/archetech/archon/issues/883)
* type MCP tool handlers and declare selective output schemas ([#720](https://github.com/archetech/archon/issues/720)) ([#728](https://github.com/archetech/archon/issues/728)) ([c52586f](https://github.com/archetech/archon/commit/c52586f25a24d01b2faf9e49752bf01799b1fded)), closes [#727](https://github.com/archetech/archon/issues/727) [#724](https://github.com/archetech/archon/issues/724)


### BREAKING CHANGES

* MCP tool results no longer use the `{ ok, result }` /
`{ ok, error }` envelope. Failures set `isError: true` with the message as text;
successes return the payload as JSON text plus `structuredContent` for objects.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>

* fix: gate structuredContent on the serialized payload

A JS object can serialize to a JSON scalar -- a Date, or anything with a
toJSON() returning a non-object -- so testing the raw result let a string
through as structuredContent, which MCP requires to be a JSON object. Gate on
the parsed payload instead, so the object guarantee holds by construction.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>





## 0.3.2 (2026-07-31)


### Bug Fixes

* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* report unfetchable asset bytes as an error, not as null ([#738](https://github.com/archetech/archon/issues/738)) ([#739](https://github.com/archetech/archon/issues/739)) ([0fd3cfc](https://github.com/archetech/archon/commit/0fd3cfcb961c0057800c547407a63bd11ba534cd)), closes [#734](https://github.com/archetech/archon/issues/734) [#737](https://github.com/archetech/archon/issues/737)
* return asset image/file tools as MCP content blocks ([#721](https://github.com/archetech/archon/issues/721)) ([#724](https://github.com/archetech/archon/issues/724)) ([3d6189a](https://github.com/archetech/archon/commit/3d6189a9b2448b6b49ee126490a8f1999a74bdeb))
* return MCP-spec tool results (isError, structuredContent) ([#719](https://github.com/archetech/archon/issues/719)) ([8242c99](https://github.com/archetech/archon/commit/8242c99c34386b7e1cb825a17b62b396d592e7ca)), closes [#691](https://github.com/archetech/archon/issues/691)


### Features

* add Archon MCP server ([#605](https://github.com/archetech/archon/issues/605)) ([7cb9b34](https://github.com/archetech/archon/commit/7cb9b340c4ea5fa9bc353f680f06ef05a38c49d5))
* author real input schemas for structured-object tools ([#727](https://github.com/archetech/archon/issues/727)) ([#732](https://github.com/archetech/archon/issues/732)) ([2ac744b](https://github.com/archetech/archon/commit/2ac744b91ad174219e5102087785d7043557f97d)), closes [#728](https://github.com/archetech/archon/issues/728)
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* implement the MCP resources capability ([#725](https://github.com/archetech/archon/issues/725)) ([#734](https://github.com/archetech/archon/issues/734)) ([1ba5d0d](https://github.com/archetech/archon/commit/1ba5d0dd8345f75b8f9ca231f217c63d744bba4d)), closes [#721](https://github.com/archetech/archon/issues/721)
* link large file assets instead of inlining base64 ([#735](https://github.com/archetech/archon/issues/735)) ([#737](https://github.com/archetech/archon/issues/737)) ([affdc35](https://github.com/archetech/archon/commit/affdc3554b9c172e61d1b64e5e4cb37510a760c9)), closes [#725](https://github.com/archetech/archon/issues/725) [#734](https://github.com/archetech/archon/issues/734)
* return vault items and dmail attachments as resource blocks ([#726](https://github.com/archetech/archon/issues/726)) ([#736](https://github.com/archetech/archon/issues/736)) ([44fad35](https://github.com/archetech/archon/commit/44fad354bc3d0176b8054b601597c38fbc7bad93)), closes [#725](https://github.com/archetech/archon/issues/725)
* type MCP tool handlers and declare selective output schemas ([#720](https://github.com/archetech/archon/issues/720)) ([#728](https://github.com/archetech/archon/issues/728)) ([c52586f](https://github.com/archetech/archon/commit/c52586f25a24d01b2faf9e49752bf01799b1fded)), closes [#727](https://github.com/archetech/archon/issues/727) [#724](https://github.com/archetech/archon/issues/724)


### BREAKING CHANGES

* MCP tool results no longer use the `{ ok, result }` /
`{ ok, error }` envelope. Failures set `isError: true` with the message as text;
successes return the payload as JSON text plus `structuredContent` for objects.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>

* fix: gate structuredContent on the serialized payload

A JS object can serialize to a JSON scalar -- a Date, or anything with a
toJSON() returning a non-object -- so testing the raw result let a string
through as structuredContent, which MCP requires to be a JSON object. Gate on
the parsed payload instead, so the object guarantee holds by construction.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>





## 0.3.1 (2026-07-20)


### Bug Fixes

* extract lightweight service clients ([#707](https://github.com/archetech/archon/issues/707)) ([94b1698](https://github.com/archetech/archon/commit/94b1698b6cbd633db6f5bf911aaac16c95ee4ee2))
* report unfetchable asset bytes as an error, not as null ([#738](https://github.com/archetech/archon/issues/738)) ([#739](https://github.com/archetech/archon/issues/739)) ([0fd3cfc](https://github.com/archetech/archon/commit/0fd3cfcb961c0057800c547407a63bd11ba534cd)), closes [#734](https://github.com/archetech/archon/issues/734) [#737](https://github.com/archetech/archon/issues/737)
* return asset image/file tools as MCP content blocks ([#721](https://github.com/archetech/archon/issues/721)) ([#724](https://github.com/archetech/archon/issues/724)) ([3d6189a](https://github.com/archetech/archon/commit/3d6189a9b2448b6b49ee126490a8f1999a74bdeb))
* return MCP-spec tool results (isError, structuredContent) ([#719](https://github.com/archetech/archon/issues/719)) ([8242c99](https://github.com/archetech/archon/commit/8242c99c34386b7e1cb825a17b62b396d592e7ca)), closes [#691](https://github.com/archetech/archon/issues/691)


### Features

* add Archon MCP server ([#605](https://github.com/archetech/archon/issues/605)) ([7cb9b34](https://github.com/archetech/archon/commit/7cb9b340c4ea5fa9bc353f680f06ef05a38c49d5))
* author real input schemas for structured-object tools ([#727](https://github.com/archetech/archon/issues/727)) ([#732](https://github.com/archetech/archon/issues/732)) ([2ac744b](https://github.com/archetech/archon/commit/2ac744b91ad174219e5102087785d7043557f97d)), closes [#728](https://github.com/archetech/archon/issues/728)
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))
* implement the MCP resources capability ([#725](https://github.com/archetech/archon/issues/725)) ([#734](https://github.com/archetech/archon/issues/734)) ([1ba5d0d](https://github.com/archetech/archon/commit/1ba5d0dd8345f75b8f9ca231f217c63d744bba4d)), closes [#721](https://github.com/archetech/archon/issues/721)
* link large file assets instead of inlining base64 ([#735](https://github.com/archetech/archon/issues/735)) ([#737](https://github.com/archetech/archon/issues/737)) ([affdc35](https://github.com/archetech/archon/commit/affdc3554b9c172e61d1b64e5e4cb37510a760c9)), closes [#725](https://github.com/archetech/archon/issues/725) [#734](https://github.com/archetech/archon/issues/734)
* return vault items and dmail attachments as resource blocks ([#726](https://github.com/archetech/archon/issues/726)) ([#736](https://github.com/archetech/archon/issues/736)) ([44fad35](https://github.com/archetech/archon/commit/44fad354bc3d0176b8054b601597c38fbc7bad93)), closes [#725](https://github.com/archetech/archon/issues/725)
* type MCP tool handlers and declare selective output schemas ([#720](https://github.com/archetech/archon/issues/720)) ([#728](https://github.com/archetech/archon/issues/728)) ([c52586f](https://github.com/archetech/archon/commit/c52586f25a24d01b2faf9e49752bf01799b1fded)), closes [#727](https://github.com/archetech/archon/issues/727) [#724](https://github.com/archetech/archon/issues/724)


### BREAKING CHANGES

* MCP tool results no longer use the `{ ok, result }` /
`{ ok, error }` envelope. Failures set `isError: true` with the message as text;
successes return the payload as JSON text plus `structuredContent` for objects.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>

* fix: gate structuredContent on the serialized payload

A JS object can serialize to a JSON scalar -- a Date, or anything with a
toJSON() returning a non-object -- so testing the raw result let a string
through as structuredContent, which MCP requires to be a JSON object. Gate on
the parsed payload instead, so the object guarantee holds by construction.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>





# [0.3.0](https://github.com/archetech/archon/compare/@didcid/mcp-server@0.2.0...@didcid/mcp-server@0.3.0) (2026-06-26)

**Note:** Version bump only for package @didcid/mcp-server





# 0.2.0 (2026-06-26)


### Features

* add Archon MCP server ([#605](https://github.com/archetech/archon/issues/605)) ([7cb9b34](https://github.com/archetech/archon/commit/7cb9b340c4ea5fa9bc353f680f06ef05a38c49d5))
* DIDComm Messaging v2 (Phases 0–7): TS + Python parity, transport, protocols, auto-discovery ([#633](https://github.com/archetech/archon/issues/633)) ([f53feef](https://github.com/archetech/archon/commit/f53feefc2a1e1fff1cc1ae86345dc1389de316c1)), closes [#key-1](https://github.com/archetech/archon/issues/key-1) [did#key-agreement-1](https://github.com/did/issues/key-agreement-1)
* expand MCP server toward Keymaster CLI parity ([#606](https://github.com/archetech/archon/issues/606)) ([8021d44](https://github.com/archetech/archon/commit/8021d4486d28003408234c2f33993389965d1dd1))





## [0.1.2](https://github.com/archetech/archon/compare/@didcid/mcp-server@0.1.1...@didcid/mcp-server@0.1.2) (2026-06-06)


### Bug Fixes

* normalize mcp inline payload results ([69bc73f](https://github.com/archetech/archon/commit/69bc73fd28d154c833538b9b48ebf53399d75580))


### Features

* expand mcp server cli parity ([85e7150](https://github.com/archetech/archon/commit/85e7150cdd64fb5e30f8f5f9c9e7072c2d6b51b9))





## 0.1.1 (2026-06-06)


### Features

* add Archon MCP server ([#605](https://github.com/archetech/archon/issues/605)) ([7cb9b34](https://github.com/archetech/archon/commit/7cb9b340c4ea5fa9bc353f680f06ef05a38c49d5))
