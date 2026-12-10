"""decision_log outlives a deleted project (no FK)

Revision ID: 5b1e0c7d9a21
Revises: 04707e9bdf14
Create Date: 2026-12-10 12:00:00

"""
from typing import Sequence, Union

from alembic import op


revision: str = '5b1e0c7d9a21'
down_revision: Union[str, Sequence[str], None] = '04707e9bdf14'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # training data stays when the user deletes their video (#43)
    op.drop_constraint('decision_log_project_id_fkey', 'decision_log', type_='foreignkey')


def downgrade() -> None:
    op.execute("DELETE FROM decision_log WHERE project_id NOT IN (SELECT id FROM project)")
    op.create_foreign_key('decision_log_project_id_fkey', 'decision_log', 'project', ['project_id'], ['id'],
                          ondelete='CASCADE')
