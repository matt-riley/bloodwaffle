# Changelog

## [0.2.12](https://github.com/matt-riley/bloodwaffle/compare/v0.2.11...v0.2.12) (2027-01-02)


### Bug Fixes

* **agent:** keep check outcomes when long output is cut ([#212](https://github.com/matt-riley/bloodwaffle/issues/212)) ([#452](https://github.com/matt-riley/bloodwaffle/issues/452)) ([ce13c3f](https://github.com/matt-riley/bloodwaffle/commit/ce13c3fdd241fd9a1381a816fe72cd0e27087028))

## [0.2.11](https://github.com/matt-riley/bloodwaffle/compare/v0.2.10...v0.2.11) (2027-01-02)


### Features

* **agent:** add reviewed Ask Jev batches on web and Mac ([#444](https://github.com/matt-riley/bloodwaffle/issues/444)) ([f90a963](https://github.com/matt-riley/bloodwaffle/commit/f90a963a75e3fe68326727ce29d040026164324f))
* **agent:** add reviewed TypeSafe Jev questions to web and Mac ([31d1131](https://github.com/matt-riley/bloodwaffle/commit/31d1131ae1572145396674489965a82da2c15f13))
* **agent:** bind Jev judgements to scoped grants and a shared turn budget ([ef20e73](https://github.com/matt-riley/bloodwaffle/commit/ef20e734bc1286fe10bf449a05e4cb1c42be3907))
* **agent:** bound skill descriptions while keeping every skill discoverable ([#213](https://github.com/matt-riley/bloodwaffle/issues/213)) ([80520bd](https://github.com/matt-riley/bloodwaffle/commit/80520bd28fd6f3563bd5cbfce5c679bbedce3fb8))
* **agent:** bound skill descriptions with a local task shortlist ([#213](https://github.com/matt-riley/bloodwaffle/issues/213)) ([3211be2](https://github.com/matt-riley/bloodwaffle/commit/3211be281c3fdf2548fff5e6fc912950be788604))
* **agent:** complete change evidence, checks and review warnings ([#207](https://github.com/matt-riley/bloodwaffle/issues/207)-[#211](https://github.com/matt-riley/bloodwaffle/issues/211)) ([#445](https://github.com/matt-riley/bloodwaffle/issues/445)) ([5542dd3](https://github.com/matt-riley/bloodwaffle/commit/5542dd329af1450f9817ee67dd4213fe46980cb0))
* **agent:** complete checks, affected tests and review warnings ([#209](https://github.com/matt-riley/bloodwaffle/issues/209), [#210](https://github.com/matt-riley/bloodwaffle/issues/210), [#211](https://github.com/matt-riley/bloodwaffle/issues/211)) ([6887dde](https://github.com/matt-riley/bloodwaffle/commit/6887dde07f3b8e46b9feb9fa8b63a198067524c5))
* **agent:** enforce inherited run limits before each provider request ([#441](https://github.com/matt-riley/bloodwaffle/issues/441)) ([147c0ce](https://github.com/matt-riley/bloodwaffle/commit/147c0ce8d2640aa94679016b0d66d107b6d18c46))
* **agent:** keep attributed instructions when history no longer fits ([#212](https://github.com/matt-riley/bloodwaffle/issues/212)) ([2b21e53](https://github.com/matt-riley/bloodwaffle/commit/2b21e532408b38806be1cbdc75d33f7517784f9c))
* **agent:** limit repeat approval to one reviewed project check ([#448](https://github.com/matt-riley/bloodwaffle/issues/448)) ([fd16446](https://github.com/matt-riley/bloodwaffle/commit/fd16446b4723e41c457f9a46ee0ed04bfe41031d))
* **agent:** quote attributed instructions when history no longer fits ([#212](https://github.com/matt-riley/bloodwaffle/issues/212)) ([83caef1](https://github.com/matt-riley/bloodwaffle/commit/83caef160cddb6b4627aac9784267f910bb6a8fc))
* **agent:** redirect repeated failed fixes toward one new observation ([#206](https://github.com/matt-riley/bloodwaffle/issues/206)) ([f74b7c2](https://github.com/matt-riley/bloodwaffle/commit/f74b7c2387e40c691bc0af467a0e2f4d4d82e5f6))
* **agent:** redirect repeated failed fixes toward one new observation ([#206](https://github.com/matt-riley/bloodwaffle/issues/206)) ([6aaff9a](https://github.com/matt-riley/bloodwaffle/commit/6aaff9a99779e6b0684cba6bf69d53cb5b1d0d59))
* **agent:** scope Jev permissions and share the turn budget ([17dc2c0](https://github.com/matt-riley/bloodwaffle/commit/17dc2c02a0ff431b27e67ed7539ae8340803626d))
* **agent:** separate clarification answers from tool approvals ([#443](https://github.com/matt-riley/bloodwaffle/issues/443)) ([8bfa286](https://github.com/matt-riley/bloodwaffle/commit/8bfa286740a841fb9887c54f63117ef5ea89a74c)), closes [#216](https://github.com/matt-riley/bloodwaffle/issues/216)
* **agent:** separate runner clarifications from tool approvals and preserve decline reasons ([ee591ce](https://github.com/matt-riley/bloodwaffle/commit/ee591ce42128266588a256d0f117f7dc7aa8d8f2)), closes [#216](https://github.com/matt-riley/bloodwaffle/issues/216)
* **agent:** ship four built-in engineering workflows and completion check ([#215](https://github.com/matt-riley/bloodwaffle/issues/215)) ([2b3d40b](https://github.com/matt-riley/bloodwaffle/commit/2b3d40b57bbfe8ea1b1bb7d6b372308585064dc7))
* **clients:** start a changes review from web and Mac ([#214](https://github.com/matt-riley/bloodwaffle/issues/214)) ([63e6f9e](https://github.com/matt-riley/bloodwaffle/commit/63e6f9e592cf9aa51a3ad19eb24892f2231085bd))
* enforce inherited run limits at request admission ([#217](https://github.com/matt-riley/bloodwaffle/issues/217)) ([3e45987](https://github.com/matt-riley/bloodwaffle/commit/3e45987245f0fe71d7c83f9e7734b54b2aa9f787))
* enforce read-only inspection from composer through dispatch ([#204](https://github.com/matt-riley/bloodwaffle/issues/204)) ([ac9d828](https://github.com/matt-riley/bloodwaffle/commit/ac9d828491d15e60dbae4fc3d858f64a8ad786a6))
* enforce read-only inspection from composer through dispatch ([#204](https://github.com/matt-riley/bloodwaffle/issues/204)) ([b24d4c0](https://github.com/matt-riley/bloodwaffle/commit/b24d4c059cc7130435c155f125ed82b13445a46d))
* **evidence:** record direct edits separately from observed changes ([#208](https://github.com/matt-riley/bloodwaffle/issues/208)) ([851589b](https://github.com/matt-riley/bloodwaffle/commit/851589b609b8b051a0731d9daff511ad9eecce5c))
* expose run limits and preserve tighter policies across edits and recovery ([#217](https://github.com/matt-riley/bloodwaffle/issues/217)) ([02c518f](https://github.com/matt-riley/bloodwaffle/commit/02c518f1fafac4cf15c102af656b76a6eeef1d7d))
* **mac:** choose built-in workflows and open review evidence ([#215](https://github.com/matt-riley/bloodwaffle/issues/215)) ([d3d7c1f](https://github.com/matt-riley/bloodwaffle/commit/d3d7c1fb19e9543b763b4de88a4f86f5e733d03c))
* **mac:** show complete skill lists and offer spelling hints ([#213](https://github.com/matt-riley/bloodwaffle/issues/213)) ([356309e](https://github.com/matt-riley/bloodwaffle/commit/356309e3fef6ecef6f959bc0cf8615ca4d8b7639))
* **mac:** show shortened context and quote a source into a draft ([#212](https://github.com/matt-riley/bloodwaffle/issues/212)) ([8cf5a38](https://github.com/matt-riley/bloodwaffle/commit/8cf5a38e5d9f5c216a760991b36f5b4087bc2138))
* **review:** let a requested review read the current Git diff ([#214](https://github.com/matt-riley/bloodwaffle/issues/214)) ([c0e7da1](https://github.com/matt-riley/bloodwaffle/commit/c0e7da1df2f9ea1bc456d54a304f5406496a47fa))
* **review:** let a requested review read the current Git diff without Bash ([#214](https://github.com/matt-riley/bloodwaffle/issues/214)) ([3eebf59](https://github.com/matt-riley/bloodwaffle/commit/3eebf5909feced822dbf549dd47a4f82ea0d9cc6))
* **verification:** distinguish static checks from tests on current changes ([#205](https://github.com/matt-riley/bloodwaffle/issues/205)) ([4459678](https://github.com/matt-riley/bloodwaffle/commit/445967801331c0084f10a8c443bb3aab5659aee6))
* **verification:** distinguish static checks from tests on current changes ([#205](https://github.com/matt-riley/bloodwaffle/issues/205)) ([56adde3](https://github.com/matt-riley/bloodwaffle/commit/56adde30b01a70a99bf70c998e1ed7bfbbef1a07))
* **verification:** distinguish static checks from tests on current changes ([#205](https://github.com/matt-riley/bloodwaffle/issues/205)) ([246fa2a](https://github.com/matt-riley/bloodwaffle/commit/246fa2af5948853d88b51521a86e14da846d821b))
* **web:** show complete skill lists and offer spelling hints ([#213](https://github.com/matt-riley/bloodwaffle/issues/213)) ([36e7dea](https://github.com/matt-riley/bloodwaffle/commit/36e7deaa7169f349b87350a04c6d05d438cd92c1))
* **web:** show shortened context and quote a source into a draft ([#212](https://github.com/matt-riley/bloodwaffle/issues/212)) ([f311317](https://github.com/matt-riley/bloodwaffle/commit/f311317b7bfb82e83ad575c1cae677fed1d679ed))
* **workflows:** ship four built-in workflows and a completion check ([#215](https://github.com/matt-riley/bloodwaffle/issues/215)) ([23b478f](https://github.com/matt-riley/bloodwaffle/commit/23b478fee02c7de1b7c39eb826f8f5cf748feb69))


### Bug Fixes

* address PR [#435](https://github.com/matt-riley/bloodwaffle/issues/435) review findings for read-only inspection ([#204](https://github.com/matt-riley/bloodwaffle/issues/204)) ([6a00249](https://github.com/matt-riley/bloodwaffle/commit/6a0024974a535d04820ee39c4036fe0fe9b70bcd))
* address remaining PR [#435](https://github.com/matt-riley/bloodwaffle/issues/435) read-only inspect findings ([#204](https://github.com/matt-riley/bloodwaffle/issues/204)) ([77e19d1](https://github.com/matt-riley/bloodwaffle/commit/77e19d16a046d7e0e8658b15379083a647653b74))
* **agent:** bound file reads after skill discovery is full ([#213](https://github.com/matt-riley/bloodwaffle/issues/213)) ([de9be76](https://github.com/matt-riley/bloodwaffle/commit/de9be7615692100b68b24b86299916d1d7bbcfe6))
* **agent:** change task only after a queued message is delivered ([#212](https://github.com/matt-riley/bloodwaffle/issues/212)) ([983626e](https://github.com/matt-riley/bloodwaffle/commit/983626e307d4ea5b2ab4e764199410117a7e1c59))
* **agent:** keep a failed check until that check passes ([#212](https://github.com/matt-riley/bloodwaffle/issues/212)) ([7a5edc4](https://github.com/matt-riley/bloodwaffle/commit/7a5edc46fba2978135ca71d2adde7f36f88f959c))
* **agent:** keep each private decision bound to its own tool result ([426320b](https://github.com/matt-riley/bloodwaffle/commit/426320b643524126ea7983a422c83e2965cf8b46)), closes [#216](https://github.com/matt-riley/bloodwaffle/issues/216)
* **agent:** preserve clarification tools and retire superseded questions ([5fcfd88](https://github.com/matt-riley/bloodwaffle/commit/5fcfd88f4b9e2338c971bf9105c25f762ef8bf5d))
* **agent:** preserve Jev tool requests and share the automatic disclosure catalog ([267cc9d](https://github.com/matt-riley/bloodwaffle/commit/267cc9d4625f63a4e89b0651cd62080fa45caded))
* **agent:** recheck Jev access before delivering advisory answers ([1cd9f3e](https://github.com/matt-riley/bloodwaffle/commit/1cd9f3ef4fe9ab48c4dd754fedc88c3e1256af23))
* **agent:** refresh the shortlist when a listed skill's body changes ([#213](https://github.com/matt-riley/bloodwaffle/issues/213)) ([d88797d](https://github.com/matt-riley/bloodwaffle/commit/d88797d0b1d9277955146d04230f92b432f215e9))
* **agent:** report dropped instructions and failures without a message ([#212](https://github.com/matt-riley/bloodwaffle/issues/212)) ([9d43108](https://github.com/matt-riley/bloodwaffle/commit/9d43108f5b6d5a07b5dd18560aa17af96be6dc49))
* **agent:** revalidate the Jev disclosure after checkpointing ([b5c44af](https://github.com/matt-riley/bloodwaffle/commit/b5c44afd5b330f16b884dca266dc5db70264ac68))
* **agent:** unblock lint on the project check integration ([ca8a8cf](https://github.com/matt-riley/bloodwaffle/commit/ca8a8cf7415d89b712cee6368ab2f27a4598dca8))
* **composer:** offer suggestions, files and references in Inspect ([#213](https://github.com/matt-riley/bloodwaffle/issues/213)) ([f0cd59a](https://github.com/matt-riley/bloodwaffle/commit/f0cd59a4ed340b5d9d727b32ab1636198d991e12))
* **context:** never shorten the latest tool result for a quote ([#212](https://github.com/matt-riley/bloodwaffle/issues/212)) ([2c221ba](https://github.com/matt-riley/bloodwaffle/commit/2c221ba9786df4b7870d24debee12f1f2df4e670))
* **diagnosis:** address PR [#437](https://github.com/matt-riley/bloodwaffle/issues/437) review findings ([02236fa](https://github.com/matt-riley/bloodwaffle/commit/02236faf111832fa2f2f40ef90c19a22f0591c57))
* **diagnosis:** preserve pending advisories until delivery and reset read streak on new targets ([a0ddfce](https://github.com/matt-riley/bloodwaffle/commit/a0ddfce614908666a0c00faacecd22614d5e4793))
* **diagnosis:** reset stale warnings and compare scrubbed argument values ([11883c7](https://github.com/matt-riley/bloodwaffle/commit/11883c72738b38f0eae84e4aa0b7b7b200049a59))
* **diagnosis:** retain failure streak across empty or unknown test runs ([7e274a2](https://github.com/matt-riley/bloodwaffle/commit/7e274a2f0164d6ffaee9d4c1d1ab71d1c270c572))
* **inspect:** distinguish scoped edits and preserve read-only composer actions ([e27b1b5](https://github.com/matt-riley/bloodwaffle/commit/e27b1b5bf14ebad9a6cd701d59933036dd03d4c4))
* **inspect:** keep temporary no-edit instructions read-only ([9d6a7a0](https://github.com/matt-riley/bloodwaffle/commit/9d6a7a0c966ead80677098ebc260b25f4537c3f8))
* **jev:** keep full disclosures in owner project settings ([6872318](https://github.com/matt-riley/bloodwaffle/commit/6872318ea2416207f7871a8f4452dcf740eefe1b))
* **mac:** open review evidence with a button beside its severity ([#215](https://github.com/matt-riley/bloodwaffle/issues/215)) ([d9acc5f](https://github.com/matt-riley/bloodwaffle/commit/d9acc5fd173327f6351785758222a893050b5d2b))
* **mac:** treat a typed built-in Review as read-only before sending ([#215](https://github.com/matt-riley/bloodwaffle/issues/215)) ([6b8cd5a](https://github.com/matt-riley/bloodwaffle/commit/6b8cd5ac351f0e975d866b6a11edd07738ad3761))
* **review:** tighten masking and freshness of review results ([#214](https://github.com/matt-riley/bloodwaffle/issues/214)) ([2843cb9](https://github.com/matt-riley/bloodwaffle/commit/2843cb997d06878ce81ff536cca1a9b049c18b5b))
* **settings:** keep committed run limits when the refresh fails ([89d04d1](https://github.com/matt-riley/bloodwaffle/commit/89d04d105b56515812cedb52b8d3758ff695773b))
* **test:** return Checked. on verification reminder turn in diagnosis browser test ([74d2e3c](https://github.com/matt-riley/bloodwaffle/commit/74d2e3c5ae09b140a4f36179386e2318d747ae88))
* **test:** use exact match for Checked. in diagnosis browser test ([37925c5](https://github.com/matt-riley/bloodwaffle/commit/37925c5bb769a7d2877b5b703171ddc818158275))
* **verification:** address PR [#436](https://github.com/matt-riley/bloodwaffle/issues/436) review findings ([#205](https://github.com/matt-riley/bloodwaffle/issues/205)) ([f78f794](https://github.com/matt-riley/bloodwaffle/commit/f78f79473d77b5952ef528b3152322f9edd6d63f))
* **verification:** address PR [#436](https://github.com/matt-riley/bloodwaffle/issues/436) review findings ([#205](https://github.com/matt-riley/bloodwaffle/issues/205)) ([d97b5f7](https://github.com/matt-riley/bloodwaffle/commit/d97b5f79a93b064bd7ccd3af85198a7fb2b09d10))
* **verification:** require relevant checks and distinguish unconfirmed tests ([46d7ae7](https://github.com/matt-riley/bloodwaffle/commit/46d7ae7dce1e9933a6980c8183aea0dc85f4a505))
* **verification:** require relevant checks and distinguish unconfirmed tests ([d4d2a67](https://github.com/matt-riley/bloodwaffle/commit/d4d2a679ccf4b46d590bd1c1d7b6af33323dc411))
* **verification:** resolve local linters, distinguish Yarn check and simplify Mac status ([c8d955a](https://github.com/matt-riley/bloodwaffle/commit/c8d955aedc8c986fcdb47f23ff5e6c9f57dde8fd))
* **verification:** resolve local linters, distinguish Yarn check and simplify Mac status ([e669aa0](https://github.com/matt-riley/bloodwaffle/commit/e669aa04e239a347e8f49198a035c10639cfb4c8))
* **verification:** restrict tool config checks and tighten static/test matching ([#205](https://github.com/matt-riley/bloodwaffle/issues/205)) ([318ed5e](https://github.com/matt-riley/bloodwaffle/commit/318ed5e04ec38d2c3d35604262f5d37070bb9de0))
* **verification:** restrict tool config checks and tighten static/test matching ([#205](https://github.com/matt-riley/bloodwaffle/issues/205)) ([3fcf1f2](https://github.com/matt-riley/bloodwaffle/commit/3fcf1f2e234dbb66d827ad78a87f441b9f61ffb3))

## [0.2.10](https://github.com/matt-riley/bloodwaffle/compare/v0.2.9...v0.2.10) (2027-01-01)


### Bug Fixes

* **web:** preserve literal action names in keyboard help ([#432](https://github.com/matt-riley/bloodwaffle/issues/432)) ([198f3c3](https://github.com/matt-riley/bloodwaffle/commit/198f3c3bb24f7d12f58d731f26d2df15f9ec22a6))

## [0.2.9](https://github.com/matt-riley/bloodwaffle/compare/v0.2.8...v0.2.9) (2026-12-31)


### Bug Fixes

* keep a replacement sign-in when another tab sees the old login expire ([d630c3a](https://github.com/matt-riley/bloodwaffle/commit/d630c3a31edce3dacac0838eb630e1c61aa221e2))
* keep a replacement sign-in when another tab sees the old login expire ([3ee043c](https://github.com/matt-riley/bloodwaffle/commit/3ee043c740ad0c5288d75014510b78e6811bcbd5))
* **mac:** keep selected search text legible and verify packaged layouts ([0202f8e](https://github.com/matt-riley/bloodwaffle/commit/0202f8e3122d213b575fc6c4c552800a8ce6d356))
* **mac:** keep selected search text legible and verify packaged layouts ([37abbba](https://github.com/matt-riley/bloodwaffle/commit/37abbbadac87e54ca47e3d81996b2bb70d9bb3a7))

## [0.2.8](https://github.com/matt-riley/bloodwaffle/compare/v0.2.7...v0.2.8) (2026-12-31)


### Bug Fixes

* **release:** include the temporary Developer ID keychain in the signing search list ([#423](https://github.com/matt-riley/bloodwaffle/issues/423)) ([98f9045](https://github.com/matt-riley/bloodwaffle/commit/98f904528c07073d7c267d62b9f763015f4831a1))

## [0.2.7](https://github.com/matt-riley/bloodwaffle/compare/v0.2.6...v0.2.7) (2026-12-31)


### Features

* give new sessions readable titles and review renames in place ([6ef3d60](https://github.com/matt-riley/bloodwaffle/commit/6ef3d606976a5f51c1b62bba6419ee932f76a0f9))
* give new sessions readable titles and review renames in place ([0bcd27b](https://github.com/matt-riley/bloodwaffle/commit/0bcd27b58035f4832e636fec12b06ce5b8fc2f3b))
* keep copy and completion feedback local and interruptible ([90d81d8](https://github.com/matt-riley/bloodwaffle/commit/90d81d86e6e6085d66b1c4521e168ba568e93b62))
* keep copy and completion feedback local and interruptible ([1eca830](https://github.com/matt-riley/bloodwaffle/commit/1eca830441dc389d7937b7c763df05274dd6ece4))
* share pixel artwork across setup, search and clean reviews ([3e286c0](https://github.com/matt-riley/bloodwaffle/commit/3e286c0e3124ab9d9e5c98a7a37f3b7248820b57))
* share pixel artwork across setup, search and clean reviews ([c247a3e](https://github.com/matt-riley/bloodwaffle/commit/c247a3e9486feefc0cc9e75d6d7e741efdb11848))


### Bug Fixes

* clarify audiences, revisions and quantities across clients ([c6deb52](https://github.com/matt-riley/bloodwaffle/commit/c6deb52c87fb8838f3b1df50b95f61f9558af3e0))
* clarify audiences, revisions and quantities across clients ([0362da1](https://github.com/matt-riley/bloodwaffle/commit/0362da143658346bfe61fde719234f19c12ae832))

## [0.2.6](https://github.com/matt-riley/bloodwaffle/compare/v0.2.5...v0.2.6) (2026-12-31)


### Features

* **mac:** restore reachable window frames and show per-window edits ([7be1d59](https://github.com/matt-riley/bloodwaffle/commit/7be1d5904c3eff1976d057a5462ddee069c58bf0))
* **mac:** restore reachable window frames and show per-window edits ([70d4188](https://github.com/matt-riley/bloodwaffle/commit/70d4188be177759bbb1905dfd215b18471f2c053))
* **mac:** route commands and file panels through the active window ([be2f129](https://github.com/matt-riley/bloodwaffle/commit/be2f129baeda86bfebc34d92a2221df0507f99d1))
* **mac:** route commands and file panels through the active window ([2b8da10](https://github.com/matt-riley/bloodwaffle/commit/2b8da1083f8e63fd01fcc54b5b499aec711cc336))
* **web:** scope keyboard shortcuts to the active surface ([76fa354](https://github.com/matt-riley/bloodwaffle/commit/76fa3540da68f2b693340638afe725561a005f37))
* **web:** scope keyboard shortcuts to the active surface ([5021e32](https://github.com/matt-riley/bloodwaffle/commit/5021e32f0c7306ac6dff50ae90486a6c78e2fe89))


### Bug Fixes

* preserve drafts and review uncertain delivery before retrying ([03b0440](https://github.com/matt-riley/bloodwaffle/commit/03b044021ee5f91e84040cf6f2db63f57aa7b984))
* preserve drafts and review uncertain delivery before retrying ([58fad0f](https://github.com/matt-riley/bloodwaffle/commit/58fad0f0c622fce29a6780f267faea2fc899f000))
* retain an explanation for empty provider diagnostics ([6196935](https://github.com/matt-riley/bloodwaffle/commit/6196935bce52844e12281f5f3fe0017328c57d72))
* **web:** return keyboard focus from a dismissed dialog in WebKit ([9d9c47f](https://github.com/matt-riley/bloodwaffle/commit/9d9c47f21cf0dace2e90e3f47397fa8ba101a55b))

## [0.2.5](https://github.com/matt-riley/bloodwaffle/compare/v0.2.4...v0.2.5) (2026-12-31)


### Features

* explain effective roles and review access changes ([d0afd1f](https://github.com/matt-riley/bloodwaffle/commit/d0afd1f702f2eb674d12f754267ad2cfee8b4269))
* explain effective roles and review access changes ([daacb4d](https://github.com/matt-riley/bloodwaffle/commit/daacb4d28fb73b369d8d4753431690244f9f982c))
* **mac:** bind a non-modal Settings window to its workspace ([1bcee69](https://github.com/matt-riley/bloodwaffle/commit/1bcee69b579ef6778f85de11fa5e4df59b54532c))
* **mac:** bind a non-modal Settings window to its workspace ([c2f7535](https://github.com/matt-riley/bloodwaffle/commit/c2f7535af7b69f5c031755f58d9c5d107476c29b))
* **mac:** keep document source, preview and revision review together ([9867946](https://github.com/matt-riley/bloodwaffle/commit/9867946499d0abebad40683036b04cae3236ac14))
* **mac:** keep document source, preview and revision review together ([9e8ab55](https://github.com/matt-riley/bloodwaffle/commit/9e8ab556b305aa2c3dc840d70ab851f2945687b9))
* preserve checklist focus and isolate custom widget source ([bd839a5](https://github.com/matt-riley/bloodwaffle/commit/bd839a52fc690d59a57837aaf9642d951d64787a))
* preserve checklist focus and isolate custom widget source ([70e1915](https://github.com/matt-riley/bloodwaffle/commit/70e191590189c41fbfb4dc3d326095ea693fb58f))
* show the first permitted action in an empty workspace ([2497fd0](https://github.com/matt-riley/bloodwaffle/commit/2497fd0607d80bb12d21bebf21115717ea76736e))
* show the first permitted action in an empty workspace ([d823bae](https://github.com/matt-riley/bloodwaffle/commit/d823baebdfe3936e05c7e1db67a584e29fc64836))
* **web:** keep settings navigation and edits in one place ([780e7c5](https://github.com/matt-riley/bloodwaffle/commit/780e7c58d389caad4bdd6547ffdeb274f299514b))
* **web:** keep settings navigation and edits in one place ([eb24b1a](https://github.com/matt-riley/bloodwaffle/commit/eb24b1acdde7e37b8e0533cae70ef0702359388c))
* **web:** preview drafts and compare document revisions in place ([67dd614](https://github.com/matt-riley/bloodwaffle/commit/67dd61412331ec49407a28be321001d76b102243))
* **web:** preview drafts and compare document revisions in place ([0a5fe16](https://github.com/matt-riley/bloodwaffle/commit/0a5fe16e36ad2228e2b238d34a3c6da329929268))


### Bug Fixes

* **web:** apply workspace snapshots after resize delivery ([#408](https://github.com/matt-riley/bloodwaffle/issues/408)) ([0b34271](https://github.com/matt-riley/bloodwaffle/commit/0b342711c3832e20638e0efc81fd7be6526870d7))
* **web:** keep following the transcript unless the reader scrolls ([#397](https://github.com/matt-riley/bloodwaffle/issues/397)) ([86752a1](https://github.com/matt-riley/bloodwaffle/commit/86752a18072a7fc10c79a3fc8d9db532c901d998))

## [0.2.4](https://github.com/matt-riley/bloodwaffle/compare/v0.2.3...v0.2.4) (2026-12-30)


### Features

* keep one terminal session through resize and return ([c8866de](https://github.com/matt-riley/bloodwaffle/commit/c8866de04208922e1904a6974001d9c26c806383))
* **mac:** browse loaded folders and review Finder uploads in place ([dd2ea50](https://github.com/matt-riley/bloodwaffle/commit/dd2ea50e0e6ee8c780c08d7d0d63573ed2610e7f))
* **mac:** browse loaded folders and review uploads in place ([7d8033b](https://github.com/matt-riley/bloodwaffle/commit/7d8033b1eb39633dc8de20c8de796412c3f93b0c))
* **mac:** keep editor buffers and focus in the owning workspace ([24abb58](https://github.com/matt-riley/bloodwaffle/commit/24abb5859d4a93ab58c6180a7539d65fbf7fe85b))
* **mac:** keep editor buffers and focus in the owning workspace ([008128f](https://github.com/matt-riley/bloodwaffle/commit/008128f369974a6d4b301f66259dfdff3afb08f0))
* **mac:** review changes and branch destinations beside the conversation ([ec8eeda](https://github.com/matt-riley/bloodwaffle/commit/ec8eeda4425cbd30660ea25dda7d9d08a2835d53))
* **mac:** review changes and branch destinations beside the conversation ([66c1929](https://github.com/matt-riley/bloodwaffle/commit/66c1929ddb8941691922721168088ae9bbcfc749))
* preserve one terminal session on resize and return ([44ce55f](https://github.com/matt-riley/bloodwaffle/commit/44ce55f0d47e3abc6215be98431d588c098542b8))
* **web:** preserve file context and line evidence in read-only review ([c6d313e](https://github.com/matt-riley/bloodwaffle/commit/c6d313ef7f60506e8e3fae76ed6c7da3542a826d))
* **web:** preserve file context and line evidence in read-only review ([85cdf1f](https://github.com/matt-riley/bloodwaffle/commit/85cdf1fd29c80d6436f5a2c2dfd2ccdc69076c00))


### Bug Fixes

* **web:** preserve the Send control through draft and delivery updates ([0679cf2](https://github.com/matt-riley/bloodwaffle/commit/0679cf2df259e3e295eb1f3f0172eae7ff80bcc3))

## [0.2.3](https://github.com/matt-riley/bloodwaffle/compare/v0.2.2...v0.2.3) (2026-12-30)


### Features

* distinguish a finished turn from verification and current changes ([b30ef9b](https://github.com/matt-riley/bloodwaffle/commit/b30ef9b9b810765dd64e77540a077c0e7d4ee21a))
* distinguish a finished turn from verification and current changes ([551314b](https://github.com/matt-riley/bloodwaffle/commit/551314b9da9e17242043797eef773ca192c78547))
* **mac:** consolidate prompt choices and grow the native composer ([1b61842](https://github.com/matt-riley/bloodwaffle/commit/1b61842e1a8235e9ec10e371515446bf45e72eba))
* **mac:** group routine tools in the native transcript ([814398e](https://github.com/matt-riley/bloodwaffle/commit/814398e090e3c9207c6a561293bb4f6adcb33e4a))
* **mac:** preserve reading position through streaming and interruption ([d588367](https://github.com/matt-riley/bloodwaffle/commit/d588367518e376021bcdaa2320f5ca79ab52ba5c))
* **mac:** review an exact plan revision beside the discussion ([14d1adf](https://github.com/matt-riley/bloodwaffle/commit/14d1adfe4b68f1506266406c3792a413580c260b))
* **mac:** review an exact plan revision beside the discussion ([d9ddbbe](https://github.com/matt-riley/bloodwaffle/commit/d9ddbbe02a5d06838c733a967017d652f5e072e8))
* **mac:** review pending decisions alongside the draft ([a271010](https://github.com/matt-riley/bloodwaffle/commit/a271010c15628f2aea7ba3e679ac6ef14b7a3986)), closes [#163](https://github.com/matt-riley/bloodwaffle/issues/163)
* **mac:** review pending decisions in context and return to the draft ([f6807d2](https://github.com/matt-riley/bloodwaffle/commit/f6807d2aa7c1cb04654c56d830a1f14646706700))
* **mac:** wrap individual code blocks and copy the original source ([0ce8b6e](https://github.com/matt-riley/bloodwaffle/commit/0ce8b6ec8ce146667b3e34ad8ea17a14dc5f7981))
* trace queued steering and follow-ups to their original messages ([f4684dd](https://github.com/matt-riley/bloodwaffle/commit/f4684dd403b7322c69cf2859dd5ce38bac1174ca))
* trace queued steering and follow-ups to their original messages ([818ad1e](https://github.com/matt-riley/bloodwaffle/commit/818ad1e12bf4c0e960c4397e283309ab3dae3536))
* **web:** compare plan revisions beside the discussion ([0830c91](https://github.com/matt-riley/bloodwaffle/commit/0830c914bb69500e4115fcf50743f07ff0d76b50))
* **web:** compare plan revisions beside the discussion and verify the agreed source ([7b0c77d](https://github.com/matt-riley/bloodwaffle/commit/7b0c77d99f158e0f0b2d92704f0500a1948f4654))
* **web:** give code blocks local wrapping and exact source copy ([90067b0](https://github.com/matt-riley/bloodwaffle/commit/90067b0ed766de16e139f6ac7ce98d301bbc7082))
* **web:** group routine reads and keep individual evidence inspectable ([7f51c20](https://github.com/matt-riley/bloodwaffle/commit/7f51c2062cf47b06885ed50f20b8101aa6534d4e))
* **web:** keep pending decisions alongside the draft with explicit review actions ([1f9390e](https://github.com/matt-riley/bloodwaffle/commit/1f9390e146a6efe86842486f4bb875c66ed95e34))
* **web:** keep readers anchored while a reply streams ([ccf65e5](https://github.com/matt-riley/bloodwaffle/commit/ccf65e51abb2f85c248e936e4a4a4ff611cda419))
* **web:** keep the audience, draft and send action together ([6d5f31b](https://github.com/matt-riley/bloodwaffle/commit/6d5f31b280f9584c93728e9798d918715107611a))
* **web:** review pending decisions alongside the draft ([4226bb3](https://github.com/matt-riley/bloodwaffle/commit/4226bb337385b3bc5046a6eadc48eba8d91e71a8))


### Bug Fixes

* keep hidden tool previews out of review and respect turn boundaries ([36e99e4](https://github.com/matt-riley/bloodwaffle/commit/36e99e4f5069a5692c0138fcc4ec2438ce379603))
* keep hidden tool previews out of review and respect turn boundaries ([0d5469a](https://github.com/matt-riley/bloodwaffle/commit/0d5469a812d8ba5e9ed6c081b13d0772db12875e))
* **mac:** remove duplicate transcript labels and review actions ([fe5379d](https://github.com/matt-riley/bloodwaffle/commit/fe5379d3fdc04f82238a435ee3a44edb597cb785))
* **mac:** remove duplicate transcript labels and review actions ([a48f494](https://github.com/matt-riley/bloodwaffle/commit/a48f4941e435ac84f5982777c35a10453a30a062))
* **web:** keep reviews and send reachable as content changes ([169ef2c](https://github.com/matt-riley/bloodwaffle/commit/169ef2caeb0469f6d3a45efde6e596185089addc))
* **web:** keep reviews and send reachable as content changes ([72b7420](https://github.com/matt-riley/bloodwaffle/commit/72b7420883ff916011dc09037a4ca9eec9261764))
* **web:** retain later attachment errors while a file finishes loading ([26d4591](https://github.com/matt-riley/bloodwaffle/commit/26d45919df232c77aa887b5bd21e685638ded9a8))

## [0.2.2](https://github.com/matt-riley/bloodwaffle/compare/v0.2.1...v0.2.2) (2026-12-30)


### Features

* **mac:** keep location and available actions in the owning window toolbar ([3a54f33](https://github.com/matt-riley/bloodwaffle/commit/3a54f33915bcdd88aa4cf191b058004259d32534))
* **mac:** keep the conversation mounted beside responsive workspace panes ([4cf05c5](https://github.com/matt-riley/bloodwaffle/commit/4cf05c5d9895317e7a6f27a62a74c754ad673cf9))
* **mac:** route sidebar decisions and keep source list order stable ([217662a](https://github.com/matt-riley/bloodwaffle/commit/217662abc4c2ddbf570fa04d681668c0f14fa652))
* **mac:** unify workspace search and project result navigation ([c954c09](https://github.com/matt-riley/bloodwaffle/commit/c954c0918cdb5582205af3d902277a7ab7b453c4))
* **web:** anchor short choices and restore focus after dismissal ([bd0bd33](https://github.com/matt-riley/bloodwaffle/commit/bd0bd33c6b5760eb5f60855ce0b76c9d623df058))
* **web:** resize review alongside the current conversation and return safely ([67ec77e](https://github.com/matt-riley/bloodwaffle/commit/67ec77eedc4c2a658506ecbf81cf7bd33a6c191a))
* **web:** search places and messages and discover available commands ([6c3f57c](https://github.com/matt-riley/bloodwaffle/commit/6c3f57c92dbae4b7f74501097e8f593933185893))
* **web:** shorten keyboard navigation and confirm discarding named edits ([4ddc0f2](https://github.com/matt-riley/bloodwaffle/commit/4ddc0f23fa66c886714c46260abc40f2fce5f3a0))
* **web:** surface eligible decisions and keep the workspace tree stable ([e5b4b78](https://github.com/matt-riley/bloodwaffle/commit/e5b4b782d6adc88c232d6b134ce7511edc17f1ec))


### Bug Fixes

* **mac:** bind pane sliders directly for Swift 6.2 ([d238f23](https://github.com/matt-riley/bloodwaffle/commit/d238f23bcfdeb2003a0d0b82ba2f3ef953b2e2cd))
* **mac:** compile the app icon from the active checkout ([b124791](https://github.com/matt-riley/bloodwaffle/commit/b1247912e59292adda3e5364a68acc84bb20a473))
* **mac:** compile the app icon from the active checkout ([a314a4c](https://github.com/matt-riley/bloodwaffle/commit/a314a4c1cda351eb52dc4efda66ebcd0816ae416))
* **mac:** expose adjustable panes and announce settled search results ([fc80db6](https://github.com/matt-riley/bloodwaffle/commit/fc80db605985c29c55f116a144b7126e3ab6f010))
* **mac:** keep a revealed message in view as panes resize ([f638a64](https://github.com/matt-riley/bloodwaffle/commit/f638a6408b6a866a41b3b12181d205c619270bb8))
* **mac:** keep a revealed message in view as panes resize ([2071ae9](https://github.com/matt-riley/bloodwaffle/commit/2071ae951612379bc53ccf4025b5291822ad22f7))
* **mac:** keep search selection visible with a pale highlight ([a51a032](https://github.com/matt-riley/bloodwaffle/commit/a51a0326ae771d66a1d78dc7f063482815401af3))
* **mac:** keep search selection visible with a pale highlight ([15a5989](https://github.com/matt-riley/bloodwaffle/commit/15a5989f9339d0f93ff99f1ddedb8d39a3848afe))
* **web:** keep keyboard selection visible in forced colours ([100b8c2](https://github.com/matt-riley/bloodwaffle/commit/100b8c2027865d4003577c44875b6bac5caa7b16))
* **web:** keep same-named decisions reachable on a short touch screen ([ee83cd5](https://github.com/matt-riley/bloodwaffle/commit/ee83cd5a3c668df4eb9ec224a053b71fd8ba59a9))
* **web:** keep same-named decisions reachable on a short touch screen ([9a19c95](https://github.com/matt-riley/bloodwaffle/commit/9a19c95bd769e9eec6d40b1379b5af0342acad58))
* **web:** preserve forced-colour selection and drain requests around a test restart ([1401425](https://github.com/matt-riley/bloodwaffle/commit/140142583a5ab720cdb2a1038fa43ddd31ccddc4))

## [0.2.1](https://github.com/matt-riley/bloodwaffle/compare/v0.2.0...v0.2.1) (2026-12-30)


### Features

* distinguish in-app waffle marks from the Mac app icon ([e5dff98](https://github.com/matt-riley/bloodwaffle/commit/e5dff98363f944c2e12ecaeb070ebff55d5601f8))
* **mac:** adapt reading colours and type to the active appearance ([73e1003](https://github.com/matt-riley/bloodwaffle/commit/73e1003df8abc0ceabafae4a3b718fadfa0458e5))
* **mac:** enlarge conversation text from the active window’s View menu ([50e5dea](https://github.com/matt-riley/bloodwaffle/commit/50e5deab3fee869d6f0f5754c4209eb8f74633e2))
* pair session activity with accessible nine-cell marks ([7be3bfc](https://github.com/matt-riley/bloodwaffle/commit/7be3bfcda4ea3c3d3dea9da28c8e23f992e8fd25))
* **web:** apply System, Light or Dark before the first workspace paint ([5fa36ee](https://github.com/matt-riley/bloodwaffle/commit/5fa36ee7bfd1985ba396902c44cfe3d5f97da70d))


### Bug Fixes

* **mac:** centre the waffle and expose the full reading order ([797a82d](https://github.com/matt-riley/bloodwaffle/commit/797a82dd551c7287fb616029694e87f74fade09a))
* **mac:** keep mixed replies and activity visible in a narrow workspace ([45d4027](https://github.com/matt-riley/bloodwaffle/commit/45d4027e7395c730005ffb8b15a093e308bb0816))
* **mac:** separate mixed Markdown blocks and preserve table columns ([59620bc](https://github.com/matt-riley/bloodwaffle/commit/59620bc7ae75f9294baa3a5827ed284d398bd6b9))
* **web:** keep invalid link feedback and focus in reach at large text sizes ([0f97462](https://github.com/matt-riley/bloodwaffle/commit/0f97462a45149b30c7a07fcc32237a1d1c1247a4))
* **web:** keep invalid link feedback and focus in reach at large text sizes ([a62fdde](https://github.com/matt-riley/bloodwaffle/commit/a62fddebde7d2264d811abe0b0f900f743db4a3b))
* **web:** keep workspace scale and reading edges stable ([2b00949](https://github.com/matt-riley/bloodwaffle/commit/2b00949230809ce2a2cab8ad23c81360ccb00a12))
* **web:** preserve native popup size and interrupted reply announcements ([df7ca07](https://github.com/matt-riley/bloodwaffle/commit/df7ca07d70407dfb4dab8786f795ea979520e2ab))

## [0.2.0](https://github.com/matt-riley/bloodwaffle/compare/v0.1.9...v0.2.0) (2026-12-30)


### ⚠ BREAKING CHANGES

* **mac:** The Mac app and CLI require Apple silicon and macOS 26 or later.

### Bug Fixes

* **homebrew:** enforce Apple silicon and Tahoe for CLI upgrades ([dae73b2](https://github.com/matt-riley/bloodwaffle/commit/dae73b2fa188d500d342ac60d41b7d870c06aecd))


### Build System

* **mac:** require Apple silicon and macOS 26 ([716d3fa](https://github.com/matt-riley/bloodwaffle/commit/716d3fa78226c4365d3094a4b7cf12f99cb39c76))

## [0.1.9](https://github.com/matt-riley/bloodwaffle/compare/v0.1.8...v0.1.9) (2026-12-30)


### Bug Fixes

* announce widget confirmations and restore focus after replacement ([b35563f](https://github.com/matt-riley/bloodwaffle/commit/b35563ff8b23f98a5c2abbc2e941314234767bb2))

## [0.1.8](https://github.com/matt-riley/bloodwaffle/compare/v0.1.7...v0.1.8) (2026-12-30)


### Features

* reach project changes and waiting tool reviews from both clients ([946a653](https://github.com/matt-riley/bloodwaffle/commit/946a653b086db3b0b2a9fb86b814b0c186a077d0))


### Bug Fixes

* bound native response buffers and exercise failure paths under sanitizers ([6efb707](https://github.com/matt-riley/bloodwaffle/commit/6efb7076aa94f548810a46fe6462e9c78e2aa334))
* **build:** compare canonical shim paths portably on Ubuntu ([d5fefc5](https://github.com/matt-riley/bloodwaffle/commit/d5fefc5bf0237274c1c70d1b4a182a7f3d5176ad))
* cancel obsolete project workers at bounded filesystem and scan boundaries ([13b3a1d](https://github.com/matt-riley/bloodwaffle/commit/13b3a1dfe35a5c2ed44ea1632b15d47dc1478d20))
* follow the live container listener in health checks and verify port overrides ([938baa7](https://github.com/matt-riley/bloodwaffle/commit/938baa753e8ddf74b84423aac196df291492dc7e))
* guard project replacements, uploads and new files through pinned directories ([3558c2c](https://github.com/matt-riley/bloodwaffle/commit/3558c2ce25f659992523e364ef4eb3133ba04606))
* keep browser actions stable and run archived builds with the selected toolchain ([b2ef5ec](https://github.com/matt-riley/bloodwaffle/commit/b2ef5ec46ddbba6302b7ca63d7300b9725d18ca0))
* keep browser actions stable and run archived fixtures with the selected toolchain ([8e200f5](https://github.com/matt-riley/bloodwaffle/commit/8e200f5375b6d6c61fffeceb99b4f410304e96da))
* keep folded values private and preserve Mac file and Git identities ([b6f1589](https://github.com/matt-riley/bloodwaffle/commit/b6f158991eb2b8bfbbca3e653d96bd376a326f07))
* **mac:** bind highlights and Find to the active editor buffer ([125d044](https://github.com/matt-riley/bloodwaffle/commit/125d044ae8664570469f7af69e40a8b8e4b0af76))
* **mac:** bind server ownership to the launcher and serialize quit during sign-in ([1c3993e](https://github.com/matt-riley/bloodwaffle/commit/1c3993e28a92c671b21e809b75f77ee79a2b8b74)), closes [#113](https://github.com/matt-riley/bloodwaffle/issues/113)
* **mac:** bound native replies and review lifetimes and release sessions ([07953d4](https://github.com/matt-riley/bloodwaffle/commit/07953d49be042f68b9452369137ed161c7c4f5b2)), closes [#117](https://github.com/matt-riley/bloodwaffle/issues/117)
* **mac:** collect early Git exits and isolate native integration scenarios ([62e8d21](https://github.com/matt-riley/bloodwaffle/commit/62e8d215804b2cf4746428f23858c818439a617e))
* **mac:** invalidate live Git review when watched roots move ([103e249](https://github.com/matt-riley/bloodwaffle/commit/103e249023b1240dff1a59aac49294a619339a9d)), closes [#122](https://github.com/matt-riley/bloodwaffle/issues/122)
* **mac:** isolate editor undo and exercise packaged window controls ([d6891b3](https://github.com/matt-riley/bloodwaffle/commit/d6891b3e17d972ac76bbf71640ce2fb8985f237a))
* **mac:** keep account requests and link errors scoped to the current identity ([4ffc7fc](https://github.com/matt-riley/bloodwaffle/commit/4ffc7fcbdf8fd00a0b3ef3a1e3ef7ed52f75b1b5)), closes [#118](https://github.com/matt-riley/bloodwaffle/issues/118)
* **mac:** keep line endings and scroll position during merge review ([157dba2](https://github.com/matt-riley/bloodwaffle/commit/157dba2a0a162d6982bc6995649998ca7c442efc))
* **mac:** keep separate recovery groups and byte-exact editor paths ([ef7a453](https://github.com/matt-riley/bloodwaffle/commit/ef7a4536983d2e58d2e77a49deade2df901d226b)), closes [#116](https://github.com/matt-riley/bloodwaffle/issues/116)
* **mac:** keep suggestions stable and recheck command sources before insertion ([37782f8](https://github.com/matt-riley/bloodwaffle/commit/37782f8532f4b89bf3c3ae97c6dbd0c78701193d))
* **mac:** offer a new name after download collisions ([045251b](https://github.com/matt-riley/bloodwaffle/commit/045251b81c544e2a843e00410e533de18de924ca)), closes [#128](https://github.com/matt-riley/bloodwaffle/issues/128)
* **mac:** own cancellable Git processes and reconcile interrupted commits ([38d9939](https://github.com/matt-riley/bloodwaffle/commit/38d9939fd85e22f420f81b5ba0060fa062fadfe2))
* **mac:** protect recovery records and preserve distinct project files ([2a1bf16](https://github.com/matt-riley/bloodwaffle/commit/2a1bf16bebc6de4d4928a8f721a5b7fdb3d63f0c))
* **mac:** separate cancelled staging and review local Git access and transfers ([a0af5dd](https://github.com/matt-riley/bloodwaffle/commit/a0af5ddd9933fa5ae7b3f1805403a5319e76cd72))
* **mac:** track launch failures privately and stop the owning server exactly once ([c9f3387](https://github.com/matt-riley/bloodwaffle/commit/c9f338758642b2c80747a0bd5ad9156e959918f8))
* mask multiline credential values and review changed queue destinations ([adf2a25](https://github.com/matt-riley/bloodwaffle/commit/adf2a254f6055d5959e3118393e4ec06dee898b6))
* preserve provider defaults and overrides and offer an explicit connection check ([b518d1b](https://github.com/matt-riley/bloodwaffle/commit/b518d1b9fe820ef0587539bbe62c0ad9c7b846de))
* preserve published workspace changes and revoke outstanding owner links ([7179350](https://github.com/matt-riley/bloodwaffle/commit/7179350c75ed331f184a3992ee0c151503267246))
* preserve queued input and safely recover later model rounds ([7b36bf3](https://github.com/matt-riley/bloodwaffle/commit/7b36bf356cda885cdf2ca17b4bc70127e4db6e23))
* preserve reviewed sends when the model catalogue is unchanged ([7f92019](https://github.com/matt-riley/bloodwaffle/commit/7f92019fc9f003d0c7e7b47b5962c030751bfb84))
* protect multiline credential headers across preview boundaries ([5c61658](https://github.com/matt-riley/bloodwaffle/commit/5c61658cc76c7283b25e840e71cee73dca4c78a2))
* reconcile model stream items and reject ambiguous tool calls ([fa3e110](https://github.com/matt-riley/bloodwaffle/commit/fa3e110c01cc60f8016ae82795ca6ab7e5fc989d))
* reject conflicting chat snapshots and report partial project scans ([e8eb5c2](https://github.com/matt-riley/bloodwaffle/commit/e8eb5c22c17a4239c927450a09643494d5f86c0c))
* **release:** verify both supported SwiftPM bundle layouts ([4b42a52](https://github.com/matt-riley/bloodwaffle/commit/4b42a520a0a43a04f8b7679c414f86d77a2f5d4d))
* **release:** verify both supported SwiftPM bundle layouts ([7daaa39](https://github.com/matt-riley/bloodwaffle/commit/7daaa39ebb3eb4d0f45275be3ebc1db3d372a654))
* **release:** verify native resources and notices before staging and publication ([82ee2d9](https://github.com/matt-riley/bloodwaffle/commit/82ee2d9ab7cf609a7d086a914935148e70c9d15b)), closes [#130](https://github.com/matt-riley/bloodwaffle/issues/130)
* report incomplete project scans and keep binary exclusions out of drift gaps ([e03a59d](https://github.com/matt-riley/bloodwaffle/commit/e03a59d2471c3fc9f0e758c8b57f41da54560644))
* report truncated directories and preflight text attachments ([dc3a800](https://github.com/matt-riley/bloodwaffle/commit/dc3a800b5d8ed6ef819fa6fd486fc64dde669d27))
* require deliberate widget actions and bound repeated work ([500ece6](https://github.com/matt-riley/bloodwaffle/commit/500ece63923f35e22a662ec463fe76dfbb95d2f0))
* reserve the listener before opening a workspace and rehearse upgrades ([e0274b0](https://github.com/matt-riley/bloodwaffle/commit/e0274b02de463fd1d4a470e9ed10751172956e6c))
* retire failed terminal input and verify session ownership through exit ([41bd4a0](https://github.com/matt-riley/bloodwaffle/commit/41bd4a08585ac35fc61b511ea3c52a81618cfda5))
* validate release markers and check exact tap revisions before publication ([954fda4](https://github.com/matt-riley/bloodwaffle/commit/954fda45e47d1906c34f226c5fe7e1dd9688bfd5))
* **web:** bind project panels and widget changes to their reviewed targets ([587ddf7](https://github.com/matt-riley/bloodwaffle/commit/587ddf7458d4308d9edbce98b6698260b5435944))
* **web:** bind sharing changes and agent controls to the review on screen ([b5f1010](https://github.com/matt-riley/bloodwaffle/commit/b5f1010b9b7ef84a3d7bd4d305fbe5720127a833))
* **web:** finish the outstanding terminal exchange before closing its shell ([6d5c110](https://github.com/matt-riley/bloodwaffle/commit/6d5c1101057474907a408e8e67918e4b67aa6084))
* **web:** keep reviewed decisions and terminal shutdown exclusive until settled ([b27a6cc](https://github.com/matt-riley/bloodwaffle/commit/b27a6cc28a9cb897d127853be864156585321979))
* **web:** preserve menu targets and announce control state ([98e30a7](https://github.com/matt-riley/bloodwaffle/commit/98e30a760991aebfd7b80412506bebd9c5aa7419))
* **web:** restore routes and require review of recovered draft intent ([796185a](https://github.com/matt-riley/bloodwaffle/commit/796185a13d58649a17e0f7d89f5d222df1265ce0))
* **web:** review a changed running model before queuing an idle draft ([12b1c08](https://github.com/matt-riley/bloodwaffle/commit/12b1c08710592952f63fb801a754650af5b56022)), closes [#77](https://github.com/matt-riley/bloodwaffle/issues/77)
* withhold complete authentication header values in previews and diagnostics ([f9e12b8](https://github.com/matt-riley/bloodwaffle/commit/f9e12b87da399849fa534a2223a2e2a0ee6c4098))


### Performance Improvements

* measure workspace saves and unrelated client latency ([1f87d78](https://github.com/matt-riley/bloodwaffle/commit/1f87d788aa2b801cf1d976a9354e47090c83d56f))
* reduce background polling while draining terminal output ([a97230f](https://github.com/matt-riley/bloodwaffle/commit/a97230fef40352e3a681ce4ba24a134b4a26bb77))
* reuse unchanged document bodies and native workspace rows ([c0b578c](https://github.com/matt-riley/bloodwaffle/commit/c0b578cf1ad291e83418221d3d858711ba626e8e))

## [0.1.7](https://github.com/matt-riley/bloodwaffle/compare/v0.1.6...v0.1.7) (2026-12-29)


### Bug Fixes

* require complete model-visible reads before replacing files ([#223](https://github.com/matt-riley/bloodwaffle/issues/223)) ([b4e5ab8](https://github.com/matt-riley/bloodwaffle/commit/b4e5ab87cda7b252630c656e4d61b8e1883f4ba7)), closes [#67](https://github.com/matt-riley/bloodwaffle/issues/67)

## [0.1.6](https://github.com/matt-riley/bloodwaffle/compare/v0.1.5...v0.1.6) (2026-12-29)


### Native Mac workspace

* Set up providers, review tool calls and approve plans in SwiftUI. Edit files with Vim motions, split panes and draft recovery. Use the embedded Ghostty terminal and Git controls for staging, commits, branches and sync. The browser client remains available. ([#59](https://github.com/matt-riley/bloodwaffle/pull/59))
* Keep the server running when you quit, or stop it after reviewing active work. Recover from lost replies without sending a message or typing terminal input twice. ([#61](https://github.com/matt-riley/bloodwaffle/pull/61))
* Organize spaces, search messages with ⌘K and go back through each window’s history. Restore a document revision or opt in to recovery for unsent conversation drafts. ([#62](https://github.com/matt-riley/bloodwaffle/pull/62))
* Transfer files, attach project context and steer a running agent. Check the effective model, thinking level and token usage. ([#63](https://github.com/matt-riley/bloodwaffle/pull/63))
* Share an individual item, manage groups and devices, and open an invitation with ⌘O. Request a run or plan and review pending requests across sessions. ([#64](https://github.com/matt-riley/bloodwaffle/pull/64))
* Work on shared checklists with browser participants. Edit and restore widget source without replacing live data. Custom HTML stays as text in the Mac app and runs only in the browser sandbox. ([#65](https://github.com/matt-riley/bloodwaffle/pull/65))

### Upgrade notes

* Back up your workspace, let active turns finish and restart the server to enable the new features. Keep project files and provider configuration in a separate backup.
* The Mac app requires macOS 15 or later. The Apple silicon and Intel downloads are ad-hoc signed and have no Apple notarization. Gatekeeper may block the app. Linux downloads target Ubuntu 24.04 on x86-64 and ARM64.

## [0.1.5](https://github.com/matt-riley/bloodwaffle/compare/v0.1.4...v0.1.5) (2026-12-28)


### Bug Fixes

* Keep edits, attachments, model choices and approvals tied to the open workspace. Preserve unrelated drafts when permissions change. ([#11](https://github.com/matt-riley/bloodwaffle/pull/11))
* Mask sensitive tool output before splitting it into pages. Prevent incomplete reads from replacing a file and recheck the project before transferring files. ([#12](https://github.com/matt-riley/bloodwaffle/pull/12))
* Preserve valid conversation history across tool calls, retries and plan revisions. Reject conflicting stream events before running tools. ([#14](https://github.com/matt-riley/bloodwaffle/pull/14))
* Report how many tests ran and flag empty runs. Expand trusted prompts when they leave the queue and respect proxy exclusions. ([#15](https://github.com/matt-riley/bloodwaffle/pull/15))
* Keep shells running when their panel is hidden. Ordinary sign-out lets active agent work continue. Revoking a device stops its work. Signing out everywhere stops all work for that account. ([#17](https://github.com/matt-riley/bloodwaffle/pull/17))
* Keep the workspace responsive during Git review and project scans. Show large patches in pages and label gaps in shallow history. ([#41](https://github.com/matt-riley/bloodwaffle/pull/41))
* Return just the changed items for incremental workspace updates. Reuse unchanged data during repeated edits while retaining atomic saves. ([#47](https://github.com/matt-riley/bloodwaffle/pull/47))
* Show directory limits to owners and let them remove blocked accounts or empty groups. Keep retry records per account and recognise outstanding v0.1.4 retries. ([#55](https://github.com/matt-riley/bloodwaffle/pull/55))
* Warn before connecting to an older server. Let macOS complete an approved quit after the server stops or the user chooses to keep it running. ([#56](https://github.com/matt-riley/bloodwaffle/pull/56))
* Test the packaged Linux CLI on both architectures, include license notices with installed packages and check the actual Compose port. ([#57](https://github.com/matt-riley/bloodwaffle/pull/57))
* Report unfinished releases and verify both Mac launches when Developer ID signing is enabled. Prevent repairs to older releases from rolling back Homebrew. ([#58](https://github.com/matt-riley/bloodwaffle/pull/58))

### Upgrade notes

* Back up your workspace before upgrading. Let active work finish and restart the server to use this version.
* The Mac downloads remain ad-hoc signed. Gatekeeper may block the app. Linux downloads target Ubuntu 24.04 on x86-64 and ARM64.

## [0.1.4](https://github.com/matt-riley/bloodwaffle/compare/v0.1.3...v0.1.4) (2026-12-28)


### Bug Fixes

* address 38 P2 review findings across the agent, shared workspace and Mac app ([aa6f89a](https://github.com/matt-riley/bloodwaffle/commit/aa6f89a2303989a421b6539f9f197864afc78595))
* address all 18 P3 review findings ([56c767c](https://github.com/matt-riley/bloodwaffle/commit/56c767c6655b90a67f0c033c7474933834fc887a))
* protect drafts and reconcile collaborative browser updates ([09871a7](https://github.com/matt-riley/bloodwaffle/commit/09871a71e07c0b5b59c4a06bda08b59b78150732))
* separate active turn time from approvals and harden project operations ([4c3e43c](https://github.com/matt-riley/bloodwaffle/commit/4c3e43c24ee6d0b641015423a7b86827c3aff709))
* verify desktop lifecycle, container upgrades and release artifacts ([d8f2331](https://github.com/matt-riley/bloodwaffle/commit/d8f2331c1c7641e38c8c520dfd634e3fb4f6e833))

## [0.1.3](https://github.com/matt-riley/bloodwaffle/compare/v0.1.2...v0.1.3) (2026-12-27)


### Bug Fixes

* finish empty Anthropic tool inputs at block completion ([970798d](https://github.com/matt-riley/bloodwaffle/commit/970798d184a4467a8a3412bbf067ccb007f67e0f))
* keep sharing grants consistent with item visibility ([daec9cc](https://github.com/matt-riley/bloodwaffle/commit/daec9cc5029d31250253a80588b8f53e4cdd2da5))
* mask credential values and apply shell policy consistently ([cd189c7](https://github.com/matt-riley/bloodwaffle/commit/cd189c7590d0b8e852cc41ab3e6de2d2c5391145))
* preserve queued messages and answers across interrupted turns ([e003e0f](https://github.com/matt-riley/bloodwaffle/commit/e003e0f3aa68c951cf8ddca25d6c8b30b385c461))
* protect shared access, preserve agent work and harden tool handling ([e5ae013](https://github.com/matt-riley/bloodwaffle/commit/e5ae013d41cfe826ef88e8318b1073a9c5126090))
* require explicit revisions to replace reviewed plan drafts ([3a9a7ac](https://github.com/matt-riley/bloodwaffle/commit/3a9a7ac9842db887a418896ab02db7ebec8a24d4))

## [0.1.2](https://github.com/matt-riley/bloodwaffle/compare/v0.1.1...v0.1.2) (2026-12-27)


### Features

* add opt-in Developer ID signing and notarisation for Mac releases ([b050e72](https://github.com/matt-riley/bloodwaffle/commit/b050e725abf2064eec14af73f88d96436120ba91))
* redesign the workspace and simplify setup, search and sharing ([2505896](https://github.com/matt-riley/bloodwaffle/commit/2505896ee4f490359ca3d4ca5144b91faa0bef11))

## [0.1.1](https://github.com/matt-riley/bloodwaffle/compare/v0.1.0...v0.1.1) (2026-12-27)


### Features

* add code search, plan approval and agent safeguards in Blood ([c5ceb7e](https://github.com/matt-riley/bloodwaffle/commit/c5ceb7e186e876985f2a02df4d9fd7402996ca46))
* publish the CLI and Mac app to Homebrew after releases ([681f6b0](https://github.com/matt-riley/bloodwaffle/commit/681f6b0a4ec67b736642e6d81d6546824accd8b6))

## 0.1.0 (2026-12-27)


### Features

* build Bloodwaffle with a native coding agent and shared workspaces ([45d7237](https://github.com/matt-riley/bloodwaffle/commit/45d72373cc1bc189bb1353aa5061b766f36d34bb))


### Bug Fixes

* preserve pending approvals and active project folders ([1481c27](https://github.com/matt-riley/bloodwaffle/commit/1481c276ef8c4c3ceb4e75f98ea551524160a178))
* use relative project paths and a chat prompt when tools are off ([6325cb4](https://github.com/matt-riley/bloodwaffle/commit/6325cb440cd605875097213d91c46016ee757720))
