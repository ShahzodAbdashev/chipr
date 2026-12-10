from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, computed_field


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
    signals: dict = Field(exclude=True)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def edited(self) -> bool:
        return bool(self.signals.get("edited"))

    @computed_field  # type: ignore[prop-decorator]
    @property
    def original(self) -> dict | None:
        """The AI's start/end/params before the user's first change."""
        return self.signals.get("original")


class OpUpdate(BaseModel):
    """Only decision: keep/undo as before. Any of start/end/params: the user changed the edit."""
    decision: Literal["keep", "undo"] | None = None
    start: float | None = None
    end: float | None = None
    params: dict | None = None


class WordEdit(BaseModel):
    i: int
    w: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)]  # "" hides the word in captions


class WordsUpdate(BaseModel):
    edits: list[WordEdit]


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
