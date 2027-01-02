# Portfolio Rebalancer

The **Portfolio Rebalancer** (`/rebalancer`) is a strategic portfolio discipline engine designed to keep holdings aligned with your target policy, deploy new contributions cleanly, minimize unnecessary capital-gains taxes, and simulate lifecycle glide paths.

---

## 🎯 1. Core Capabilities

* **Rebalance Modes (`FULL` vs. `BUY_ONLY`)**: Rebalance via full Buys + Sells, or deploy **New Cash Inflow** exclusively into underweight assets without triggering taxable sales.
* **Target Dimensions (`TICKER` vs. `CATEGORY`)**: Define targets per individual ticker symbol or at the **Asset Class / Investment Type** level (distributing category trades pro-rata across underlying constituents).
* **Drift Tolerance Bands (`tolerancePercent`)**: Suppress micro-trades for positions sitting inside your acceptable percentage deadband (e.g., `±1.0%`), keeping portfolio turnover low.
* **Whole-Share vs. Fractional Sizing**: Toggle whole-share trade rounding (`BUY_ONLY` floors share counts to stay strictly within your cash budget; `SELL` never oversells held shares).
* **Tax-Aware Account Routing**: Suggests which brokerage accounts to execute trades in, prioritizing **Tax-Free** (`TFSA`, `Roth IRA`, `FHSA`, `PPF`, `NRE`) and **Tax-Deferred** (`RRSP`, `LIRA`, `RESP`, `401(k)`, `Traditional IRA`, `EPF`, `NPS`) containers ahead of **Taxable** accounts when selling, flagging taxable capital-gains warnings.
* **Saved Rebalance Profiles**: Save and switch between multiple named allocation strategies (`Default Portfolio` and custom scoped profiles) stored via `/api/rebalancer/profiles`.
* **Interactive Glide-Step Simulator**: Preview `+1Y` projected allocation weights based on annual drift adjustments and validate net-zero drift schedules.

---

## ⚙️ 2. Strategy Controls & Target Configuration

### Strategy Panel
1. **Saved Profiles Bar**: Switch active rebalance profiles, create/save new profiles, or bind Account Type / Investment Type filters and excluded symbols directly to a profile.
2. **Mode Switcher**:
   * **Full Rebalance (`FULL`)**: Generates `BUY` and `SELL` orders to match target weights strictly.
   * **Buy-Only (+ Cash Inflow) (`BUY_ONLY`)**: Enter a new deposit amount (`newCash`) and distribute cash proportionally across underweight targets (`unallocatedCash` tracks any whole-share remainder).
3. **Drift Tolerance Band (%)**: Holdings whose $|\Delta W_i| \le \text{tolerancePercent}$ remain **`HOLD`**, preventing unnecessary churn.
4. **Dimension Toggle (`Ticker Targets` vs. `Category Targets`)**: Switch between security-level targets and asset-class targets (`ETF`, `Equity`, `Fixed Income`, etc.).
5. **Whole Shares Toggle**: Floor fractional shares cleanly for brokerages without fractional order support.

### Configure Targets Modal
| Field | Description | Example |
| :--- | :--- | :--- |
| **Symbol / Category** | Security ticker (Yahoo search or current holdings) or Investment Type | `VTI`, `VXUS`, `BND` / `Equity` |
| **Target Percentage (%)** | Intended portfolio weight (total across active targets should equal `100.0%`; includes one-click **Normalize to 100%** and **Seed from Holdings**) | `60.0%`, `20.0%`, `20.0%` |
| **Yearly Drift Adjustment (%)** | *(Optional)* Annual target shift for lifecycle glide paths | `-1.0%` equities, `+1.0%` bonds |

---

## 📊 3. Layout, Drift Math, Summary Metrics & Visualizations

Ascend uses an **Execution-First Command Ribbon** layout (`/rebalancer`):
* **Strategy Command Ribbon**: Single-row bar housing **Mode** (`Full` / `Buy-Only` + inline cash deposit), **Scope** (`Ticker` / `Asset Type`), **Tolerance Band**, **Share Sizing** (`Fractional` / `Whole`), and an anchored **`Excluded`** symbols popover.
* **Compact KPI Strip**: Shows **Evaluated Portfolio Value**, **Drift & Turnover**, **Trade Volume**, and **Execution Progress**.
* **Yearly Contribution Room Strip**: Tracks per-owner net external inflows YTD + planned rebalance buys against configured account-type limits, flagging overlapping grace deadlines (e.g., RRSP `Mar 31`) and stale limits.
* **Execution Checklist (Above the Fold)**: Interactive Portfolio Drift Strip, inline `Weight vs. Target` bullet bars, filter tabs, and expandable tax- & limit-aware account routing.
* **Balanced 2-Up Visual Analytics**: Collapsible full-width panel displaying **Current vs. Target vs. Post-Trade** alongside **Drift & Tolerance Band** (plus a **5Y Glide Path** tab).
* **Slide-Over Target Studio Drawer**: Opens over the right side of the page without shifting the checklist layout.

Ascend evaluates portfolio weights in your selected display currency (`src/lib/rebalance-planner.ts`, `src/lib/rebalance-extensions.ts`, and `src/lib/contribution-limits.ts`):

1. **Current Weight ($W_{\text{current}}$)**:
   $$W_{\text{current}, i} = \left( \frac{V_{\text{asset}, i}}{V_{\text{total}}} \right) \times 100\%$$
2. **Drift Percentage ($\Delta W_i$) & Monetary Drift ($\Delta V_i$)**:
   $$\Delta W_i = W_{\text{current}, i} - W_{\text{target}, i}$$
   $$\Delta V_i = V_{\text{asset}, i} - (W_{\text{target}, i} \times V_{\text{total}})$$
3. **Summary Diagnostics**: Displays **Total Buy Value**, **Total Sell Value**, **Portfolio Turnover %**, **Max Absolute Drift**, **Out-of-Band Count**, **Execution Progress**, and **Unallocated Cash**.

---

## 🏦 4. Tax-Aware Account Routing, Contribution Limits & Auto-Spill

Account tax tiers (`Tax-Free`, `Tax-Deferred`, `Taxable`) and per-year contribution limits (with configurable contribution windows such as RRSP `Jan 1 – Mar 31` next year, US IRA `Apr 15`, India FY `Apr 1 – Mar 31`, or custom dates) are managed in **Settings → Master Data → Account Types**.

Ascend runs a portfolio-wide two-pass router (`allocatePlanAcrossAccounts`):
* **Pass 1 (Sells)**: Routes sells to **`Tax-Free`** → **`Tax-Deferred`** → **`Taxable`**, flagging **`Taxable Sale`** warnings when taxable liquidations occur and crediting same-account **Internal Sell Proceeds** (`$0` contribution room consumed).
* **Pass 2 (Buys)**: Consumes same-account internal proceeds first, then routes new contributions across **`Tax-Free`** → **`Tax-Deferred`** → **`Taxable`** while enforcing shared **per-owner yearly limits** (calculated from YTD net external inflows: `DEPOSIT` + `BUY` + `ADD` minus `DRIP`, reinvested dividends, `TRANSFER_IN`, and same-account sells). Excluded symbols still count against yearly room.
* **Auto-Spill Overflow**: When a tax-sheltered account hits its yearly limit, excess buys automatically spill into the next eligible active account in tax-priority order (even if it does not hold the ticker yet), showing a **`Cap Reached — Overflow Routed`** badge and exact **`Funding Source`** inside the expanded row.
* **Overlapping Grace Windows**: During Jan–Mar RRSP/IRA overlaps, contributions are attributed **FIFO** to the earliest expiring open window first.

---

## 🛩️ 5. Automated Lifecycle Glide Paths & Simulator

For target-date or age-based allocation policies (such as shifting `-1.0%` per year from equities into fixed income):
* **Glide-Step Simulator (`simulateGlideStep`)**: Preview your target allocation `+1Y` forward inside the UI before committing, with automatic net-drift validation (`netAnnualDrift !== 0` warning if additions and reductions don't balance to zero).
* **Scheduled Cron Adjuster (`/api/cron/glide-path-adjust`)**: Evaluates `TargetAllocation` records with `yearlyDriftAdjustment` and shifts targets atomically every 365 days (`Math.max(0, target + adjustment)`), syncing changes cleanly with saved rebalance profiles.

---

## 🔍 6. Scoped & Filtered Rebalancing

* **Filter by Investment Types & Account Types**: Rebalance inside a single tax wrapper (e.g., `TFSA` + `RRSP`) or asset class without affecting other accounts.
* **Exclude Symbols**: Exclude concentrated legacy positions or cash equivalents from target calculations (can be toggled directly per row or saved with a profile under `rebalancer_exclude_symbols`).

---

## 🧠 7. Wave 2 Enhancements (`W2.1` & `W2.2`)

* **Look-Through Target Scopes (`LOOKTHROUGH_GEO`, `LOOKTHROUGH_SECTOR`, `UNDERLYING_ASSET_CLASS`)**: Implemented in `src/lib/look-through-rebalancer.ts` using deterministic projected coordinate descent to align ETF + stock portfolios to underlying geographic, GICS sector, or equity/bond/cash sleeves using candidate execution tickers, isolating unattributed funds explicitly.
* **Single-Stock Concentration Guard**: Per-profile `concentrationCapEnabled` and `maxSingleStockPercent` (`2–50%`) detect combined direct + indirect ETF exposures (preserving dual-class shares separately), render breach banners, cap offending `BUY` trades, and allow per-row overrides.
* **Tracked Idle-Cash Attribution (`INTERNAL_CASH`)**: `GET /api/rebalancer` emits `idleCashByAccount` so `BUY_ONLY` deployments from already-funded `CASH_TRACKED` accounts receive an **`INTERNAL_CASH`** badge and deduct **`$0`** from annual contribution room.
* **30-Day Superficial / Wash-Sale Shield**: Queries active cooldowns from `/api/analytics/tax-alpha`, tags affected `BUY` tickets with a **`30-Day Shield`** badge, and provides a 1-click **`Swap to Proxy`** preview using user-customizable `TaxProxyPair` mappings.
* **Unvested Employer Equity Concentration Guard (`W3.1a`)**: Optional per-profile **`Include Unvested Employer Equity`** toggle (`RebalanceProfile.includeUnvestedEquity`, `?includeUnvestedEquity=true`) folds unvested RSU/ESPP/option pipeline values from `/instruments?tab=equity-comp` into `evaluateSingleStockConcentration` breach detection and displays **`+ Unvested`** breakdowns without altering liquid Net Worth.

