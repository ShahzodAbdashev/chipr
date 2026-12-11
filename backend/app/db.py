from collections.abc import AsyncIterator
from datetime import UTC, datetime

from fastapi import Request
from sqlalchemy import JSON, BigInteger, DateTime, Float, ForeignKey, String, Text, func
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


class Project(Base):
    __tablename__ = "project"
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    filename: Mapped[str] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(16), default="uploaded")  # uploaded|processing|ready|failed
    duration: Mapped[float | None] = mapped_column(Float)
    meta: Mapped[dict | None] = mapped_column(JSON)
    report: Mapped[dict | None] = mapped_column(JSON)
    brief: Mapped[dict | None] = mapped_column(JSON)  # {"style", "goal"} chosen on upload, never set by the pipeline (#100)
    renders: Mapped[dict | None] = mapped_column(JSON)  # {"draft": {state, version, duration}, "export": {...}}
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # retention counts from here: set on every change of this row (renders, pipeline), and by keep/undo (#65)
    last_activity_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(),
                                                       onupdate=lambda: datetime.now(UTC))
    costs: Mapped[list | None] = mapped_column(JSON)  # one cost_report per pipeline run, kept across Retry (#65)
    ops: Mapped[list["EditOp"]] = relationship(order_by="EditOp.start", cascade="all, delete-orphan")


class JobEvent(Base):
    __tablename__ = "job_event"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    project_id: Mapped[str] = mapped_column(ForeignKey("project.id", ondelete="CASCADE"), index=True)
    step: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16))  # working|done|skipped|failed
    pct: Mapped[int] = mapped_column(default=0)
    message: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class EditOp(Base):
    __tablename__ = "edit_op"
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    project_id: Mapped[str] = mapped_column(ForeignKey("project.id", ondelete="CASCADE"), index=True)
    op_id: Mapped[str] = mapped_column(String(32))
    agent: Mapped[str] = mapped_column(String(32))
    kind: Mapped[str] = mapped_column(String(32))
    start: Mapped[float] = mapped_column(Float)
    end: Mapped[float] = mapped_column(Float)
    params: Mapped[dict] = mapped_column(JSON, default=dict)
    why: Mapped[str] = mapped_column(Text)
    confidence: Mapped[float] = mapped_column(Float)
    mode: Mapped[str] = mapped_column(String(16))  # auto|proposed
    decision: Mapped[str | None] = mapped_column(String(16))  # keep|undo|None
    signals: Mapped[dict] = mapped_column(JSON, default=dict)  # what the op was based on


class DecisionLog(Base):
    """Append-only: every keep/undo with the op's signals at that moment. Training data for tuning.
    No foreign key: the rows outlive a deleted project (#43); they hold no files and no transcript."""
    __tablename__ = "decision_log"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    project_id: Mapped[str] = mapped_column(String(32), index=True)
    op_id: Mapped[str] = mapped_column(String(32))
    kind: Mapped[str] = mapped_column(String(32))
    mode: Mapped[str] = mapped_column(String(16))
    confidence: Mapped[float] = mapped_column(Float)
    decision: Mapped[str | None] = mapped_column(String(16))
    signals: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


def make_sessionmaker(url: str) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(create_async_engine(url, pool_pre_ping=True), expire_on_commit=False)


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    async with request.app.state.sessionmaker() as session:
        yield session
