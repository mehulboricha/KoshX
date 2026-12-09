"""nps simple contributions and valuations tables

Revision ID: 6c4d0e1f3a2b
Revises: 5b3c9d0e2f1a
Create Date: 2026-12-09 14:35:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '6c4d0e1f3a2b'
down_revision: Union[str, Sequence[str], None] = '5b3c9d0e2f1a'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'nps_contributions',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('holder_id', sa.Integer(), nullable=False),
        sa.Column('pran', sa.String(length=32), nullable=False),
        sa.Column('date', sa.Date(), nullable=False),
        sa.Column('entry_type', sa.String(length=20), nullable=False),
        sa.Column('amount', sa.Numeric(precision=20, scale=4), nullable=False),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['holder_id'], ['holders.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_nps_contributions_holder_id'), 'nps_contributions', ['holder_id'], unique=False)
    op.create_index(op.f('ix_nps_contributions_date'), 'nps_contributions', ['date'], unique=False)

    op.create_table(
        'nps_valuations',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('holder_id', sa.Integer(), nullable=False),
        sa.Column('pran', sa.String(length=32), nullable=False),
        sa.Column('as_of_date', sa.Date(), nullable=False),
        sa.Column('value', sa.Numeric(precision=20, scale=4), nullable=False),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['holder_id'], ['holders.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_nps_valuations_holder_id'), 'nps_valuations', ['holder_id'], unique=False)
    op.create_index(op.f('ix_nps_valuations_as_of_date'), 'nps_valuations', ['as_of_date'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_nps_valuations_as_of_date'), table_name='nps_valuations')
    op.drop_index(op.f('ix_nps_valuations_holder_id'), table_name='nps_valuations')
    op.drop_table('nps_valuations')
    op.drop_index(op.f('ix_nps_contributions_date'), table_name='nps_contributions')
    op.drop_index(op.f('ix_nps_contributions_holder_id'), table_name='nps_contributions')
    op.drop_table('nps_contributions')
