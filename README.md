# Ascend — Personal Portfolio Manager [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT) [![Live Demo](https://img.shields.io/badge/Live%20Demo-ascend--demo.air0.net-3b82f6)](https://ascend-demo.air0.net)

A comprehensive, self-hosted, multi-currency portfolio management platform designed to track, analyze, and rebalance investments across multiple brokerages, currencies, tax accounts, and household owners.

<p align="center">
  <img src="public/logo.png" width="140" alt="Ascend Logo" />
</p>

<p align="center">
  <a href="https://ascend-demo.air0.net"><strong>Try the Live Demo →</strong></a>
</p>

## Features

- **Executive Dashboard & Household Owner Snapshots**:
  - **Executive Wealth Strip**: Live Net Worth, All-Time Profit (Capital Gains vs. Dividends split), Annualized XIRR (with `<1Y` guard), and Passive Income (projected annual dividends, yield, YTD progress, and Yield on Cost).
  - **Unified Performance & Valuation Chart**: Time-Weighted Return (TWR) NAV curve and monetary evolution across `1D` through `ALL` and custom date ranges.
  - **Portfolio Pulse Grid**: 1D impact-weighted Top Movers, interactive Allocation Snapshot tabs, and Dividend Summary with upcoming ex-dividend dates.
  - **Sidebar Owner Net Worth Snapshot**: Compact per-owner cards (`24H`, `1W`, `1M`, `YTD`, `1Y`, `ALL`) with interactive sparklines and hover scrubbing.
- **Multi-Jurisdiction Tax Lots, Adjusted Cost Basis & Trade-Date FX (`W1.1`)**:
  - **Canada-First (`CRA_ACB`)**: Pools identical securities across same-owner `TAXABLE` accounts (respecting Joint `%` ownership and keeping `TFSA`/`RRSP` isolated), supports `RETURN_OF_CAPITAL` (with CRA s.40(3) negative-ACB capital gains), and `PHANTOM_DIST` (reinvested non-cash ETF distributions).
  - **US (`FIFO`, `HIFO`, `LIFO`, `SPEC_ID`) & India (`INDIA_FIFO`)**: Per-account lot queues with `>365d` ST/LT clocks and per-account Demat/Folio 12-month STCG/LTCG clocks.
  - **Historical Trade-Date FX Attribution**: Splits unrealized and realized gains into **Local Equity Return** vs. **FX Return** inside `/analysis/[symbol]` (**Tax Lots & ACB** tab).
- **Household Owners, Joint Splits & Opt-In Cash Ledger (`W1.3`)**:
  - First-class `Owner` entities (`CA` / `US` / `IN` jurisdiction, default cost-basis method, badge color), **Joint `%` beneficial ownership splits** summing to 100%, and fail-closed `UserOwnerAccess` (`VIEW` / `MANAGE`) RBAC scoping across APIs, caches, and owner-scoped Rebalancer/FIRE profiles.
  - Opt-in Dual-Mode Cash Ledger (`HOLDINGS_ONLY` default; `CASH_TRACKED` with 1-click **Cash Balance Snapshot** anchors, Paired-Dividend DRIP guard, margin-debt reconciliation, and **"Deploy Idle Account Cash"** quick-fill in the Rebalancer).
- **Immutable Ledger & Zero-Aggregator Universal Importer (`W1.2`)**:
  - Track `BUY`, `SELL`, `DIVIDEND`, `DRIP`, `STOCK_SPLIT`, `RETURN_OF_CAPITAL`, `PHANTOM_DIST`, `DEPOSIT`, `WITHDRAWAL`, `INTEREST`, `ACCOUNT_FEE`, `TAX_WITHHELD`, `FX_CONVERSION`, `TRANSFER_IN`, and `TRANSFER_OUT` (with pure-cash rows requiring no ticker).
  - **Native Local Parsers (100% Free / Zero Aggregators)**: Wealthsimple CSV, Questrade CSV/XLSX, Canadian Big-4 banks (TD, RBC, BMO, CIBC incl. `ROC`), Interactive Brokers CSV & XXE-safe Flex Query XML, Charles Schwab, Fidelity, Vanguard US, Zerodha Tradebook CSV/XLSX (`.NS`/`.BO`), India CAMS/KFintech CAS (`.AMFI` ISIN resolution), Ghostfolio JSON/CSV, Portfolio Performance localized CSV, plus a **Visual Column Mapper** with saved templates and deterministic SHA-256 `importHash` deduplication.
  - **Direct Free IBKR Flex Auto-Sync**: Optional daily sync directly against Interactive Brokers' official Flex Web Service with AES-256-GCM encrypted tokens, strict HTTPS host allowlist, and hard `DEMO_MODE` zero-egress refusal.
  - **DRIP Migration Scanner**: Automatically scans historical `DIVIDEND` + `BUY` pairs and converts eligible reinvestments to `DRIP` without distorting net investor contributions.
  - **Ledger Filtering**: Filter by Household Owner, Account Type, Platform, Symbol, Activity Type, and Date Range with live `Net Capital Flow` and `Brokerage Fees` KPIs.
- **Portfolio Rebalancer & Look-Through X-Ray (`W2.1`)**:
  - **5 Rebalance Scopes**: Rebalance by **Ticker**, **Asset Type**, **Geography (X-Ray)**, **Sector (X-Ray)**, or **Underlying Asset Class (X-Ray)** using a deterministic projected coordinate descent solver (`src/lib/look-through-rebalancer.ts`) with candidate execution tickers and explicit `Unattributed` isolation.
  - **Full & Buy-Only Modes + Tracked Idle-Cash Attribution**: Deploy new cash inflows exclusively into underweight holdings; in `CASH_TRACKED` accounts, idle cash receives an **`INTERNAL_CASH`** badge and deducts **`$0`** from annual contribution room.
  - **Single-Stock Concentration Guard & 30-Day Shield**: Detects direct + indirect ETF concentration breaches (keeping dual-class shares separate) with per-row override, and flags `BUY` tickets inside active household 30-day wash/superficial-loss windows with 1-click proxy swaps.
  - **Drift Tolerance Bands, Whole-Share Sizing & Tax-Aware Routing**: Keep turnover disciplined, prioritize `Tax-Free` and `Tax-Deferred` containers ahead of `Taxable` accounts, and schedule **Glide-Step** lifecycle shifts via Saved Rebalance Profiles.
- **Tax Alpha Center (`W2.2`, `/analysis/tax-alpha`)**:
  - **TLH Scanner & Swap Simulator**: Scans `TAXABLE` open lots (`CRA_ACB` pooled for Canada, per-account `FIFO`/`HIFO`/`LIFO`/`SPEC_ID` for US, `INDIA_FIFO` for India) using **user-configurable per-owner capital gains rates**, splits **Local Price vs. FX** losses, includes a `10–100%` harvest slider, copyable 2-step manual checklists, and **customizable non-identical proxy ETF pairs** (pre-seeded with common CA/US/IN pairs in **Settings > Tax & Benchmarks**).
  - **Household 30-Day Superficial & Wash-Sale Radar**: Flags `[-30, +30]` day conflicts across all household accounts (anonymizing unauthorized accounts for restricted RBAC users), permanent registered-account denials, and upcoming **ex-dividend DRIP hazards**, plus non-blocking warnings inside `AddActivityForm`.
  - **Asset Location & FWT Leak Auditor**: Scores `(holding × account wrapper)` efficiency (`0–100`) and ranks annual Foreign Withholding Tax fixes (CA Treaty XXI `RRSP` vs. `TFSA` 15% IRS leak, Level-1 Canadian-wrapped US ETFs, US Foreign Tax Credit, and India NRE/NRO awareness).
- **Allocation X-Ray, ETF Overlap Matrix, Risk/Brinson & Asset Deep-Dive (`W2.1` / `W2.3`)**:
  - **Unified 7-Tab Allocation Explorer (`/analysis/allocation`)**: Switch seamlessly across **Sector**, **Geography** (interactive dark-to-bright **Choropleth World Map**), **Holdings** (portfolio-wide underlying equity X-Ray), **`Overlap & Fees`** (pairwise ETF overlap heatmap, Fund vs. Blended MER, 10-year compounded fee drag, consolidation hints, and inline `Edit MER` overrides), **Asset Type**, **Account Type**, and **Account**.
  - **Unified Holdings & Scope/X-Ray Grid**: Selecting any chart segment, country, or stock embeds a unified Scope Banner (with Direct vs. ETF Look-Through split bar, `Weight`, `Exposure ($)`, and `Share` columns) directly inside the **Holdings** table with zero duplicate rows.
  - **Institutional Risk, Blended Benchmarks & Brinson Attribution (`/analysis/comparison`)**: 6-tile **Risk Ribbon** (`Sharpe`, `Sortino`, `Volatility`, `Beta`, `Jensen's Alpha`, `Calmar` + Up/Down Capture) with Risk-Free Rate selector (`^IRX`, `BoC 3.25%`, custom %) and plain-English `?` tooltips, **`Underwater Drawdown`** 4th chart tab (peak/trough/recovery days), **Blended Benchmarks** (`+ Custom Blend` modal), and **Brinson-Fachler Return Attribution** (`By Sector` / `By Geography` waterfall + sortable table).
  - **Wealth Evolution & Asset Deep-Dive (`/analysis/[symbol]`)**: Cost-basis average price overlay (`avgPriceHistory`), account distribution, side-by-side ETF **Geographic Exposure** and **Underlying Holdings**, **Tax Lots & ACB** tab, DRIP stats, and per-symbol CSV export.
- **15 Direct-Issuer ETF & Mutual Fund Look-Through Adapters (`W2.3`)**:
  - Official adapters for **iShares**, **Vanguard**, **BMO**, **TD**, **CIBC**, **UTI MF**, **ABSL MF**, **SPDR (SSGA)**, **Invesco**, **Schwab**, **HDFC MF**, **ICICI Pru**, **SBI MF**, **Nippon India**, and **Parag Parikh (PPFAS)** fetch fund sector, country, and full constituent holdings (up to `15,000` positions per fund, keeping dual-class shares separate, with HTTPS host allowlists and byte caps).
  - Live held-fund coverage reporting in **Settings > Market Data & Sync** (`/api/settings/issuer-coverage`) plus external gzip-batched ingestion via `/api/cron/issuer-allocations`.
- **FIRE Independence Planner & Stochastic FIRE 2.0 Lab (`W3.2`, `/analysis/fire`)**:
  - Switch between **Monte Carlo (10,000 Paths)** (moving-block bootstrap on embedded 1926–2026 annual equity/bond/CPI cohorts — zero external API calls), **Historical Regime Backtest** (`1966` Stagflation, `1973` High Inflation, `2000` Dot-Com + GFC, `2022` Bond+Equity Shock), and **Deterministic (Classic)** modes.
  - Supports 4 withdrawal guardrails (**Static SWR**, **Guyton-Klinger ±20%/±10%**, **VPW**, **CAPE Floor & Ceiling**), multi-stream **Lifecycle Cashflows** (plus optional W3.1 RSU windfalls), **Tax-Container Drawdown Sequencing** (`Taxable → Tax-Deferred → Tax-Free`, **RRSP/401k Meltdown**, `Pro-Rata`) with mandatory **Age-71 RRIF (CA)** / **Age-73 RMD (US)** tables, interactive **Wealth Fan Chart (P10–P90)** scrubber, and saved `fire_profiles_v1` (`stochasticConfig`).
- **Instruments Hub (`W3.1`, `/instruments` — `/equity-comp` redirects to `?tab=equity-comp`)**:
  - **Employer Equity Comp (`?tab=equity-comp`)**: Track RSU vesting schedules, ESPP lookback discounts, and ISO/NSO spreads with an 8-quarter post-tax waterfall, Sell-to-Cover & price sensitivity sliders, **Post Vest to Ledger** dry-run preview & atomic `importHash`-idempotent posting, and live unvested exposure cross-checked against `/rebalancer`.
  - **Fixed-Income Maturity & Coupon Ladder (`?tab=fixed-income`)**: Cross-border **GIC**, **FD**, **T-Bill** (discount-to-face EAY), **Bond**, **PPF**, **EPF**, and **SGB** holdings with exact day-count accrued interest (`ACT/365`, `ACT/ACT`, `30/360`), compound YTM solver, `12M` / `24M` / `60M` stacked cash-flow ladder, region filters (`CA` / `US` / `IN`), and tax-wrapper tags.
  - **Equity Options Wheel (`?tab=options`)**: Covered Calls & Cash-Secured Puts with DTE/moneyness monitoring, annualized wheel yield, win rate, `Close` / `Expire` / `Roll` lifecycle actions, and **CRA IT-479R / IRS Pub. 550 assignment cost-basis folding** (`dryRun` preview + atomic `Activity` write).
- **Tax Filing Packs (`W3.3a`, `/analysis/tax-alpha` Tab 4)**:
  - 1-click annual jurisdiction worksheets for **Canada** (CRA Schedule 3 ACB + superficial loss denials + **Form T1135 `C$100k` Specified Foreign Property monitor** excluding registered accounts and `fundDomicile === 'CA'` ETFs), **United States** (IRS Form 8949 / Schedule D ST/LT split + Code `W`), and **India** (FY Apr–Mar STCG 20% / LTCG 12.5% + `₹1,25,000` exemption meter), with formula-injection-safe RFC-4180 CSV export and printable audit worksheet modal.
- **Proactive Portfolio Sentinel & `ascend-mcp` 2.0 (`W3.3b`, `/settings/sentinel` — `ADMIN`)**:
  - **Sentinel Notifications**: Zero-cloud self-hosted dispatcher across **ntfy.sh**, **Telegram**, **Discord/Slack**, and **SMTP** (AES-256-GCM credentials at rest, strict SSRF protection blocking link-local metadata & private IPs unless `SENTINEL_ALLOW_PRIVATE_URLS=true`, 8 toggleable alert rules, **Weekly Executive Digest** preview, and `DEMO_MODE` zero-egress `SKIPPED_DEMO` audit logging).
  - **Scoped API Keys & Built-In `/api/mcp`**: Issue SHA-256-hashed, owner-scoped `READ`/`WRITE` API keys (shown once at creation; env keys `MCP_READ_KEY` / `MCP_WRITE_KEY` / legacy `MCP_API_KEY` also supported) for the Streamable HTTP JSON-RPC 2.0 endpoint exposing 10 analytical `READ` tools alongside `get_holdings`, `get_accounts`, and `WRITE`-gated `add_activity`.
- **Modern UI, Obsidian Carbon & Overhauled Grouped Settings IA**:
  - Adaptive collapsible sidebar with grouped **Contextual Settings Navigation** (**Workspace**, **Portfolio & Tax**, **Administration**) and tabbed sub-pages (`/settings`, `/settings/appearance`, `/settings/currency`, `/settings/accounts`, `/settings/tax`, `/settings/users`, `/settings/data`, `/settings/sentinel`), mobile vertical section picker, and **Obsidian Carbon** (`#09090b`) dark theme alongside crisp light mode.
  - Role-Based Access Control (`ADMIN`, `EDITOR`, `VIEWER`) and timing-safe programmatic API access.
- **Coalesced Market Sync & Live UI Convergence**:
  - **Zero Duplicate Yahoo Queries**: Server-side singleflight deduplication and debounced batching (`20` symbols/batch) coalesce simultaneous mobile + laptop refreshes into one upstream lookup while excluding exited positions from 2-minute ticks.
  - **Market-Hours-Aware SWR**: Instant non-blocking reads backed by PostgreSQL `MarketDataCache` (`2m` regular hours / `30m` off-hours quotes, `12h` metadata, `24h` history) plus automatic cross-tab `BroadcastChannel`, visibility/focus revalidation, and convergence polling (with `/api/*` configured `NetworkOnly` in the PWA Service Worker).
  - **Honest Status & RBAC Controls**: Distinguishes local sync freshness (`Synced ...`) from exchange quote timestamps (`Market data ...`), exposes throttler telemetry in **Settings > Data & Integrations**, and gates manual refresh actions to `ADMIN`/`EDITOR` roles.

For full feature guides, mathematical formulas, and API docs, explore the **[Ascend Wiki](docs/wiki/Home.md)**.

## Installation

### Option 1: Docker (Recommended - Pre-built Image)

The fastest way to get started using the official pre-built image (supports `amd64` and `arm64`).

**Prerequisites:**
- [Docker](https://docs.docker.com/get-docker/)
- [Docker Compose](https://docs.docker.com/compose/install/)

**Steps:**

1. **Create a directory** for the project and enter it:
   ```bash
   mkdir ascend && cd ascend
   ```

2. **Configure Environment:**
   Create a `.env` file with the following content (or copy from `env.example` if you have the source):
   ```env
   # Database
   POSTGRES_USER=postgres
   POSTGRES_PASSWORD=postgres
   POSTGRES_DB=portfolio_db

   # Next Auth
   NEXTAUTH_URL="http://localhost:3000"
   NEXTAUTH_SECRET="your_secure_random_secret_here" # Generate with: openssl rand -base64 32
   AUTH_TRUST_HOST=true

   # Seeding
   ADMIN_PASSWORD="your_secure_password_here"

   # Optional: Programmatic API / MCP & External Cron Webhooks
   # Built-in in-process scheduler runs automatically; CRON_SECRET is only needed
   # if you trigger /api/cron/* from an external scheduler/webhook.
   # MCP_API_KEY="your_secure_mcp_api_key"
   # CRON_SECRET="your_secure_cron_secret"

   # Optional: Market Data Caching & Sync Tuning
   # MARKET_HOURS_AWARE="true"
   # PRICE_CACHE_TTL_MS=120000
   # OFF_HOURS_PRICE_CACHE_TTL_MS=1800000
   # METADATA_CACHE_TTL_MS=43200000
   # HISTORY_CACHE_TTL_MS=86400000
   # MANUAL_REFRESH_COOLDOWN_MS=15000
   # INCREMENTAL_SYNC_BATCH_SIZE=20
   ```

3. **Create `docker-compose.yml`**:
   Create a file named `docker-compose.yml` with the following content (use `:latest` for bleeding-edge builds from `main`, or pin to a stable version tag such as `:1`, `:1.3`, or `:1.3.0`):
   ```yaml
   services:
     app:
       image: rajatpatel7/ascend:latest # Bleeding edge; for stable releases use :1, :1.x, or :1.x.y
       container_name: ascend
       restart: always
       ports:
         - "3000:3000"
       environment:
         - DATABASE_URL=postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB}
         - NEXTAUTH_URL=${NEXTAUTH_URL}
         - NEXTAUTH_SECRET=${NEXTAUTH_SECRET}
         - AUTH_TRUST_HOST=true
         - ADMIN_PASSWORD=${ADMIN_PASSWORD}
         - MCP_API_KEY=${MCP_API_KEY:-}
         - CRON_SECRET=${CRON_SECRET:-}
         - MARKET_HOURS_AWARE=${MARKET_HOURS_AWARE:-true}
         - PRICE_CACHE_TTL_MS=${PRICE_CACHE_TTL_MS:-120000}
         - OFF_HOURS_PRICE_CACHE_TTL_MS=${OFF_HOURS_PRICE_CACHE_TTL_MS:-1800000}
         - METADATA_CACHE_TTL_MS=${METADATA_CACHE_TTL_MS:-43200000}
         - HISTORY_CACHE_TTL_MS=${HISTORY_CACHE_TTL_MS:-86400000}
         - MANUAL_REFRESH_COOLDOWN_MS=${MANUAL_REFRESH_COOLDOWN_MS:-15000}
         - INCREMENTAL_SYNC_BATCH_SIZE=${INCREMENTAL_SYNC_BATCH_SIZE:-20}
       depends_on:
         - db
       networks:
         - portfolio-network

     db:
       image: postgres:15-alpine
       container_name: portfolio-db
       restart: always
       environment:
         - POSTGRES_USER=${POSTGRES_USER}
         - POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
         - POSTGRES_DB=${POSTGRES_DB}
       volumes:
         - postgres_data:/var/lib/postgresql/data
       networks:
         - portfolio-network

   networks:
     portfolio-network:
       driver: bridge

   volumes:
     postgres_data:
   ```

4. **Start the Application:**
   ```bash
   docker-compose up -d
   ```

5. **Access the Dashboard:**
   Open [http://localhost:3000](http://localhost:3000).
   - **Default Admin Credentials**: `admin` / (The password configured in `.env`)

#### Environment Variables Reference

Every environment variable used in the `docker-compose.yml` example above is detailed below:

**Database & Core**

| Variable | Required | Default | Functionality Supported |
| --- | --- | --- | --- |
| `POSTGRES_USER` | Yes | `postgres` | PostgreSQL username created by the `db` container and interpolated into `DATABASE_URL`. |
| `POSTGRES_PASSWORD` | Yes | `postgres` | Password for `POSTGRES_USER` in PostgreSQL and interpolated into `DATABASE_URL`. |
| `POSTGRES_DB` | Yes | `portfolio_db` | Name of the PostgreSQL database created on initialization and used by Ascend. |
| `DATABASE_URL` | Yes | *(constructed)* | PostgreSQL connection string used by Prisma ORM to run migrations, seed initial data, and store portfolio/cache records (`postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB}`). |

**Authentication, Seeding & Security**

| Variable | Required | Default | Functionality Supported |
| --- | --- | --- | --- |
| `NEXTAUTH_URL` | Yes | `http://localhost:3000` | Canonical base URL where Ascend is hosted, used by NextAuth.js for login callbacks and redirects. Update this to your public domain when behind a reverse proxy. |
| `NEXTAUTH_SECRET` | Yes | — | Cryptographic secret used by NextAuth.js to sign and encrypt session tokens/cookies. Generate with `openssl rand -base64 32`. |
| `AUTH_TRUST_HOST` | Yes (Docker) | `true` | Allows NextAuth.js to trust incoming `Host` and `X-Forwarded-Host` headers when running inside Docker or behind a reverse proxy. |
| `ADMIN_PASSWORD` | Yes (first run) | — | Sets the password for the initial seeded `admin` user (`ADMIN` role) on first startup. Ignored if the `admin` user already exists in the database. |
| `MCP_API_KEY` | No | *(empty)* | Legacy programmatic `/api/*` key (use `MCP_READ_KEY` / `MCP_WRITE_KEY` or DB-backed scoped keys in **Settings > Alerts & MCP** for least-privilege access). Disabled in `DEMO_MODE`. |
| `MCP_READ_KEY` | No | *(empty)* | Enables read-only programmatic `/api/*` and `/api/mcp` access (`Authorization: Bearer` or `x-api-key`). Blocks all mutating routes and `add_activity`. |
| `MCP_WRITE_KEY` | No | *(empty)* | Enables read-write programmatic `/api/*` and `/api/mcp` access including validated `add_activity` writes. Disabled in `DEMO_MODE`. |
| `SENTINEL_ALLOW_PRIVATE_URLS` | No | `false` | When `true`, allows Sentinel notification channels to target private RFC-1918 / loopback hosts (e.g., self-hosted LAN `ntfy.sh`). Cloud metadata / link-local IPs remain always blocked. |
| `CRON_SECRET` | No | *(empty)* | Shared bearer secret for authenticating external webhook triggers to `/api/cron/*` endpoints. Not required for the built-in in-process scheduler or manual syncs from **Settings > Master Data**. |
| `ALLOWED_DOMAINS` | No | *(empty)* | Optional comma-separated host allowlist (e.g., `localhost,ascend.example.com`). When set, requests with an unlisted `Host` header are rejected with `403 Forbidden`. |

**Market Data Caching & Sync Tuning**

| Variable | Required | Default | Functionality Supported |
| --- | --- | --- | --- |
| `MARKET_HOURS_AWARE` | No | `true` | Enables market-hours-aware quote caching. Uses `PRICE_CACHE_TTL_MS` during North American regular market hours (`09:30–16:15 ET`, Mon–Fri) and `OFF_HOURS_PRICE_CACHE_TTL_MS` overnight and on weekends. |
| `PRICE_CACHE_TTL_MS` | No | `120000` | Cache TTL in milliseconds (`2m`) for live market quotes during regular trading hours. |
| `OFF_HOURS_PRICE_CACHE_TTL_MS` | No | `1800000` | Cache TTL in milliseconds (`30m`) for market quotes outside regular trading hours when `MARKET_HOURS_AWARE=true`. |
| `METADATA_CACHE_TTL_MS` | No | `43200000` | Cache TTL in milliseconds (`12h`) for asset metadata such as sector, country, and dividend details. |
| `HISTORY_CACHE_TTL_MS` | No | `86400000` | Cache TTL in milliseconds (`24h`) for historical daily OHLCV price series. |
| `MANUAL_REFRESH_COOLDOWN_MS` | No | `15000` | Minimum cooldown in milliseconds (`15s`) between coalesced manual portfolio refresh requests to prevent redundant upstream Yahoo Finance queries. |
| `INCREMENTAL_SYNC_BATCH_SIZE` | No | `20` | Number of ticker symbols fetched per Yahoo Finance quote batch during incremental background syncs (clamped to `1–50`). |

---

### Option 2: Docker (Build from Source)

If you want to modify the code or build the image yourself.

1. **Clone the repository:**
   ```bash
   git clone https://github.com/rajatpatel92/ascend.git
   cd ascend
   ```

2. **Configure Environment:**
   ```bash
   cp env.example .env
   ```
   *Update `.env` with your preferred credentials if needed.*

3. **Run with Docker Compose:**
   ```bash
   docker-compose up -d --build
   ```

---

### Option 3: Local Installation

For development or running without Docker.

**Prerequisites:**
- [Node.js](https://nodejs.org/) (v22+ recommended for native `--experimental-strip-types` test runner)
- [PostgreSQL](https://www.postgresql.org/) database

**Steps:**

1. **Clone and Install Dependencies:**
   ```bash
   git clone https://github.com/rajatpatel92/ascend.git
   cd ascend
   npm install
   ```

2. **Configure Environment:**
   ```bash
   cp env.example .env
   ```
   Update `.env` with your local PostgreSQL credentials.

3. **Setup Database:**
   ```bash
   npx prisma migrate dev
   npx prisma db seed
   ```

4. **Run Tests & Start the Development Server:**
   ```bash
   npm test
   npm run dev
   ```

## Tech Stack

- **Framework**: [Next.js 16](https://nextjs.org/) (App Router) & React 19
- **Database**: PostgreSQL 15+ with [Prisma ORM 5](https://www.prisma.io/)
- **Styling**: CSS Modules with Light & Obsidian Carbon Dark modes
- **Charts**: Chart.js 4 & Recharts 3
- **Market Feeds**: [yahoo-finance2](https://github.com/gadicc/node-yahoo-finance2) with adaptive throttling & circuit breaker
- **Authentication**: [NextAuth.js v5](https://next-auth.js.org/) (`ADMIN`, `EDITOR`, `VIEWER` RBAC)

## Acknowledgments

This project makes use of the following open-source libraries:

- [Next.js](https://nextjs.org/) - The React Framework for the Web
- [React](https://react.dev/) - The library for web and native user interfaces
- [Prisma](https://www.prisma.io/) - Next-generation Node.js and TypeScript ORM
- [NextAuth.js](https://next-auth.js.org/) - Authentication for Next.js
- [Chart.js](https://www.chartjs.org/) - Simple yet flexible JavaScript charting for designers & developers
- [Recharts](https://recharts.org/) - Redefined chart library built with React and D3
- [Framer Motion](https://www.framer.com/motion/) - A production-ready motion library for React
- [Lucide React](https://lucide.dev/) - Beautiful & consistent icon toolkit made by the community
- [date-fns](https://date-fns.org/) - Modern JavaScript date utility library
- [yahoo-finance2](https://github.com/gadicc/node-yahoo-finance2) - Yahoo Finance API wrapper
- [react-icons](https://react-icons.github.io/react-icons/) - Include popular icons in your React projects easily

## License

MIT License

Copyright (c) 2025 rajatpatel92

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
