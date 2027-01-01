# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# [0.3.0](https://github.com/archetech/archon/compare/@didcid/memeplex@0.2.0...@didcid/memeplex@0.3.0) (2027-01-01)


### Bug Fixes

* **memeplex:** bound collection contents, walks and find results in the indexer ([#2251](https://github.com/archetech/archon/issues/2251)) ([f3031d7](https://github.com/archetech/archon/commit/f3031d77b8c8a0536c5174eebdc7147571f081ec))
* **memepool:** batch and keep card reads, and wait out a 429 ([#2311](https://github.com/archetech/archon/issues/2311)) ([51bb20a](https://github.com/archetech/archon/commit/51bb20a306ad80f6701989a1da52324816900424))


### Features

* **keymaster:** publish Memeplex collections and feeds ([#2352](https://github.com/archetech/archon/issues/2352)) ([28c41d8](https://github.com/archetech/archon/commit/28c41d8cb5d5f94cc76b6266f35c4e62fe960c63))
* **keymaster:** store a Memeplex paper's PDF and source ([#2353](https://github.com/archetech/archon/issues/2353)) ([9413042](https://github.com/archetech/archon/commit/94130420ff91595ac9f685f88c4abcf2ce905eca)), closes [#2351](https://github.com/archetech/archon/issues/2351)
* **memepool:** let a user pin publications to their profile ([#2301](https://github.com/archetech/archon/issues/2301)) ([e6c5ec4](https://github.com/archetech/archon/commit/e6c5ec408c26dc9332884c6082216a7d3b1fbc5e)), closes [#2299](https://github.com/archetech/archon/issues/2299)
* **memepool:** show short posts' thumbnails in a collection, and name Previous and Next by entry title ([#2300](https://github.com/archetech/archon/issues/2300)) ([8f19c61](https://github.com/archetech/archon/commit/8f19c619d057c9549c830878388be0f8df4d972c)), closes [#2298](https://github.com/archetech/archon/issues/2298)


### Performance Improvements

* **memeplex:** find publications through a word and tag index instead of scanning the index ([#2263](https://github.com/archetech/archon/issues/2263)) ([86958ab](https://github.com/archetech/archon/commit/86958ab4ae65631590ed67599ba0b70d2300576c)), closes [#2253](https://github.com/archetech/archon/issues/2253)





# 0.2.0 (2026-12-18)


### Bug Fixes

* **gatekeeper:** bound the DIDs one versions request may name ([#2211](https://github.com/archetech/archon/issues/2211)) ([f7bb557](https://github.com/archetech/archon/commit/f7bb557ab487a3157064a6063388d20ce908030b))
* **memeplex:** keep the index's chains equal to a rebuild ([#2024](https://github.com/archetech/archon/issues/2024)) ([91b3038](https://github.com/archetech/archon/commit/91b3038b442adebe9ae646489b9e6a5a68c916a6)), closes [#2022](https://github.com/archetech/archon/issues/2022)


### Features

* **keymaster:** add Memeplex commands to the Keymaster, its CLI and the MCP server ([#1999](https://github.com/archetech/archon/issues/1999)) ([4e17ed7](https://github.com/archetech/archon/commit/4e17ed7d423bd6b5de33991435ff41beff349aa7))
* **keymaster:** continue a Memeplex publication ([#2026](https://github.com/archetech/archon/issues/2026)) ([71bd2a5](https://github.com/archetech/archon/commit/71bd2a5c61e78ef83177c62490493bb7e1d6bba7)), closes [#2022](https://github.com/archetech/archon/issues/2022)
* **memeplex:** a client library that asks for a grant, finds it and publishes under it ([#1701](https://github.com/archetech/archon/issues/1701)) ([fb93f27](https://github.com/archetech/archon/commit/fb93f271ae3cd456e2a89ab85ad5e6ee53fd157f))
* **memeplex:** add an activity endpoint to the indexer ([#1911](https://github.com/archetech/archon/issues/1911)) ([52d1da1](https://github.com/archetech/archon/commit/52d1da1325d08fb322a95b059b3401a993aacf11)), closes [#1781](https://github.com/archetech/archon/issues/1781)
* **memeplex:** add collections, for books, periodicals and lists ([#2033](https://github.com/archetech/archon/issues/2033)) ([4929edb](https://github.com/archetech/archon/commit/4929edb3917422dc16824762f7a72c3aac46d1be))
* **memeplex:** add the @didcid/memeplex package with object and grant validity ([#1678](https://github.com/archetech/archon/issues/1678)) ([c38fb92](https://github.com/archetech/archon/commit/c38fb92ff9c4b2d83a3d53a05dfe70b504bfd021))
* **memeplex:** add the feed kind ([#1939](https://github.com/archetech/archon/issues/1939)) ([04f1bef](https://github.com/archetech/archon/commit/04f1befd924a178bf1f5fc1eb7502fc9cd863656))
* **memeplex:** an index of publications derived from the histories it is handed ([#1687](https://github.com/archetech/archon/issues/1687)) ([f8b64c4](https://github.com/archetech/archon/commit/f8b64c41ca711014bbde840b43cce1c3a094273f))
* **memeplex:** an indexer service that follows a Gatekeeper's feed and serves the index over HTTP ([#1688](https://github.com/archetech/archon/issues/1688)) ([671fe64](https://github.com/archetech/archon/commit/671fe64e03835a98eaa5a37ec164a7479e554653))
* **memeplex:** attribute an object its author publishes under their own key ([#1994](https://github.com/archetech/archon/issues/1994)) ([d0fda7e](https://github.com/archetech/archon/commit/d0fda7ec5b8f81651b2880841c4149878ae78d6b)), closes [#1993](https://github.com/archetech/archon/issues/1993)
* **memeplex:** attribute an object's versions and derive its publication state ([#1681](https://github.com/archetech/archon/issues/1681)) ([78c7795](https://github.com/archetech/archon/commit/78c77952c6eea627770fba268cc21b5bd9fadff1))
* **memeplex:** bound a rating and its scale to a hundred either side of zero ([#1683](https://github.com/archetech/archon/issues/1683)) ([9d25ded](https://github.com/archetech/archon/commit/9d25dedc9b903e17546d373efc8bc650260557a0))
* **memeplex:** choose the rating that counts and read coauthor confirmations ([#1682](https://github.com/archetech/archon/issues/1682)) ([7717133](https://github.com/archetech/archon/commit/7717133b812f092c41f960dd45ca71e6988247cc))
* **memeplex:** continue a publication from a client that does not hold it ([#2023](https://github.com/archetech/archon/issues/2023)) ([9ea8dee](https://github.com/archetech/archon/commit/9ea8dee000a8075ecbf9065241b09df5c18c6443)), closes [#2022](https://github.com/archetech/archon/issues/2022)
* **memeplex:** let a post or a paper say when and where it first appeared ([#1774](https://github.com/archetech/archon/issues/1774)) ([0fab98a](https://github.com/archetech/archon/commit/0fab98a9c13b7815abfe31f0d308fd6b3a2e041b))
* **memeplex:** let a post, paper or reply mention users ([#2060](https://github.com/archetech/archon/issues/2060)) ([13685c9](https://github.com/archetech/archon/commit/13685c94f9291d40f8f4e8559a5c576aa965ba7b)), closes [#2057](https://github.com/archetech/archon/issues/2057)
* **memeplex:** let a publication state its relation to another ([#2031](https://github.com/archetech/archon/issues/2031)) ([6b64894](https://github.com/archetech/archon/commit/6b64894b19ca8dd383f56ca8b71098dd20ce4a22))
* **memeplex:** let a read name hidden authors and hiding labels ([#1940](https://github.com/archetech/archon/issues/1940)) ([f23d138](https://github.com/archetech/archon/commit/f23d138e4865ba90fdd6492f4037f95ef08549d8))
* **memeplex:** let a response name a passage of its target ([#2036](https://github.com/archetech/archon/issues/2036)) ([7400490](https://github.com/archetech/archon/commit/74004900ab9698dfe7fdd14636f018daf7754854))
* **memeplex:** let a site apply block lists ([#1921](https://github.com/archetech/archon/issues/1921)) ([c988715](https://github.com/archetech/archon/commit/c988715c0e0f553bedcff7e11abc71d1f4545f60))
* **memeplex:** let an object be handed to its author or to another of the author's clients ([#1997](https://github.com/archetech/archon/issues/1997)) ([5209848](https://github.com/archetech/archon/commit/5209848b1c0321433ae6ed4e37d60aa3ea713924)), closes [#1996](https://github.com/archetech/archon/issues/1996)
* **memeplex:** make a grant request a DID its client creates ([#1718](https://github.com/archetech/archon/issues/1718)) ([3a38d53](https://github.com/archetech/archon/commit/3a38d531b93c2c9f4bd1fe2744f1f9e9af5ba5bf))
* **memeplex:** order operations within a block by the chain ordinal ([#2013](https://github.com/archetech/archon/issues/2013)) ([82aefc2](https://github.com/archetech/archon/commit/82aefc2e1ae87f0e90508b4068f67bc206477c69))
* **memeplex:** read a grant from its history and find its authority at a chain position ([#1679](https://github.com/archetech/archon/issues/1679)) ([8a8be31](https://github.com/archetech/archon/commit/8a8be315e9f5fff4279b26d825fa79a460a61608))
* **memeplex:** require a grant request to list the registries its client can publish on ([#1717](https://github.com/archetech/archon/issues/1717)) ([af92266](https://github.com/archetech/archon/commit/af922664f1b07a48114f0821ff4cd44b9aa01d39))
* **memeplex:** search article and paper bodies, and list by tags labellers applied ([#2030](https://github.com/archetech/archon/issues/2030)) ([d3de69b](https://github.com/archetech/archon/commit/d3de69b773ac1848898d1967c9d899cf565b3703)), closes [#2010](https://github.com/archetech/archon/issues/2010)
* **memeplex:** search, tag and recent views, and author search ([#2020](https://github.com/archetech/archon/issues/2020)) ([4f148ed](https://github.com/archetech/archon/commit/4f148edefecf2ec961557eaade62301884bbd9b8)), closes [#2010](https://github.com/archetech/archon/issues/2010)
* **memepool:** a dated default view for collections and an optional presentation written by the author ([#2127](https://github.com/archetech/archon/issues/2127)) ([5e41e14](https://github.com/archetech/archon/commit/5e41e143d70ca8a8c30cca053dcae0d8aaa44b14)), closes [#2125](https://github.com/archetech/archon/issues/2125)
* **memepool:** a service that holds the client's key, signs users in with a wallet and publishes under their grants ([#1702](https://github.com/archetech/archon/issues/1702)) ([1b60418](https://github.com/archetech/archon/commit/1b60418c4418632085ff5a09dfa6eedc1d1f0eeb))
* **memepool:** edit and withdraw a publication that another site holds ([#2029](https://github.com/archetech/archon/issues/2029)) ([db6b3e4](https://github.com/archetech/archon/commit/db6b3e4345645adde9776e6d2fd9617345c8887c))
* **memepool:** keep a user's feeds and settings in vaults ([#1942](https://github.com/archetech/archon/issues/1942)) ([fabfc5f](https://github.com/archetech/archon/commit/fabfc5f3c2518e12ae656b6b24a4e4d026dfa866))
* **memepool:** keep replies out of a reader's timeline, and list an author's apart from their posts ([#1740](https://github.com/archetech/archon/issues/1740)) ([4d23028](https://github.com/archetech/archon/commit/4d230289ed0357ab9b6a74e023d63851544f8971))
* **memepool:** let a reader take back a boost, a rating, a like and a tag ([#1763](https://github.com/archetech/archon/issues/1763)) ([56ef4e9](https://github.com/archetech/archon/commit/56ef4e95b98e8eeca0e587080e7f425a8a61c74f))
* **memepool:** let a user move what they published to another site or their own key ([#2019](https://github.com/archetech/archon/issues/2019)) ([d059731](https://github.com/archetech/archon/commit/d0597310e188c3a5e8df77f81f18e971fb9aed68)), closes [#2000](https://github.com/archetech/archon/issues/2000)
* **memepool:** list an author's posts, articles, papers and replies each apart ([#1769](https://github.com/archetech/archon/issues/1769)) ([916160f](https://github.com/archetech/archon/commit/916160f3dc41c47366197a2b42c96421a3137625))
* **memepool:** make and read collections ([#2034](https://github.com/archetech/archon/issues/2034)) ([b257d2a](https://github.com/archetech/archon/commit/b257d2a3fa4a8b0c56fab80e35c8907dfa3d12cf)), closes [#2006](https://github.com/archetech/archon/issues/2006)
* **memepool:** publish an article, whose body the service stores and pins ([#1724](https://github.com/archetech/archon/issues/1724)) ([a5b1797](https://github.com/archetech/archon/commit/a5b179705d511b8ddcd1af56626a6e38a9c4e5a5))
* **memepool:** refuse an object the grant's scope does not allow, and offer only what it does ([#1714](https://github.com/archetech/archon/issues/1714)) ([4828fe2](https://github.com/archetech/archon/commit/4828fe2236f664ac84b99589c1793c2f0e4b2e81))
* **memepool:** reply, boost, like and save from a list ([#2080](https://github.com/archetech/archon/issues/2080)) ([1575d54](https://github.com/archetech/archon/commit/1575d545c08d79344f995d39fefc6ba8aa2c3df5))
* **memepool:** show a boost as the version of the post it passes on, under who boosted it ([#1736](https://github.com/archetech/archon/issues/1736)) ([0ce33d6](https://github.com/archetech/archon/commit/0ce33d67b3b9212ba05000fb424ee69ce7b3ebbd))
* **memepool:** show an article's image and its summary or an excerpt in lists ([#2121](https://github.com/archetech/archon/issues/2121)) ([eacba65](https://github.com/archetech/archon/commit/eacba65afedc985e32099b57a8cb4a35466f784f)), closes [#2118](https://github.com/archetech/archon/issues/2118)
* **memepool:** show labels from trusted labellers ([#1922](https://github.com/archetech/archon/issues/1922)) ([f91f08b](https://github.com/archetech/archon/commit/f91f08be6294c51a0f67390d18d791601e9211bc))
* **memepool:** show the reader the grant Memepool publishes under ([#1779](https://github.com/archetech/archon/issues/1779)) ([f9a6d6f](https://github.com/archetech/archon/commit/f9a6d6fac2af6bf684d638d01d11c591e34c5674))
* **memepool:** walk nested collections depth-first with Previous and Next ([#2122](https://github.com/archetech/archon/issues/2122)) ([7ec00dd](https://github.com/archetech/archon/commit/7ec00dd6c4bb21fa880652f151d6e270311f39a4)), closes [#2120](https://github.com/archetech/archon/issues/2120)
* **wallet:** grant a client from a grant link, and list, change and revoke grants ([#1699](https://github.com/archetech/archon/issues/1699)) ([f00a683](https://github.com/archetech/archon/commit/f00a683e639de0a04c1eadd7cf574b3bacfb0a3b))
* **wallet:** name a grant request by archon://auth?grant=, and open it in every wallet ([#1720](https://github.com/archetech/archon/issues/1720)) ([a1ac285](https://github.com/archetech/archon/commit/a1ac2859e45e169e13f4ff175e7111a107fcc393))
