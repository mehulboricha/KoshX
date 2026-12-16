# Project Maintenance Rules (KoshX)

1. **Keep `REBUILD_PROMPT.md` Up to Date Automatically**:
   - Whenever you add, remove, or modify database models, Alembic migrations, financial/tax engine rules, API endpoints, services, caching/PWA behavior, frontend routes/pages, calculators, Docker/runtime configuration, or test suites in this repository, update `REBUILD_PROMPT.md` in the same task before finishing or committing so it remains an accurate, self-contained specification for regenerating KoshX from scratch.
   - Keep `REBUILD_PROMPT.md` strictly free of real personal data, private PANs, personal credentials, or live portfolio numbers (use only generic placeholder examples or documented demo defaults).

2. **Verification, Commit & Auto-Push to `main`**:
   - Backend (Dockerized, or local `.venv` if present): `docker build --target test -t koshx-backend-test ./backend && docker run --rm koshx-backend-test sh -c "ruff check app tests && pytest -v"`.
   - Frontend (Dockerized, or local `npm` if present): `docker build --target builder -t koshx-frontend-test ./frontend && docker run --rm koshx-frontend-test sh -c "npm run test:format && npm run typecheck && npm run build"`.
   - After passing verification and ensuring zero personal data/credentials exist in the diff, automatically commit to `main` and run `git push origin main`.
