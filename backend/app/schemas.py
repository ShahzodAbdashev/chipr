from datetime import datetime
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

    @computed_field  # type: ignore[prop-decorator]
    @property
    def inside(self) -> str | None:
        """op_id of the larger cut suggestion this smaller one sits in (#82)."""
        return self.signals.get("inside")

    @computed_field  # type: ignore[prop-decorator]
    @property
    def conflicts_with(self) -> str | None:
        """op_id of the cut suggestion that drops this animation if kept (#82)."""
        return self.signals.get("conflicts_with")


class OpUpdate(BaseModel):
    """Only decision: keep/undo as before. Any of start/end/params: the user changed the edit."""
    decision: Literal["keep", "undo"] | None = None
    start: float | None = None
    end: float | None = None
    params: dict | None = None


class OpCreate(BaseModel):
    """A user's own edit: cut transcript words from_word..to_word (both included)."""
    kind: Literal["cut"]
    from_word: int
    to_word: int


class WordEdit(BaseModel):
    i: int
    w: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)]  # "" hides the word in captions


class WordsUpdate(BaseModel):
    edits: list[WordEdit]


class WordReject(BaseModel):
    i: int  # transcript word number of the AI caption fix the user rejects


class ProjectSummary(BaseModel):
    """One row of the project list (app rail)."""
    model_config = ConfigDict(from_attributes=True)
    id: str
    filename: str
    status: str
    created_at: datetime
    last_activity_at: datetime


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
