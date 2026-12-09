"""multi-user accounts, TOTP 2FA, and user-scoped holders/goals

Revision ID: 7d5e1f2a4b3c
Revises: 6c4d0e1f3a2b
Create Date: 2026-12-09 17:45:00.000000

"""
from __future__ import annotations

import json
import os
import secrets
from datetime import datetime, timezone
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

from app.services.auth import hash_password

revision: str = "7d5e1f2a4b3c"
down_revision: Union[str, Sequence[str], None] = "6c4d0e1f3a2b"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("role", sa.String(length=20), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("totp_secret", sa.String(length=64), nullable=True),
        sa.Column("totp_pending_secret", sa.String(length=64), nullable=True),
        sa.Column("totp_enabled", sa.Boolean(), nullable=False),
        sa.Column("backup_codes_json", sa.JSON(), nullable=True),
        sa.Column("token_version", sa.Integer(), nullable=False),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_users")),
    )
    op.create_index(op.f("ix_users_email"), "users", ["email"], unique=True)

    bind = op.get_bind()
    holder_count = bind.execute(sa.text("SELECT COUNT(*) FROM holders")).scalar() or 0
    goal_count = bind.execute(sa.text("SELECT COUNT(*) FROM goals")).scalar() or 0
    now_iso = datetime.now(timezone.utc).isoformat()

    if holder_count > 0 or goal_count > 0:
        bootstrap_pw = os.environ.get("KOSHX_BOOTSTRAP_ADMIN_PASSWORD") or secrets.token_urlsafe(32)
        pw_hash = hash_password(bootstrap_pw)
        admin_email = (os.environ.get("KOSHX_BOOTSTRAP_ADMIN_EMAIL") or "admin@koshx.local").strip().lower()
        bind.execute(
            sa.text(
                "INSERT INTO users (id, email, name, password_hash, role, is_active, totp_enabled, token_version, created_at, updated_at) "
                "VALUES (1, :email, :name, :pw_hash, 'ADMIN', 1, 0, 1, :ts, :ts)"
            ),
            {"email": admin_email, "name": "Administrator", "pw_hash": pw_hash, "ts": now_iso},
        )

        # Scope existing single-user settings to user 1
        for key in ("target_allocation", "india_cpi_by_fy"):
            val = bind.execute(
                sa.text("SELECT value_json FROM app_settings WHERE key = :k"),
                {"k": key},
            ).scalar_one_or_none()
            if val is not None:
                val_str = val if isinstance(val, str) else json.dumps(val)
                bind.execute(
                    sa.text(
                        "INSERT OR IGNORE INTO app_settings (key, value_json, updated_at) VALUES (:nk, :v, :ts)"
                    ),
                    {"nk": f"{key}:u1", "v": val_str, "ts": now_iso},
                )

    with op.batch_alter_table("holders", schema=None, recreate="always") as batch_op:
        batch_op.add_column(sa.Column("user_id", sa.Integer(), server_default="1", nullable=False))
        batch_op.drop_index(op.f("ix_holders_pan"))
        batch_op.create_index(op.f("ix_holders_pan"), ["pan"], unique=False)
        batch_op.create_index(op.f("ix_holders_user_id"), ["user_id"], unique=False)
        batch_op.create_unique_constraint("uq_holder_user_pan", ["user_id", "pan"])
        batch_op.create_foreign_key(
            op.f("fk_holders_user_id_users"),
            "users",
            ["user_id"],
            ["id"],
            ondelete="CASCADE",
        )

    with op.batch_alter_table("holders", schema=None) as batch_op:
        batch_op.alter_column("user_id", server_default=None)

    with op.batch_alter_table("goals", schema=None, recreate="always") as batch_op:
        batch_op.add_column(sa.Column("user_id", sa.Integer(), server_default="1", nullable=False))
        batch_op.create_index(op.f("ix_goals_user_id"), ["user_id"], unique=False)
        batch_op.create_foreign_key(
            op.f("fk_goals_user_id_users"),
            "users",
            ["user_id"],
            ["id"],
            ondelete="CASCADE",
        )

    with op.batch_alter_table("goals", schema=None) as batch_op:
        batch_op.alter_column("user_id", server_default=None)


def downgrade() -> None:
    with op.batch_alter_table("goals", schema=None, recreate="always") as batch_op:
        batch_op.drop_constraint(op.f("fk_goals_user_id_users"), type_="foreignkey")
        batch_op.drop_index(op.f("ix_goals_user_id"))
        batch_op.drop_column("user_id")

    with op.batch_alter_table("holders", schema=None, recreate="always") as batch_op:
        batch_op.drop_constraint(op.f("fk_holders_user_id_users"), type_="foreignkey")
        batch_op.drop_constraint("uq_holder_user_pan", type_="unique")
        batch_op.drop_index(op.f("ix_holders_user_id"))
        batch_op.drop_index(op.f("ix_holders_pan"))
        batch_op.create_index(op.f("ix_holders_pan"), ["pan"], unique=True)
        batch_op.drop_column("user_id")

    op.drop_index(op.f("ix_users_email"), table_name="users")
    op.drop_table("users")
