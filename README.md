# KoshX — Self-Hosted Indian Family Wealth, Investment & Tax OS

[![CI & GHCR](https://github.com/mehulboricha/KoshX/actions/workflows/docker-ghcr.yml/badge.svg)](https://github.com/mehulboricha/KoshX/actions/workflows/docker-ghcr.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)
[![Docker Multi-Arch](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-2496ED.svg?logo=docker&logoColor=white)](docker-compose.ghcr.yml)
[![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB.svg?logo=python&logoColor=white)](backend/pyproject.toml)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-000000.svg?logo=nextdotjs&logoColor=white)](frontend/package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

KoshX is a **self-hosted, privacy-first, multi-user Progressive Web App (PWA)** designed specifically for Indian family wealth tracking, exact FIFO portfolio analytics, March 31 financial-year net worth snapshots, and Indian income tax planning.

Built with **FastAPI + SQLAlchemy 2.0 (async) + SQLite (WAL mode)** on the backend and **Next.js (App Router, TypeScript) + Tailwind CSS + Apache ECharts + TanStack Table** on the frontend, KoshX combines consumer-grade UI polish with spreadsheet-grade financial and tax accuracy.

---

## Screenshots

### Master Dashboard & Family Analytics
| Master Net Worth Dashboard | Family Summary, PAN XIRR & Action Center | Multi-User Sign In & 2FA |
| :---: | :---: | :---: |
| ![Master Dashboard](docs/screenshots/02-dashboard.png) | ![Family Portfolio & Smart Action Center](docs/screenshots/03-dashboard-family-actions.png) | ![Sign In](docs/screenshots/01-login.png) |

### Mutual Funds, Grouping & LTCG Harvesting
| Consolidated Holdings & CAS Importer | Scheme Deep-Dive & Benchmark PME | LTCG Tax Harvesting Workbench |
| :---: | :---: | :---: |
| ![Mutual Funds Ledger](docs/screenshots/04-mutual-funds.png) | ![Scheme Deep-Dive & PME](docs/screenshots/05-mf-deep-dive-pme.png) | ![LTCG Harvesting](docs/screenshots/09-ltcg-harvesting.png) |

### Mutual Fund Research & Quant Lab
| AMFI Screener & Quant Score | Quant Factsheet & Rolling Returns | Multi-Fund Comparator & Correlation |
| :---: | :---: | :---: |
| ![MF Screener](docs/screenshots/06-mf-explore-screener.png) | ![Quant Factsheet](docs/screenshots/07-mf-explore-factsheet.png) | ![Fund Comparator](docs/screenshots/08-mf-explore-compare.png) |

### Gold, Banking, FDs, NPS & Loans
| Gold (SGB, Physical & ETFs) | Bank Accounts & FY Balances | Fixed Deposits, RD & PPF |
| :---: | :---: | :---: |
| ![Gold](docs/screenshots/10-gold-sgb.png) | ![Bank Accounts](docs/screenshots/11-bank-accounts.png) | ![Fixed Deposits & PPF](docs/screenshots/12-fixed-deposits.png) |

| NPS Statement & Tier Tracker | Loans & Prepayment Simulator | FY-Wise Wealth Matrix |
| :---: | :---: | :---: |
| ![NPS Tracker](docs/screenshots/13-nps-tracker.png) | ![Loans & Simulator](docs/screenshots/14-loans-simulator.png) | ![FY-Wise Wealth](docs/screenshots/15-fy-snapshots.png) |

### Tax Center, Recurring Incomes & Wealth Calculators
| Indian Income Tax Center | Recurring Incomes & Tax Integration | SWP vs. Loan & Home vs. Rent |
| :---: | :---: | :---: |
| ![Tax Center](docs/screenshots/16-tax-center.png) | ![Recurring Incomes](docs/screenshots/19-recurring-incomes.png) | ![Home vs. Rent](docs/screenshots/18-calculators-buy-vs-rent.png) |

### Credit Cards ("Cards"), Vehicles ("Garage"), Insurance & Alerts
| Credit Cards Hub & Waiver Pacing | Vehicles Garage & Quick Refuel | Standalone Insurance Vault |
| :---: | :---: | :---: |
| ![Credit Cards Hub](docs/screenshots/20-credit-cards.png) | ![Vehicles Garage](docs/screenshots/22-vehicles-garage.png) | ![Insurance Vault](docs/screenshots/24-insurance.png) |

| Unified Alerts Center | Card Detail & Monthly Ledger | Vehicle Workspace & Service Intervals |
| :---: | :---: | :---: |
| ![Unified Alerts Center](docs/screenshots/25-alerts.png) | ![Card Detail Ledger](docs/screenshots/21-credit-card-detail.png) | ![Vehicle Workspace](docs/screenshots/23-vehicle-detail.png) |

### Mobile PWA (`390×844`)
<p align="center">
  <img src="docs/screenshots/mobile-dashboard.png" alt="Mobile Dashboard" width="210" />
  <img src="docs/screenshots/mobile-alerts.png" alt="Mobile Alerts" width="210" />
  <img src="docs/screenshots/mobile-mf.png" alt="Mobile Mutual Funds" width="210" />
  <img src="docs/screenshots/mobile-garage.png" alt="Mobile Garage" width="210" />
</p>

---

## Core Engineering Rules & Precision

- **Strict `en-IN` & `Asia/Kolkata` Conventions:** Native Indian numbering (`₹12,34,567`, compact `₹1.25 Cr` / `₹45.2 L`), `DD-MM-YYYY` calendar formatting, IST timestamps, and Indian Financial Years (`April 1 – March 31`, e.g., `FY 2025-26`).
- **Last Observation Carried Forward (LOCF) Pricing:** Every historical and FY-end valuation resolves the most recent market price where `price_date <= eval_date` (handling weekends, market holidays, and March 31 cutoffs cleanly).
- **Strict FIFO Lot Matching:** Mutual Fund, Gold ETF, and Direct Equity redemptions, switch-outs, mergers, and reversals deplete open purchase lots strictly FIFO per `(holder_id, asset_id, folio)`. Stock splits preserve original acquisition dates across lots.
- **Custom XIRR Engine:** Newton-Raphson solver with automatic Brent/bisection fallback when cash flows diverge, handling scheme-level, PAN-level, SGB coupon-adjusted, simple NPS, and consolidated portfolio returns.
- **Exact Anniversary & Indian Tax Classification:**
  - Equity LTCG requires **strictly more than 12 calendar months** (`relativedelta(months=12) < eval_date`); selling on the exact anniversary is treated as STCG.
  - Supports January 31, 2018 equity grandfathering (Sec 112A), post-Jul 23, 2024 holding-period rules, and Sec 50AA debt vs. overseas/gold FoF classification (`FY 2025-26` carve-out).
- **CAS Precision Rules:** Supports configurable cash-flow sign rules, computes missing `DIVIDEND_REINVEST` amounts as `abs(units) * abs(nav)`, folds CAS `STAMP_DUTY_TAX` (0.005%) into matching purchase `charges`, handles `SEGREGATION` side-pockets and merger switches, and recovers gross IDCW dividends before 10% TDS.
- **Versioned FY Tax Rules (`fy_tax_rules`):** Zero hardcoded tax slabs—Old & New Regime slabs, standard deductions, Sec 87A rebates, capital gains rates, and 4% Health & Education Cess are versioned by Financial Year and editable after Union Budgets.

---

## Module Highlights

### 1. Master Net Worth & Family Dashboard (`/`)
- **Global Context Bar & 4K Layout:** Responsive layout expanding cleanly up to `1840px` on 4K displays without changing 13" laptop sizing; switch between **Consolidated Family** or individual **PAN Holders**, toggle **Liquid vs. Total Net Worth**, activate **Privacy Mode** (blurs `₹` amounts, Gold grams/weights, and MF/NPS units across all views), and toggle dark/light themes. All filter/chart preferences persist per user in PostgreSQL/SQLite (`ui_preferences`) with instant local caching.
- **KPI Strip with 1D Changes:** Net Worth, Invested vs. Current Value (with **1D Mark-to-Market P&L `₹` & `%`**), Portfolio XIRR (Current / All-Time with **1D XIRR shift** & Absolute Return), and Liquid Emergency Fund Runway (months).
- **Interactive Stacked Net Worth & PAN Timelines:** Apache ECharts stacked area & per-PAN curves powered by `daily_valuation_cache` (with per-pair LOCF carry-forward across sparse dates), persisted `1M`, `6M`, `1Y`, `3Y`, `5Y`, and `ALL` range filters, **Window Change & Window XIRR** badges, Invested Cost overlays, and live **Selected PAN(s) Combined Net Worth & XIRR** computed directly as you check/uncheck PANs in the legend.
- **Asset Allocation & Rebalancing:** Current vs. Target allocation breakdown across Equity, Debt, Gold, and Cash/Fixed Income with exact `₹` rebalance suggestions.
- **Family Portfolio Summary & Unified Alerts Center (`/alerts`):** Per-PAN summary grid (inline renameable) plus a dedicated **Alerts & Action Center (`/alerts`)** with header unread badge, **Active / Snoozed (`7d`/`30d`) / Read** tabs, configurable Alert Lead Windows, inline Quick-Action modals (*Renew Policy*, *Update PUC*, *Update Odo*), and automated alerts for Insurance expiries, Vehicle PUC/FASTag/Predictive Service intervals, Credit Card fee waivers, FD maturities, DICGC `₹5L` concentration, SGB 5Y windows, upcoming LTCG lots, Advance Tax, and Missing Nominees.
- **LAN-Only / WAN-Down Resilience & Native PWA:** Built-in WAN circuit breaker keeps 100% of local portfolio, cards, garage, insurance, CAS imports, and backups working at full speed when Internet is down (`LAN Only · Internet Offline` indicator), backed by multi-layer caching (client IndexedDB + awaited mutation invalidation + `If-None-Match` ETag `304` + offline stale-read fallback + server singleflight & domain epochs across all major modules), `sw.js` precached offline shell & update toast, App Badging, `⌘K` quick actions, and `IntersectionObserver` chart lazy-mounting.

### 2. Mutual Funds, Consolidated Grouping & LTCG Harvesting (`/mutual-funds`, `/mutual-funds/harvesting`)
- **Async CAMS / KFintech CAS Import:** Upload PDF (with password), JSON, or CSV statements with live progress tracking, deduplication across re-uploads, consensus PAN holder naming (custom UI edits always take precedence), and automatic valuation/AMFI backfill.
- **Consolidated Scheme Grouping & Ledger:** In Consolidated Family View, schemes held across multiple PANs or folios group under a single expandable parent scheme row showing unified units, invested cost, market value, portfolio weight, and combined XIRR, expanding to individual PAN/folio rows.
- **Scheme Deep-Dive (`/mutual-funds/[assetId]`):**
  - Historical **Invested Cost vs. Market Value** curve with `1M`–`ALL` timeframe slices, dynamic **Window Change & Window XIRR** badges, and optional SIP/redemption/IDCW event markers.
  - **NAV vs. Benchmark** chart (Nifty 50 `^NSEI` / Nifty 500 `^CRSLDX` / Sensex `^BSESN`) supporting **Growth counterpart NAV mapping** for IDCW schemes so benchmark comparisons remain apples-to-apples.
  - **Public Market Equivalent (PME) & Deep-Dive Navigation:** Match exact scheme cash flows against benchmark indices, inspect open FIFO lots, run a live **What-If Withdrawal Tax Estimator** (units or `₹` to STCG/LTCG preview), and jump straight to the fund's Research page via **Switch to MF Research**.
- **LTCG Tax Harvesting Workbench:** Identifies strictly eligible `> 12 month` units against annual LTCG exemption headroom alongside an **Upcoming LTCG Calendar** (`30–60` days).

### 3. Mutual Fund Research & Quant Lab (`/mutual-funds/explore`)
- **All-India AMFI & Kuvera Screener:** Filter 14,500+ AMFI schemes by Broad/SEBI sub-category, AMC, Plan (`Direct` / `Regular`), Option (`Growth` / `IDCW`), Watchlist, or **My Current Holdings** (synced with top-bar PAN scope), with deep-linkable URL query state across tabs and scheme pages.
- **Async Viewport Quant Enrichment:** Visible and filtered schemes automatically queue background quant scoring (`TER`, `AUM`, `Fund Manager`, `Volatility`, `KoshX Quant Score`) cached with a **30-day** staleness interval so browsing stays responsive.
- **Quant Factsheet, Peer Discovery & Holdings Link:** Full scheme factsheet with `1Y/3Y/5Y` rolling return distributions vs. benchmark, `Sharpe`, `Sortino`, `Alpha`, `Beta`, `Max Drawdown`, `Capture Ratios`, **IDCW Payout Sustainability Analysis** (payout frequency, payout `%` of NAV, annual yield consistency), underlying **Stock & Sector Holdings**, **Portfolio Overlap `%`** against existing holdings, **Top Funds in Same Category** with one-click `+ Compare`, and a **Switch to Portfolio Holding** shortcut when you hold the scheme.
- **Multi-Fund Comparator & Historical SIP Backtester:** Compare up to 4 schemes side by side with human-readable fund names across **Selected Funds**, **Return Correlation & Stock Overlap Matrix**, **Your Current Portfolio Correlation Matrix**, and normalized performance curves, or backtest historical **Lumpsum / Step-Up SIP** cash flows on real NAV history.

### 4. Gold (`/gold`)
- **Unified Gold Valuation & Combined XIRR:** Consolidated 24K-equivalent grams, Total Invested vs. Valuation (`₹` & `%`), and **Combined Gold Portfolio XIRR** plus SGB, Physical Gold, and Gold ETF segment XIRRs.
- **IBJA 999 vs. My Portfolio Curve (`1M`–`ALL`):** Toggle between **IBJA 999 Rate (`₹/g`)** (with Window Return & CAGR) and **My Portfolio Value vs. Invested Cost** (`1M`, `3M`, `6M`, `1Y`, `3Y`, `5Y`, `ALL`) with Window XIRR (preferences saved per user).
- **Sovereign Gold Bonds (SGB), Physical Gold & ETFs:** Tracks SGB issue date/price, online subscription discount, semi-annual/quarterly `2.5% p.a.` coupons, 5-year exit eligibility, 8-year tax-free maturity, **True SGB XIRR**, 24K/22K/18K purity & making charges, historical IBJA 999 backfill, and Yahoo Finance ETF NAVs (`HDFCGOLD.NS`).

### 5. Bank Accounts, Fixed Deposits, PPF/EPF & NPS
- **Bank Accounts (`/bank-accounts`):** Per-PAN current balance management with a dedicated **March 31 Preceding FYs Grid** for clean historical FY-end net worth reconciliation.
- **Fixed Deposits & PPF/EPF (`/fixed-deposits`):** Supports Regular FD (Cumulative, Monthly/Quarterly/Annual Payout), Recurring Deposits (RD), Tax-Saver FDs, accrued interest compounding, post-tax effective yield by slab, DICGC `₹5L` per-bank exposure checks, and PPF/EPF ledger & lock-in tracking.
- **NPS Simple & Tier Tracker (`/nps`):** Track contributions and periodic statement valuations per PRAN with automatic XIRR solving and projected live growth curve between statement dates, plus full edit/delete support.

### 6. Loans, Financial Goals & Strategy Calculators
- **Loans & Liabilities (`/loans`):** Home/Car/Personal loans supporting broken-period first EMI handling, floating interest rate history, part-prepayments, full month-by-month amortization schedule, and an interactive **Prepayment & Step-Up Simulator** showing interest & tenure saved.
- **Goals (`/goals`):** Allocate mutual fund folios, FDs, SGBs, PPF/EPF, or bank accounts toward family goals with funded vs. target progress.
- **Wealth & Strategy Calculators (`/calculators`):** Dedicated suite for **Lumpsum**, **SIP (+ Lumpsum)**, **SWP (with exportable monthly ledger)**, **IDCW vs. Growth**, **Loan EMI**, **SWP vs. Loan Strategy Comparator** (post-tax corpus retention vs. borrowing cost), and **Buying a Home (via Loan) vs. Renting** (down payment, stamp duty, Sec 24(b) deduction, rent escalation, surplus investing parity, post-exit LTCG/brokerage, inflation-adjusted real wealth, and break-even appreciation rate).

### 7. FY-Wise Wealth (`/fy-snapshots`), Nominees (`/nominees`), Recurring Incomes (`/tax/recurring-incomes`) & Tax Center (`/tax`)
- **FY-Wise Wealth Matrix & XIRR INR Returns:** Year-by-year March 31 portfolio & net worth snapshots (consolidated and per-PAN) using strict March 31 LOCF prices/balances, YoY growth (`₹` & `%`), fresh capital vs. market gain attribution, benchmark Nifty 50 / Sensex / India CPI context, and an **XIRR-Implied Portfolio Return (INR)** card (`1Y`, `3Y`, `5Y`, `7Y` default, `All Time`) showing Avg Annual (`₹/yr`) & Avg Monthly (`₹/mo`) returns.
- **Recurring Incomes (`/tax/recurring-incomes`):** Configure recurring Rent, Pension, Salary & Other income streams (Monthly/Quarterly/Half-Yearly/Annual with optional end dates) that prorate cleanly per FY and auto-feed into Tax Center (including 30% Sec 24(a) standard deduction on Rent).
- **Capital Gains & Dividend Matrix:** Pivot matrix (`FY × Holder`) covering Equity STCG/LTCG, Debt/Sec 50AA STCG/LTCG, and gross IDCW dividends with trade-level drilldown and CSV export.
- **Income Tax Calculator & Ledger:** Auto-aggregates Capital Gains, IDCW, SGB interest, and FD interest alongside manual inputs (Salary, Pension, Rental with 30% Std Deduction & Sec 24b, Savings Interest with auto `80TTA/80TTB`, Old Regime deductions, brought-forward losses) for side-by-side **Old vs. New Regime** comparisons, **Advance Tax Milestone Tracking** (`15% / 45% / 75% / 100%`), and a **Taxes Paid Ledger** (`TDS / TCS / Advance / Self-Assessment`).
- **Nominee Registry:** Cross-asset audit highlighting missing nominations across bank accounts, folios, FDs, PPF/EPF, and SGBs with active/exited filtering and inline editing.

### 8. Multi-User Security, 2FA & Administration (`/manage`, `/settings`, `/login`)
- **Cookie-Session Auth & Role Access:** Secure `PBKDF2-SHA256` password hashing (`600,000` iterations), HttpOnly signed session cookies, login IP/account rate limiting, and full user data isolation across holders, assets ledger, goals, and exports.
- **Google Authenticator (TOTP 2FA):** Per-user QR provisioning, single-use recovery backup codes, and Admin 2FA reset.
- **Admin Console (`/manage`):** Unified admin workspace (`/users` redirects to `/manage?tab=users`) to create/edit/enable/disable users, **Impersonate** any user without their password/2FA to inspect their view, configure **Audit & Sync Log Retention** (`30/90/180/365` days or Keep Forever), manage **SQLite/JSON Backups**, generate **2-Tier Local PKI HTTPS Certs** & toggle **HTTPS-Only**, and monitor **Price Sync Logs**.
- **Shared Market Price Sync, Configurable Gzipped Backups & Storage Diagnostics:** Background APScheduler nightly sync (`23:00 IST`) + shared market price cache with 30-minute multi-user cooldown across `mfapi.in`, AMFI, Yahoo Finance, and IBJA 999. Configurable automated SQLite `.db.gz` backups (Daily / Weekly / Every N Hours, default `23:15 IST`, with automatic `PRAGMA integrity_check` verification, independent `00:15 IST` configurable `audit_logs`/`sync_logs` pruning, and on-demand `Run Backup Now` / `Verify Latest`), Admin Storage Diagnostics (`Optimize & Trim Cache`), per-user JSON export/import/delete (`/api/system/export/my-data`), and full Admin JSON/SQLite backup & restore.
- **Quick Navigation (`⌘K` / `Ctrl+K`):** Global Command Palette for instant keyboard navigation across all wealth, tax, calculator, card, and vehicle pages.

### 9. Credit Cards ("Cards" — `/credit-cards`), Vehicles ("Garage" — `/vehicles`) & Insurance Vault (`/insurance`)
- **Strictly Isolated Modules:** All three modules live outside Net Worth, Assets, Liabilities, FY Snapshots, and Tax calculations while sharing KoshX's theme, `en-IN` formatting, Privacy Mode blur, and backup/restore pipeline.
- **Credit Cards (`/credit-cards`, `/credit-cards/[id]`):** Track Active vs. Closed cards (`•••• 4860`), 45-day upcoming renewal/waiver alert strip, renewal cycles & monthly spend pacing (`"Spend ₹X/mo for next N mo to waive ₹Y fee"`), dual reward currencies (Points + Secondary Coins + Cashback), friend giveaway deductions, annual fee + 18% GST net ARR %, point devaluation history, spend milestones, a **Quick-Log Month Matrix** across all active cards, Net ARR leaderboard, and CSV summary export / dry-run import.
- **Vehicles Garage (`/vehicles`, `/vehicles/[id]`):** Multi-vehicle cards + **Quick Refuel** with a live **2-of-3 Fuel Calculator** (`ROUND_HALF_UP`), deterministic tank-to-tank mileage accumulation across partial fills, weighted Yearly / Indian FY / All-Time `km/L` summaries, FASTag & annual passes, parent-child Service Visits with negative discount/claim lines, customizable per-user Service Components, **PUC expiry tracking, manual `current_odometer`, rolling `km/day` & predictive service interval rules** (alerting on time OR estimated km—whichever arrives first), Linked Motor Insurance card, Accessories, Shared Trip Recoveries (Gross vs. Net `₹/km`), Expense Breakdown chart, service-history CSV export, and pinned/tagged Notes.
- **Standalone Insurance Vault (`/insurance`):** Track Health, Term Life, Motor, Home, and Family policies with Active/Archived tabs, Privacy-blurred cover & annualized premium KPIs, 1-click **Renew Policy** (with renewal history), two-way **Motor Insurance ↔ Vehicle** linking, nominee visibility in `/nominees`, and CSV export.

---

## Quick Start

### First-Run Setup (Fresh Docker / Database Deployment)
On a brand-new empty database, KoshX has **zero hardcoded admin credentials**:
1. **Initialize Admin:** Open `http://localhost:8001` — KoshX automatically opens the **Initialize KoshX Admin** setup screen where you create your primary administrator account (Name, Username or Email, and Password), then enable **2FA** and your **6-digit App PIN Lock** under **Settings**.
2. **Pre-Populated Demo Account:** Sign in anytime with username `demo` / password `demo` *(loaded with multi-PAN family sample data, historical price curves, MFs, SGB, Physical Gold, ETF, NPS, FDs, PPF, Home Loan, and Tax history)*

---

### Option A: Quickest Install with Pre-Built Docker Images (No Git or Build Required)

Works out-of-the-box on **Raspberry Pi 4/5 (`arm64`)**, **Linux (`amd64`/`arm64`)**, **macOS**, and **Windows (Docker Desktop)** using pre-built images from GitHub Container Registry (`ghcr.io/mehulboricha/koshx-backend:latest` and `ghcr.io/mehulboricha/koshx-frontend:latest`).

#### 1. Download the Compose file and start KoshX
```bash
mkdir koshx && cd koshx
curl -fsSL https://raw.githubusercontent.com/mehulboricha/KoshX/main/docker-compose.ghcr.yml -o compose.yml
docker compose up -d
```

#### 2. Open KoshX in your browser
- **App URL:** `http://localhost:8001` (HTTP) or `https://localhost:8002` (HTTPS PWA — download the Root CA from `/login` or **Manage → HTTPS / TLS**)
- **Admin Setup:** Complete the **Initialize KoshX Admin** form on first visit, then enable 2FA and 6-digit PIN Lock under **Settings**
- **Try Demo Immediately:** Once initialized, you can also sign in with `demo` / `demo` (or click **Fill Demo** on `/login`)

#### 3. Updating to the Latest Version
```bash
docker compose pull && docker compose up -d
```

#### 4. Useful Commands & Data Folders
- **Check status / logs:** `docker compose ps` and `docker compose logs -f`
- **Your data:** Everything you enter lives in `./data/config` (back up this folder to preserve your entire wealth/tax/cards/garage/insurance data). Caches and nightly `.db.gz` snapshots live in `./data/cache`.
- **Accessing from another device on your LAN / Tailscale:** If you access KoshX via a custom IP or hostname (e.g. `https://192.168.1.50:8002`), add that hostname/IP in **Manage → HTTPS / TLS** to generate a matching certificate, download `koshx-root-ca.crt` from `/login`, and set `KOSHX_CORS_ORIGINS=localhost,127.0.0.1,192.168.1.50` in `compose.yml` or `.env` (schemes and ports are expanded automatically).
- **Raspberry Pi `network_mode: host` Tip:** If you switch both services to `network_mode: host`, set `KOSHX_BIND_HOST=127.0.0.1` on `backend` and `KOSHX_BACKEND_URL=https://127.0.0.1:8003` on `frontend` — no image rebuild required, and port `8003` stays unreachable from your LAN.

---

### Option B: Build from Source with Docker Compose (macOS Colima / Linux)

```bash
# On macOS using Colima
colima start --cpu 4 --memory 4 --disk 40

# Build and start backend + frontend
docker-compose up --build -d

# Check status or tail logs
docker-compose ps
docker-compose logs -f backend frontend
```

- **Frontend PWA:** http://localhost:8001 (HTTP) & https://localhost:8002 (HTTPS PWA; first visit prompts **Initialize KoshX Admin**; afterwards sign in with your admin account or `demo` / `demo`)
- **Backend OpenAPI Docs:** https://localhost:8003/docs
- **Persistence:** Critical ledger, holdings, tax rules, and user accounts live in `./data/config` (`/data/config/koshx.db`), while regenerable MF catalog data, historical daily valuation caches, sync logs, endpoint response caches, and built-in nightly `.db` snapshots are stored in `./data/cache` (`/data/cache/koshx_cache.db` + `backups/`, SQLite `WAL` mode via `ATTACH DATABASE`). Backing up `./data/config` alone preserves all user data while keeping backups compact.
- **PostgreSQL Switch:** Set `KOSHX_DATABASE_URL=postgresql+asyncpg://user:pass@host:5432/koshx`.

---

### Option C: Local Development (Without Docker)

#### Backend (Python 3.11+)
```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install -e ".[dev]"
.venv/bin/alembic upgrade head
.venv/bin/uvicorn app.main:app --reload --port 8003
```

#### Frontend (Node.js 20+)
```bash
cd frontend
npm install
npm run dev
```

---

## Configuration Reference

All backend settings use the `KOSHX_` prefix (see [`.env.example`](.env.example) and `backend/app/config.py`):

| Name | Default | Required | Description |
| :--- | :--- | :--- | :--- |
| `KOSHX_DATABASE_URL` | `sqlite+aiosqlite:///./data/config/koshx.db` | No | Primary config/ledger DB URL (Docker: `/data/config/koshx.db`; supports PostgreSQL `postgresql+asyncpg://...`). |
| `KOSHX_CACHE_DATABASE_URL` | `sqlite+aiosqlite:///./data/cache/koshx_cache.db` | No | Attached regenerable cache DB URL (Docker: `/data/cache/koshx_cache.db`). |
| `KOSHX_CONFIG_DIR` | `./data/config` | No | Directory for critical ledger/config data (Docker: `/data/config`). |
| `KOSHX_CACHE_DIR` | `./data/cache` | No | Directory for regenerable caches/catalogs (Docker: `/data/cache`). |
| `KOSHX_BACKUP_DIR` | `./data/cache/backups` | No | Directory for automated gzipped `.db.gz` backups (Docker: `/data/cache/backups`). |
| `KOSHX_TIMEZONE` | `Asia/Kolkata` | No | Fiscal & scheduling timezone (`IST`). |
| `KOSHX_HTTP_PORT` | `8001` | No | Frontend HTTP port (also used to expand `KOSHX_CORS_ORIGINS`). |
| `KOSHX_HTTPS_PORT` | `8002` | No | Frontend HTTPS PWA port (also used to expand `KOSHX_CORS_ORIGINS`). |
| `KOSHX_MEMORY_PROFILE` | `auto` | No | Memory tuning profile (`auto`, `low`, or `standard`). `low` disables spawned worker processes and shrinks SQLite/L1 caches for `<=2 GB` Pis. |
| `KOSHX_CORS_ORIGINS` | `localhost,127.0.0.1` | No | Comma-separated hostnames/IPs (e.g. `localhost,127.0.0.1,192.168.1.50`); `http`/`https` and ports are added automatically. Also accepts full URLs/JSON arrays. |
| `KOSHX_ENABLE_SCHEDULER` | `true` | No | Enable APScheduler nightly sync (`23:00`), backups (`23:15`), and catalog refresh (`23:30`). |
| `KOSHX_SYNC_COOLDOWN_MINUTES` | `30` | No | Minimum minutes between manual full market-price syncs across users. |
| `KOSHX_LOGIN_RATE_LIMIT_MAX_ATTEMPTS` | `5` | No | Max failed login/PIN attempts before temporary `429` lockout. |
| `KOSHX_LOGIN_RATE_LIMIT_WINDOW_SECONDS` | `900` | No | Rate-limit lockout window in seconds (`15` minutes). |
| `KOSHX_BACKEND_URL` | `https://localhost:8003` | No | Frontend proxy target (`https://backend:8003` in Compose bridge, `https://127.0.0.1:8003` in host mode). |
| `KOSHX_BIND_HOST` | `0.0.0.0` | No | Backend bind address (`0.0.0.0` inside bridge container with `127.0.0.1:8003:8003`, or `127.0.0.1` in `network_mode: host`). |
| `NEXT_PUBLIC_API_URL` | `/api` | No | Frontend API base path (proxied at runtime by `frontend/src/middleware.ts`). |

---

## Testing & Verification

Automated CI runs on every push/PR to `main` via `.github/workflows/docker-ghcr.yml`, and publishes multi-arch (`linux/amd64`, `linux/arm64`) `:latest` images to GHCR on `main`:

```bash
# Backend static checks + full pytest suite inside Docker (90 tests covering XIRR, FIFO, LTCG, LOCF, CAS, MF Quant Lab, Tax, Recurring Incomes, Credit Cards, Vehicles & Predictive Service, Insurance Vault, Alerts Center, WAN Circuit Breaker, ETag Caching, Multi-User Auth, Split DB Migration, Backup Integrity, HTTPS PKI)
docker build --target test -t koshx-backend-test ./backend && docker run --rm koshx-backend-test sh -c "ruff check app tests && pytest -v"

# Frontend formatting/calculator tests (13 tests), TypeScript check, and Next.js production build inside Docker
docker build --target builder -t koshx-frontend-test ./frontend && docker run --rm koshx-frontend-test sh -c "npm run test:format && npm run typecheck && npm run build"
```

---

## Architecture Overview

```text
koshx/
├── .github/workflows/
│   └── docker-ghcr.yml       # CI tests + multi-arch (amd64/arm64) GHCR image publish
├── backend/
│   ├── alembic/              # Database schema migrations
│   ├── app/
│   │   ├── api/              # FastAPI routers (action_center, auth, admin_users, cas, credit_cards, insurance, portfolio, vehicles, wealth, gold, mf_research, tax, sync, system)
│   │   ├── engine/           # Pure financial & domain math (XIRR, FIFO, LOCF pricing, SGB, NPS, FD/Loan, MF Quant Lab, Tax Rules, Credit Cards, Vehicles Predictive Service, Insurance)
│   │   ├── models/           # SQLAlchemy 2.0 async models
│   │   ├── services/         # CAS parser, Price Sync engine, Connectivity circuit breaker, MF Research, Valuation Cache, Response Cache (ETag/singleflight), Tax Center, Auth, Demo Seed
│   │   └── main.py           # App lifespan, scheduler (APScheduler IST), auth guard middleware
│   └── tests/                # Pytest suite (90 unit + integration tests)
├── frontend/
│   └── src/
│       ├── app/              # Next.js App Router pages (Dashboard, Alerts, MFs, MF Research Lab, Gold, NPS, FDs, Loans, Cards, Garage, Insurance, Tax, Calculators, Settings, Manage)
│       ├── components/       # AppShell, Apache ECharts wrappers, Auth & Filter contexts, PwaRegister, UI primitives
│       ├── lib/              # Indian INR/FY formatters, Calculator & XIRR math, User Prefs, IndexedDB cache, URL state, typed API client
│       └── middleware.ts     # Runtime /api/* proxy to KOSHX_BACKEND_URL (bridge + host-network compatible)
├── docker-compose.yml        # Local source-build Backend + Frontend services
└── docker-compose.ghcr.yml   # Pre-built multi-arch GHCR Backend + Frontend deployment
```

---

## Contributing, Security & License

- **Contributions & PRs:** Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a Pull Request, and check open [Issues](https://github.com/mehulboricha/KoshX/issues).
- **Security Reporting:** Report vulnerabilities privately via [SECURITY.md](SECURITY.md) / GitHub Security Advisories.
- **License:** Released under the [MIT License](LICENSE).
