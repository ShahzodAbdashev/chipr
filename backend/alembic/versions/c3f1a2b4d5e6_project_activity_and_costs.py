"""project.last_activity_at (retention) and project.costs (cost ledger across runs), #65

Revision ID: c3f1a2b4d5e6
Revises: 5b1e0c7d9a21
Create Date: 2026-12-10 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'c3f1a2b4d5e6'
down_revision: Union[str, Sequence[str], None] = '5b1e0c7d9a21'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('project', sa.Column('last_activity_at', sa.DateTime(timezone=True), server_default=sa.text('now()'),
                                       nullable=False))
    op.execute("UPDATE project SET last_activity_at = created_at")  # existing projects: no activity known
    op.add_column('project', sa.Column('costs', sa.JSON(), nullable=True))
    # the cost each existing project's report holds is its first ledger entry
    op.execute("UPDATE project SET costs = json_build_array(report->'cost') WHERE report->'cost' IS NOT NULL")


def downgrade() -> None:
    op.drop_column('project', 'costs')
    op.drop_column('project', 'last_activity_at')
