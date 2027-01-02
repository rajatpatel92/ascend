# Administration & Settings

The **Settings** module lets administrators and household members customize interface appearance, reporting currency, FX overrides, brokerage accounts, user RBAC permissions, benchmarks, and master taxonomy data.

---

## 🧭 Contextual Settings Navigation & Responsive UI

Ascend uses a streamlined **Contextual Sidebar + Single-Column Workspace** pattern (`src/lib/settings-nav.ts`):

* **Contextual Main Sidebar Swap (`Sidebar.tsx`)**: Navigating into `/settings` or `/settings/*` replaces the main app links with a **`Back to App`** button and role-filtered Settings sections (`General`, `Currency & FX`, `Accounts`, `Users`, `Master Data`). Because main links and settings links never nest side by side, both the **Owner Net Worth Snapshot** tiles and footer controls fit cleanly without crowding.
* **Mobile Section Picker Sheet**: On mobile (`<= 768px`), a compact **`Sections ▾`** button in the header opens a vertical bottom-sheet picker for 1-tap switching without horizontal pill scrolling.
* **Linear-Style Row Layout & Obsidian Carbon Theme**: Preferences render as hairline-divided key-value rows across a neutral **Obsidian Carbon** (`#09090b` canvas, `#050506` sidebar, `#121215` cards) dark palette alongside crisp light mode.

---

## ⚙️ 1. General Preferences & Benchmarks

Located at `/settings`:

### User Interface Preferences
* **Appearance**: Toggle cleanly between **Light** and **Dark (Obsidian Carbon)** modes, persisted locally (`ThemeContext`) to prevent FOUC on load.
* **Date Format (`DateContext`)**: Customize date formatting across tables, tooltips, and ledgers with live preview:
  * `MM/DD/YYYY` (US Standard)
  * `DD/MM/YYYY` (UK, Europe, India)
  * `YYYY-MM-DD` (ISO 8601)
  * `MMM DD, YYYY` (Medium Form)
* **Default Display Currency**: Select the base currency used across dashboard KPIs and charts with live numeric preview.

### Benchmark Index Configuration (`BenchmarkSettings`)
Manage indices selectable inside **Analysis > Comparison**:
* **System Benchmarks**: Pre-seeded indices including S&P 500 (`^GSPC`) and Nasdaq 100 (`^IXIC`).
* **Custom Benchmarks**: Add any Yahoo Finance index or ETF (e.g., TSX Composite `^GSPTSE`, `VTI`, `VT`). Stored in the `Benchmark` table and refreshed by market-data syncs.

---

## 💱 2. Currency & FX

Located at `/settings/currency`:

Ascend supports 11 major currencies (`USD`, `CAD`, `EUR`, `GBP`, `INR`, `JPY`, `AUD`, `CHF`, `CNY`, `NZD`, `SGD`) with one-tap **Quick Switch** chips and a sticky **Exchange Rate Matrix** table:
* **Automated FX Polling**: Fetches canonical USD-base spot crosses via Yahoo Finance (`CAD=X`, `EUR=X`, `INR=X`, `CHF=X`, etc., dynamically collected across supported currencies, accounts, and holdings) every 2 minutes during market hours (30 minutes off-hours) on the server, paired with a 10-minute in-flight-deduplicated client cache (`currencyCache.ts`) that invalidates immediately when market syncs complete.
* **Reverse Pair Inversion**: Automatically computes mathematical reciprocals ($1 / \text{Rate}$) whenever only the inverted cross exists.

---

## 🏦 3. Household Owners, Accounts, Cash Snapshots & IBKR Flex *(ADMIN / EDITOR)*

Located at `/settings/accounts`:
* **Household Owners CRUD**: Manage beneficial owners (`CA`, `US`, `IN` tax jurisdictions), default cost-basis method (`CRA_ACB`, `FIFO`, `HIFO`, `LIFO`, `SPEC_ID`, `INDIA_FIFO`), and badge colors.
* **Create & Edit Accounts**: Assign an account key, optional display name, tax container type (`TFSA`, `RRSP`, `Roth IRA`, `Taxable`, `Demat`), native currency, brokerage Platform, optional cost-basis method override, and **Joint `%` beneficial ownership splits** (must sum to `100%`).
* **Opt-In Cash Ledger Mode & Cash Snapshot Modal**: Accounts default to `HOLDINGS_ONLY`. Switch any account to `CASH_TRACKED` via the **Cash Snapshot** modal to record opening multi-currency cash balances and UTC anchor date.
* **IBKR Flex Auto-Sync (Free Direct)**: Store IBKR Flex Query IDs and API tokens encrypted with **AES-256-GCM** (only `tokenLastFour` is returned by APIs), trigger manual syncs, or enable daily `05:00` scheduled pulls (strictly disabled in `DEMO_MODE`).
* **Active / Inactive Toggling (`isActive`)**: Deactivating an account excludes it from current Net Worth and Rebalancer scope while keeping historical activities auditable and selectable when editing past entries.
* **Deletion Safeguards**: Accounts with existing transactions cannot be deleted until activities are transferred or removed. Owners linked to accounts cannot be deleted.

---

## 👥 4. Users & Role-Based Access Control (RBAC)

Located at `/settings/users`:

Strict RBAC is enforced at both API (`requireAuth`) and UI layers:

| Capability | ADMIN | EDITOR | VIEWER |
| :--- | :---: | :---: | :---: |
| View Dashboards, Owner Snapshots & Reports | ✅ | ✅ | ✅ |
| Add, Edit, Import & Migrate Activities (`DRIP`) | ✅ | ✅ | ❌ |
| Trigger Coalesced Portfolio / Symbol Price Refreshes | ✅ | ✅ | ❌ |
| Run Rebalancer & Save FIRE / Rebalance Profiles | ✅ | ✅ | ❌ |
| Manage Accounts & Platforms | ✅ | ✅ | ❌ |
| Manage Master Taxonomy Data & Market Sync | ✅ | ❌ | ❌ |
| Manage Users & Reset Passwords | ✅ | ❌ | ❌ |
| Programmatic MCP Access (`MCP_API_KEY`) | ✅ | ❌ | ❌ |

* Passwords are salted and hashed using `bcryptjs`.

---

## 🗄️ 5. Master Data *(ADMIN)*

Located at `/settings/data`:
* **Platforms**: Brokerage custodians (`Interactive Brokers`, `Questrade`, `Wealthsimple`, `Zerodha`).
* **Investment Types & Yahoo Mapping**: Local asset classes (`Equity`, `ETF`, `Mutual Fund`, `Crypto`, `Fixed Income`) mapped cleanly to upstream Yahoo security types for CSV import auto-categorization.
* **Activity Types**: Transaction definitions (`BUY`, `SELL`, `DIVIDEND`, `DRIP`, `STOCK_SPLIT`, `DEPOSIT`, `WITHDRAWAL`, `TRANSFER_IN`, `TRANSFER_OUT`) with behavioral flags (`ADD`, `REMOVE`, `NEUTRAL`, `SPLIT`).
* **Account Types, Tax Status & Yearly Contribution Limits**: Reusable tax/currency container templates (`TFSA`, `RRSP`, `Taxable`, `401(k)`, `HSA`, etc.) with user-configurable **Tax Status** (`Tax-Free`, `Tax-Deferred`, `Taxable`) and a per-year **Contribution Limit History** (`AccountTypeContributionLimit`) supporting custom or preset contribution windows (`Cal Year Jan 1–Dec 31`, `RRSP +Mar 31`, `US IRA +Apr 15`, `India FY Apr 1–Mar 31`). Limits are enforced per owner inside the Portfolio Rebalancer.
* **Market Sync Diagnostics & Manual Sync**: Displays live market session status, effective price TTL, active vs. stale symbol counts, last incremental/full run stats, `marketDataVersion`, and throttler cooldown state (`/api/market-data/status`), with **Run Quick Price Sync** and **Run Full Metadata & History Sync** (live streamed output) actions. Note that ETF look-through `countryAllocations` and `topHoldings` pushed from direct-issuer cron jobs (`/api/cron/issuer-allocations`) are preserved across Yahoo fallback refreshes.

---

## 🔐 6. Environment Configuration & Secrets

```env
# Database
DATABASE_URL="postgresql://postgres:postgres@db:5432/portfolio_db"
SHADOW_DATABASE_URL="postgresql://postgres:postgres@db:5432/portfolio_shadow"

# NextAuth
NEXTAUTH_URL="http://localhost:3000"
NEXTAUTH_SECRET="your_secure_random_32_byte_secret"
AUTH_TRUST_HOST=true

# Initial Seed Credentials
ADMIN_PASSWORD="your_secure_admin_password"

# Programmatic API & MCP Integration
MCP_API_KEY="your_secure_mcp_api_key_for_external_agents"

# External Cron Webhook Secret (required for /api/cron/issuer-allocations & external cron triggers;
# built-in in-process market sync crons run automatically without it)
CRON_SECRET="your_secure_cron_webhook_secret"

# Optional Market-Hours & Cache Freshness Tuning
MARKET_HOURS_AWARE="true"
PRICE_CACHE_TTL_MS=120000
OFF_HOURS_PRICE_CACHE_TTL_MS=1800000
METADATA_CACHE_TTL_MS=43200000
HISTORY_CACHE_TTL_MS=86400000
MANUAL_REFRESH_COOLDOWN_MS=15000
INCREMENTAL_SYNC_BATCH_SIZE=20
```

* **External Direct-Issuer Cron (`scripts/push-issuer-allocations.ts`)**: Runs all **15 direct-issuer ETF & mutual fund adapters** (**iShares**, **Vanguard**, **BMO**, **TD**, **CIBC**, **UTI MF**, **ABSL MF**, **SPDR**, **Invesco**, **Schwab**, **HDFC MF**, **ICICI Pru**, **SBI MF**, **Nippon India**, and **Parag Parikh / PPFAS**) from an external scheduled job and pushes gzip-batched fund exposures & underlying holdings to `/api/cron/issuer-allocations` using `ASCEND_URL` and `CRON_SECRET`.
* **Timing-Safe Validation**: `MCP_API_KEY` and `CRON_SECRET` are verified with `crypto.timingSafeEqual` (`src/lib/api-auth.ts`) to prevent timing side-channel leaks.

---

## 🗂️ 7. Wave 2 Settings IA Overhaul & `/settings/tax`

Settings navigation is grouped into three scalable sections inside `src/lib/settings-nav.ts`:
* **Workspace**: *Preferences & Directory* (`/settings`) and *Currency & FX* (`/settings/currency`).
* **Portfolio & Tax**: *Accounts & Owners* (`/settings/accounts` — 2 tabs: *Accounts & Platforms* and *Owners & Account Types*, now including editable per-owner **Marginal Tax Rate** and **Capital Gains Inclusion**) and *Tax & Benchmarks* (`/settings/tax` — 3 tabs: *TLH Proxy Pairs* with `Restore Common Pairs`, *Benchmarks & Blends*, and *Fund MER Overrides*).
* **Administration (`ADMIN`)**: *Data & Integrations* (`/settings/data` — 3 tabs: *Market Sync & Issuers* with the live **Direct-Issuer Look-Through Coverage** card backed by `GET /api/settings/issuer-coverage`, *Integrations* incl. IBKR Flex, and *Asset & Activity Types*), *Alerts & MCP* (`/settings/sentinel`), and *Users & Access* (`/settings/users`).

---

## 🔔 8. Wave 3 Alerts & MCP (`/settings/sentinel`, `ADMIN`)

Located under **Settings → Administration → Alerts & MCP** (`/settings/sentinel`), combining two admin tabs:
1. **Proactive Portfolio Sentinel (`W3.3b`)**:
   * **4 Self-Hosted Channels**: Configure **`ntfy.sh`**, **Telegram**, **Discord/Slack**, or **SMTP** email with credentials encrypted at rest via **AES-256-GCM** (only masked hints and `lastFour` are exposed via APIs).
   * **SSRF Hardening**: Always blocks cloud metadata / link-local (`169.254.0.0/16`, `fe80::/10`, `0.0.0.0`, `::`, DNS-mapped IPv4-in-IPv6). Private RFC-1918 / loopback hosts (e.g., local LAN `ntfy.sh`) are blocked unless `SENTINEL_ALLOW_PRIVATE_URLS="true"` is set.
   * **8 Alert Rules & Weekly Digest**: Auto-seeded rules (`DRIFT_BREACH`, `WASH_CLEARED`, `CONTRIBUTION_DEADLINE`, `EX_DIVIDEND`, `MATURITY`, `OPTION_EXPIRY`, `RSU_VEST`, `WEEKLY_DIGEST`) with editable thresholds/lead times, deduplication cooldowns, live **Weekly Executive Digest** preview, and `Send Test Ping`. In `DEMO_MODE`, outbound delivery is suppressed and logged as `SKIPPED_DEMO` (zero egress).
   * **Scheduler**: Daily evaluation at `08:30` (`30 8 * * *`) and Sunday `09:00` (`0 9 * * 0`) digest inside `src/instrumentation.ts` (disabled in `DEMO_MODE`).
2. **`ascend-mcp` 2.0 & Scoped API Keys**:
   * Manage database-backed, SHA-256-hashed API keys (`asc_rd_...` / `asc_wr_...`, shown once at creation) with **`READ`** vs. **`WRITE`** scope and fail-closed `allowedOwnerIds` (`null` = all household owners; `[]` = zero owners). Also supports env keys `MCP_READ_KEY`, `MCP_WRITE_KEY`, and legacy `MCP_API_KEY`.
   * Includes an interactive **MCP Tool Catalog** explorer and copyable snippets for **Claude Desktop**, **Antigravity / Cursor**, and **Local Ollama** targeting `POST /api/mcp`. API key auth is disabled in `DEMO_MODE`.

