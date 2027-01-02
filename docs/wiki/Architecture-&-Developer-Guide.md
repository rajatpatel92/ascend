# Architecture & Developer Guide

This document provides a technical reference for engineers developing, extending, or self-hosting the **Ascend** platform.

---

## 🏗️ 1. System Architecture & Tech Stack

Ascend is a full-stack Next.js application using App Router, server route handlers, Prisma ORM, and PostgreSQL:

```
┌────────────────────────────────────────────────────────────────────────┐
│                        Next.js 16 (App Router)                         │
│  ┌───────────────────────┐  ┌───────────────────────────────────────┐  │
│  │   React 19 Frontend   │  │           API Route Handlers          │  │
│  │ (CSS Modules, Framer) │  │  (REST Endpoints, NextAuth, RBAC)     │  │
│  └───────────┬───────────┘  └───────────────────┬───────────────────┘  │
│              │                                  │                      │
│              ▼                                  ▼                      │
│  ┌───────────────────────┐  ┌───────────────────────────────────────┐  │
│  │   Client State/Cache  │  │         Domain Core Services          │  │
│  │(ClientCache, Currency)│  │ (PortfolioAnalytics, MarketData, XIRR)│  │
│  └───────────────────────┘  └───────────────────┬───────────────────┘  │
│                                                 │                      │
│                                                 ▼                      │
│                             ┌───────────────────────────────────────┐  │
│                             │       Prisma ORM 5 / PostgreSQL       │  │
│                             └───────────────────────────────────────┘  │
└─────────────────────────────────────────▲──────────────────────────────┘
                                          │ REST API (x-api-key)
                              ┌───────────┴───────────┐
                              │      ascend-mcp       │
                              │ (Model Context Server)│
                              └───────────────────────┘
```

### Core Technologies
* **Framework**: [Next.js 16](https://nextjs.org/) (App Router with React Server Components & Route Handlers).
* **UI & Rendering**: [React 19](https://react.dev/), [Framer Motion 12](https://www.framer.com/motion/), and CSS Modules (with Obsidian Carbon `#09090b` dark theme).
* **Database & ORM**: PostgreSQL 15+ managed with [Prisma ORM 5](https://www.prisma.io/).
* **Authentication**: [NextAuth.js v5](https://next-auth.js.org/) (Credentials provider, session cookies, `bcryptjs` hashing).
* **Financial Charting**: [Chart.js 4](https://www.chartjs.org/) (`chartjs-adapter-date-fns`) and [Recharts 3](https://recharts.org/).
* **Market Feeds**: [yahoo-finance2](https://github.com/gadicc/node-yahoo-finance2) with adaptive request throttling and 429 circuit breaking.
* **External Agents**: Standalone Model Context Protocol server (`ascend-mcp`).

---

## 🗄️ 2. Database Schema & Data Models (`prisma/schema.prisma`)

```mermaid
erDiagram
    Platform ||--o{ Account : "hosts"
    Platform ||--o{ Activity : "associates"
    Account ||--o{ Activity : "contains"
    Currency ||--o{ Investment : "denominates"
    Investment ||--o{ Activity : "tracks"
    InvestmentType ||--o| YahooInvestmentType : "maps"
    TargetAllocation ||--|| Investment : "targets"
```

### Model Definitions

| Model | Primary Key | Key Fields & Purpose |
| :--- | :--- | :--- |
| `Platform` | `id` (UUID) | Brokerage institution (`name`, unique `slug`, default `currency`). |
| `Account` | `id` (UUID) | Tax/currency container (`name`, `type`, `currency`, `platformId`, `isActive`). |
| `Currency` | `code` (String) | Currency registry (`rateToBase` multiplier relative to USD). |
| `Investment` | `id` (UUID) | Security record (unique `symbol`, `name`, `type`, `currencyCode`). |
| `Activity` | `id` (UUID) | Immutable ledger entry (`investmentId`, `type` including `DRIP`, `date`, `quantity`, `price`, `fee`, `currency`, `platformId`, `accountId`). Indexed on `investmentId`, `accountId`, `date`. |
| `MarketDataCache` | `symbol` (String) | Cached market feeds (`price`, `change`, `changePercent`, `currency`, `history` JSON, `sectorAllocations` JSON, `countryAllocations` JSON, `topHoldings` JSON up to 15,000 entries, dividend metadata, `marketTime`, `lastUpdated`, `metadataUpdatedAt`, `historyUpdatedAt`). |
| `TargetAllocation` | `id` (UUID) | Rebalancing targets (`symbol`, `targetPercentage`, `yearlyDriftAdjustment`, `lastAdjustmentDate`). |
| `User` | `id` (UUID) | User accounts (unique `username`, `name`, salted `password`, `role`: `ADMIN` \| `EDITOR` \| `VIEWER`). |
| `Benchmark` | `id` (UUID) | Comparison indices (unique `symbol`, `name`, `isSystem`). |
| `HiddenDividend` | `id` (UUID) | Excluded dividend declarations (`symbol`, `date`, `amount`). Unique on `[symbol, date]`. |
| `RateLimit` | `key` (String) | API rate limiting counters (`count`, `expiresAt`). |
| `SystemSetting` | `key` (String) | JSON/string system persistence (`fire_profiles_v1`, `rebalancer_profiles_v1`, etc.). |
| `InvestmentType` | `id` (UUID) | Internal asset taxonomy (`name`, `yahooInvestmentTypeId`). |
| `YahooInvestmentType` | `id` (UUID) | Upstream Yahoo security taxonomy (`name`). |
| `ActivityType` | `id` (UUID) | Ledger action definition (`name`, `behavior`: `ADD` \| `REMOVE` \| `NEUTRAL` \| `SPLIT`, `isSystem`). |
| `AccountType` | `id` (UUID) | Container taxonomy (`name`, `currency`). Unique on `[name, currency]`. |

---

## 🧮 3. Financial Calculation & Domain Engines

### A. XIRR (`src/lib/xirr.ts`)
Solves for the annualized discount rate $r$ via Newton-Raphson iteration ($\epsilon = 10^{-6}$, max 100 iterations) with a `<1Y` (< 365 days) null guard so short holding windows never show exaggerated annualized extrapolations.

### B. TWR Unitization & DRIP-Aware Cash Flows (`src/lib/portfolio-analytics.ts`, `src/lib/performance-chart.ts`)
Tracks daily unitized NAV ($NAV_0 = 100$) isolating asset strategy returns from deposits/withdrawals. First-class `DRIP` activities add reinvested share lots without inflating out-of-pocket net investor capital contributions.

### C. DRIP Migration & CSV Alias Helpers (`src/lib/drip-migration.ts`, `src/lib/activity-helpers.ts`)
* `scanDripMigrationCandidates`: Pairs historical `DIVIDEND` and `BUY` activities within `[-1, +5]` days across matching `(symbol, accountId)` with `BATCH_PAIR`, `EXACT_COST`, `ROUNDED_DRIP`, `WHOLE_SHARE`, and `NET_OF_TAX` confidence heuristics.
* `normalizeActivityType`: Normalizes brokerage CSV type aliases (`REINVEST`, `DIVIDEND REINVESTMENT`, `DIV`, `STOCK SPLIT`, `TRANSFER IN`, etc.) to canonical Ascend types.

### D. Rebalancer Planner & Tax Extensions (`src/lib/rebalance-planner.ts`, `src/lib/rebalance-extensions.ts`)
* `computeRebalancePlan`: Supports `FULL` and `BUY_ONLY` cash-inflow allocation, drift tolerance bands (`tolerancePercent`), and whole-share order sizing.
* `allocateTradeAcrossAccounts` & `classifyAccountTaxStatus`: Prioritizes `TAX_FREE` and `TAX_DEFERRED` accounts ahead of `TAXABLE` accounts on sells.
* `computeCategoryRebalancePlan` & `simulateGlideStep`: Supports Asset-Type target rebalancing and `+1Y` glide-path simulation.

### D.2 Wave 2 Domain Engines & Additive Schema (`20261230120000_wave2_overlap_tax_alpha_benchmarks`)
* **Schema Extensions**: `Owner.marginalTaxRate` / `Owner.capitalGainsInclusion`, `MarketDataCache.expenseRatio` / `MarketDataCache.fundDomicile`, `Benchmark.components` (`Json?` for blended benchmarks), and `TaxProxyPair` (`@@unique([ownerId, sourceSymbol, proxySymbol])`).
* **Pure Modules**: `src/lib/look-through-rebalancer.ts` (projected coordinate descent solver + concentration guard), `src/lib/etf-overlap.ts` (union-find pairwise overlap + 10-yr MER drag), `src/lib/tax-alpha.ts` (TLH scanner, RBAC-anonymized 30-day wash/superficial radar with `visibleSymbols` guard, FWT auditor), `src/lib/risk-analytics.ts` (weekend-filtered Sharpe/Sortino/Vol/Beta/Alpha/Calmar/Drawdown), and `src/lib/brinson-attribution.ts` (Brinson-Fachler decomposition + benchmark proxy maps).
* **15 Direct-Issuer Adapters (`src/lib/issuers/`)**: Added `spdr.ts`, `invesco.ts`, `schwab.ts`, `hdfc.ts`, `icici.ts`, `sbi.ts`, `nippon.ts`, and `ppfas.ts` alongside the reusable `parseSebiWorkbookSchemes()` helper in `indian-mf.ts` and `ISSUER_ADAPTER_METADATA` in `index.ts`.

### E. Owner Net Worth Snapshot (`src/lib/owner-snapshot.ts`)
Groups portfolio history and intraday valuation points by account owner (`1D` / `24H`, `1W`, `1M`, `YTD`, `1Y`, `ALL`) for the sidebar `SidebarOwnerSnapshot` sparkline cards.

### F. Look-Through Portfolio X-Ray, World Map & Unified Scope (`src/lib/look-through.ts`, `src/lib/holdings-look-through.ts`, `src/lib/allocation-scope.ts`, `src/lib/world-map.ts`)
* `look-through.ts`: Decomposes ETF `sectorAllocations` and `countryAllocations`, normalizing GICS categories and ISO/country aliases while attributing residual cash reserves.
* `holdings-look-through.ts`: Clusters individual underlying stock exposure across direct equities and full disclosed ETF holdings (`topHoldings`), keeping dual-class share classes (e.g., `GOOG` vs. `GOOGL`) distinct via ISIN/ticker/name normalization (`src/lib/issuers/holdings.ts`).
* `world-map.ts`: Canonicalizes Natural Earth country geometries and small-market markers for `WorldAllocationMap` dark-to-bright choropleth shading.
* `allocation-scope.ts`: Computes `buildHoldingsScope` metadata powering the inline Scope/X-Ray banner and column layouts inside `ConstituentsGrid` across all six Allocation tabs.

### G. Direct-Issuer ETF Adapters (`src/lib/issuers/*`)
Retrieves official fund fact-sheet allocations (sectors, countries, and up to `MAX_UNDERLYING_HOLDINGS = 15,000` underlying holdings) directly from ETF issuers:
* **Supported Issuers**: **iShares / BlackRock** (`ishares.ts`, US & CA), **Vanguard** (`vanguard.ts`, US JSON/API + Canada GraphQL with CA-to-US wrapper fallback such as `VFV.TO → VOO` and FX-hedge exclusion), **BMO** (`bmo.ts`, XLSX/CSV & JSON), **TD Asset Management** (`td.ts`, SSR HTML `fundcard`), and **CIBC Asset Management** (`cibc.ts`, Morningstar snapshot + daily XLSX full-holdings backstop).
* **Hardened Transport (`http.ts`)**: Includes session cookie persistence, automatic IPv4 `node:https` retry on transient DNS/socket failures, and a fail-fast per-host circuit breaker. Yahoo Finance refreshes preserve richer direct-issuer `countryAllocations` and `topHoldings` already stored in `MarketDataCache`.

### H. FIRE Profiles (`src/lib/fire-profiles.ts`) & Settings Navigation (`src/lib/settings-nav.ts`)
* `fire-profiles.ts`: Sanitizes and manages multi-scenario FIRE retirement profiles persisted in `SystemSetting`.
* `settings-nav.ts`: Provides role-aware Settings sections and active-route matching for `Sidebar.tsx` and `/settings/layout.tsx`.

### I. Automated Stock Split Reconciliation (`src/lib/split-detector.ts`)
Detects corporate stock splits from Yahoo Finance chart events while ignoring `[0.90, 1.10]` phantom ratio noise and future dates.

### J. Wave 1 Tax Lots, Household RBAC, Cash Ledger & Zero-Aggregator Importers (`v1.3.1`–`v1.3.5`)
* **Schema Extensions (`prisma/schema.prisma`)**: Added `Owner`, `AccountOwnership`, `UserOwnerAccess`, `ImportTemplate`, `IbkrFlexConfig`; extended `Account` (`displayName`, `cashTrackingMode`, `cashAnchorDate`, `cashAnchorBalances`, `costBasisMethodOverride`), `Activity` (nullable `investmentId`, `fxRateToUsd`, `fxRateToAccount`, `fxRateSource`, `lotSelection`, unique `importHash`, `externalRef`, `notes`, `meta`), `User` (`hasUnrestrictedAccess`), and `TargetAllocation` (`scopeKey`, unique `[scopeKey, symbol]`).
* **Tax-Lot & Historical FX Engines (`src/lib/tax-lots.ts`, `src/lib/fx-historical.ts`)**: Implements `CRA_ACB` (cross-account taxable pooling, `RETURN_OF_CAPITAL`, CRA s.40(3) negative-ACB gains, `PHANTOM_DIST`), US `FIFO`/`HIFO`/`LIFO`/`SPEC_ID` (`>365d` ST/LT clocks), India `INDIA_FIFO` (12-month Demat/Folio clocks), and trade-date FX vs. spot FX return decomposition.
* **Household Scope & Cash Ledger (`src/lib/household-scope.ts`, `src/lib/cash-ledger.ts`)**: Fail-closed owner access resolution (`resolveAccessibleOwnerScope`, `assertAccountAccess`, `buildAccountOwnerWhere`, `buildActivityOwnerWhere`, `resolveProfileScopeKey`) and opt-in `CASH_TRACKED` balance replay with Paired-Dividend DRIP guard.
* **Universal Importers & Encrypted IBKR Flex Sync (`src/lib/importers/*`, `src/lib/crypto-secrets.ts`, `src/lib/ibkr-flex-sync.ts`)**: Zero-aggregator local adapters (Wealthsimple, Questrade CSV/XLSX, CA Big-4 banks, IBKR CSV & XXE-safe Flex XML, Schwab, Fidelity, Vanguard, Zerodha CSV/XLSX, India CAMS/KFintech CAS `.AMFI` lookup, Ghostfolio, Portfolio Performance, Custom Column Mapper), SHA-256 `importHash` idempotency, AES-256-GCM HKDF-SHA256 secret encryption, and strict HTTPS host allowlisting (`gdcdyn.interactivebrokers.com` / `ndcdyn.interactivebrokers.com`).

### K. Wave 3 Instruments Hub, Stochastic FIRE 2.0, Tax Packs, Sentinel & MCP 2.0 (`v1.5.1`–`v1.6.0`)
* **Additive Schema (`20270102120000_wave3_instruments_sentinel_mcp`)**: Added `EquityGrant`, `FixedIncomeInstrument`, `OptionContract`, `ApiKey` (SHA-256 `tokenHash`, `scope`, `allowedOwnerIds`), `SentinelChannel` (AES-256-GCM encrypted credentials), `SentinelRule`, and `SentinelEventLog`.
* **Pure Domain Modules**:
  * `src/lib/equity-comp.ts`: RSU Sell-to-Cover (`ceil(shares * r - 1e-9)`), ESPP lookback discount, ISO/NSO intrinsic spread & withholding, 8-quarter waterfall, deterministic `importHash` vest posting, and `priceByGrantId` multi-currency normalization.
  * `src/lib/fixed-income.ts`: Day-count accrual (`ACT/365`, `ACT/ACT`, `30/360`), discount T-Bill compound EAY, convergent YTM solver, `12`/`24`/`60`-month ladder bucketing with pull-to-par redemption, and cross-border tax tags.
  * `src/lib/options-wheel.ts`: DTE/moneyness, collateral, annualized wheel yield, win rate, roll net credit/debit, and CRA IT-479R / IRS Pub. 550 assignment cost-basis folding (`fee: 0` on adjusted `Activity`).
  * `src/lib/fire-montecarlo.ts`: Embedded 1926–2026 101-row cohort table, Mulberry32 seeded PRNG, `Float64Array` 10,000-path moving-block bootstrap, 5 regimes, 4 guardrails, CRA Age-71 RRIF & IRS Age-73 RMD minimum factors, and tax-container drawdown vs. `PRO_RATA`.
  * `src/lib/tax-packs.ts`: Reuses `tax-lots.ts` & `tax-alpha.ts` for CRA Schedule 3 + Form T1135 (`fundDomicile !== 'CA'`), IRS Form 8949 (`(d) - (e) + (g) = (h)` split conservation), India FY Apr–Mar (`₹1,25,000` LTCG meter), and formula-injection-safe RFC-4180 CSV export.
  * `src/lib/sentinel-engine.ts` & `src/lib/mcp-tools.ts`: Strict SSRF validation (`validateSentinelUrl`, DNS check, `SENTINEL_ALLOW_PRIVATE_URLS`), AES-256-GCM credentials, NTFY/Telegram/Discord/Slack/pure-TLS SMTP dispatchers, `DEMO_MODE` `SKIPPED_DEMO`, and Streamable HTTP JSON-RPC 2.0 MCP tools with strict owner/scope isolation.

---

## ⚡ 4. Market Data Engine, Caching & Cron Scheduling

* **Adaptive Throttler & Singleflight Coalescing (`src/lib/market-data.ts`, `src/lib/market-sync.ts`)**: Caps concurrent Yahoo Finance fetches (max 5 concurrent, 300ms spacing) with an automatic 60-second circuit breaker on HTTP `429`. Per-symbol singleflight maps and debounced bulk batching (`20` symbols/batch) coalesce simultaneous mobile/desktop requests into one upstream call, while interactive reads serve cached DB prices via non-blocking SWR.
* **Market-Hours-Aware Freshness & Multi-Tier Coherency (`src/lib/market-hours.ts`, `src/lib/cache-invalidation.ts`, `src/lib/live-sync.ts`)**:
  * **Server**: Postgres `MarketDataCache` (`2m` regular market / `30m` off-hours quotes, `12h` metadata, `24h` history) plus global monotonic cache versioning (`marketDataVersion`, `portfolioMutationVersion`) invalidating `_portfolio1DCache` and `_ownerSnapshotCache` on market writes or ledger/account mutations.
  * **Client & PWA**: `ClientCache` (`15m` default TTL, `30–60m` analytics overrides; omits bulky `topHoldings` arrays from `localStorage` snapshots to prevent quota exhaustion while `/api/portfolio?includeHoldings=true` loads holdings only when requested by the Allocation Explorer), `currencyCache.ts` (`10m` TTL + in-flight dedup), `useLiveSync` (`BroadcastChannel` cross-tab sync, visibility/focus/reconnect revalidation, and convergence polling against `/api/market-data/status`), and Workbox `NetworkOnly` routing for `/api/*` (`next.config.ts`).
* **In-Process & External Cron Schedulers (`src/instrumentation.ts`, `scripts/push-issuer-allocations.ts`)**:
  * **Every 2 minutes** (`*/2 * * * *`): `runIncrementalSync({ respectMarketHours: true })` (also exposed via `/api/cron/market-data/incremental` for external webhooks / `ADMIN`).
  * **Every 6 hours** (`0 */6 * * *`): `runFullMarketSync({ force: false })` (also exposed via `/api/cron/market-data` for external webhooks / `ADMIN`).
  * **Daily / Weekly (non-demo only)**: `30 8 * * *` Sentinel rule evaluation and `0 9 * * 0` `WEEKLY_DIGEST` dispatch (`src/lib/sentinel-engine.ts`).
  * **Daily / On-Demand**: `/api/cron/glide-path-adjust` and `/api/cron/issuer-allocations` (allows an external cron or Kubernetes `CronJob` running `scripts/push-issuer-allocations.ts` to push direct-issuer sectors, countries, and full underlying holdings using gzip compression above `512 KiB` and chunked batches of up to `2,000` holdings / `50` funds).

---

## 📡 5. Complete REST API Reference

All routes live under `src/app/api/` and enforce RBAC via `requireAuth(request, allowedRoles, allowApiKey)`:

| Endpoint | Methods | Allowed Roles | Description |
| :--- | :---: | :---: | :--- |
| `/api/portfolio` | `GET` | All | Consolidates Net Worth, Day Change, XIRR, constituents (`?includeHoldings=true` includes `topHoldings`), movers, look-through breakdowns, dividends, and live `syncStatus`. |
| `/api/portfolio/history` | `GET` | All | Historical portfolio NAV and valuation series. |
| `/api/portfolio/owner-snapshot` | `GET` | All | Per-owner net worth, change %, and sparkline series for `1D`/`1W`/`1M`/`YTD`/`1Y`/`ALL`. |
| `/api/holdings` | `GET` | All | Current share quantities and market valuations. |
| `/api/market-data/status` | `GET` | All | Lightweight sync state, market session TTL, active/stale counts, cache version, and throttler telemetry. |
| `/api/market-data/refresh` | `POST` | `ADMIN`, `EDITOR` | Coalesced single-symbol, batch, or portfolio price/full refresh with global 15s manual cooldown. |
| `/api/activities` | `GET`, `POST` | All (`GET`) / `ADMIN`, `EDITOR` (`POST`) | Filtered/paginated activity ledger and transaction creation. |
| `/api/activities/[id]` | `PUT`, `DELETE` | `ADMIN`, `EDITOR` | Update or delete an individual activity. |
| `/api/activities/batch-update` | `POST` | `ADMIN`, `EDITOR` | Bulk update account, platform, date, or type. |
| `/api/activities/batch-delete` | `POST` | `ADMIN`, `EDITOR` | Bulk delete selected activity IDs. |
| `/api/activities/import/validate` | `POST` | `ADMIN`, `EDITOR` | Pre-flight CSV validation with brokerage alias normalization. |
| `/api/activities/import/execute` | `POST` | `ADMIN`, `EDITOR` | Atomic batch creation of validated CSV rows. |
| `/api/activities/migrate-drip` | `GET`, `POST` | `ADMIN`, `EDITOR` | Scan and migrate historical `DIVIDEND` + `BUY` pairs into `DRIP`. |
| `/api/accounts`, `/api/accounts/[id]` | `GET`, `POST`, `PUT`, `DELETE` | All (`GET`) / `ADMIN`, `EDITOR` | Manage investment accounts and active/inactive state. |
| `/api/accounts/transfer` | `POST` | `ADMIN`, `EDITOR` | Atomically transfer activities between accounts. |
| `/api/platforms`, `/api/platforms/[id]` | `GET`, `POST`, `PUT`, `DELETE` | All (`GET`) / `ADMIN`, `EDITOR` | Manage brokerage platforms. |
| `/api/rebalancer` | `GET` | All | Compute target vs. actual allocations, drift, tax-aware order guidance, and optional `?includeUnvestedEquity=true`. |
| `/api/rebalancer/targets` | `GET`, `POST` | All (`GET`) / `ADMIN`, `EDITOR` | Read or update `TargetAllocation` records. |
| `/api/rebalancer/profiles` | `GET`, `POST`, `DELETE` | All (`GET`) / `ADMIN`, `EDITOR` | Manage saved rebalance profiles (`rebalancer_profiles_v1`, incl. `includeUnvestedEquity`). |
| `/api/fire/profiles` | `GET`, `POST`, `DELETE` | All (`GET`) / `ADMIN`, `EDITOR` | Manage saved FIRE simulation profiles (`fire_profiles_v1`, incl. optional `stochasticConfig`). |
| `/api/analytics/fire/simulate` | `POST` | All (`READ` key) | Run 10k-path block-bootstrap Monte Carlo, crash regimes, guardrails & tax-container decumulation. |
| `/api/analytics/tax-packs` | `GET` | All (`READ` key) | Annual CRA Schedule 3 / T1135, IRS Form 8949, and India FY Apr–Mar packs (`format=json|csv`). |
| `/api/instruments/equity-comp`, `/[id]`, `/[id]/post-vest` | `GET`, `POST`, `PATCH`, `DELETE` | All (`GET`) / `ADMIN`, `EDITOR` | Employer equity grants, waterfall, sensitivity sliders, and atomic `importHash` vest posting. |
| `/api/instruments/fixed-income`, `/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | All (`GET`) / `ADMIN`, `EDITOR` | Cross-border Fixed-Income instruments, accrued interest, YTM, and `12`/`24`/`60`m ladder. |
| `/api/instruments/options`, `/[id]`, `/[id]/lifecycle` | `GET`, `POST`, `PATCH`, `DELETE` | All (`GET`) / `ADMIN`, `EDITOR` | Options Wheel CRUD + atomic `CLOSE`/`EXPIRE`/`ROLL`/`ASSIGN` basis folding. |
| `/api/mcp` | `POST` | Scoped API key / Session | Streamable HTTP JSON-RPC 2.0 MCP endpoint (10 analytical `READ` tools + core ledger tools; disabled in `DEMO_MODE`). |
| `/api/settings/sentinel/channels`, `/[id]`, `/[id]/test` | `GET`, `POST`, `PATCH`, `DELETE` | `ADMIN` | Encrypted Sentinel notification channels & SSRF-checked test pings (`SKIPPED_DEMO` in demo). |
| `/api/settings/sentinel/rules`, `/logs` | `GET`, `PUT`, `PATCH` | `ADMIN` | Auto-seeded 8 alert rules, weekly digest preview, and dispatch audit log. |
| `/api/settings/api-keys`, `/[id]` | `GET`, `POST`, `DELETE` | `ADMIN` | Issue/revoke SHA-256-hashed scoped MCP API keys and serve tool catalog metadata. |
| `/api/analysis/[symbol]` | `GET` | All | Asset deep-dive: `avgPriceHistory`, account breakdown, ETF sector/country/`topHoldings` allocations, DRIP & ledger stats. |
| `/api/analytics/benchmark` | `POST` | All | Normalized portfolio TWR vs. benchmark index return & alpha. |
| `/api/analytics/evolution` | `POST` | All | Historical NAV curve, net contributions (DRIP-excluded), and dividend growth. |
| `/api/dividends/scan` | `POST` | `ADMIN`, `EDITOR` | Scan market dividends & chart events for held symbols. |
| `/api/dividends/batch-add` | `POST` | `ADMIN`, `EDITOR` | Batch insert `DIVIDEND` and optional paired `DRIP` entries. |
| `/api/dividends/hide` | `POST`, `DELETE` | `ADMIN`, `EDITOR` | Manage `HiddenDividend` exclusion records. |
| `/api/benchmarks`, `/api/benchmarks/[id]` | `GET`, `POST`, `DELETE` | All (`GET`) / `ADMIN`, `EDITOR` | Manage custom comparison benchmarks. |
| `/api/users`, `/api/users/[id]` | `GET`, `POST`, `PUT`, `DELETE` | `ADMIN` *(list/write)* | User provisioning, roles, and password updates. |
| `/api/settings/*` | `GET`, `POST`, `PUT`, `DELETE` | All (`GET`) / `ADMIN` | Master taxonomy (`account-types`, `activity-types`, `investment-types`, `yahoo-types`). |
| `/api/cron/market-data` | `GET` | Cron / `ADMIN` | Full 6-hour market data & metadata sync webhook (supports `?stream=true`). |
| `/api/cron/market-data/incremental` | `GET` | Cron / `ADMIN` | 2-minute incremental price & FX refresh webhook. |
| `/api/cron/issuer-allocations` | `GET`, `POST` | Cron / `ADMIN` | Discover held fund candidates (`GET`) and ingest gzip/chunked direct-issuer sector, country & underlying holdings payloads (`POST`). |
| `/api/cron/glide-path-adjust` | `GET`, `POST` | Cron / `ADMIN` | Annual lifecycle glide-path target adjustment webhook. |

---

## 🛠️ 6. Development Workflow, Testing & Extension

### Local Setup
```bash
git clone https://github.com/rajatpatel92/ascend.git
cd ascend
npm install

cp env.example .env
npx prisma migrate dev
npx prisma db seed

npm test
npm run dev
```

### Running Tests
Ascend runs its test suite (`69` co-located `*.test.ts` suites across `src/**/*.test.ts`, covering domain math, direct-issuer adapters, look-through engines, and API route contracts) using Node's native test runner with `--experimental-strip-types`:
```bash
npm test
```
Tests are co-located using `*.test.ts` (e.g., `src/lib/allocation-scope.test.ts`, `src/lib/holdings-look-through.test.ts`, `src/lib/world-map.test.ts`, `src/lib/issuers/*.test.ts`, `src/lib/market-sync.test.ts`, `src/lib/rebalance-planner.test.ts`).

### Extension Guidelines
1. **New Activity Types**: Register in `ActivityType` seed data and `buildBehaviorMap` (`src/lib/activity-helpers.ts`) so `computeHoldingsState` handles `ADD`/`REMOVE`/`NEUTRAL`/`SPLIT` accurately.
2. **Financial Math**: Co-locate pure helpers in `src/lib/` with `.test.ts` coverage across happy paths, boundary conditions, and empty/zero-flow edge cases.
3. **Auth & Secrets**: Guard every new API route with `requireAuth(...)` and compare programmatic secrets exclusively via `safeCompare()`.
