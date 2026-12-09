"""holder is_custom_name flag

Revision ID: 3f19a7c2e81b
Revises: 2e0118406d3a
Create Date: 2026-12-08 21:45:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '3f19a7c2e81b'
down_revision: Union[str, Sequence[str], None] = '2e0118406d3a'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('holders', schema=None) as batch_op:
        batch_op.add_column(sa.Column('is_custom_name', sa.Boolean(), server_default=sa.text('1'), nullable=False))


def downgrade() -> None:
    with op.batch_alter_table('holders', schema=None) as batch_op:
        batch_op.drop_column('is_custom_name')
