"""fixed deposit periodic_payout column

Revision ID: 5b3c9d0e2f1a
Revises: 4a2b8c9d1e0f
Create Date: 2026-12-09 11:55:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '5b3c9d0e2f1a'
down_revision: Union[str, Sequence[str], None] = '4a2b8c9d1e0f'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('fixed_deposits', schema=None) as batch_op:
        batch_op.add_column(sa.Column('periodic_payout', sa.Numeric(20, 6), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('fixed_deposits', schema=None) as batch_op:
        batch_op.drop_column('periodic_payout')
