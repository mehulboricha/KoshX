"""asset tax_classification and is_custom_allocation

Revision ID: a1b2c3d4e5f6
Revises: 9f7a3b4c6d5e
Create Date: 2026-12-10 17:40:00.000000

"""
from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "a1b2c3d4e5f6"
down_revision: Union[str, Sequence[str], None] = "9f7a3b4c6d5e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "assets",
        sa.Column("tax_classification", sa.String(length=30), nullable=True),
    )
    op.add_column(
        "assets",
        sa.Column("is_custom_allocation", sa.Boolean(), server_default=sa.false(), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("assets", "is_custom_allocation")
    op.drop_column("assets", "tax_classification")
