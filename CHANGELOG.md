# Changelog

## [1.5.1](https://github.com/rajatpatel92/ascend/compare/v1.5.0...v1.5.1) (2026-12-31)


### Bug Fixes

* **docker:** allow node_modules/papaparse in .dockerignore ([4b040f7](https://github.com/rajatpatel92/ascend/commit/4b040f74cda86d32bc0359c2f8dc7e8979c790a0))
* **docker:** bundle papaparse in prod image for issuer allocations cronjob ([c2e151d](https://github.com/rajatpatel92/ascend/commit/c2e151d7e1600245fbe11016315fd7679239fc9d))

## [1.5.0](https://github.com/rajatpatel92/ascend/compare/v1.4.0...v1.5.0) (2026-12-30)


### merge

* merge feat/wave2-lookthrough-tax-alpha-risk into main ([6be6681](https://github.com/rajatpatel92/ascend/commit/6be6681d09420e2f350b52af4947163ba92d5457))


### Features

* **analytics:** add risk ratios, underwater drawdown, Brinson attribution, blended benchmarks, and 8 direct-issuer adapters ([a1f237f](https://github.com/rajatpatel92/ascend/commit/a1f237fb991f898be4305e5a35988b6c745cd816))
* **rebalancer:** add look-through rebalancing, concentration guard, idle-cash attribution, and ETF overlap/MER analysis ([fe88ef9](https://github.com/rajatpatel92/ascend/commit/fe88ef9ed3381ef7b02718d8909d2f3ca67e4c26))
* **settings:** overhaul settings IA with grouped nav, tabbed pages, owner tax rates, and customizable proxy pairs ([63fed7f](https://github.com/rajatpatel92/ascend/commit/63fed7f82bae35d42e67a74ad1e36ec8b247a0c7))
* **tax-alpha:** add TLH scanner, 30-day household wash/superficial guard, and asset location FWT auditor ([6eed92e](https://github.com/rajatpatel92/ascend/commit/6eed92ef19e6d46072168836e6d6d941d218b535))
* **wave2:** add Wave 2 schema migration, owner tax rates, proxy pairs, MER metadata, and blended benchmark APIs ([a121c7d](https://github.com/rajatpatel92/ascend/commit/a121c7defcb6f07d3616c53ae4f882133c71495a))


### Bug Fixes

* **rebalancer:** parse canonical AllocationWeightEntry look-through metadata in Geo/Sector X-Ray and Tax Alpha FWT auditor ([ac82860](https://github.com/rajatpatel92/ascend/commit/ac828603e8ad84676d5294cebc027db4faa646a8))
* **tax-alpha:** fix page container padding, toolbar alignment, clipped input placeholder, and table/simulator formatting ([cdf848c](https://github.com/rajatpatel92/ascend/commit/cdf848c8c9b8afb37e6c551bcbd89b165774343b))
* **tax-alpha:** widen and tighten header subtitle to fit 1-2 lines ([d7a664b](https://github.com/rajatpatel92/ascend/commit/d7a664bcaca321ea951aab938988fa00635a1ae5))


### Documentation

* **wave2:** document Wave 2 features, settings overhaul, fix build/test edge cases, and expand zero-egress coverage ([4836d3e](https://github.com/rajatpatel92/ascend/commit/4836d3e95873a1f7f67e87900f46cbe0858106f0))

## [1.4.0](https://github.com/rajatpatel92/ascend/compare/v1.3.0...v1.4.0) (2026-12-30)


### Features

* **household:** add owners, joint splits, owner RBAC scoping, and opt-in cash ledger (v1.3.3) ([b6a1967](https://github.com/rajatpatel92/ascend/commit/b6a196794bc17a18d1941eeba8f6f84e938a125e))
* **importers:** add zero-aggregator universal parsers, SHA-256 dedup, and direct IBKR Flex sync (v1.3.4) ([3088ea4](https://github.com/rajatpatel92/ascend/commit/3088ea426ff3239345e9c65919ae3737497dc867))
* **wave1:** Phase 1 schema, migration, seed, and nullable investmentId guards (v1.3.1) ([11ddd56](https://github.com/rajatpatel92/ascend/commit/11ddd56462143eb6a6ce153a89ae062d0daba977))
* **wave1:** Phase 2 historical FX, multi-jurisdiction tax-lots, and ACB UI (v1.3.2) ([3b15fc6](https://github.com/rajatpatel92/ascend/commit/3b15fc601921e1279451346a748ae116e443d348))


### Bug Fixes

* **ui:** add clear divider below Add Owner form and soften collapsed guide toggle ([5c54fd0](https://github.com/rajatpatel92/ascend/commit/5c54fd0cda72947ff3e33b723a4c10c36cf2690c))
* **ui:** remove color picker from Add Owner form and auto-assign palette colors ([3861e54](https://github.com/rajatpatel92/ascend/commit/3861e54a31c60643ab5afc26ce08098a1f555a76))
* **ui:** reorganize settings layout, add cost-basis help text, and swap symbol tabs ([e18bec0](https://github.com/rajatpatel92/ascend/commit/e18bec08078cb11160498a3b090b71a8cf09f6e3))
* **ui:** stack Accounts form sections vertically and align IBKR Flex form grid ([d28d702](https://github.com/rajatpatel92/ascend/commit/d28d702f25a786cd855058cc11a01e631a71c894))

## [1.3.0](https://github.com/rajatpatel92/ascend/compare/v1.2.3...v1.3.0) (2026-12-26)


### Features

* **activities:** add holding autofill, sell/dividend/drip validation, and symbol page activity actions ([86d531a](https://github.com/rajatpatel92/ascend/commit/86d531a6eddb674abfc255c2dbc61408ee56551a))
* **activities:** replace gross capital and dividend KPIs with net capital flow and fees ([55353c4](https://github.com/rajatpatel92/ascend/commit/55353c416b0fe18ecc8e2d6c365eeea87b373455))
* add .agent directory and log files to .gitignore ([cfe0cde](https://github.com/rajatpatel92/ascend/commit/cfe0cde0852a6a7f0a9931e520664f0dbf8634fc))
* add API key authentication for MCP requests ([58478ea](https://github.com/rajatpatel92/ascend/commit/58478eaa671773d14f008393e5dd9326099d2a09))
* add direct iShares ETF look-through holdings adapter ([9e70a40](https://github.com/rajatpatel92/ascend/commit/9e70a40f8cffc181669b35caa276e16615df0fa2))
* add DRIP migration scanner and CSV import alias mapping ([6e57837](https://github.com/rajatpatel92/ascend/commit/6e57837b65bb5b03c9aa1b2cd671e410d8dc579f))
* add dynamic tooltip formatting for Time-Weighted Return in PerformanceChart ([31cbbce](https://github.com/rajatpatel92/ascend/commit/31cbbcea317f2017e27dde961d047bd234792494))
* add ETF Top 250 underlying stock look-through and portfolio Holdings X-Ray UI ([fefc541](https://github.com/rajatpatel92/ascend/commit/fefc5412ea900c2a5aeca8d6a9acef8c48bccd7f))
* add excludeSymbols filter for targets and activities in rebalancer API and UI ([5accf3c](https://github.com/rajatpatel92/ascend/commit/5accf3cac19bcbf0486e79ed77017bea6e731260))
* add fail-fast issuer host circuit breaker and k8s cron push endpoint/script ([8d7dc52](https://github.com/rajatpatel92/ascend/commit/8d7dc52a60de099b3bf0b83cd8fcb85b54a8521d))
* add filter active indicator to ReportFilters component ([3e781c7](https://github.com/rajatpatel92/ascend/commit/3e781c740317eee48bc1032d3508a3c7e5379407))
* add first-class DRIP activity type and reinvestment analytics ([e6918ed](https://github.com/rajatpatel92/ascend/commit/e6918eddac4f6996ae0e4a3e0af263c4dbd3d051))
* add isActive field to Account model and update related components for account status management ([334dacb](https://github.com/rajatpatel92/ascend/commit/334dacbfb094ca61248d4f081c3a33198e8c5667))
* add isPortfolioYoungerThan1Y flag to PortfolioSummary and update XIRR calculation logic ([c02c663](https://github.com/rajatpatel92/ascend/commit/c02c663e615ad5eee775fb18f359c31c6836551e))
* add option to deactivate source account after transfer in TransferAccountsModal ([ab8e0a0](https://github.com/rajatpatel92/ascend/commit/ab8e0a030e6f85d683ea5be335268b301e45611a))
* add sidebar owner net worth snapshot with timeframe selector ([b2888b6](https://github.com/rajatpatel92/ascend/commit/b2888b635b3f2747e8dcc1a2a0ac7c25d4b1580b))
* Added filtering capabilities on the Dashboard ([8e8dd22](https://github.com/rajatpatel92/ascend/commit/8e8dd22b422816ee760b806709d299279ecd4129))
* **allocation:** unify holdings table with inline X-Ray and scope breakdown ([647e47f](https://github.com/rajatpatel92/ascend/commit/647e47f6989307c49266397fc93b5bf9ee097f6f))
* calculate total realized gains and update growth metrics in portfolio calculations ([d509088](https://github.com/rajatpatel92/ascend/commit/d5090889e3df62557e354e78ed8a7486fccb5691))
* **dashboard:** display portfolio CAGR % on XIRR tile ([e92ed13](https://github.com/rajatpatel92/ascend/commit/e92ed13fe08c4f7bab14a51e8f1d3c30d41e6f85))
* **demo:** add hardened zero-egress public demo mode ([b2bd3b1](https://github.com/rajatpatel92/ascend/commit/b2bd3b1e779a47114568bf5c846e5592695f6604))
* **demo:** emit runtime noindex meta tags and aligned robots headers in DEMO_MODE ([e42f5f9](https://github.com/rajatpatel92/ascend/commit/e42f5f99ded4aefbbd669eae6c33098e9620a0b1))
* **demo:** enforce in-app streaming body limits and SSR rate limits ([363941c](https://github.com/rajatpatel92/ascend/commit/363941cc0e785100b34eb40bbf91c779ee5ada58))
* Disable result validation for Yahoo Finance API calls. ([57c9cc0](https://github.com/rajatpatel92/ascend/commit/57c9cc0971fe6000d3312e41db6a0fed3bd0e19f))
* **dividends:** fallback to activity history & chart events when Yahoo data is missing ([6adf2d7](https://github.com/rajatpatel92/ascend/commit/6adf2d70131f05a90eebef1d4e429d4aa930c015))
* enforce RBAC, add database indexes, pagination, security headers, and prisma singleton ([#109](https://github.com/rajatpatel92/ascend/issues/109)) ([f976ee5](https://github.com/rajatpatel92/ascend/commit/f976ee5c026f999dbaa4de677fd1b57040c8b6c3))
* enhance activity retrieval order by adding createdAt and id sorting ([7115e4d](https://github.com/rajatpatel92/ascend/commit/7115e4d5052e5a7930dbfccf1e02e46d266f5396))
* enhance activity selection options with platform names ([3e10ecd](https://github.com/rajatpatel92/ascend/commit/3e10ecdd00d2e893183973e264f36938a2ec4af4))
* enhance comparision performance calculation to include personal ROI impact and detailed activity tracking ([e8debdc](https://github.com/rajatpatel92/ascend/commit/e8debdc3a711f3ae46ff76328cc3cbe922ac9d1f))
* enhance table responsiveness and improve layout for smaller screens ([5df1612](https://github.com/rajatpatel92/ascend/commit/5df1612eb1e6ce6109cf019ef6bfb39229100238))
* enhance Y-axis tick formatting for Performance and Portfolio charts ([5206aba](https://github.com/rajatpatel92/ascend/commit/5206abaae08f8ec173b9cdc37edf65028c25e727))
* **evolution:** replace Value vs. Invested Principal with Seasonals chart ([7b82e20](https://github.com/rajatpatel92/ascend/commit/7b82e20a0135f7cefd023f75f1893279a0e6dc01))
* expand ETF underlying holdings look-through to full holdings with gzip batching ([9fc8833](https://github.com/rajatpatel92/ascend/commit/9fc88338b862ab365714beffa1db7e56be08f0db))
* extend activity types in holdings calculations to include TRANSFER_IN and TRANSFER_OUT ([b786803](https://github.com/rajatpatel92/ascend/commit/b7868030006b47d1b03690beb61ce83f7145723b))
* filter activities to include only active accounts or those without an account ([6388ee9](https://github.com/rajatpatel92/ascend/commit/6388ee9cddeaa38d754f139829448b876d11ca19))
* **fire:** add saved FIRE profiles and collapsible simulation parameters studio ([53001a8](https://github.com/rajatpatel92/ascend/commit/53001a8779283a4b0639e36ca67773a1cc8f69cc))
* **fire:** move Hide Parameters to panel and add baseline page filters ([806110e](https://github.com/rajatpatel92/ascend/commit/806110eb370a72b035be4e956d6bb0daf2c6ef4c))
* Implement account transfer feature ([6613c64](https://github.com/rajatpatel92/ascend/commit/6613c64ad265ae82cf79fc6d2647d03b8eff7a76))
* Implement account transfer feature ([e00040d](https://github.com/rajatpatel92/ascend/commit/e00040dc366eca459b061d14b59183e7dcf713b9))
* implement comprehensive negative holdings protection ([e7403bb](https://github.com/rajatpatel92/ascend/commit/e7403bbc308a291a377f6d97f2921ffc8a330589))
* implement deletion of targets not present in the payload during POST request ([d9ee87a](https://github.com/rajatpatel92/ascend/commit/d9ee87a7eef254253fbd011221df1aa56c23e814))
* implement ETF look-through portfolio x-ray and holding decomposition ([5ecaadf](https://github.com/rajatpatel92/ascend/commit/5ecaadfeba072b57e171a554ab0bb0364a5382ea))
* Implement portfolio rebalancer with target allocation management, glide path adjustments, and dedicated UI. ([fed52fd](https://github.com/rajatpatel92/ascend/commit/fed52fdd8923205fb2bcb6e5e4dee9e9b70767d3))
* Improved donut charts UI on allocation page ([f1a20a9](https://github.com/rajatpatel92/ascend/commit/f1a20a9d558902fbb7c705eb945758a22687b7e5))
* include benchmark symbols when fetching market data ([901bc1e](https://github.com/rajatpatel92/ascend/commit/901bc1ecc0df118c2eb60571e4f30b80be685f9b))
* include TRANSFER_IN and TRANSFER_OUT activity types in flow calculations ([0db4bf7](https://github.com/rajatpatel92/ascend/commit/0db4bf78f0e90e3fc1487c4f6fb9ce83c2f890a2))
* **indian-mf:** add AMFI search/NAV/history and UTI/ABSL look-through adapters ([c5ea779](https://github.com/rajatpatel92/ascend/commit/c5ea779c405cf8bb0008fd3b920d7101e0bcbea6))
* Introduce domain whitelist for proxy access using the `ALLOWED_DOMAINS` environment variable. ([3f120e7](https://github.com/rajatpatel92/ascend/commit/3f120e747144cbc24d188c4189cb58acca8bae47))
* Introduce initial AI knowledge base document for the portfolio application. ([30bb3d1](https://github.com/rajatpatel92/ascend/commit/30bb3d1b84af40939aa5489a1e927cfed6d9ba45))
* **issuers:** add CIBC Asset Management direct-issuer ETF adapter ([36aef71](https://github.com/rajatpatel92/ascend/commit/36aef71c879b1fbe234f363b79bba9ba9de5f0f1))
* **issuers:** add Vanguard, BMO, and TD direct-issuer ETF adapters ([5deb3e0](https://github.com/rajatpatel92/ascend/commit/5deb3e0baea68f18dd9c11ddb9c94bc1454225ea))
* **market-data:** add Indian ULIP SFIN support via Yahoo Finance ([bfdaf91](https://github.com/rajatpatel92/ascend/commit/bfdaf916434cee3584b9034eca73674db1a89a60))
* **mobile:** add bottom navigation bar, global quick-add modal, and safe-area layout ([0d8fddb](https://github.com/rajatpatel92/ascend/commit/0d8fddb4b71981c312fb6ec32b8f7cc7768ddf4c))
* **mobile:** add inline owner net worth strip and PWA pull-to-refresh ([07b1928](https://github.com/rajatpatel92/ascend/commit/07b19284db08167e2055183abb8a47c8fe10a15e))
* overhaul market data refresh with singleflight, SWR, and live UI convergence ([8611406](https://github.com/rajatpatel92/ascend/commit/861140683b710a85bfce58bb959e522c3d219573))
* **pwa:** add stale-while-offline cache fallback and offline status banner ([f8f756d](https://github.com/rajatpatel92/ascend/commit/f8f756d6fb79fd820b779996fa8ae9f0664e567e))
* **pwa:** align Obsidian Carbon manifest, viewport-fit cover, and root color-scheme ([7577735](https://github.com/rajatpatel92/ascend/commit/75777350d4881799cc3decb55c4b56b25ee87581))
* **rebalancer:** add tax-aware account routing, asset-type targets, profiles, and glide step simulator ([14a4af1](https://github.com/rajatpatel92/ascend/commit/14a4af16f385a88b95b14668879d164f3df3b5df))
* **rebalancer:** Option A redesign with user-configurable tax tiers and yearly contribution limits ([2a37308](https://github.com/rajatpatel92/ascend/commit/2a3730827cc71a591234f8ff82e95cb8799239bd))
* **rebalancer:** upgrade UI/UX, add buy-only cash inflow, drift bands, and charts ([809ce3f](https://github.com/rajatpatel92/ascend/commit/809ce3fe104230130d39523263924c40d4129ce6))
* refine asset filtering to exclude sold assets with negligible quantity ([d1e43a8](https://github.com/rajatpatel92/ascend/commit/d1e43a83f7067730bd642dcf0472f87c72abf7d4))
* **release:** automate SemVer releases with Release Please and display app version ([7774491](https://github.com/rajatpatel92/ascend/commit/7774491196ea55eb88e68967facbf9056e8c5d01))
* Removed Users option from sidebar as it is already accessible from Settings page ([8619be2](https://github.com/rajatpatel92/ascend/commit/8619be224e9e9118867bdf936322b010b96c083d))
* revamp settings UI with contextual sidebar and row-list layout ([43978fd](https://github.com/rajatpatel92/ascend/commit/43978fd6e2526509e05ae539303f7dd36e4bd5f9))
* **settings:** redesign Settings layout, subpages, and preference cards ([4db7195](https://github.com/rajatpatel92/ascend/commit/4db7195cde4e974fb0813c50fef3d5d474840213))
* **settings:** widen desktop layout to 1600px and streamline section grids ([5df4dca](https://github.com/rajatpatel92/ascend/commit/5df4dcad367873f51f97581cf3b43de642c15fd4))
* **symbol:** add Seasonals tab with Market vs. Portfolio comparison ([88aaf8a](https://github.com/rajatpatel92/ascend/commit/88aaf8a3ef1cae1abd2d43b14e7413e92bd9a359))
* **theming:** Phase 1 - core token engine, CSS architecture, and zero-FOUC runtime ([807fd89](https://github.com/rajatpatel92/ascend/commit/807fd89e9794e7e8b54184619bb8694405f97881))
* **theming:** Phase 2 - tokenize surfaces, hero cards, charts, logo, and world map ([56849cd](https://github.com/rajatpatel92/ascend/commit/56849cd609b2a7745a194a50d609fcfbf92a6b78))
* **theming:** Phase 3 - appearance settings, custom theme studio, and sidebar quick switcher ([c4311d1](https://github.com/rajatpatel92/ascend/commit/c4311d15ee4e7eb5e0043a4415911e4826c22556))
* **theming:** Phase 4 - per-user cross-device theme sync via SystemSetting ([805d465](https://github.com/rajatpatel92/ascend/commit/805d465c7eae6b84035d7dc90a7944fafd623561))
* **ui:** add application-wide animations, transitions, and motion preference ([697cc1d](https://github.com/rajatpatel92/ascend/commit/697cc1d6ad52e21e6d84e273a617f44362151497))
* **ui:** add dark-to-bright world choropleth geography map, fix chart labels, and show full symbol countries with amounts ([a23677a](https://github.com/rajatpatel92/ascend/commit/a23677a1a40f0dc8baa39f6fe13d1410d4f91774))
* **ui:** redesign allocation page with unified explorer and on-demand x-ray ([7a0c2df](https://github.com/rajatpatel92/ascend/commit/7a0c2df5b7ec6c923dcf473fd81ed02f440a45d5))
* **ui:** redesign comparison, evolution, and fire analysis pages ([e297d58](https://github.com/rajatpatel92/ascend/commit/e297d584e01975ac86812c78db418c7f7bf08897))
* **ui:** redesign dashboard with executive wealth strip, unified chart, and pulse grid ([18800e8](https://github.com/rajatpatel92/ascend/commit/18800e8e7a4efa1fc76c51d82afc2620008ffd3b))
* **ui:** redesign individual symbol analysis page, StockChart, and skeleton ([f624313](https://github.com/rajatpatel92/ascend/commit/f624313e4721052c11444c72a4c125630d8df648))
* **ui:** upgrade Ascend logo mark, login theme preview, and desktop layout polish ([2f4af90](https://github.com/rajatpatel92/ascend/commit/2f4af9094d4a6578f56ad677b65fe7f7a5cb3e7a))
* update default scanYear to current year for improved accuracy ([751c03b](https://github.com/rajatpatel92/ascend/commit/751c03b0edbd4c8851e9cb905b2507fc2d5efa3e))
* update Docker workflow and add Prisma support for improved build process ([d4a052e](https://github.com/rajatpatel92/ascend/commit/d4a052e8c57f5e580d01f84fc9652e5aa0f009bb))
* update price fallback logic to exclude TRANSFER_IN and TRANSFER_OUT types ([52fbcec](https://github.com/rajatpatel92/ascend/commit/52fbcec251773ae35cec438c4bc5e1b4089a1bbb))


### Bug Fixes

* 🔒 secure /api/search with authentication ([1e9b9f7](https://github.com/rajatpatel92/ascend/commit/1e9b9f7df4ade4a6546ea282db0b8a4af691df94))
* **activities:** include edited activity's inactive account in dropdown ([dc30223](https://github.com/rajatpatel92/ascend/commit/dc30223669a342119ecff194387f8a1ee3e4c55b))
* Activity log ghost dividends are gone now ([d1ff392](https://github.com/rajatpatel92/ascend/commit/d1ff3922d4eeb6a7cce33300d6b94c10b7d2bd34))
* add IPv4 node:https fallback, full error.cause logging, and ca-certificates for issuer requests ([328d6c7](https://github.com/rajatpatel92/ascend/commit/328d6c76bb1ee90f7efbf34e69e28f2903e378a6))
* **analytics:** align capital flows and exclude dividend reinvestments from net contributions ([f507750](https://github.com/rajatpatel92/ascend/commit/f507750071713d38a22cf7e4f368e123a5fc63f6))
* **analytics:** correctly accumulate initial dividends with historical FX ([6090c4a](https://github.com/rajatpatel92/ascend/commit/6090c4aab2250d1c8a12da71f060ef62b910b3c3))
* **analytics:** initialize FX rates from closest historical date before loop ([9ed528f](https://github.com/rajatpatel92/ascend/commit/9ed528f0f62d560bb5e4b3a49210ca47dc8a4b93))
* **analytics:** rank performance attribution by portfolio impact and show asset ROI and P&L ([9269f68](https://github.com/rajatpatel92/ascend/commit/9269f684f34f8a4ac558db0e2c0ac303a0022ce6))
* **analytics:** seed prior prices on non-trading start dates and prevent discovery NAV spikes ([de3b947](https://github.com/rajatpatel92/ascend/commit/de3b94760a4fdcebc1b620d4ec4b144094234aef))
* **analytics:** update lastKnownPrices/Fx during activity processing ([577d131](https://github.com/rajatpatel92/ascend/commit/577d131472597a854373ce2fcf3f60294b5de47c))
* audit and align financial calculations across core, API, and UI ([67a6f21](https://github.com/rajatpatel92/ascend/commit/67a6f212ac4c6c762c21387adae1f157886ca470))
* **auth:** enforce unauthorized gate, proxy redirect, and cross-tab auto-logout ([20d8a9b](https://github.com/rajatpatel92/ascend/commit/20d8a9b5d305038348b522f50a74fc9e66680978))
* **auth:** validate redirect URLs to prevent open redirects ([1798e57](https://github.com/rajatpatel92/ascend/commit/1798e57241b1b8d98aaefb1150b853bfe305c63c))
* **build:** remove default parameter in rebalancer targets GET handler ([7f3ff7f](https://github.com/rajatpatel92/ascend/commit/7f3ff7f2a30404f6a59cb604ea8f3d5fdf699709))
* **chart:** avoid double-counting reinvested dividends in Period P&L ([1676960](https://github.com/rajatpatel92/ascend/commit/1676960b86be271b810643a838acdfc1fb128965))
* **ci:** bundle arm64 Prisma CLI engines for multi-arch Docker builds ([b478207](https://github.com/rajatpatel92/ascend/commit/b478207c8ec63c8982d22b42c0dd0c78be7dca04))
* **ci:** log in to Docker Hub before QEMU and Buildx setup ([0d7437d](https://github.com/rajatpatel92/ascend/commit/0d7437d05fde06963494483d940b8a4d53fd4223))
* currency conversion issue on allocation page is fixed ([ae820a1](https://github.com/rajatpatel92/ascend/commit/ae820a1d29eebe8aa4f76a9545aef249dd1f8e90))
* **dashboard:** align Refresh button size and styling with Filters button ([d069a75](https://github.com/rajatpatel92/ascend/commit/d069a754f8217bf565915a3c6dc78aaa7602b6f4))
* **dashboard:** compute true 1D portfolio impact for same-day purchases ([c07f74f](https://github.com/rajatpatel92/ascend/commit/c07f74f7c35343c32bc9360ae28d716de9c9e574))
* **dashboard:** rename hero card Invested Principal label to Book Value ([b306ad6](https://github.com/rajatpatel92/ascend/commit/b306ad6dcf08e6dd2255709d02ae3bfe57099dd1))
* default activity date to user's local timezone ([e4a59e7](https://github.com/rajatpatel92/ascend/commit/e4a59e73b74ed087d5a63e7fea246ff672fd1d4b))
* **dividends:** exclude sold dust from upcoming dividends and recover ETF dividend metadata ([3c0a1d6](https://github.com/rajatpatel92/ascend/commit/3c0a1d621956839523d39dcb2bf49e89a198159e))
* **docker:** include amfi.ts, ulip.ts, and xls-reader for issuer-push cron ([35073fe](https://github.com/rajatpatel92/ascend/commit/35073fec44dc295ebdb70a6381605150755d9174))
* ENV format warnings fixed ([3eb39b3](https://github.com/rajatpatel92/ascend/commit/3eb39b355aea0688ce676bd5881fe27556e00335))
* **evolution:** align ending portfolio value with dashboard live net worth ([f2f310f](https://github.com/rajatpatel92/ascend/commit/f2f310f56d6cb8ae423256799025d94e03758e8a))
* **evolution:** revalidate client-cached history and flows on load ([3a95ba3](https://github.com/rajatpatel92/ascend/commit/3a95ba3aaa753917c43d766e2386fdc21ba39309))
* **import:** support unplatformed stock splits and guard market cache fallback ([7d02408](https://github.com/rajatpatel92/ascend/commit/7d0240891f50f0cc93758f69caf1811508e6544c))
* improve lastKnownPrices fallback logic in portfolio analytics ([8c46041](https://github.com/rajatpatel92/ascend/commit/8c460417f59beb6aff55be278f2c277857e42bdb))
* **issuers:** add Vanguard CA-to-US ETF look-through fallback and cron topHoldings ack warnings ([ea924be](https://github.com/rajatpatel92/ascend/commit/ea924be60beb698c93ae94404397443fbc0c20bd))
* **issuers:** deduplicate diagnostics, pass benchmark names, and skip non-geographic funds ([6c0b40a](https://github.com/rajatpatel92/ascend/commit/6c0b40a9a2a7ede7a4a2b11f5f3fb3e00dbecc99))
* **mobile:** resolve holistic review focus, transition, and touch-target edge cases ([d387d76](https://github.com/rajatpatel92/ascend/commit/d387d767e8716b724d4541800906fe571b76242c))
* optimize portfolio cache queries and harden iShares look-through diagnostics ([9956f03](https://github.com/rajatpatel92/ascend/commit/9956f03bac91092b7bf8d5b63b83f42c38e2dce5))
* **portfolio:** store account name on holdings entries for allocationByAccount ([268eb91](https://github.com/rajatpatel92/ascend/commit/268eb91cabc3ef63e6c9498ca9618e6cb821866a))
* prevent startup/full sync coalescing, harden iShares session cookies, and surface look-through UI/diagnostics ([50c15a0](https://github.com/rajatpatel92/ascend/commit/50c15a060cb3279c366d7e5bed20e62516ff7ed6))
* prevent timezone offset rollback when capturing and formatting dates ([b5a220b](https://github.com/rajatpatel92/ascend/commit/b5a220b5d879a53724a0890bc36c671b76e54e20))
* **pwa:** add full-bleed maskable and Apple touch icons ([dbb8df8](https://github.com/rajatpatel92/ascend/commit/dbb8df817e42348ab71223329e2199ec1f9b15f4))
* **pwa:** preserve live ETF topHoldings on background sync and reconnect users ([09c768a](https://github.com/rajatpatel92/ascend/commit/09c768a36082077db0b287eb70c527ca95fb4474))
* recalculate final market value with correct fallback logic ([eb6e0cf](https://github.com/rajatpatel92/ascend/commit/eb6e0cf9f13bf6b02f64e41b9da0c49a423c6acf))
* redirect logout to current origin instead of NEXTAUTH_URL ([36c7430](https://github.com/rajatpatel92/ascend/commit/36c7430c1e29707fda57c33a48db8ecc88ca110d))
* **security:** address immediate authentication and RBAC vulnerabilities ([226cc7c](https://github.com/rajatpatel92/ascend/commit/226cc7c78b2be1c11fc5b883f329e8c14f97f8a1))
* Switched Dockerfile base image from Alpine to Slim to fix QEMU/Github Actions build error ([2a10591](https://github.com/rajatpatel92/ascend/commit/2a10591b26b0a097f83dc91bc67486c7700ae9d4))
* **theming:** address peer-review findings ([6749fcc](https://github.com/rajatpatel92/ascend/commit/6749fcc34745f93db4e67bc41e659cba9f85cf4a))
* **theming:** align theme quick switcher popover within sidebar bounds ([3173641](https://github.com/rajatpatel92/ascend/commit/317364164b9875c44bb7a189e627312d8993e805))
* Top Movers pop-up was only showing top 10 instead of all symbols. UI rearrangements and addition of timeline filters to Dividend history and contribution charts. ([6a86546](https://github.com/rajatpatel92/ascend/commit/6a865464e3350117572a4328e31d97d135a1a104))
* **ui:** align country list height with world map card ([3c0f375](https://github.com/rajatpatel92/ascend/commit/3c0f375f4e25d8b2dbbf095d7ef3820485695649))
* **ui:** eliminate horizontal overflow on mobile viewports for allocation page ([5b3db6c](https://github.com/rajatpatel92/ascend/commit/5b3db6c28d0727cdb7df2c2ede5c891a9b50dba9))
* **ui:** improve mobile layout for symbol page header and activity filters ([92c789c](https://github.com/rajatpatel92/ascend/commit/92c789c489f87b714db19ea97500c328f62679e7))
* **ui:** make mobile filter popover viewport-aware and fix sidebar z-index ([13d0045](https://github.com/rajatpatel92/ascend/commit/13d004515d70128a0e920ef0e6ddec6d0f2d8495))
* **ui:** pin Apply Filters button in ReportFilters popover ([d357377](https://github.com/rajatpatel92/ascend/commit/d35737719e58837fec7f5503dc28dfed60c4b3dc))
* **ui:** place Underlying Holdings side by side with Geographic Exposure on symbol page ([fc633c4](https://github.com/rajatpatel92/ascend/commit/fc633c4ed3a50a0e058b3f80ce3a353b8c7868bf))
* **ui:** widen Add Activity symbol selector and prevent fund name truncation ([c566a94](https://github.com/rajatpatel92/ascend/commit/c566a9457ccb4eb9623254fa7e2bbfc54bab114e))
* update last known prices and FX in portfolio analytics loop ([81003de](https://github.com/rajatpatel92/ascend/commit/81003de106893ceaa757f150b0cea96a363af2a1))


### Performance Improvements

* **allocation:** lazy-load ETF look-through holdings and batch market data cache queries ([1bbf18f](https://github.com/rajatpatel92/ascend/commit/1bbf18fbc152d4ec8dca5f7731a308f115d7af6c))
* batch activity creation in Split Detector and fix TS error ([94beaad](https://github.com/rajatpatel92/ascend/commit/94beaadd81322bdd94ef07293b7556fb77bcc8b1))
* batch activity creation in Split Detector using createMany ([ed44db2](https://github.com/rajatpatel92/ascend/commit/ed44db21538981d5fddf7fa6a5ae0b7b069ec977))
* **dashboard:** eliminate filter double-fetch waterfall and cache portfolio history ([ae5a177](https://github.com/rajatpatel92/ascend/commit/ae5a17752fb2a1b34dc1cc4d4d668db7b55d5d0f))
* optimize dividend batch addition with bulk inserts ([d4739e8](https://github.com/rajatpatel92/ascend/commit/d4739e8c71eee42c7a73ba2bdf9b5671d13434ab))
* optimize dividend scan by resolving N+1 database queries ([c3001bd](https://github.com/rajatpatel92/ascend/commit/c3001bd20405775186c5a7d0c2c750a7801d3a1d))
* replace N+1 query with createMany in account transfer ([a8966d7](https://github.com/rajatpatel92/ascend/commit/a8966d78f1d5205da526c0c9c8923a369c5719e5))


### Documentation

* document docker-compose environment variables in README ([a2892e3](https://github.com/rajatpatel92/ascend/commit/a2892e34a50cbcdfd4a58906a73317d01d0e9c7c))
* **readme:** replace dashboard screenshots with logo and add live demo link ([7ffd0e7](https://github.com/rajatpatel92/ascend/commit/7ffd0e7ca2fec307a2024717f1461061cc28b175))
* sync docs/wiki with updated GitHub wiki documentation ([c583bdc](https://github.com/rajatpatel92/ascend/commit/c583bdc2d147fa6301bd269725345a6e3afaa78c))
* update README and wiki with all recent features and architecture changes ([033bfa1](https://github.com/rajatpatel92/ascend/commit/033bfa1a783e4490b3c0929d254da10988fb281a))
* update README and wiki with allocation explorer, world map, direct-issuer X-Ray, and unified holdings grid ([3e49fdc](https://github.com/rajatpatel92/ascend/commit/3e49fdc22239b3c81c4726a6bd8c3bd2badd2297))
* update README screenshot images to reflect recent UI re-design ([c1cfa85](https://github.com/rajatpatel92/ascend/commit/c1cfa85b17969b0a029579e20d9f2f825e1d69f2))
