from __future__ import annotations

from datetime import date
from pathlib import Path

import httpx
import pyotp
import pytest
from fastapi.routing import APIRoute
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.database import create_engine_from_url, get_db
from app.main import create_app
from app.models import Asset, Base, SyncLog, User
from app.services.auth import auth_rate_limiter, ensure_default_admin_user
from app.services.price_sync import sync_all_sources


@pytest.mark.asyncio
async def test_multi_user_auth_2fa_isolation_and_impersonation(tmp_path: Path) -> None:
    db_file = tmp_path / "multi_user.db"
    engine = create_engine_from_url(f"sqlite+aiosqlite:///{db_file}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    app = create_app()

    async def _override_db():
        async with session_factory() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    transport = httpx.ASGITransport(app=app)

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as admin_client, httpx.AsyncClient(
        transport=transport, base_url="http://test"
    ) as bob_client:
        # 1. Unauthenticated requests fail closed even on fresh empty DB
        me0 = await admin_client.get("/api/auth/me")
        assert me0.status_code == 200
        assert me0.json()["authenticated"] is False
        assert me0.json()["setup_required"] is True
        assert (await admin_client.get("/api/holders")).status_code == 401

        # 2. First-time Admin setup works once and issues session cookie
        setup_res = await admin_client.post(
            "/api/auth/setup",
            json={
                "email": "admin@koshx.local",
                "name": "Admin User",
                "password": "StrongAdminPassword!1",
            },
        )
        assert setup_res.status_code == 201
        assert setup_res.json()["user"]["role"] == "ADMIN"

        dup_setup = await bob_client.post(
            "/api/auth/setup",
            json={"email": "hacker@koshx.local", "name": "H", "password": "Password123!"},
        )
        assert dup_setup.status_code == 403

        # 3. Admin creates Holder + Bank Account + Goal
        admin_h = (
            await admin_client.post(
                "/api/holders",
                json={"name": "Admin PAN", "pan": "ADMNA1234N", "default_tax_regime": "NEW"},
            )
        ).json()
        admin_bank = (
            await admin_client.post(
                "/api/bank-accounts",
                json={
                    "holder_id": admin_h["id"],
                    "bank_name": "HDFC Bank",
                    "account_type": "SAVINGS",
                    "initial_balance": 500000,
                },
            )
        ).json()
        admin_goal = (
            await admin_client.post(
                "/api/goals",
                json={"name": "Admin Goal", "target_corpus": 1000000, "target_date": "2030-03-31"},
            )
        ).json()

        # 4. Admin creates regular user Bob
        bob_created = await admin_client.post(
            "/api/admin/users",
            json={
                "email": "bob@koshx.local",
                "name": "Bob Investor",
                "password": "BobPassword!1",
                "role": "USER",
            },
        )
        assert bob_created.status_code == 201
        bob_id = bob_created.json()["id"]

        # Self-delete & self-disable guarded
        me_admin = (await admin_client.get("/api/auth/me")).json()["user"]
        assert (await admin_client.delete(f"/api/admin/users/{me_admin['id']}")).status_code == 400
        assert (await admin_client.patch(f"/api/admin/users/{me_admin['id']}", json={"is_active": False})).status_code == 400

        # 5. Bob logs in and adds his own isolated PAN (even same PAN string allowed per-user!) + Bank + Goal
        bob_login = await bob_client.post(
            "/api/auth/login",
            json={"email": "bob@koshx.local", "password": "BobPassword!1"},
        )
        assert bob_login.status_code == 200
        assert bob_login.json()["authenticated"] is True

        # Non-admin blocked from admin endpoints and DB backups
        assert (await bob_client.get("/api/admin/users")).status_code == 403
        assert (await bob_client.get("/api/system/backup/json")).status_code == 403

        bob_h = (
            await bob_client.post(
                "/api/holders",
                json={"name": "Bob PAN", "pan": "BOBXX1234Z", "default_tax_regime": "NEW"},
            )
        ).json()
        await bob_client.post(
            "/api/bank-accounts",
            json={
                "holder_id": bob_h["id"],
                "bank_name": "ICICI Bank",
                "account_type": "SAVINGS",
                "initial_balance": 100000,
            },
        )
        await bob_client.post(
            "/api/goals",
            json={"name": "Bob Goal", "target_corpus": 250000, "target_date": "2029-03-31"},
        )

        # Verify strict isolation between Admin and Bob
        bob_holders = (await bob_client.get("/api/holders")).json()
        assert [h["pan"] for h in bob_holders] == ["BOBXX1234Z"]
        bob_goals = (await bob_client.get("/api/goals")).json()["goals"]
        assert [g["name"] for g in bob_goals] == ["Bob Goal"]
        bob_dash = (await bob_client.get("/api/portfolio/summary")).json()
        assert bob_dash["kpis"]["total_net_worth"] == 100000.0

        # IDOR protection across resources
        assert (await bob_client.get(f"/api/tax/summary?holder_id={admin_h['id']}")).status_code == 404
        assert (
            await bob_client.put(
                f"/api/bank-accounts/{admin_bank['id']}/current-balance",
                json={"balance": 1},
            )
        ).status_code == 404
        assert (await bob_client.delete(f"/api/goals/{admin_goal['id']}")).status_code == 404

        # 6. Enable & verify Google Authenticator TOTP 2FA on Bob
        setup_2fa = await bob_client.post("/api/auth/2fa/setup", json={"password": "BobPassword!1"})
        assert setup_2fa.status_code == 200
        secret = setup_2fa.json()["secret"]
        assert setup_2fa.json()["qr_data_uri"].startswith("data:image/svg+xml")

        bad_conf = await bob_client.post("/api/auth/2fa/confirm", json={"code": "000000"})
        assert bad_conf.status_code == 400

        totp_now = pyotp.TOTP(secret).now()
        ok_conf = await bob_client.post("/api/auth/2fa/confirm", json={"code": totp_now})
        assert ok_conf.status_code == 200
        backup_codes = ok_conf.json()["backup_codes"]
        assert len(backup_codes) == 8

        # Logout and log back in with 2FA challenge -> single-use backup code
        await bob_client.post("/api/auth/logout")
        step1 = await bob_client.post(
            "/api/auth/login",
            json={"email": "bob@koshx.local", "password": "BobPassword!1"},
        )
        assert step1.status_code == 200
        assert step1.json()["requires_2fa"] is True
        chal = step1.json()["challenge_token"]
        assert (await bob_client.get("/api/holders")).status_code == 401

        step2 = await bob_client.post(
            "/api/auth/verify-2fa",
            json={"challenge_token": chal, "code": backup_codes[0]},
        )
        assert step2.status_code == 200
        assert step2.json()["authenticated"] is True
        assert step2.json()["user"]["backup_codes_remaining"] == 7

        # Reusing burned backup code fails
        await bob_client.post("/api/auth/logout")
        step1b = (
            await bob_client.post(
                "/api/auth/login",
                json={"email": "bob@koshx.local", "password": "BobPassword!1"},
            )
        ).json()
        assert (
            await bob_client.post(
                "/api/auth/verify-2fa",
                json={"challenge_token": step1b["challenge_token"], "code": backup_codes[0]},
            )
        ).status_code == 401

        # Re-authenticate Bob using live TOTP code and change password (invalidates prior cookies)
        live_code = pyotp.TOTP(secret).now()
        assert (
            await bob_client.post(
                "/api/auth/verify-2fa",
                json={"challenge_token": step1b["challenge_token"], "code": live_code},
            )
        ).status_code == 200

        old_cookie = bob_client.cookies.get("koshx_session")
        assert old_cookie is not None
        cp = await bob_client.post(
            "/api/auth/change-password",
            json={"current_password": "BobPassword!1", "new_password": "BobNewPassword!2"},
        )
        assert cp.status_code == 200

        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://test",
            cookies={"koshx_session": old_cookie},
        ) as stale_client:
            assert (await stale_client.get("/api/holders")).status_code == 401

        # 7. Admin impersonates Bob without Bob's password/2FA, sees Bob's PAN, then stops impersonation
        imp = await admin_client.post(f"/api/admin/users/{bob_id}/impersonate")
        assert imp.status_code == 200
        me_imp = (await admin_client.get("/api/auth/me")).json()
        assert me_imp["impersonating"] is True
        assert me_imp["user"]["email"] == "bob@koshx.local"
        assert [h["pan"] for h in (await admin_client.get("/api/holders")).json()] == ["BOBXX1234Z"]
        # While impersonating non-admin Bob, admin endpoints are forbidden
        assert (await admin_client.get("/api/admin/users")).status_code == 403

        stop = await admin_client.post("/api/admin/impersonation/stop")
        assert stop.status_code == 200
        me_restored = (await admin_client.get("/api/auth/me")).json()
        assert me_restored["impersonating"] is False
        assert me_restored["user"]["email"] == "admin@koshx.local"
        assert [h["pan"] for h in (await admin_client.get("/api/holders")).json()] == ["ADMNA1234N"]

        # 8. Admin disables Bob -> Bob's active session immediately becomes unauthorized (401)
        assert (await bob_client.get("/api/holders")).status_code == 200
        await admin_client.patch(f"/api/admin/users/{bob_id}", json={"is_active": False})
        assert (await bob_client.get("/api/holders")).status_code == 401
        assert (
            await bob_client.post(
                "/api/auth/login",
                json={"email": "bob@koshx.local", "password": "BobNewPassword!2"},
            )
        ).status_code == 403

        # Re-enable, reset 2FA, then delete Bob cleanly
        await admin_client.patch(f"/api/admin/users/{bob_id}", json={"is_active": True})
        assert (await admin_client.post(f"/api/admin/users/{bob_id}/reset-2fa")).status_code == 200
        assert (await admin_client.delete(f"/api/admin/users/{bob_id}")).status_code == 204
        assert len((await admin_client.get("/api/admin/users")).json()) == 1

    await engine.dispose()
    _ = date.today()


@pytest.mark.asyncio
async def test_default_admin_rate_limit_audit_exports_sync_cooldown_and_route_auth(tmp_path: Path) -> None:
    auth_rate_limiter.reset_all()
    db_file = tmp_path / "sec_test.db"
    engine = create_engine_from_url(f"sqlite+aiosqlite:///{db_file}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    # 1. Fresh DB seeds demo account only (no hardcoded admin) and requires /api/auth/setup
    async with session_factory() as s:
        seeded = await ensure_default_admin_user(s)
        assert seeded is None
        demo_row = (await s.execute(select(User).where(User.email == "demo"))).scalar_one_or_none()
        assert demo_row is not None
        assert demo_row.role == "USER"
        assert await ensure_default_admin_user(s) is None

    app = create_app()

    async def _override_db():
        async with session_factory() as s:
            yield s

    app.dependency_overrides[get_db] = _override_db
    transport = httpx.ASGITransport(app=app)

    # 2. Verify EVERY protected API route rejects unauthenticated access cleanly
    public_allowed = {
        "/api/health",
        "/api/auth/me",
        "/api/auth/setup",
        "/api/auth/login",
        "/api/auth/verify-2fa",
        "/api/auth/logout",
        "/api/system/auth/status",
        "/api/system/auth/verify",
        "/api/system/bootstrap",
    }
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as anon:
        for route in app.routes:
            if not isinstance(route, APIRoute) or route.path in public_allowed:
                continue
            test_path = route.path.replace("{holder_id}", "1").replace("{asset_id}", "1").replace("{tx_id}", "1")
            test_path = test_path.replace("{account_id}", "1").replace("{fd_id}", "1").replace("{entry_id}", "1")
            test_path = test_path.replace("{val_id}", "1").replace("{loan_id}", "1").replace("{rc_id}", "1")
            test_path = test_path.replace("{pp_id}", "1").replace("{goal_id}", "1").replace("{user_id}", "1")
            test_path = test_path.replace("{job_id}", "missing").replace("{fy}", "FY%202025-26").replace("{scheme_code}", "122639")
            method = sorted(route.methods - {"HEAD", "OPTIONS"})[0]
            resp = await anon.request(method, test_path)
            assert resp.status_code in (401, 403, 422), f"Unprotected {method} {route.path} -> {resp.status_code}"
            assert resp.status_code != 200, f"Endpoint {method} {route.path} leaked 200 without auth!"

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as admin_client, httpx.AsyncClient(
        transport=transport, base_url="http://test"
    ) as bob_client:
        # 3. First-time admin setup (username allowed, no hardcoded admin) + rate limiting
        me_pre = (await admin_client.get("/api/auth/me")).json()
        assert me_pre["setup_required"] is True
        setup_res = await admin_client.post(
            "/api/auth/setup",
            json={"email": "founder", "name": "Founder Admin", "password": "AdminPassword!1"},
        )
        assert setup_res.status_code == 201
        assert setup_res.json()["user"]["email"] == "founder"
        assert (await admin_client.get("/api/auth/me")).json()["setup_required"] is False

        # Admin can update own username via /api/auth/profile
        prof_res = await admin_client.patch("/api/auth/profile", json={"email": "admin_user"})
        assert prof_res.status_code == 200
        assert prof_res.json()["email"] == "admin_user"

        await admin_client.post("/api/auth/logout")
        for _ in range(5):
            fail = await admin_client.post(
                "/api/auth/login",
                json={"email": "admin_user", "password": "wrong-password"},
            )
            assert fail.status_code == 401
        blocked = await admin_client.post(
            "/api/auth/login",
            json={"email": "admin_user", "password": "wrong-password"},
        )
        assert blocked.status_code == 429
        assert "Retry-After" in blocked.headers

        # Reset limiter for clean test of valid admin login
        auth_rate_limiter.clear("login:127.0.0.1:admin_user")
        auth_rate_limiter.clear("login_ip:127.0.0.1")
        ok_login = await admin_client.post(
            "/api/auth/login",
            json={"email": "admin_user", "password": "AdminPassword!1"},
        )
        assert ok_login.status_code == 200
        assert ok_login.json()["user"]["email"] == "admin_user"

        # Demo account (demo / demo) logs in with rich pre-seeded wealth data
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as demo_client:
            demo_login = await demo_client.post("/api/auth/login", json={"email": "demo", "password": "demo"})
            assert demo_login.status_code == 200
            assert demo_login.json()["user"]["email"] == "demo"
            demo_holders = (await demo_client.get("/api/holders")).json()
            assert len(demo_holders) == 2
            demo_summary = (await demo_client.get("/api/portfolio/summary")).json()
            assert demo_summary["kpis"]["total_net_worth"] > 0

        # 4. Create Admin holder & User Bob + Bob holder, verify per-user export & Admin JSON backup/restore
        await admin_client.post(
            "/api/holders",
            json={"name": "Admin Family", "pan": "ADMIN1234A", "default_tax_regime": "NEW"},
        )
        await admin_client.post(
            "/api/admin/users",
            json={"email": "bob@koshx.local", "name": "Bob", "password": "BobPassword!1", "role": "USER"},
        )
        assert (
            await bob_client.post(
                "/api/auth/login",
                json={"email": "bob@koshx.local", "password": "BobPassword!1"},
            )
        ).status_code == 200
        await bob_client.post(
            "/api/holders",
            json={"name": "Bob Holder", "pan": "BOBXX1234B", "default_tax_regime": "NEW"},
        )

        # Bob's per-user export contains strictly Bob's PAN and no secrets
        bob_export = await bob_client.get("/api/system/export/my-data")
        assert bob_export.status_code == 200
        bob_data = bob_export.json()
        assert bob_data["format"] == "koshx-user-export-v1"
        assert [h["pan"] for h in bob_data["data"]["holders"]] == ["BOBXX1234B"]
        assert "password_hash" not in bob_data["user"]

        # Bob cannot trigger force sync (403)
        assert (await bob_client.post("/api/sync/run?force=true")).status_code == 403

        # Admin full backup includes all tables + check audit log before restore wipes back to backup point
        admin_backup = await admin_client.get("/api/system/backup/json")
        assert admin_backup.status_code == 200
        b_tables = admin_backup.json()["tables"]
        assert {"users", "holders", "audit_logs", "price_history", "transactions"}.issubset(b_tables.keys())
        # Users: admin + demo + bob; Holders: 2 demo + 1 admin + 1 bob
        assert len(b_tables["holders"]) == 4
        assert len(b_tables["users"]) == 3

        logs = (await admin_client.get("/api/admin/audit-logs?limit=50")).json()
        actions = {row["action"] for row in logs}
        assert {
            "LOGIN_FAILED",
            "LOGIN_RATE_LIMITED",
            "LOGIN_SUCCESS",
            "USER_CREATED",
            "USER_EXPORT_JSON",
            "ADMIN_BACKUP_JSON",
        }.issubset(actions)

        restore = await admin_client.post(
            "/api/system/restore/json",
            files={"file": ("backup.json", admin_backup.text, "application/json")},
        )
        assert restore.status_code == 200
        assert restore.json()["counts"]["holders"] == 4
        logs_after = (await admin_client.get("/api/admin/audit-logs?limit=10")).json()
        assert logs_after[0]["action"] == "ADMIN_RESTORE_JSON"

    # 6. Shared Price Sync cooldown prevents frequent repeated scraping across users
    async with session_factory() as s:
        existing_ibja = (
            await s.execute(select(Asset).where(Asset.asset_class == "BENCHMARK", Asset.symbol_or_amfi_code == "IBJA_999"))
        ).scalar_one_or_none()
        if not existing_ibja:
            s.add(Asset(asset_class="BENCHMARK", symbol_or_amfi_code="IBJA_999", name="IBJA 999", gold_pct=100))
        s.add(SyncLog(source="IBJA", status="SUCCESS", assets_updated=1, prices_inserted=1))
        await s.commit()

        cooldown_res = await sync_all_sources(s, sources=["IBJA"], cooldown_minutes=30)
        assert len(cooldown_res) == 1
        assert cooldown_res[0]["status"] == "SKIPPED_COOLDOWN"

    auth_rate_limiter.reset_all()
    await engine.dispose()
