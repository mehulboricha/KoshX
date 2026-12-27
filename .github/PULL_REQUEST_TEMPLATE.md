## Summary
<!-- Describe what this PR changes and why. -->

## Related Issue
<!-- Closes #... (if applicable) -->

## Checklist
- [ ] Zero real personal data, PANs, credentials, or private `.db` files in the diff
- [ ] Backend checks pass (`ruff check app tests && pytest -v`)
- [ ] Frontend checks pass (`npm run test:format && npm run typecheck && npm run build`)
- [ ] Database changes (if any) include a backward-compatible Alembic batch migration (`render_as_batch=True`)
- [ ] New UI values respect Privacy Mode blur (`.privacy-blur`), dark/light themes, and `en-IN` / `Asia/Kolkata` formatting
- [ ] `AGENTS.md` (and `README.md` if user-facing) updated to stay in sync
