# Project Maintenance Rules & Master Rebuild Specification (KoshX)

1. **Keep `AGENTS.md` Up to Date Automatically**:
   - Whenever you add, remove, or modify database models, Alembic migrations, financial/tax engine rules, API endpoints, services, caching/PWA behavior, frontend routes/pages, calculators, Docker/runtime configuration, or test suites in this repository, update `AGENTS.md` in the same task before finishing or committing so it remains an accurate, self-contained specification for regenerating KoshX from scratch.
   - Keep `AGENTS.md` strictly free of real personal data, private PANs, personal credentials, or live portfolio numbers (use only generic placeholder examples or documented demo defaults).

2. **Verification, Commit & Auto-Push to `main`**:
   - Backend (Dockerized, or local `.venv` if present): `docker build --target test -t koshx-backend-test ./backend && docker run --rm koshx-backend-test sh -c "ruff check app tests && pytest -v"`.
   - Frontend (Dockerized, or local `npm` if present): `docker build --target builder -t koshx-frontend-test ./frontend && docker run --rm koshx-frontend-test sh -c "npm run test:format && npm run typecheck && npm run build"`.
   - Mandatory pre-push runtime Docker build + live container smoke test (whenever Dockerfiles, workflows, or app runtime config change): build `--target runtime` (backend) and `--target runner` (frontend), boot each with temporary volumes, confirm `/api/health` and `/login` return HTTP `200` with zero `ERROR`/`CRITICAL`/`Traceback` lines in `docker logs`, and clean up the temporary containers/volumes.
   - After passing verification and ensuring zero personal data/credentials exist in the diff, automatically commit to `main` and run `git push origin main`.

---

## Copy-Paste Master Prompt

```text
Build KoshX, a self-hosted, privacy-first, multi-user Indian Family Wealth, Investment & Income Tax Operating System packaged for Raspberry Pi 4 (ARM64) Docker Compose and installable as a lightweight PWA on macOS and iOS (iPhone).

Implement the entire stack strictly matching all schemas, quantitative algorithms, Indian tax laws, API contracts, frontend pages, calculators, caching, PWA, security controls, and tests specified in the sections below:
- Backend: Python 3.11+, FastAPI, SQLAlchemy 2.0 (async) + aiosqlite/SQLite WAL (PostgreSQL-compatible via KOSHX_DATABASE_URL), orjson, ProcessPoolExecutor multi-core CPU offloading (cpu_pool.py), Alembic (batch mode), Pydantic Settings v2, APScheduler (Asia/Kolkata), httpx, BeautifulSoup4, casparser + pypdf, pyotp + segno.
- Frontend: Next.js 15 App Router (output: standalone), React 19, TypeScript, Tailwind CSS v4, @fontsource/inter + @fontsource/jetbrains-mono, ECharts 5 (Canvas), @tanstack/react-table v8, lucide-react.
- Strictly enforce Indian locale/fiscal standards: en-IN formatting (₹12,34,567), DD-MM-YYYY dates in Asia/Kolkata IST, April 1–March 31 financial years, Last-Observation-Carried-Forward (LOCF) pricing, strict per-(holder, asset, folio) FIFO lots with exact calendar-month anniversaries, custom XIRR solver (Newton-Raphson + Brent fallback), multi-user row-level isolation by user_id, per-user strict 6-digit PIN lock (30-min timeout + lock on PWA/tab close), first-run Admin Setup (no hardcoded admin credentials), TOTP 2FA, and zero external telemetry.
```

---

## 1. Tech Stack, Environment & Deployment Architecture

### Directory Layout
```text
koshx/
├── AGENTS.md                       # Maintenance rules + full system specification & rebuild blueprint
├── README.md
├── LICENSE                         # MIT License
├── CONTRIBUTING.md                 # Contributor setup, Indian fiscal rules & PR checklist
├── CODE_OF_CONDUCT.md              # Contributor Covenant v2.1
├── SECURITY.md                     # Responsible disclosure & self-hosting hardening guide
├── .env.example
├── docker-compose.yml
├── docker-compose.ghcr.yml         # Pre-built multi-arch GHCR deployment (linux/amd64, linux/arm64)
├── .github/
│   ├── dependabot.yml              # Automated pip, npm & github-actions dependency PRs
│   ├── PULL_REQUEST_TEMPLATE.md
│   ├── ISSUE_TEMPLATE/             # bug_report.yml, feature_request.yml, config.yml
│   └── workflows/
│       └── docker-ghcr.yml         # Automated CI tests + multi-arch GHCR image build/push on main & v* tags
├── backend/
│   ├── Dockerfile                  # Multi-stage: base -> test (dev/pytest/ruff) & runtime
│   ├── pyproject.toml
│   ├── alembic.ini
│   ├── alembic/versions/           # 14 sequential migrations (batch mode for SQLite)
│   ├── app/
│   │   ├── config.py
│   │   ├── database.py
│   │   ├── main.py
│   │   ├── models/                 # base, user, holder, asset, ledger, fixed_income, cache, research, tax, credit_card, vehicle
│   │   ├── schemas/                # core, wealth, tax Pydantic models
│   │   ├── engine/                 # pure deterministic math/tax/card/vehicle engines (zero DB calls)
│   │   ├── services/               # DB-backed orchestration, auth, sync, parsers, caching
│   │   └── api/                    # FastAPI routers mounted at /api
│   └── tests/                      # 16 pytest modules (86 async & unit tests)
└── frontend/
    ├── Dockerfile
    ├── next.config.ts
    ├── package.json
    ├── public/                     # manifest.json, sw.js (koshx-static-v8), offline.html, logo.png, icon-64.png, icon-192.png, icon-512.png, apple-touch-icon.png
    └── src/
        ├── app/                    # 27 App Router pages + layout.tsx + globals.css
        ├── components/             # AppShell, AuthProvider, FilterProvider, ThemeProvider, PwaRegister, EChartBox, ui/*
        ├── lib/                    # api.ts, idb-cache.ts, calculators.ts, format.ts, url-state.ts, user-prefs.ts, utils.ts + Node tests
        └── middleware.ts           # Runtime /api/* proxy to KOSHX_BACKEND_URL (bridge & host-network portable)
```

### Runtime, Ports & Environment Variables (`.env.example`, `backend/app/config.py`)
- **Ports & End-to-End TLS:** Frontend HTTP on `8001`, Frontend HTTPS (PWA) on `8002` (via `frontend/server-https.mjs` hot-reloading `/data/certs/server.crt` + `server.key` and enforcing optional `https-only.flag` `302` redirects), and Backend API (HTTPS) on `8003` (proxied at runtime via `frontend/src/middleware.ts` `/api/:path* -> ${KOSHX_BACKEND_URL || http://localhost:8003}/api/:path*` with `NODE_EXTRA_CA_CERTS=/data/certs/koshx-root-ca.crt`).
- **Config (`Settings` with `env_prefix="KOSHX_"`):**
  - `KOSHX_DATABASE_URL`: `sqlite+aiosqlite:///./data/config/koshx.db` (Docker default `sqlite+aiosqlite:////data/config/koshx.db`; also accepts `DATABASE_URL`).
  - `KOSHX_CACHE_DATABASE_URL`: `sqlite+aiosqlite:///./data/cache/koshx_cache.db` (Docker default `sqlite+aiosqlite:////data/cache/koshx_cache.db`; auto-maps isolated test DBs to sibling `<stem>_cache.db`).
  - `KOSHX_CONFIG_DIR`: `./data/config`, `KOSHX_CACHE_DIR`: `./data/cache`, `KOSHX_BACKUP_DIR`: `./data/cache/backups` (Docker defaults `/data/config`, `/data/cache`, `/data/cache/backups`).
  - `KOSHX_HTTP_PORT`: `8001`, `KOSHX_HTTPS_PORT`: `8002`.
  - `KOSHX_MEMORY_PROFILE`: `"auto"` (`auto|low|standard`, also accepts `MEMORY_PROFILE`), auto-detecting cgroup v2/v1 limits or `/proc/meminfo` `MemTotal <= 2 GiB` via `memory_profile.py` to scale `cpu_pool` (`0` workers in `low`), SQLite `pool_size`/`cache_size`/`mmap_size`, byte-budgeted gzip-only `_MEM_CACHE`, `OrderedDict` `_PRICE_SERIES_CACHE`, and prewarm concurrency.
  - `KOSHX_CORS_ORIGINS`: `"localhost,127.0.0.1"` (comma-separated hostnames/IPs auto-expanded via `expand_cors_origins()` to `http://<host>:<KOSHX_HTTP_PORT>` and `https://<host>:<KOSHX_HTTPS_PORT>`, while preserving explicit URLs/JSON arrays).
  - `KOSHX_TIMEZONE`: `"Asia/Kolkata"`.
  - `KOSHX_ENABLE_SCHEDULER`: `True` (set `False` in tests).
  - `KOSHX_SYNC_COOLDOWN_MINUTES`: `30`.
  - `KOSHX_LOGIN_RATE_LIMIT_MAX_ATTEMPTS`: `5`, `KOSHX_LOGIN_RATE_LIMIT_WINDOW_SECONDS`: `900`.
  - **No Hardcoded Admin Credentials:** Startup seeds only the `demo` account (`demo`/`demo`); `setup_required` is `true` whenever `ADMIN` count `== 0`, prompting `/login` to present the **Initialize KoshX Admin** flow (`POST /api/auth/setup`, accepting any unique username or email `>= 3` chars). Users and Admins can edit usernames/emails via `PATCH /api/auth/profile` and `PATCH /api/admin/users/{id}`.
  - **No Releases / No Tags Policy:** Repo does not use GitHub Releases or Git tags; `.github/workflows/docker-ghcr.yml` publishes `:latest` on `main` only.
  - **App-Like 6-Digit PIN Lock:** Backend enforces strict 6-digit numeric PINs (`/api/auth/pin/setup`, `/verify`); frontend `PinLockScreen` renders a 6-dot indicator + tactile numeric keypad with auto-submit on the 6th digit, and `AuthProvider` pairs `localStorage` (30-min timer) with `sessionStorage` so closing the PWA or tab immediately requires PIN re-entry.

### Raspberry Pi 4 & Docker Tuning
- **`backend/app/database.py` SQLite PRAGMAs & Dual-DB Split on connect:**
  - Config DB (`main`, `/data/config/koshx.db`) attaches Cache DB (`CACHE_SCHEMA = "cache_db"`, `/data/cache/koshx_cache.db`) on every connection via `ATTACH DATABASE ... AS cache_db` with `WAL`, `busy_timeout=5000`, `synchronous=NORMAL`, `temp_store=MEMORY`, `threads=min(3, max(2, cpu_count))`, profile-scaled `cache_size` (`-12288`/`-8192` in `low`, `-32768`/`-24576` in `standard`) and `mmap_size` (`16 MB` in `low`, `64 MB` in `standard`) on both `main` and `cache_db`, `wal_autocheckpoint=1000`, and `foreign_keys=ON`. Runs `PRAGMA optimize` nightly.
  - `migrate_legacy_single_db_layout()` automatically copies any pre-existing single-volume `/app/data/koshx.db` (+ `backups/`) into `/data/config/` before migrations run.
- **`backend/Dockerfile` (`python:3.12-slim` multi-stage `base` / `test` / `runtime`):**
  - `PYTHONDONTWRITEBYTECODE=1`, `PYTHONUNBUFFERED=1`, `PYTHONOPTIMIZE=1`, `MALLOC_ARENA_MAX=2`, `OMP_NUM_THREADS=1`, `OPENBLAS_NUM_THREADS=1`, `/data/config` + `/data/cache/backups` directories.
  - `test` stage clears `PYTHONOPTIMIZE=` and installs `.[dev]` + `tests/` for containerized `ruff` + `pytest`.
  - `runtime` target omits `tests/` and `[dev]` packages and runs `python -m app.services.tls_certs --ensure-default && alembic upgrade head && uvicorn app.main:app --host "${KOSHX_BIND_HOST:-0.0.0.0}" --port 8003 --ssl-keyfile /data/config/certs/server.key --ssl-certfile /data/config/certs/server.crt --workers 1 --no-access-log` (`--workers 1` protects SQLite concurrency + shared in-memory caches/jobs/rate limiter; Compose binds `127.0.0.1:8003:8003` in bridge mode, and `KOSHX_BIND_HOST=127.0.0.1` isolates `8003` in `network_mode: host`).
- **`frontend/Dockerfile` (`node:22-alpine`, multi-stage standalone):**
  - `NODE_ENV=production`, `NODE_OPTIONS="--max-old-space-size=384"`, `UV_THREADPOOL_SIZE=4`, `HOSTNAME=0.0.0.0`, `PORT=8001`, `HTTPS_PORT=8002`, `KOSHX_CERTS_DIR=/data/certs`, `TZ=Asia/Kolkata`, runs `exec node server-https.mjs` (spawning Next.js `server.js` on `127.0.0.1:8004` behind HTTP `:8001` and hot-reloading HTTPS `:8002`).
- **`docker-compose.yml` & `docker-compose.ghcr.yml`:**
  - `koshx_backend` + `koshx_frontend` (local source build in `docker-compose.yml`; multi-arch `ghcr.io/<owner>/koshx-backend:latest` & `ghcr.io/<owner>/koshx-frontend:latest` in `docker-compose.ghcr.yml`), bind-mounted host persistence (`./data/config:/data/config` for critical config/ledger and `./data/cache:/data/cache` for regenerable caches/catalogs/nightly DB snapshots), healthcheck polling `/api/health`, `json-file` log rotation (`max-size: 10m`, `max-file: 3`).
  - `.github/workflows/docker-ghcr.yml` runs backend `ruff` + `pytest` and frontend `test:format` + `typecheck` + `build` on every non-doc push/PR (with `paths-ignore` for `**.md`, `docs/**`, `LICENSE`, `.github/ISSUE_TEMPLATE/**`, plus a weekly Sunday `schedule` cron), runs native `verify-arch` (`linux/amd64` on `ubuntu-latest` + `linux/arm64` on `ubuntu-24.04-arm`, `cache-to: type=gha,mode=max`, live container boot smoke tests, and informational Trivy/dependency audits), builds & pushes per-arch digests with `provenance: false` / `sbom: false` reusing GHA caches, merges `:latest` via `docker buildx imagetools create`, and runs `cleanup-ghcr` to prune superseded GHCR versions. **Multi-arch OCI prune rule:** never use blind untagged-version deletion (`delete-untagged-versions: true`), because child platform manifests in an OCI index are untagged; `cleanup-ghcr` resolves `.manifests[]?.digest` from every retained tag via `docker buildx imagetools inspect --raw`, aborts if empty, preserves all referenced child digests alongside tagged indexes, and verifies `:latest` and every child `@sha256:...` digest post-prune. Also `.github/dependabot.yml` checks `pip`, `npm`, and `github-actions` weekly with grouped PRs.
- **`frontend/next.config.ts`:**
  - `output: "standalone"`, `compress: true`, `poweredByHeader: false`, `images: { unoptimized: true }`, `experimental.proxyClientMaxBodySize: "512mb"`, `experimental.proxyTimeout: 300_000`, `experimental.optimizePackageImports: ["lucide-react"]`.

---

## 2. Database Schema & Migrations (`backend/app/models/*.py` & `alembic/`)

All tables use SQLAlchemy 2.0 `NAMING_CONVENTION` and `alembic` batch mode (`render_as_batch=True`, 14 revisions; revision `b2c3d4e5f6a7` migrates regenerable cache tables into `CACHE_SCHEMA = "cache_db"` and `VACUUM`s `main`; revision `c3d4e5f6a7b8` adds `recurring_incomes`; revision `d4e5f6a7b8c9` adds `credit_card_*` and `vehicle_*` isolated modules; revision `e5f6a7b8c9d0` adds `insurance_policies`, `insurance_renewals`, `vehicle_service_rules`, and `vehicles.{current_odometer, current_odometer_updated_at, puc_expiry_date, puc_number, rc_expiry_date}`). Market prices & MF research catalog are **shared globally**; user holdings, PAN holders, bank/FD/PPF/NPS/loans, tax data, recurring incomes, goals, watchlists, credit cards, vehicles, and insurance policies are **strictly isolated by `user_id`**.

1. **`users`**: `id` (PK), `email` (unique idx), `name`, `password_hash`, `role` (`ADMIN`|`USER`), `is_active`, `totp_secret`, `totp_pending_secret`, `totp_enabled`, `backup_codes_json`, `token_version` (int default 1), `last_login_at`, `created_at`, `updated_at`.
2. **`audit_logs`**: `id` (PK), `actor_user_id` (FK `users.id` SET NULL), `actor_email`, `target_user_id` (FK `users.id` SET NULL), `target_email`, `action` (idx), `ip_address`, `user_agent`, `details`, `metadata_json`, `created_at` (idx).
3. **`holders`**: `id` (PK), `user_id` (FK `users.id` CASCADE, idx), `name`, `pan` (String(10), idx), `dob`, `is_senior_citizen`, `holder_type` (`INDIVIDUAL`|`SENIOR_CITIZEN`|`SUPER_SENIOR`|`HUF`), `default_tax_regime` (`NEW`|`OLD`), `is_custom_name` (bool default True), timestamps. Unique constraint `(user_id, pan)`.
4. **`assets`** (shared global master): `id` (PK), `asset_class` (`MF`|`NPS`|`GOLD_ETF`|`SGB`|`PHYSICAL_GOLD`|`EQUITY`|`BENCHMARK`), `symbol_or_amfi_code`, `isin`, `name`, `amc_or_issuer`, `equity_pct`, `debt_pct`, `gold_pct` (`Numeric(7,4)`), `tax_classification` (`EQUITY_65`|`DEBT_SPECIFIED`|`NON_DEBT_24M`|null), `is_custom_allocation` (bool default False), `metadata_json` (JSON: SGB issue_date/price/coupon/freq/first_interest, physical gold `purity_karat`/`locker_location`, IDCW `growth_amfi_code`/`growth_scheme_name`, NPS tier/pfm), timestamps. Unique `(asset_class, symbol_or_amfi_code)`.
5. **`price_history`** (shared global): `id` (PK), `asset_id` (FK `assets.id` CASCADE), `date`, `price` (`Numeric(20,6)`), `source` (`AMFI`|`MFAPI`|`YAHOO`|`IBJA`|`IBJA_CSV`|`IBJA_HIST_EST`|`NPS`|`CAS_TX_NAV`|`CAS_VALUATION`|`MANUAL`|`DEMO`), `created_at`. Unique index `(asset_id, date)`.
6. **`transactions`**: `id` (PK), `holder_id` (FK `holders.id` CASCADE), `asset_id` (FK `assets.id` CASCADE), `folio_or_ref`, `date` (idx), `type`, `units`, `nav_or_price`, `amount`, `charges` (`Numeric(20,6)`), `nominee_name`, `notes`, `source`, `created_at`. Composite index `ix_transactions_lot_key(holder_id, asset_id, folio_or_ref, date)`.
7. **`cas_type_rules`**: `id` (PK), `cas_type` (unique), `sign_rule` (`KEEP_AS_IS`|`INVERT_SIGN`|`CONSIDER_ZERO`), `internal_type`, `description`, `is_active`. (Seeded with 24 standard CAMS/KFintech rules).
8. **`bank_accounts`** & **`manual_balances`**:
   - `bank_accounts`: `id`, `holder_id` (CASCADE), `bank_name`, `account_number_masked`, `account_type` (`SAVINGS`|`CURRENT`|`SWEEP`), `ifsc`, `is_liquid`, `nominee_name`, `notes`, `created_at`.
   - `manual_balances`: `id`, `account_id` (FK `bank_accounts.id` CASCADE), `as_of_date`, `balance`, `notes`, `created_at`. Index `(account_id, as_of_date)`.
9. **`fixed_deposits`**: `id`, `holder_id` (CASCADE), `fd_type` (`FD`|`RD`|`TAX_SAVER`), `bank`, `account_ref`, `principal`, `monthly_installment`, `interest_rate`, `compounding_freq` (`QUARTERLY`|`MONTHLY`|`HALF_YEARLY`|`ANNUALLY`|`SIMPLE`), `payout_type` (`CUMULATIVE`|`MONTHLY_PAYOUT`|`QUARTERLY_PAYOUT`|`HALF_YEARLY_PAYOUT`|`ANNUAL_PAYOUT`|`PAYOUT`), `periodic_payout`, `start_date`, `maturity_date`, `auto_renew`, `nominee`, `is_closed`, `closed_date`, `notes`, `created_at`.
10. **`ppf_epf_accounts`** & **`ppf_epf_ledger`**:
    - `ppf_epf_accounts`: `id`, `holder_id` (CASCADE), `account_type` (`PPF`|`EPF`|`VPF`), `institution`, `account_number`, `start_date`, `maturity_date`, `interest_rate`, `nominee`, `notes`, `created_at`.
    - `ppf_epf_ledger`: `id`, `account_id` (FK CASCADE), `date`, `entry_type` (`CONTRIBUTION`|`INTEREST`|`WITHDRAWAL`), `amount`, `fy`, `notes`, `created_at`. Index `(account_id, date)`.
11. **`loans`**, **`loan_rate_changes`**, **`loan_prepayments`**:
    - `loans`: `id`, `holder_id` (CASCADE), `loan_type`, `lender`, `account_ref`, `principal`, `interest_rate`, `start_date`, `first_emi_date`, `tenure_months`, `emi_day`, `emi_amount`, `rate_reset_mode` (`REDUCE_TENURE`|`REDUCE_EMI`), `is_closed`, `notes`, `created_at`.
    - `loan_rate_changes`: `id`, `loan_id` (CASCADE), `effective_date`, `interest_rate`, `notes`.
    - `loan_prepayments`: `id`, `loan_id` (CASCADE), `date`, `amount`, `mode` (`REDUCE_TENURE`|`REDUCE_EMI`), `notes`.
12. **`goals`** & **`goal_allocations`**:
    - `goals`: `id`, `user_id` (FK `users.id` CASCADE), `name`, `holder_id` (FK `holders.id` SET NULL), `target_corpus`, `target_date`, `priority`, `notes`, `created_at`.
    - `goal_allocations`: `id`, `goal_id` (CASCADE), `allocation_type` (`ASSET_FOLIO`|`FD`|`PPF_EPF`|`BANK_CASH`), `holder_id` (SET NULL), `asset_id` (CASCADE), `folio_or_ref`, `fixed_deposit_id` (CASCADE), `ppf_epf_account_id` (CASCADE), `bank_account_id` (CASCADE), `allocation_pct`, `notes`.
13. **`nps_contributions`** & **`nps_valuations`** (simple manual NPS mode):
    - `nps_contributions`: `id`, `holder_id` (CASCADE), `pran`, `date`, `entry_type`, `amount`, `notes`, `created_at`.
    - `nps_valuations`: `id`, `holder_id` (CASCADE), `pran`, `as_of_date`, `value`, `notes`, `created_at`.
14. **`daily_valuation_cache`** (`cache_db` schema): `id`, `holder_id` (indexed int), `asset_id` (indexed int), `date`, `units`, `nav_or_price`, `invested_value`, `market_value`, `unrealized_gain`, `computed_at`. Unique index `(holder_id, asset_id, date)`.
15. **`sync_logs`** (`cache_db` schema): `id`, `source`, `status`, `assets_updated`, `prices_inserted`, `error_message`, `started_at`, `finished_at`.
16. **`app_settings`** (config `main` schema): `key` (PK String(100)), `value_json`, `updated_at`. Stores per-user/global configs (`target_allocation:u{id}`, `india_cpi_by_fy:u{id}`, `action_center_read:u{id}`, `ui_preferences:u{id}`, `user_pin_lock:u{id}`, `auth_session_secret`, `auth_pin_config`).
17. **`response_cache`** (`cache_db` schema, `ResponseCacheEntry`): `key` (PK String(128)), `value_json`, `updated_at`. Stores regenerable JSON endpoint response caches (`rcache:*`) and invalidation epochs (`perf_cache_epochs`) outside the config DB.
18. **`mf_catalog`** (`cache_db` schema) & **`mf_watchlist`** (config `main` schema):
    - `mf_catalog`: `id`, `scheme_code` (unique idx), `isin_growth` (idx), `isin_reinvest`, `scheme_name`, `amc`, `broad_category`, `sebi_category`, `plan` (`DIRECT`|`REGULAR`), `option` (`GROWTH`|`IDCW`), `latest_nav`, `nav_date`, `kuvera_code`, `return_1y`/`3y`/`5y`/`inception`, `volatility`, `expense_ratio`, `aum_cr`, `fund_manager`, `fund_rating`, `crisil_rating`, `inception_date`, `portfolio_turnover`, `quant_score`, `details_json` (stores `nav_points`, `option_label`, `full_scheme_name`, `quant_computed_at` with 30-day TTL, timestamps), `holdings_json` (imported AMC holdings), `updated_at`.
    - `mf_watchlist`: `id`, `user_id` (CASCADE), `scheme_code`, `notes`, `created_at`. Unique `(user_id, scheme_code)`.
19. **`tax_manual_incomes`**, **`recurring_incomes`**, **`taxes_paid`**, **`fy_tax_rules`**:
    - `tax_manual_incomes`: `id`, `holder_id` (CASCADE), `fy`, `savings_interest`, `salary_income`, `pension_income`, `gross_rent`, `municipal_tax`, `home_loan_interest_24b`, `is_house_self_occupied`, `other_income`, `deduction_80c`, `deduction_80d`, `deduction_80ccd_1b`, `deduction_80ccd_2`, `deduction_80tta_ttb`, `other_deductions`, `bf_stcl`, `bf_ltcl`, `notes`, `updated_at`. Unique `(holder_id, fy)`.
    - `recurring_incomes`: `id`, `holder_id` (CASCADE), `title`, `income_type` (`RENT`|`PENSION`|`SALARY`|`OTHER_INCOME`), `frequency` (`MONTHLY`|`QUARTERLY`|`HALF_YEARLY`|`ANNUAL`), `amount` (`Numeric(20,6)`), `start_date`, `end_date` (nullable), `is_active`, `notes`, `created_at`, `updated_at`. Index `ix_recurring_incomes_holder_active(holder_id, is_active)`.
    - `taxes_paid`: `id`, `holder_id` (CASCADE), `fy`, `date`, `tax_type` (`TDS`|`ADVANCE_TAX`|`SELF_ASSESSMENT`), `source_or_challan`, `bsr_code`, `amount`, `notes`, `created_at`. Index `(holder_id, fy)`.
    - `fy_tax_rules`: `id`, `fy` (unique idx), `rules_json`, `updated_at`.
20. **Isolated Credit Cards (`credit_cards`, `credit_card_point_value_history`, `credit_card_monthly_logs`, `credit_card_milestones`)** (excluded from Net Worth, Liabilities & Tax):
    - `credit_cards`: `id`, `user_id` (CASCADE), `holder_id` (SET NULL), `name`, `issuer_bank`, `network`, `last_4_digits`, `issuance_or_renewal_date`, `statement_day`, `due_day`, `is_ltf`, `annual_fee`, `include_gst_on_fee`, `annual_waiver_target`, `primary_reward_name`, `primary_point_value_inr`, `secondary_reward_name`, `secondary_point_value_inr`, `status` (`ACTIVE`|`CLOSED`), `closed_date`, `closed_reason`, `notes`, `card_color`, timestamps.
    - `credit_card_point_value_history`: `id`, `card_id` (CASCADE), `currency_slot` (`PRIMARY`|`SECONDARY`), `value_inr`, `effective_from_month` (`YYYY-MM`). Unique `(card_id, currency_slot, effective_from_month)`.
    - `credit_card_monthly_logs`: `id`, `card_id` (CASCADE), `year_month`, `total_debits`, `reward_points_earned`, `secondary_coins_earned`, `cashback_earned_inr`, `reward_points_given_to_friends`, `cashback_given_to_friends_inr`, `annual_fee_charged_inr`, `notes`, timestamps. Unique `(card_id, year_month)`.
    - `credit_card_milestones`: `id`, `card_id` (CASCADE), `label`, `target_spend`, `period_type`, `reward_description`.
21. **Isolated Vehicles / Garage (`vehicles`, `fuel_logs`, `fastag_logs`, `service_visits`, `service_line_items`, `vehicle_accessories`, `vehicle_shared_reimbursements`, `vehicle_notes`, `vehicle_service_rules`)**:
    - `vehicles`: `id`, `user_id` (CASCADE), `name`, `registration_no`, `make`, `model`, `year`, `fuel_type` (`PETROL`|`DIESEL`|`CNG`|`EV`), `tank_capacity`, `purchase_date`, `purchase_odometer`, `current_odometer`, `current_odometer_updated_at`, `puc_expiry_date`, `puc_number`, `rc_expiry_date`, `is_archived`, `metadata_json`, timestamps.
    - `vehicle_service_rules`: `id`, `vehicle_id` (CASCADE), `component_key`, `label`, `interval_km`, `interval_months`, `alert_days_before` (default 90), `alert_km_before` (default 1000), `is_active`.
22. **Isolated Insurance (`insurance_policies`, `insurance_renewals`)** (excluded from Net Worth & Tax):
    - `insurance_policies`: `id`, `user_id` (CASCADE), `holder_id` (SET NULL), `vehicle_id` (SET NULL), `policy_type` (`HEALTH`|`TERM_LIFE`|`LIFE_ENDOWMENT`|`MOTOR`|`HOME`|`PERSONAL_ACCIDENT`|`TRAVEL`|`OTHER`), `policy_name`, `insurer`, `policy_number`, `covered_members`, `sum_insured`, `premium_amount`, `premium_frequency`, `start_date`, `expiry_date`, `grace_period_days`, `alert_days_before` (default 90), `nominee_name`, `ncb_pct`, `tpa_or_helpline`, `status` (`ACTIVE`|`EXPIRED`|`ARCHIVED`), `notes`, timestamps.
    - `insurance_renewals`: `id`, `policy_id` (CASCADE), `renewal_date`, `new_expiry_date`, `premium_paid`, `sum_insured`, `ncb_pct`, `notes`, `created_at`.
    - `fuel_logs`: `id`, `vehicle_id` (CASCADE), `date`, `odometer`, `litres`, `total_cost`, `price_per_litre`, `is_full_tank`, `missed_previous_fill`, `notes`.
    - `fastag_logs`, `service_visits`, `service_line_items` (supports `component_key` + negative offsets), `vehicle_accessories`, `vehicle_shared_reimbursements`, `vehicle_notes` (`is_pinned`, `tag`).

---

## 3. Financial, Quantitative & Indian Tax Engines (`backend/app/engine/`)

- **FIFO (`fifo.py`)**:
  - Strict FIFO queue per `(holder, asset, folio)`. Same-day ordering: `(date, priority, tx_id)` where inflows (`0`) < splits (`1`) < non-unit events (`2`) < outflows (`3`).
  - Corporate splits multiply `original_units` & `remaining_units` and divide `cost_per_unit` while preserving original `purchase_date`. `BONUS` enters at zero cost. `DIVIDEND_REINVEST` uses `abs(units) * abs(nav)` when CAS reports amount `0` and is excluded from cash flows (avoiding double counting XIRR). Inflow charges increase cost; outflow charges reduce proceeds.
  - Exact anniversary rule: `is_ltcg_eligible = (purchase_date + relativedelta(months=ltcg_months)) < eval_date` (exact anniversary day is STCG; LTCG starts the next day).
  - Sec 112A grandfathering (`2018-02-01`): `gf_cost = max(cost_per_unit, min(fmv_2018, sale_price_per_unit))` when `buy_date < 2018-02-01` and `is_ltcg`.
  - `compute_fifo_timeline` performs an $O(N + D)$ single-pass timeline evaluation over sorted sample dates.
- **Custom XIRR (`xirr.py`)**:
  - Merges same-day cash flows, drops zero-sum days, uses Actual/365 normalized by max absolute cash flow.
  - Solves with damped Newton-Raphson across 8 initial rate guesses `(0.10, 0.0, 0.25, -0.10, 0.50, -0.35, 1.0, 5.0)` and falls back to Brent's method across 26 bracket intervals in `[-0.99999, 1e12]`. Returns `None` if fewer than 2 non-zero dates or lacks sign change.
- **Fixed Deposits, RD & Loans (`fixed_income.py`)**:
  - FD/RD use Actual/365 (`days / 365`). Supports `QUARTERLY`/`MONTHLY`/`HALF_YEARLY`/`ANNUALLY`/`SIMPLE`. Payout FDs (`MONTHLY_PAYOUT`, `QUARTERLY_PAYOUT`, etc.) keep `current_value == principal` and compute annualized interest (using discounted monthly payout rate `12 * ((1 + r/4)^(1/3) - 1)` when `periodic_payout` is unset). RD compounds every monthly installment individually. Reports `effective_annual_yield` and `post_tax_yield`.
  - Loans support `first_emi_date` override, broken-period 1st-month daily interest `P * r * (days / 365)`, floating `rate_changes` (`REDUCE_TENURE` keep EMI or `REDUCE_EMI` re-amortize), annual EMI `step_up_pct`, and `prepayments`.
- **Sovereign Gold Bonds (`sgb.py`) & Pricing (`pricing.py`)**:
  - SGB tracks `2.5%` annual interest on `issue_price * grams` paid semi-annually (or quarterly) starting from `issue_date` for periods after `purchase_date` + optional stub `first_interest`, valued at IBJA 999 `/g`, computing true XIRR (coupons + market/redemption value) and flagging 5Y exit windows & 8Y maturity.
  - `PriceSeries` uses `bisect_right` for $O(\log N)$ LOCF lookups (`price_date <= target_date`).
- **NPS (`nps.py`)**:
  - Evaluates simple contribution/valuation snapshots via piecewise interval XIRR between snapshots, post-latest-snapshot compounding at overall XIRR (`is_projected=True`), and exact snapshot value on exact dates.
- **MF Quant Engine (`mf_research.py`)**:
  - Trailing LOCF returns (`1M/3M/6M` abs, `1Y/3Y/5Y/10Y/Inception` CAGR), FY-by-FY table vs benchmark, Max Drawdown & recovery days, 3Y monthly Risk Metrics (`Rf = 6.5%`: Volatility, Downside Deviation, Sharpe, Sortino, Beta, Alpha, R², Tracking Error, Information Ratio, Up/Down Capture), 1Y/3Y/5Y Rolling Return distributions, Correlation Matrix, Stock Overlap % (`sum(min(w_a, w_b))`), Holdings Sector/Cap/P/E summary.
  - **100-pt KoshX Quant Score**: Consistency (30) + Risk-Adjusted Alpha/Sortino (25) + Downside/Drawdown (20) + Cost Efficiency/Direct-vs-Regular & TER (15) + Longevity (10) + Closet-Index flag (`R² >= 92`, `alpha <= 0`, `TER >= 0.45`).
  - **IDCW Analytics**: reconstructs ex-date payouts from Growth-twin vs IDCW NAV ratios, builds TRI series, checks capital erosion, and simulates 3Y IDCW vs Growth+SWP tax drag across tax slabs.
- **Credit Cards Engine (`credit_cards.py`) & Vehicles Engine (`vehicles.py`)**:
  - `credit_cards.py`: resolves point devaluation history by `YYYY-MM`, computes `gross_reward_inr`, `friend_giveaway_inr`, `net_reward_inr`, `gross_arr_pct`, `net_arr_pct` (safe 0.0 on zero spend), membership-year bounds (`get_membership_cycle_bounds`, 12 distinct months), remaining waiver spend, and monthly pacing (`required_monthly_spend`, `LTF`/`WAIVER_HIT`/`ON_TRACK`/`ACTION_NEEDED`/`CLOSED`).
  - `vehicles.py`: `resolve_fuel_math` 2-of-3 `Decimal` (`ROUND_HALF_UP`) calculator, deterministic `(date, odometer, id)` sorting, tank-to-tank mileage accumulation across partial fills + `missed_previous_fill` resets + weighted (`Total KMs / Total Litres`) Yearly/FY/All-Time summaries, and `evaluate_service_intervals` (`#1, #2`, km & days since previous occurrence).

---

## 4. Services, Business Logic, Sync & Caching (`backend/app/services/`)

- **Auth & Security (`auth.py`, `api/auth.py`, `api/admin_users.py`)**:
  - PBKDF2-SHA256 password/PIN hashing (`600,000` iterations).
  - Signed HTTP-only cookies (`koshx_session`, 7d TTL, `SameSite=Lax`) containing `uid`, `tv` (`token_version`), `exp`, optional `imp` (admin impersonator ID).
  - First-boot `ensure_default_admin_user` seeds default Admin + `demo` user (with `seed_demo_family_data` when DB is empty).
  - Google Authenticator TOTP 2FA + QR SVG (`segno`) + 8 SHA-256 single-use backup codes.
  - Sliding-window rate limiter (`AuthRateLimiter`: 5 failures / 900s) covering `/auth/login`, `/auth/verify-2fa`, `/auth/pin/verify`, plus audit logs (`AuditLog`).
  - Admin controls: create/update/enable/disable/delete users, reset 2FA, impersonate user (`POST /api/admin/users/{id}/impersonate`), view filtered audit logs, and full DB JSON/SQLite export & restore.
  - Per-user 30-min device-independent PIN lock (`/auth/pin/setup`, `/verify`, `/disable`).
- **CAS Importer (`cas_importer.py`)**:
  - Supports PDF (`casparser`, `pypdf` fallback), JSON, CSV. Consensus PAN holder naming (respects `is_custom_name`), auto-upgrades ISIN MF codes to 6-digit AMFI codes, folds `STAMP_DUTY` into matching inflow `charges`, preserves identical same-day txs while deduping re-imports (`Counter`), seeds transaction/valuation NAVs, invalidates `DailyValuationCache`, and reconciles MF categories.
- **Asset Classification (`asset_classification.py`)**:
  - Decouples economic `equity_pct/debt_pct/gold_pct` (used for Asset Allocation & Rebalancing) from `tax_classification` (`EQUITY_65`, `DEBT_SPECIFIED`, `NON_DEBT_24M`) unless `is_custom_allocation=True`. For instance, Arbitrage funds are economically Debt (`0/100/0`) while taxed as `EQUITY_65`; International/US Equity & Gold FoFs are `EQUITY`/`GOLD` economically while taxed as `NON_DEBT_24M`.
- **Shared Price & Catalog Sync (`price_sync.py`, `mf_research_svc.py`, `jobs.py`)**:
  - Fetches AMFI `NAVAll.txt`, `api.mfapi.in` full histories, Yahoo Finance v8 indices/ETFs/stocks, `ibjarates.com` 999 gold (+ Yahoo `GC=F` & `INR=X` historical customs-duty adjusted backfill from 2010), `npsnav.in`, and Kuvera v4/v5 + Captnemo fund metadata.
  - Enforces 30-minute cooldown across users (`force=True` restricted to ADMIN); async background job tracking via `/api/sync/run/start` and `/api/cas/import/start`.
  - Screener TER & KoshX Quant Score enrichment (`QUANT_REFRESH_INTERVAL_DAYS = 30`) caches computed scores/TER for **30 days**.
- **Indian Tax Engine (`tax_center.py`)**:
  - Versioned `fy_tax_rules` (FY 2023-24 through FY 2026-27), modeling July 23, 2024 rate changes (STCG 15%->20%, LTCG 10%->12.5%, LTCG exemption ₹1L->₹1.25L), Sec 50AA debt rule & April 1, 2025 Intl/Gold FoF carve-out (`>24m` LTCG), pre-TDS gross IDCW recovery (`@ Rs.X per unit` parsing before whole-rupee Sec 194K TDS), FY 2025-26 New Regime slabs (0%..30% above ₹24L, ₹75k std deduction, 87A ₹12L/₹60k excl. special-rate CG + marginal relief), Old Regime age brackets + Chapter VI-A + Sec 24(b) (max ₹2L self-occupied), loss set-off & carry-forward, basic exemption shift, surcharge caps (15% CG cap, 25% New Regime cap), 4% cess, Advance Tax installments (15/45/75/100%) + Sec 234C interest, multi-FY × Holder Capital Gains & Dividend matrix, and automatic FY proration of active `recurring_incomes` (`RENT` with 30% Sec 24(a) deduction, `PENSION`, `SALARY`, `OTHER_INCOME`).
- **Multi-Layer Caching & Scheduler (`valuation_cache.py`, `response_cache.py`, `main.py`)**:
  - `DailyValuationCache` stores weekly + Mar 31 FIFO valuations with fast `GROUP BY` warm-check. `compute_fy_end_snapshots` also computes `return_windows` (`1Y`, `3Y`, `5Y`, `7Y`, `ALL`) with windowed XIRR %, `avg_annual_return_inr`, and `avg_monthly_return_inr`.
  - `response_cache.py` caches JSON payloads in memory (512 cap) + `cache_db.response_cache` (`ResponseCacheEntry`) keyed by `today_ist()` & global/user epochs (`perf_cache_epochs`), automatically invalidated on HTTP mutations (`main.py` middleware), price sync/upserts, cache invalidation, and restore; excluded from `/data/config` and JSON/SQLite backups (legacy SQLite snapshots have `mf_catalog`/`daily_valuation_cache`/`sync_logs`/`rcache:%` stripped and `VACUUM`ed on restore).
  - `APScheduler(IST)` runs daily `23:00` price sync, `23:15` SQLite backup (keeps 14 rolling `.db` snapshots), `23:30` MF Research catalog sync + score prewarm, and `*/4:10` portfolio cache prewarm.

---

## 5. Complete REST API Surface (`/api/...`)

- **Health & Auth (`/api`)**: `GET /health`; `/auth/me`, `/auth/setup`, `/auth/login`, `/auth/verify-2fa`, `/auth/logout`, `/auth/change-password`, `/auth/2fa/{setup,confirm,disable}`, `/auth/pin/{setup,verify,disable}`.
- **Admin (`/api/admin`)**: `/users` (GET/POST), `/users/{id}` (PATCH/DELETE), `/users/{id}/reset-2fa`, `/users/{id}/impersonate`, `/impersonation/stop`, `/audit-logs`.
- **Core (`/api`)**: `/holders`, `/assets`, `/assets/{id}/prices`, `/assets/search-mf`, `/transactions`, `/cas-rules`, `/settings/target-allocation`.
- **Sync & CAS (`/api/sync`, `/api/cas`)**: `/sync/status`, `/sync/run`, `/sync/run/start`, `/sync/run/status/{job_id}`, `/sync/ibja-csv`, `/cas/import`, `/cas/import/start`, `/cas/import/status/{job_id}`.
- **Portfolio, MF & Gold (`/api`)**: `/portfolio/summary`, `/portfolio/pan-timeline`, `/fy-snapshots`, `/demo/seed`, `/mutual-funds/holdings?timeframe=...`, `/mutual-funds/ltcg-harvesting`, `/mutual-funds/{asset_id}/deep-dive`, `/gold/summary?timeframe=...`.
- **MF Research (`/api/mf-research`)**: `/filters`, `/catalog/sync`, `/screener` (column-projected without `nav_points`/`holdings_json` blobs), `/screener/enrich`, `/screener/enrich-filtered`, `/screener/enrich-status`, `/schemes/{code}`, `/schemes/{code}/backtest`, `/schemes/{code}/holdings`, `/compare`, `/portfolio-overlap`, `/watchlist/{code}` (POST/DELETE).
- **Wealth (`/api`)**: `/bank-accounts` (+ current/fy/quick balance routes), `/fixed-deposits`, `/ppf-epf` (+ ledger), `/nps/summary` (+ contributions & valuations), `/fy-snapshots/inflation`, `/loans` (+ rate-changes, prepayments, `/simulate`), `/goals` (+ `/allocations`), `/nominees` (GET/PATCH).
- **Tax & Action Center (`/api`)**: `/tax/rules`, `/tax/rules/{fy}`, `/tax/capital-gains-matrix`, `/tax/summary`, `/tax/manual-income`, `/tax/recurring-incomes` (GET/POST/PATCH/DELETE), `/tax/taxes-paid`, `/action-center` (unified Insurance, Vehicle PUC/FASTag/Predictive Service, Credit Card Waiver, FD, SGB, Tax, DICGC alerts + `urgent_count`), `/action-center/read`, `/action-center/unread`, `/action-center/snooze`, `/action-center/unsnooze`, `/action-center/preferences` (GET/PUT).
- **Isolated Modules (`/api/credit-cards`, `/api/vehicles`, `/api/insurance`)**:
  - `/credit-cards`: `/summary` (Active/Closed counts, KPIs, renewal pacing), CRUD `/{id}`, `/point-values` (POST/PATCH/DELETE), `/logs` (strict `POST` `409` on duplicate month + `PATCH /{log_id}` + `PUT`), `/logs/by-month` (Quick-Log Matrix prefill), `/logs/batch`, `/milestones` (POST/PATCH/DELETE), `/export-summary-csv`, `/export-csv`, `/import-csv` (dry-run); UI uses `<MonthYearPicker />`, defaults to Include Closed Cards = true & Membership Year ledger, with Net ARR leaderboard & persisted prefs.
  - `/vehicles`: CRUD `""` / `/{id}`, `PATCH /{id}/odometer`, `PATCH /{id}/puc`, `/{id}/service-rules` (GET/POST/PATCH/DELETE + predictive `service_predictions`, `km_per_day`, `estimated_odometer_today`, `linked_insurance`), `/fuel-logs` (POST/PATCH/DELETE with 2-of-3 math), `/fastag-logs` (POST/PATCH/DELETE), `/service-visits` (POST/PATCH/DELETE + `component_summary` excluding `oil_filter`), `/accessories` (POST/PATCH/DELETE), `/reimbursements` (POST/PATCH/DELETE), `/notes` (POST/PATCH/DELETE), `/export-csv`, `/export-service-csv`, `/fuel-logs/import-csv` (dry-run); UI defaults Weighted Mileage Summary to Yearly, persists tab in URL, includes Expense Breakdown chart & persisted prefs, and lets each user customize service components from `/vehicles`.
  - `/insurance`: `GET ""` (Active/Archived tabs, KPIs, filters), `POST ""`, `PATCH /{id}`, `DELETE /{id}`, `POST /{id}/renew` (1-click renewal + `insurance_renewals` log), `GET /export-csv`; two-way `/vehicles/[id]` Motor Insurance card & read-only `/nominees` rows.
- **System, Connectivity & Backup (`/api/system`)**: `/connectivity` (GET WAN circuit-breaker state + `last_successful_sync_at`), `/connectivity/check` (POST manual WAN probe), `/backup/sqlite` (via `asyncio.to_thread`), `/backup/json`, `/export/my-data`, `/import/my-data` (100 MB cap, full FK remapping into `current_user.id`, incl. `recurring_incomes`, `credit_cards`, `vehicles`, `insurance`), `/delete/my-data` (requires `confirm_text == "DELETE"`, keeps credentials/2FA/PIN/preferences), `/restore/sqlite` (200 MB compressed / 512 MB decompressed cap, supports `.db` and `.db.gz` via `asyncio.to_thread`, SQLite magic-header + `PRAGMA integrity_check` + table checks + safe pool disposal + `sqlite3.backup`), `/restore/json` (200 MB cap, preserves `mf_catalog` & `sync_logs` while clearing `daily_valuation_cache` & `response_cache`), `/storage` (admin DB, backup diagnostics & `last_verification`), `/backups/{filename}` (GET/DELETE nightly `.db`/`.db.gz` snapshot), `/backup-config` (GET/PUT automated backup schedule: enable/disable, daily/weekly/interval hours, IST time, `keep_last`), `/backup/run-now` (POST immediate snapshot + `PRAGMA integrity_check`), `/backup/verify-latest` (POST on-demand integrity check), `/log-retention` (GET/PUT configurable audit & sync log retention days: `30/90/180/365` or `0` = keep forever, plus independent nightly `00:15 IST` prune job), `/log-retention/prune-now` (POST), `/https/status` (GET public TLS status), `/https/ca-cert` (GET public Root CA `.crt` download), `/https/generate` (POST admin 2-tier PKI leaf cert generation from comma-separated URLs/IPs), `/https/settings` (PUT admin `https_only` toggle), `/optimize` (admin cache trim + `PRAGMA optimize` + WAL checkpoint).
- **Performance & Security Middleware (`main.py`, `response_cache.py`, `connectivity.py`, `echart-box.tsx`, `next.config.ts`)**: Domain-scoped `perf_cache_epochs` (`portfolio`, `tax`, `alerts`, `vehicles`, `credit_cards`, `insurance`), pre-serialized UTF-8 JSON bytes + weak `ETag` / `304 Not Modified` with lazy L2 decompression (`serve_cached_json` skipping `orjson.loads` on HTTP cache hits), `cpu_pool.py` `ProcessPoolExecutor` (`min(3, max(1, cpus - 1))` workers, startup `warmup_cpu_pool()`, offloading MF holdings, LTCG harvesting, dashboard, gold, PAN timeline, FY snapshots, and parallel MF compare across worker cores), `GET /mf-research/screener` single-pass total/scored counts, `ETag` + L2 caching on `/mutual-funds/{asset_id}/deep-dive` and `/mf-research/portfolio-overlap`, `server-https.mjs` `http.Agent({ keepAlive: true })` & `keepAliveTimeout = 65_000`, immutable `/_next/static/*` `Cache-Control`, 5-min client TTLs for mutation-invalidated `/portfolio/*` & `/wealth/*` & `/tax/*` endpoints, cold-mount `idbGet` + `fetch` coalescing inside `_API_INFLIGHT_GETS`, `POST /mf-research/catalog/sync` invalidating `research`, `15s` delayed parallel multi-core startup prewarm (`prewarm_portfolio_caches` using bounded `AsyncSessionLocal` concurrency + `run_cpu_chunks` up to 3 chunks), singleflight `asyncio.Lock` coalescing, WAN circuit breaker (`connectivity.py`) + `SKIPPED_OFFLINE` scheduler logs + local `MfCatalog` search fallback, `cookie_secure_for_request` auto-detecting `X-Forwarded-Proto: https`, shutdown `PRAGMA wal_checkpoint(TRUNCATE)` on `main` & `cache_db` (`stop_grace_period: 30s`), `sw.js` `koshx-static-v8` + `koshx-pages-v1` (750ms NetworkFirst app-shell & `RSC: 1` cache up to 50 entries cleared via `CLEAR_USER_CACHES` on logout/401/impersonation, precached `offline.html` fallback, update toast, App Badging, and `navigator.storage.persist()`), client IndexedDB (`idb-cache.ts`, 400-entry LRU) + `BroadcastChannel("koshx_cache_sync")` multi-tab invalidation + awaited mutation invalidation + `If-None-Match` SWR + `koshx:unauthorized` / `koshx:alerts-dirty` + `serverUnreachable` detection + offline stale-IDB fallback + `requestIdleCallback` route-chunk & API prefetch, cold-launch theme init script, and `EChartBox` `IntersectionObserver` + `document.hidden` pause.

---

## 6. Frontend Pages, Calculators, GPU/CPU Optimization & PWA (`frontend/`)

- **27 App Router Pages (`src/app/**/page.tsx`)**:
  `/`, `/alerts`, `/login`, `/mutual-funds`, `/mutual-funds/[assetId]`, `/mutual-funds/explore`, `/mutual-funds/harvesting`, `/gold`, `/nps`, `/fixed-deposits` (`/fixed-income` redirects), `/bank-accounts`, `/loans`, `/calculators`, `/goals`, `/nominees`, `/credit-cards`, `/credit-cards/[id]`, `/vehicles`, `/vehicles/[id]`, `/insurance`, `/tax`, `/tax/recurring-incomes`, `/fy-snapshots`, `/settings` (user settings: Portfolio & Holders, Security & PIN, Personal Data), `/manage` (admin console: Users & Access, Backups & Storage, Sync & System), `/users` (redirects to `/manage?tab=users`).
- **Navigation (`AppShell`)**:
  - **Desktop (`>= 768px` sticky/collapsible sidebar)**: `md:sticky md:top-0 md:h-screen` with `overflow-y-auto` nav and pinned user footer; collapsible between `240px` and `68px` icon rail (`koshx:sidebar_collapsed` in `localStorage`). Sections: `Dashboard`, `Alerts` | **Holdings:** `Mutual Funds`, `Gold`, `NPS`, `Fixed Deposits & PPF`, `Bank Accounts` | **Liabilities:** `Loans` | **Other:** `MF Research`, `Calculators`, `Goals`, `Nominee Matrix`, `Insurance` | **Lifestyle:** `Cards`, `Garage` | **Tax:** `LTCG Harvesting`, `Tax Center` (with link to `/tax/recurring-incomes`), `FY-Wise Wealth` | **Account:** `Settings`, `Manage` (Admin).
  - **Mobile/iOS PWA (`< 768px`)**: Single-row slim sticky header (compact logo, PAN filter, `Alerts`, `Quick Jump`, `Blur ₹`), native pull-to-refresh gesture at scroll top, and fixed safe-area padded bottom tab bar (`Dashboard`, customizable Tab 2 defaulting to `MF`, `Alerts` with unread badge, customizable Tab 4 defaulting to `Tax`, `More`), opening a bottom-sheet `More` drawer with `Customize` (persisting `mobile_nav_slot2`, `mobile_nav_slot4`, `post_unlock_page`, and `always_blur_values` in `UserUiPreferences` + `koshx_always_blur`), quick controls (`Total/Liquid NW`, `Sync Prices`, `Dark/Light Theme`), grouped section links, and `Lock App` / `Sign Out`.
  - **Advisor Engine & Dashboard Intelligence**:
    - Dashboard shows Top 3 Urgent Decisions (linking to `/alerts`), hides `₹0` Net Worth Composition tiles, surfaces **FI Readiness** (3.5% SWR vs effective burn including Loan EMIs + annualized Insurance), **Concentration & Regular-Plan Fee Audit** (AMC `>= 25%`, Regular MF annual drag), and **Cash-Flow SIP Routing %** on Rebalancing.
    - Emergency Fund Runway excludes locked `TAX_SAVER` FDs & NPS Tier-1 debt from `liquid_cushion`, and includes monthly Loan EMIs + Insurance burn in `effective_monthly_burn`.
    - LTCG Harvesting computes `₹1.25L` Sec 112A headroom **per PAN holder** (netting realized LTCL), flags `<= 365d` exit-load risk, and prioritizes exit-load-free lots.
    - Tax Engine includes surcharge marginal relief at ₹50L/₹1Cr/₹2Cr/₹5Cr cliffs, Sec 234C capital-gains timing relief, `80D` statutory ₹1L cap + warnings, and `carry_forward` (`stcl`, `ltcl`).
    - DICGC exposure normalizes bank names (`_normalize_bank_name`); Goals support `BANK_CASH`, 6% inflation-adjusted targets, required monthly SIP @ 10%, and >100% over-allocation warnings; Nominee Matrix ranks missing nominees by ₹ value at risk and supports printable Family ICE Brief; `/nps` supports editable custom E/C/G split (`GET`/`PUT /api/nps/allocation`) used in Dashboard rebalancing.
  - **Responsive Grids, Modals, Tables & Touch Ergonomics**: Core KPI strips use `grid-cols-2 lg:grid-cols-4` (or `grid-cols-2 sm:grid-cols-3`) on mobile with responsive `text-lg sm:text-2xl truncate` figures; touch buttons enforce `h-10`/`h-9` on `< md` (`md:h-9`/`md:h-8` on desktop) and mobile `<input>`/`<select>` controls enforce `min-height: 40px` (`font-size: 16px`); Dashboard places Net Worth Timeline & Asset Allocation charts directly under the KPI strip ahead of Net Worth Composition; `/mutual-funds` places CAS Importer below Holdings/Ledger; shared `Modal` (`src/components/ui/modal.tsx`) renders as a native bottom sheet on `< sm` with safe-area padding; `CommandPalette` adapts for mobile keyboards with an explicit close button; `DataTable` supports `stickyFirstColumn` scoped to `sm:` (`>= 640px`) so mobile tables swipe cleanly edge-to-edge; `Skeleton`/`KpiSkeletonGrid` and `ToastHost` provide zero-CLS loading and non-blocking notifications; `EChartBox` enforces `tooltip.confine: true`, touch-swipeable `legend.type: "scroll"`, and automatic `grid.top`/`grid.bottom` clearance (`>= 44`) so legends never overlap charts; `offline.html` is theme-aware (`koshx_theme`).
- **FY-Wise Wealth (`/fy-snapshots`)**:
  - Displays XIRR-Implied Portfolio Return (INR) card with timeframe selector (`1Y`, `3Y`, `5Y`, `7Y`, `All Time`, defaulting to `7Y`), showing Window XIRR %, Avg Annual Return (`₹/yr`), and Avg Monthly Return (`₹/mo`), alongside March 31 LOCF charts, YoY decomposition, and Sensex/Nifty 50/India CPI benchmarks.
- **Calculators (`src/lib/calculators.ts`, `/calculators`)**:
  1. `calculateLumpsum` (custom compounding periods/yr + inflation adjustment)
  2. `calculateSip` (initial lumpsum + monthly SIP, annuity-due or ordinary, annual step-up %, inflation adjustment)
  3. `calculateSwp` (monthly ledger, step-up %, proportional cost-basis gain tax, depletion & 50-yr sustainability check)
  4. `calculateIdcw` (IDCW Payout vs Reinvest corpus & post-tax cash flows with slab+cess vs equity LTCG above ₹1.25L)
  5. `calculateLoan` (reducing-balance EMI, extra monthly EMI & annual prepayments, interest/months saved)
  6. `compareSwpVsLoan` (`PRE_TAX` | `EQUITY_MF` with annual ₹1.25L 12-month LTCG exemption & 20% STCG | `SLAB_TAX` gross-up, down payment, saved-EMI SIP comparison, 40-iter binary search for break-even SWP return %)
  7. `compareBuyVsRent` (Day-0 cashflow parity, annual rent/maintenance escalations, optional Old Regime Sec 24b tax shield capped ₹2L/yr, optional exit tax + 1% brokerage on property LTCG 12.5% >24m & equity LTCG >12m, inflation-adjusted real wealth, 40-iter binary search for break-even appreciation %)
  8. `calculateXirr` (client XIRR for windowed chart stats)
- **UX State & Security**:
  - `useUrlParam` for bookmarkable tabs/views; `useUserPreferences` (`localStorage` + debounced `/api/system/preferences`) persisting chart timeframes (`dashboard_timeframe`, `pan_timeframe`, `mf_timeframe`, `gold_timeframe`, `mf_deep_timeframe`), legend toggles, `cost_overlay`, `gold_chart_mode`, `selectedHolderId`, `liquidOnly`.
  - Per-device 30-min PIN lock (`koshx:pin_unlock:u${user.id}` in `localStorage`, checked every 15s + focus + visibilitychange, bypassed during impersonation).
  - Privacy blur toggle (`.privacy-blur` applied to all INR amounts, Gold grams/weight, MF/NPS units, and masked chart tooltips/axes) and Dark/Light theme.
- **Performance, GPU/CPU & Mac/iPhone PWA**:
  - `apiFetch` deduplicates concurrent `GET`s, caches read-only endpoints in memory (`120` max FIFO, `300s`/`90s` TTL), invalidates automatically on mutations/sync/auth switches, and polls jobs at 600ms. Active MF view lazy-loads transactions only when opening Transaction Ledger.
  - `EChartBox` caps `devicePixelRatio <= 2`, disables animations by default, auto-applies `sampling: "lttb"` on `line` series > 250 points, uses `lazyUpdate: true`, and throttles `ResizeObserver` via `requestAnimationFrame`.
  - Sticky header avoids `backdrop-blur` compositing overhead; mobile views shield `--pwa-top-inset` (`env(safe-area-inset-top) + 8px` in mobile standalone mode) / `env(safe-area-inset-bottom)` with `appleWebApp.statusBarStyle: "black"`; CSS sets `overscroll-behavior-y: contain`, `touch-action: manipulation`, `16px` mobile form controls, thin theme-matched scrollbars, `prefers-reduced-motion: reduce`, and pinch/gesture zoom prevention (`viewport.userScalable: false` + `PwaRegister` gesture/wheel guards without blocking passive touch scrolling, plus a theme-aware SW update pill) so iOS/Mac PWAs behave like native apps.
  - PWA (`manifest.json`, `logo.png`, `icon-64.png`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`, `appleWebApp` standalone meta + `viewportFit: "cover"`, `sw.js` `koshx-static-v6` + `offline.html`): caches immutable static JS/CSS/font/icon bundles and serves a precached offline shell for unreachable navigation requests while passing `/api/*` directly to network.

---

## 7. Automated Test Suite Blueprint (103 Tests Total)

- **Backend (17 files, 90 tests in `backend/tests/`):**
  `test_edge_cases.py` (26), `test_mf_research.py` (9), `test_new_features.py` (7), `test_xirr.py` (6), `test_credit_cards_and_vehicles.py` (5), `test_fifo.py` (5), `test_phase2_apis.py` (5), `test_upgrade_tracks.py` (5), `test_advisor_audit.py` (4), `test_fixed_income.py` (4), `test_price_sync.py` (3), `test_models_migrations.py` (2), `test_multi_user_auth.py` (2), `test_pricing_locf.py` (2), `test_sgb.py` (2), `test_phase3_wealth.py` (1), `test_phase4_tax_system.py` (1).
- **Frontend (2 files, 13 Node test assertions in `frontend/src/lib/`):**
  `calculators.test.mjs` (8 tests covering Lumpsum, SIP, SWP, IDCW, Loan, SWP vs Loan, Buy vs Rent, XIRR) + `format.test.mjs` (5 tests covering `formatINR`, `formatINRCompact`, `getIndianFY`, `formatDateIN`, `isLtcgEligible`).
- **Verification Commands (Containerized):**
  - Backend: `docker build --target test -t koshx-backend-test ./backend && docker run --rm koshx-backend-test sh -c "ruff check app tests && pytest -v"`
  - Frontend: `docker build --target builder -t koshx-frontend-test ./frontend && docker run --rm koshx-frontend-test sh -c "npm run test:format && npm run typecheck && npm run build"`
