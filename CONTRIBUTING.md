# Contributing to KoshX

Thank you for your interest in contributing to **KoshX**! Whether you're fixing a tax edge case, improving Raspberry Pi performance, polishing the PWA UI, or adding a new calculator, your contributions are welcome.

---

## Development Setup

### Option 1: Dockerized Test & Build Runners (Recommended)
No local Python or Node toolchain is required beyond Docker:

```bash
# Backend lint + full pytest suite
docker build --target test -t koshx-backend-test ./backend
docker run --rm koshx-backend-test sh -c "ruff check app tests && pytest -v"

# Frontend tests, TypeScript check, and production Next.js build
docker build --target builder -t koshx-frontend-test ./frontend
docker run --rm koshx-frontend-test sh -c "npm run test:format && npm run typecheck && npm run build"
```

### Option 2: Local Toolchains
- **Backend (Python 3.11+):**
  ```bash
  cd backend
  python3 -m venv .venv
  .venv/bin/pip install -e ".[dev]"
  .venv/bin/alembic upgrade head
  .venv/bin/ruff check app tests && .venv/bin/pytest -v
  ```
- **Frontend (Node.js 22+):**
  ```bash
  cd frontend
  npm ci
  npm run test:format && npm run typecheck && npm run build
  ```

---

## Core Engineering & Privacy Guidelines

Before opening a Pull Request, please read [AGENTS.md](AGENTS.md) for the full architecture and rules. In particular:

1. **Zero Personal Data:** Never commit real PANs, names, bank/policy numbers, CAS files, `.db` files, or credentials. Use generic fixtures or the built-in `demo` seed.
2. **Indian Fiscal & Locale Standards:**
   - Currency formatting uses `en-IN` (`₹12,34,567`).
   - Dates use `DD-MM-YYYY` in `Asia/Kolkata` (IST), with Financial Years running **April 1 – March 31**.
   - Equity LTCG requires **strictly more than 12 calendar months** (`relativedelta(months=12) < eval_date`).
3. **Strict Isolation Boundaries:** Keep **Credit Cards (`/credit-cards`)**, **Vehicles (`/vehicles`)**, and **Insurance (`/insurance`)** isolated from Net Worth, Assets, Liabilities, FY Snapshots, and Tax calculations.
4. **Database Migrations:** Always add an Alembic batch-mode migration (`render_as_batch=True`) for schema changes so SQLite upgrades remain backward-compatible.
5. **Pi 4 & PWA Efficiency:** Keep backend workers single-process SQLite-safe, avoid N+1 queries, and preserve Privacy Mode blur + dark/light theme compatibility on all new UI fields.
6. **Keep Docs Synced:** Update [AGENTS.md](AGENTS.md) (and [README.md](README.md) for user-facing changes) in the same PR.

---

## Pull Request Process

1. Fork the repository and create a feature branch from `main` (e.g., `feat/my-improvement` or `fix/tax-edge-case`).
2. Add or update unit/integration tests (`backend/tests/` or `frontend/src/lib/*.test.mjs`).
3. Ensure both backend (`ruff` + `pytest`) and frontend (`test:format`, `typecheck`, `build`) pass.
4. Open a Pull Request using the PR template and clearly describe what changed and why.
