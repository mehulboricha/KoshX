from __future__ import annotations

import json

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.database import get_db
from app.main import create_app
from app.models import User


@pytest.mark.asyncio
async def test_phase4_tax_action_center_backup_and_pin(db_session: AsyncSession) -> None:
    app = create_app()

    async def _override_db():
        yield db_session

    async def _override_user():
        return (
            await db_session.execute(select(User).where(User.role == "ADMIN").order_by(User.id))
        ).scalars().first()

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = _override_user
    transport = httpx.ASGITransport(app=app)

    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # 1. Versioned FY tax rules (4 seeded FYs)
        rules = (await client.get("/api/tax/rules")).json()
        fys = {r["fy"] for r in rules}
        assert {"FY 2023-24", "FY 2024-25", "FY 2025-26", "FY 2026-27"}.issubset(fys)

        # 2. Seed demo family data
        await client.post("/api/demo/seed")
        holders = (await client.get("/api/holders")).json()
        h1_id = holders[0]["id"]

        # 3. Manual income + Rental (30% std deduction) + Old deductions in FY 2025-26
        await client.put(
            "/api/tax/manual-income",
            json={
                "holder_id": h1_id,
                "fy": "FY 2025-26",
                "savings_interest": "14000",
                "pension_income": "1100000",
                "gross_rent": "240000",
                "municipal_tax": "20000",
                "home_loan_interest_24b": "50000",
                "deduction_80c": "150000",
                "deduction_80d": "25000",
            },
        )
        # Log TDS + Advance Tax
        await client.post(
            "/api/tax/taxes-paid",
            json={
                "holder_id": h1_id,
                "fy": "FY 2025-26",
                "date": "2025-09-10",
                "tax_type": "TDS",
                "source_or_challan": "Bank TDS",
                "amount": "15000",
            },
        )

        tax = (await client.get(f"/api/tax/summary?holder_id={h1_id}&fy=FY+2025-26")).json()
        # Net rent = (240k - 20k) * 0.7 - 50k = 154k - 50k = 104k
        assert tax["manual_income"]["net_rental_new"] == 104000.0
        # Auto-linked 80TTA capped at 10,000
        assert tax["manual_income"]["effective_80tta_ttb"] == 10000.0
        # Auto-aggregated SGB + FD interest should be > 0
        assert tax["auto_income"]["sgb_interest"] > 0
        assert tax["auto_income"]["fd_interest"] > 0
        # Side-by-side comparison & Advance Tax milestones
        assert tax["comparison"]["recommended_regime"] in {"OLD", "NEW"}
        assert len(tax["advance_tax_milestones"]) == 4
        assert tax["reconciliation"]["total_tds_tcs"] == 15000.0

        # Test FY 2025-26 New Regime Sec 87A 12L rebate on pure pension of ₹12.5L
        await client.put(
            "/api/tax/manual-income",
            json={"holder_id": holders[1]["id"], "fy": "FY 2025-26", "pension_income": "1250000"},
        )
        tax_h2 = (await client.get(f"/api/tax/summary?holder_id={holders[1]['id']}&fy=FY+2025-26")).json()
        # 12.5L - 75k std deduction = 11.75L <= 12L -> slab tax fully rebated under 87A!
        assert tax_h2["comparison"]["new_regime"]["normal_taxable_income"] == 1175000.0
        assert tax_h2["comparison"]["new_regime"]["rebate_87a"] == tax_h2["comparison"]["new_regime"]["slab_tax"]

        # 4. Smart Action Center & Read/Unread workflow
        ac = (await client.get("/api/action-center")).json()
        cats = {a["category"] for a in ac["alerts"]}
        assert "FD_MATURITY" in cats
        assert "DICGC_LIMIT" in cats
        assert "SGB_REDEMPTION" in cats
        assert "NOMINEE_MISSING" in cats
        assert ac["read_count"] == 0
        assert ac["read_alerts"] == []
        assert all(a["id"] for a in ac["alerts"])

        first_alert = ac["alerts"][0]
        total_initial = ac["count"]
        read_resp = await client.post("/api/action-center/read", json={"alert_ids": [first_alert["id"]]})
        assert read_resp.status_code == 200
        ac_after_read = (await client.get("/api/action-center")).json()
        assert ac_after_read["count"] == total_initial - 1
        assert ac_after_read["read_count"] == 1
        assert all(a["id"] != first_alert["id"] for a in ac_after_read["alerts"])
        assert ac_after_read["read_alerts"][0]["id"] == first_alert["id"]
        assert ac_after_read["read_alerts"][0]["read_at"]

        unread_resp = await client.post("/api/action-center/unread", json={"alert_ids": [first_alert["id"]]})
        assert unread_resp.status_code == 200
        ac_after_unread = (await client.get("/api/action-center")).json()
        assert ac_after_unread["count"] == total_initial
        assert ac_after_unread["read_count"] == 0
        assert any(a["id"] == first_alert["id"] for a in ac_after_unread["alerts"])

        # 5. JSON Backup & Restore round-trip
        backup_resp = await client.get("/api/system/backup/json")
        assert backup_resp.status_code == 200
        backup_json = backup_resp.json()
        assert len(backup_json["tables"]["holders"]) == 2

        restore_resp = await client.post(
            "/api/system/restore/json",
            files={"file": ("backup.json", json.dumps(backup_json), "application/json")},
        )
        assert restore_resp.status_code == 200
        assert restore_resp.json()["restored"] is True
        assert restore_resp.json()["counts"]["holders"] == 2

        bad_restore = await client.post(
            "/api/system/restore/json",
            files={"file": ("broken.json", "{truncated", "application/json")},
        )
        assert bad_restore.status_code == 400

        # Restoring a backup where the currently logged-in admin ID does not exist in backup_json["tables"]["users"]
        diff_admin_backup = json.loads(json.dumps(backup_json))
        diff_admin_backup["tables"]["audit_logs"] = []
        diff_admin_backup["tables"]["users"] = [
            {**u, "id": u["id"] + 100} for u in diff_admin_backup["tables"]["users"]
        ]
        for tbl_name in ("holders", "goals", "mf_watchlist", "credit_cards", "vehicles"):
            for r in diff_admin_backup["tables"].get(tbl_name, []):
                if r.get("user_id") is not None:
                    r["user_id"] = r["user_id"] + 100
        fk_safe_restore = await client.post(
            "/api/system/restore/json",
            files={"file": ("diff_uid.json", json.dumps(diff_admin_backup), "application/json")},
        )
        assert fk_safe_restore.status_code == 200
        assert fk_safe_restore.json()["restored"] is True
        assert fk_safe_restore.json()["reauth_required"] is False
        assert "koshx_session=" in (fk_safe_restore.headers.get("set-cookie") or "")

        # If the restored backup has both a different admin ID and different admin email, signal reauth_required=True cleanly
        diff_email_backup = json.loads(json.dumps(backup_json))
        diff_email_backup["tables"]["audit_logs"] = []
        diff_email_backup["tables"]["users"] = [
            {**u, "id": u["id"] + 200, "email": f"other-{u['email']}"}
            for u in diff_email_backup["tables"]["users"]
        ]
        for tbl_name in ("holders", "goals", "mf_watchlist", "credit_cards", "vehicles"):
            for r in diff_email_backup["tables"].get(tbl_name, []):
                if r.get("user_id") is not None:
                    r["user_id"] = r["user_id"] + 200
        reauth_restore = await client.post(
            "/api/system/restore/json",
            files={"file": ("diff_email.json", json.dumps(diff_email_backup), "application/json")},
        )
        assert reauth_restore.status_code == 200
        assert reauth_restore.json()["restored"] is True
        assert reauth_restore.json()["reauth_required"] is True
        # Restore original user IDs back before subsequent steps
        restore_back = await client.post(
            "/api/system/restore/json",
            files={"file": ("backup.json", json.dumps(backup_json), "application/json")},
        )
        assert restore_back.status_code == 200

        # 6. Optional Local PIN Auth
        assert (await client.get("/api/system/auth/status")).json()["pin_enabled"] is False
        await client.post("/api/system/auth/set-pin", json={"pin": "4321"})
        assert (await client.get("/api/system/auth/status")).json()["pin_enabled"] is True

        bad = await client.post("/api/system/auth/verify", json={"pin": "0000"})
        assert bad.status_code == 401
        ok = await client.post("/api/system/auth/verify", json={"pin": "4321"})
        assert ok.status_code == 200
        assert ok.json()["authenticated"] is True

        await client.post("/api/system/auth/disable")
        assert (await client.get("/api/system/auth/status")).json()["pin_enabled"] is False
