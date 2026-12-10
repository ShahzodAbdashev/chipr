from typing import Literal

from pydantic import BaseModel, ConfigDict


class OpRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    op_id: str
    agent: str
    kind: str
    start: float
    end: float
    params: dict
    why: str
    confidence: float
    mode: str
    decision: str | None


class OpUpdate(BaseModel):
    decision: Literal["keep", "undo"] | None


class ProjectRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    filename: str
    status: str
    duration: float | None
    meta: dict | None
    report: dict | None
    renders: dict | None
    ops: list[OpRead]
