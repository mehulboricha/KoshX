"""loan first_emi_date and rate_reset_mode

Revision ID: 4a2b8c9d1e0f
Revises: 3f19a7c2e81b
Create Date: 2026-12-09 10:55:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '4a2b8c9d1e0f'
down_revision: Union[str, Sequence[str], None] = '3f19a7c2e81b'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('loans', schema=None) as batch_op:
        batch_op.add_column(sa.Column('first_emi_date', sa.Date(), nullable=True))
        batch_op.add_column(sa.Column('rate_reset_mode', sa.String(length=20), server_default='REDUCE_TENURE', nullable=False))


def downgrade() -> None:
    with op.batch_alter_table('loans', schema=None) as batch_op:
        batch_op.drop_column('rate_reset_mode')
        batch_op.drop_column('first_emi_date')
