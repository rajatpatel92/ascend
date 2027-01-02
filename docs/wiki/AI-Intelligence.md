# MCP Integration (`ascend-mcp`)

Ascend integrates with external AI assistants and automation agents via the standalone **Model Context Protocol (MCP)** server (**`ascend-mcp`**), keeping your self-hosted Ascend web app completely free of built-in third-party LLM dependencies.

> [!NOTE]
> The legacy in-app AI chat interface (`/ai-analysis`) and built-in LLM provider settings were retired in favor of `ascend-mcp`. This ensures Ascend itself never transmits portfolio telemetry to external AI APIs while letting you connect any MCP-compatible client you choose under explicit API-key control.

---

## 🌐 1. How `ascend-mcp` Works

```
┌───────────────────────────────┐
│       AI Agent / Client       │
│  (Claude Desktop, Antigravity)│
└───────────────┬───────────────┘
                │ JSON-RPC (stdio)
                ▼
┌───────────────────────────────┐
│          ascend-mcp           │
│     (MCP Server Interface)    │
└───────────────┬───────────────┘
                │ REST API (x-api-key: MCP_API_KEY)
                ▼
┌───────────────────────────────┐
│       Ascend Application      │
│  (Next.js App / PostgreSQL)   │
└───────────────────────────────┘
```

### Security & Programmatic Authentication (`ascend-mcp` 2.0)
* **Scoped Env & DB API Keys**: Configure `MCP_READ_KEY` (recommended read-only), `MCP_WRITE_KEY` (read-write), legacy `MCP_API_KEY`, or issue owner-scoped SHA-256-hashed database keys (`asc_rd_...` / `asc_wr_...`) inside **Settings → Alerts & MCP** (`/settings/sentinel`). Plaintext DB tokens are displayed once at creation; API keys are disabled in `DEMO_MODE`.
* **Timing-Safe Validation & Fail-Closed RBAC**: Incoming `Authorization: Bearer <key>` or `x-api-key` headers are checked via **`crypto.timingSafeEqual`** (`safeCompare` in `src/lib/api-auth.ts`). `READ` keys cannot call `WRITE` routes or `add_activity` (returns JSON-RPC `-32003` Forbidden), and `allowedOwnerIds` fail closed (`[]` grants zero owner access; `null` grants all household owners).
* **Built-In Streamable HTTP Endpoint (`/api/mcp`)**: Connect any HTTP MCP client directly to `POST /api/mcp` (JSON-RPC 2.0: `initialize`, `notifications/initialized`, `tools/list`, `tools/call`) with zero external LLM dependencies.

---

## 🛠️ 2. Tools Exposed by `ascend-mcp` 2.0

### Core Ledger & Portfolio Tools
| Tool Name | Scope | Key Parameters | Purpose |
| :--- | :---: | :--- | :--- |
| `get_holdings` | `READ` | `currency`, `ownerId` | Consolidated active holdings, quantities, prices, market values, and weights. |
| `get_accounts` | `READ` | `ownerId` | Scoped brokerage accounts, tax container types, currencies, and active status. |
| `add_activity` | `WRITE` | `symbol`, `type`, `date`, `quantity`, `price`, `accountId` | Logs a validated transaction (`BUY`/`SELL`/`DIVIDEND`/`DRIP`/`FEE`/`DEPOSIT`/`WITHDRAWAL`). Restricted `WRITE` keys must pass an accessible `accountId`. |

### 10 Analytical Decision Tools (`READ` Scope)
| Tool Name | Key Parameters | Purpose |
| :--- | :--- | :--- |
| `get_tax_lots` | `symbol?`, `ownerId?`, `accountId?` | Open tax lots and trade-date FX ACB / FIFO / HIFO / LIFO cost basis. |
| `scan_tax_loss_harvest_candidates` | `ownerId?`, `minLoss?`, `currency?` | Taxable unrealized loss candidates with Local vs. FX split and proxy ETF pairs. |
| `check_wash_sale_window` | `symbol`, `date?`, `ownerId?` | Checks household `[-30, +30]` day wash/superficial-loss hazards and safe re-buy date. |
| `get_lookthrough_overlap` | `currency?`, `ownerId?` | Pairwise ETF overlap heatmap, blended MER, and 10-year fee drag. |
| `audit_fwt_and_fee_drag` | `ownerId?`, `currency?` | Account placement efficiency score (`0–100`) and annual FWT leak fixes. |
| `simulate_rebalance_plan` | `dimension`, `newCash?`, `currency?`, `ownerId?` | Dry-run rebalance plan across Ticker, Category, or Look-Through X-Ray scopes. |
| `get_fx_return_attribution` | `symbol?`, `ownerId?`, `currency?` | Scoped Local Equity vs. FX return attribution derived strictly from authorized holdings. |
| `get_upcoming_vests_and_maturities` | `days?`, `ownerId?` | Scoped RSU/ESPP/option vests, Fixed-Income maturities, and option expiries. |
| `run_fire_montecarlo` | `guardrail?`, `regime?`, `drawdownOrder?`, `ownerId?` | Runs the 10,000-path block-bootstrap Monte Carlo & tax-bracket decumulation engine. |
| `generate_tax_summary` | `jurisdiction`, `taxYear`, `ownerId?` | Generates CRA Schedule 3 / Form T1135, IRS Form 8949, or India FY Apr–Mar tax summaries. |

---

## 💬 3. Example Agent Workflows

With `ascend-mcp` 2.0 connected to your preferred assistant, you can ask natural-language questions backed by live scoped queries:
* *"Check whether I crossed the C$100k CRA T1135 threshold in 2026 and list any superficial loss denials."*
* *"Which RSUs vest and GICs mature over the next 90 days?"*
* *"Run a 10,000-path Guyton-Klinger stress test under the 2000 Dot-Com + GFC crash regime."*
* *"Is it safe to buy VUN.TO today across all household accounts?"*

---

## 🔌 4. Connecting an MCP Client

Copy ready-to-use snippets directly from **Settings → Alerts & MCP → `ascend-mcp` 2.0 & Scoped Keys** (`/settings/sentinel`), or configure an HTTP MCP client manually:

```json
{
  "mcpServers": {
    "ascend": {
      "url": "http://localhost:3000/api/mcp",
      "headers": {
        "Authorization": "Bearer asc_rd_YOUR_SCOPED_KEY"
      }
    }
  }
}
```

