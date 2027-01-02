# Analysis & Reports

The **Analysis** module provides specialized analytical lenses to dissect asset allocation, ETF look-through exposure, benchmark outperformance, historical wealth accumulation, and individual holding lifecycles.

---

## 🧭 Sub-Modules Overview

1. **[Allocation Explorer (`/analysis/allocation`)](#1-allocation-analysis)**: Unified 6-dimension explorer featuring GICS sectors, an interactive **Choropleth World Map**, **Portfolio-Wide Underlying Holdings X-Ray**, and an inline unified **Holdings** table (`ConstituentsGrid`).
2. **[Asset Deep-Dive (`/analysis/[symbol]`)](#2-asset-deep-dive-analysissymbol)**: Individual security view with cost-basis average price overlay (`avgPriceHistory`), account distribution, side-by-side ETF **Geographic Exposure** & **Underlying Holdings** (`$` & `%`), and DRIP stats.
3. **[Benchmark Comparison (`/analysis/comparison`)](#3-benchmark-comparison)**: Normalized portfolio performance vs. system or custom user-defined market indices with top/bottom contributor leaderboards.
4. **[Wealth Evolution (`/analysis/evolution`)](#4-wealth-evolution-contributions--dividends)**: Nominal NAV curve, net investor capital inflows (excluding DRIPs), and dividend vs. DRIP cash-flow history.
5. **[FIRE Calculator (`/analysis/fire`)](FIRE-Calculator)**: Two-phase retirement modeling with saved profiles.

---

## 🍰 1. Allocation Analysis

Located at `/analysis/allocation`, this page visualizes portfolio exposure across six dimensions and feeds a unified, context-aware **Holdings** table.

### Dual-Layer Filtering Architecture
1. **Layer 1: Global Filters (`ReportFilters`)**:
   - Filter by **Investment Types** (Equity, ETF, Mutual Fund, Fixed Income, Crypto) and **Account Types** (TFSA, RRSP, Taxable, 401(k), etc.), persisted across sessions under `allocation_filters`.
2. **Layer 2: Interactive Cross-Filtering**:
   - Click any chart slice, country shape/list row, underlying stock, or legend entry to scope the **Holdings** table below.
   - Supports multi-dimension filtering via `Ctrl + Click` / `Cmd + Click` (automatically scaling X-Ray dollar exposure when narrowed by account or asset type).

### Unified Allocation Explorer (6 Dimensions)
A compact `tablist` switches cleanly across six analytical views without vertical clutter or mobile overflow:
1. **`Sector`** *(Default)*: Look-through GICS sector exposure combining direct stocks (e.g., `AAPL`) with underlying ETF sector weights (e.g., `XEQT.TO`, `VOO`).
2. **`Geography`** (`WorldAllocationMap`): Interactive **dark-to-bright choropleth world map** backed by Natural Earth geometries and small-market markers, paired with a synchronized, full-length country breakdown showing dollar amounts and portfolio percentages.
3. **`Holdings`** (`PortfolioHoldingsXRay`): Portfolio-wide **Underlying Stock X-Ray** combining direct equities and full ETF look-through weights (up to `15,000` disclosed positions per fund via direct **iShares**, **Vanguard**, **BMO**, **TD**, and **CIBC Asset Management** issuer adapters, preserving dual-class shares like `GOOG` vs. `GOOGL` separately). Summarizes Direct Equities, ETF Look-Through Equities, Fixed Income/Cash, and Unattributed Fund Value with instant search, pagination, and contributor drilling.
4. **`Asset Type`**: Asset class breakdown (`ETF`, `Equity`, `Crypto`, `Mutual Fund`, `Cash`).
5. **`Account Type`**: Tax-wrapper breakdown (`TFSA`, `RRSP`, `Taxable`, `Roth IRA`, etc.).
6. **`Account`**: Distribution across individual brokerage accounts and custodians.

---

### 🔬 Unified Scope Banner & Constituents Grid (`ConstituentsGrid`)

Instead of stacking duplicate drill-down tables on top of your portfolio positions, clicking any item across **all 6 tabs** transforms the single **Holdings** card in place (`src/lib/allocation-scope.ts`):

* **Inline Scope / X-Ray Banner**:
  * **X-Ray Tabs (`Sector`, `Geography`, `Holdings`)**: Displays the active `Portfolio X-Ray` badge, selected dimension title, total dollar exposure, `% of Portfolio`, `Clear Filter` button, and a **Direct Holdings vs. ETF Look-Through** split progress strip.
  * **Slice Tabs (`Asset Type`, `Account Type`, `Account`)**: Displays a matching `Portfolio Scope` banner with scoped dollar total, `% of Portfolio`, contextual description, and `Clear Filter` button.
* **Adaptive Grouped Table Columns**:
  * **X-Ray Mode**: Renders `Asset` (with `Direct Holding` / `ETF Look-Through` badge), a highlighted `{Title} Exposure Breakdown` group (`Weight`, `Exposure ($)`, `Share` bar), and compact `Current / Book` (with avg cost/price unit tooltip), `Day`, selected return period, `ALL`, and `XIRR / Div` columns — keeping all metrics visible on 2 clean lines without extra column toggles.
  * **Slice Mode**: Adds a highlighted `{Title} Share` progress column alongside `Book Value`, `Current Value`, `Day`, selected period, `ALL`, `Dividend`, and `XIRR`.
  * **Unfiltered Mode**: Shows the full portfolio valuation & return table plus active-vs-sold asset rollup (`Realized / Sold Assets`).
* **Context-Aware `Return Column` Switcher**:
  * **Unfiltered**: Offers all 5 selectors (`1W`, `1M`, `YTD`, `1Y`, `All` multi-column view).
  * **Filtered**: Hides the expanded `All` multi-column toggle (`1W`, `1M`, `YTD`, `1Y` only) to keep horizontal width crisp alongside X-Ray/Share columns.

---

## 🔍 2. Asset Deep-Dive (`/analysis/[symbol]`)

The individual symbol page provides complete lifecycle diagnostics for any security:

* **Hero & Summary KPI Strip**: Live market price, day change, position market value, cost basis (`Avg Purchase Price`), total shares held, unrealized/realized P&L, **Holding XIRR**, and a role-gated **Refresh** button (`ADMIN` / `EDITOR`) that triggers `POST /api/market-data/refresh` (`{ symbol, mode: 'full' }`) while preserving issuer look-through allocations & `topHoldings`, then broadcasts `MARKET_SYNCED` across open tabs and chart views.
* **Investment Horizon & Trading Stats**: Investment age, total activity count, cumulative brokerage fees, **DRIP Reinvested Shares & Amount**, and 52-week price range bar.
* **Interactive Cost Basis Overlay Chart (`StockChart`)**:
  * Daily price history (`1M`, `3M`, `6M`, `YTD`, `1Y`, `3Y`, `5Y`, `ALL`) with responsive skeleton loading (`SymbolSkeleton`) and automatic revalidation on `MARKET_SYNCED` events.
  * Overlays your historical **`Average Purchase Price (avgPriceHistory)`** step line so you can see exactly when your position traded above or below your cost basis.
  * Plots buy/sell/DRIP execution context directly alongside price action.
* **Account Distribution Breakdown**: Per-account share counts, market values, cost bases, and custodian platforms holding the symbol.
* **ETF Look-Through Breakdown (Sector, Geography & Underlying Holdings)**: Displays full normalized GICS sector mix alongside side-by-side **Geographic Exposure** (complete country list with both `$` valuation and `%` weight) and **Underlying Holdings** (searchable/scrollable ETF constituent table showing `$` and `%` weights fetched from direct-issuer adapters).
* **Dividend Intelligence**: Lifetime cash + reinvested dividends, declared forward rate/yield, and distribution history.
* **Filterable Symbol Ledger & CSV Export**: Filter chronological transactions by Activity Type, Account, or Platform and export directly to CSV.

---

## ⚖️ 3. Benchmark Comparison

Located at `/analysis/comparison`:
* **Dynamic Benchmark Selection**: Compare portfolio TWR against pre-seeded system indices (`^GSPC` S&P 500, `^IXIC` Nasdaq 100) or **custom benchmarks** added in **Settings > General** (e.g., `^GSPTSE`, `VTI`, `VT`).
* **Normalized Return Curve**: Both portfolio NAV and benchmark series normalize to `0.00%` at the start of the selected horizon (`1M`, `6M`, `YTD`, `1Y`, `2Y`, `3Y`, `5Y`, `ALL`).
* **Alpha & Performer Leaderboards**: Displays net excess return (alpha) alongside top and bottom contributing portfolio holdings over the exact comparison window.

---

## 📈 4. Wealth Evolution, Contributions & Dividends

Located at `/analysis/evolution`:
1. **Portfolio NAV Evolution Chart**: Nominal monetary portfolio valuation curve over time, aligned strictly with Dashboard live Net Worth on the terminal point and scoped by active Report Filters.
2. **Contribution Flow Chart (`ContributionChart`)**: Plots net additions vs. withdrawals across **Weekly**, **Monthly**, and **Yearly** intervals. First-class `DRIP` entries are cleanly excluded from fresh investor out-of-pocket contributions so savings rate calculations stay exact.
3. **Dividend Growth Chart (`DividendChart`)**: Tracks **Monthly** and **Yearly** passive distributions, distinguishing **Cash Dividends** from **`DRIP` Reinvested Dividends**.

---

## 🧩 5. ETF Overlap Matrix & Fee Consolidator (`W2.1`)

Located on the **`Overlap & Fees`** tab inside `/analysis/allocation` (`src/lib/etf-overlap.ts`, `src/components/EtfOverlapFeesTab.tsx`):
* **Pairwise Overlap Heatmap**: Uses dual-class-preserving identity clustering (`clusterBySecurityIdentity`) to compute $\sum \min(w_{A,i}, w_{B,i}) \times 100\%$ across every pair of held funds.
* **MER & 10-Year Fee Drag**: Computes weighted **Fund MER**, **Blended Portfolio MER**, annual dollar drag, and 10-year compounded drag, flagging consolidation candidates (`overlap >= 40%` and `|MER_A - MER_B| >= 0.08%`). Supports inline user overrides stored in `mer_overrides_v1` (also editable in **Settings > Tax & Benchmarks**).

---

## 🛡️ 6. Tax Alpha Center (`/analysis/tax-alpha`, `W2.2`)

Dedicated Analytics workspace with 4 focused tabs (`src/lib/tax-alpha.ts`, `src/lib/tax-packs.ts`, `/api/analytics/tax-alpha`, `/api/analytics/tax-packs`):
1. **TLH Scanner & Swap Simulator**: Scans `TAXABLE` open lots using per-owner capital gains rates (`Owner.marginalTaxRate` / `Owner.capitalGainsInclusion`), splits **Local Price vs. FX** P&L, supports a `10–100%` harvest slider, copyable 2-step manual checklists, and customizable proxy ETF pairs (`TaxProxyPair`).
2. **Household 30-Day Radar**: Flags `[-30, +30]` day wash-sale and CRA superficial-loss conflicts across all household accounts (anonymizing restricted spouse accounts and preventing unauthorized ticker enumeration), permanent registered-account denials, and upcoming ex-dividend `DRIP` hazards. Also powers non-blocking pre-trade alerts in `AddActivityForm`.
3. **Asset Location & FWT Leak Auditor**: Scores `(holding × account wrapper)` efficiency (`0–100`) and ranks annual Foreign Withholding Tax fixes across Canada (Treaty XXI `RRSP` vs. `TFSA` 15% IRS leak, Level-1 wrappers), US (Foreign Tax Credit placement), and India (debt slab & NRE/NRO awareness).
4. **Tax Filing Packs (`W3.3a`)**: Generates 1-click annual jurisdiction worksheets in statutory currency (`CAD`/`USD`/`INR`):
   * **Canada (`CA`)**: CRA Schedule 3 Capital Gains Worksheet (cross-account ACB, trade-date FX, superficial loss denials) + **CRA Form T1135 Specified Foreign Property Monitor** (excludes registered accounts and Canadian-domiciled funds via `fundDomicile !== 'CA'` and CAD-traded `.TO`/`.V`/`.NE`/`.CN` defaults; flags `NONE` / `PART_A_SIMPLIFIED` / `PART_B_DETAILED` against `C$100k`/`C$250k` with 12-month SVG threshold chart and country breakdown).
   * **United States (`US`)**: IRS Form 8949 / Schedule D lot-by-lot Short-Term (`<=365d`) vs. Long-Term (`>365d`) disposals grouped by Box (`A`/`B`/`D`/`E`) with Column `(g)` wash-sale adjustments (Code `W`) and exact `(d) - (e) + (g) = (h)` split conservation.
   * **India (`IN`)**: FY Apr–Mar per-demat FIFO Equity/MF STCG (`20%`), LTCG (`12.5%` with `₹1,25,000` annual exemption meter), Debt/ULIP slab gains, and dividend income summary.
   * **Exports**: Formula-injection-safe RFC-4180 CSV download (`?format=csv` with `nosniff` + `attachment` headers) and printable audit worksheet modal (`@media print`). Informational only; not tax advice.

---

## 📊 7. Institutional Risk Ratios, Blended Benchmarks & Brinson Attribution (`W2.3`)

Enhanced inside `/analysis/comparison` (`src/lib/risk-analytics.ts`, `src/lib/brinson-attribution.ts`, `POST /api/analytics/benchmark`):
* **Risk-Free Rate & 6-Tile Risk Ribbon**: Select `^IRX Auto` (cache/fallback `4.25%` in `DEMO_MODE` with zero egress), `BoC 3.25%`, or custom `%`. Displays **Sharpe**, **Sortino**, **Volatility (σ)** (flat weekends filtered), **Beta (β)**, **Jensen's Alpha**, and **Calmar Ratio** (plus Up/Down Capture) with plain-English `?` tooltips.
* **Underwater Drawdown Tab**: 4th chart tab plotting inverted portfolio vs. benchmark drawdown curves with Peak → Trough, weekday recovery time, and current drawdown summary.
* **Blended Custom Benchmarks**: Create 2–8 component weighted blends (e.g., `30% ^GSPTSE + 50% ^GSPC + 20% XBB.TO`) via the **`+ Custom Blend`** modal (`ADMIN`/`EDITOR`).
* **Brinson-Fachler Return Attribution**: Decomposes active return (`Allocation` + `Selection` + `FX Effect`) across **Sector** and **Geography** using transparent ETF look-through proxies (`^GSPC → SPY`, `^GSPTSE → XIC.TO`, `^IXIC → QQQ`, `^NSEI → NIFTYBEES.NS`).

---

## 🧩 8. Instruments Hub (`/instruments`, `W3.1`)

Unified 3-tab hub (legacy `/equity-comp` redirects to `/instruments?tab=equity-comp`):
1. **Employer Equity Comp (`?tab=equity-comp`)**: RSU vesting schedules, ESPP lookback discount (`min(start, fmv) × (1 - discount)`), and ISO/NSO spreads (`src/lib/equity-comp.ts`). Features an 8-quarter interactive SVG waterfall, debounced Sell-to-Cover & share-price simulator, **Post Vest to Ledger** dry-run preview & idempotent atomic ledger posting (`importHash`), and live unvested exposure cross-checked against `/rebalancer`.
2. **Fixed-Income Ladder (`?tab=fixed-income`)**: Tracks `GIC`, `FD`, `TBILL` (discount-to-face compound EAY), `BOND` (pull-to-par redemption), `PPF`, `EPF`, and `SGB` (`src/lib/fixed-income.ts`). Computes exact day-count accrued interest (`ACT/365` CA/IN, `ACT/ACT`/`30/360` US), convergent YTM, `12M` / `24M` / `60M` cash-flow ladder buckets, region filters (`ALL`/`CA`/`US`/`IN`), and tax-wrapper badges.
3. **Equity Options Wheel (`?tab=options`)**: Tracks Covered Calls & Cash-Secured Puts (`src/lib/options-wheel.ts`) with DTE/moneyness status, collateral, annualized wheel yield, win rate, `Close`/`Expire`/`Roll` lifecycle actions, and **CRA IT-479R / IRS Pub. 550 assignment cost-basis folding** (`dryRun` preview + idempotent `BUY`/`SELL` activity write).

---

## 🎲 9. Stochastic FIRE 2.0 & Tax-Bracket Decumulation Lab (`/analysis/fire`, `W3.2`)

Expands `/analysis/fire` into 3 accessible modes (`src/lib/fire-montecarlo.ts`, `POST /api/analytics/fire/simulate`) while preserving classic **Deterministic** projections and saved `fire_profiles_v1` (`params.stochasticConfig`):
* **10,000-Path Moving-Block Bootstrap Monte Carlo & Historical Crash Regimes**: Embedded 1926–2026 annual equity, bond, and CPI cohorts (zero external API calls, seeded Mulberry32 PRNG) supporting `bootstrap`, `1966` Stagflation, `1973` High Inflation, `2000` Dot-Com + GFC, and `2022` Bond+Equity Shock.
* **4 Dynamic Guardrails & Multi-Stream Lifecycle Cashflows**: `STATIC_SWR`, `GUYTON_KLINGER` (`±20%/±10%`), `VPW`, and `CAPE_FLOOR_CEILING`, paired with toggleable inflows/outflows and optional W3.1 RSU vesting windfalls.
* **Tax-Container Drawdown Sequencing**: Auto-calibrates live owner-scoped equity vs. fixed-income mix (including W3.1 `FixedIncomeInstrument` balances) and `TAXABLE`/`TAX_DEFERRED`/`TAX_FREE` containers; simulates `TAXABLE_FIRST`, `RRSP_MELTDOWN`, and `PRO_RATA` baselines with mandatory **Age-71 RRIF (CA)** and **Age-73 RMD (US)** tables.

