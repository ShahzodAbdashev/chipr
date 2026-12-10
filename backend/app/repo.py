from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.db import EditOp, JobEvent, Project


async def get_project(s: AsyncSession, project_id: str) -> Project | None:
    q = select(Project).where(Project.id == project_id).options(selectinload(Project.ops))
    return (await s.execute(q)).scalar_one_or_none()


async def add_event(s: AsyncSession, project_id: str, step: str, status: str, pct: int, message: str) -> None:
    s.add(JobEvent(project_id=project_id, step=step, status=status, pct=pct, message=message))
    await s.commit()


async def events_after(s: AsyncSession, project_id: str, last_id: int) -> list[JobEvent]:
    q = select(JobEvent).where(JobEvent.project_id == project_id, JobEvent.id > last_id).order_by(JobEvent.id)
    return list((await s.execute(q)).scalars())


async def get_op(s: AsyncSession, project_id: str, op_id: str) -> EditOp | None:
    q = select(EditOp).where(EditOp.project_id == project_id, EditOp.op_id == op_id)
    return (await s.execute(q)).scalar_one_or_none()
