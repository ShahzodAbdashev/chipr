from datetime import datetime
from pathlib import Path

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_env: str = "development"  # "production" on the server

    database_url: str = "postgresql+asyncpg://chipr:chipr@127.0.0.1:54329/chipr"
    data_dir: Path = Path("./data")  # ponytail: local disk, move to R2 when we deploy
    fonts_dir: Path = Path(__file__).resolve().parents[2] / "frontend" / "src" / "assets" / "fonts"  # Manrope (OFL), shared with the UI
    max_upload_bytes: int = 2 * 1024**3
    max_duration_s: float = 2 * 3600  # longer videos are refused at upload: each minute costs Scribe + Claude
    max_jobs: int = 2  # pipeline runs + renders at once (each uses ~half the CPUs); extra jobs wait as queued
    sse_max_s: float = 15 * 60  # one events stream lives at most this long; the browser reconnects with Last-Event-ID
    retention_days: int = 30  # projects (files + rows) older than this are deleted; 0 keeps them forever
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]

    elevenlabs_api_key: str = ""
    scribe_model: str = "scribe_v2"
    # dev without Scribe: local faster-whisper (e.g. large-v3, ~3 min per 100 s on CPU) + Claude spelling fix; "" off
    whisper_model: str = ""
    whisper_lang: str = "uz"
    anthropic_api_key: str = ""
    llm_backend: str = "cli"  # "cli" Claude Code subscription (dev) · "api" Claude API (production) · "" off
    llm_model: str = "claude-opus-5-5"
    llm_model_cli: str = "opus"
    # Cost estimate per project (report.cost). Check the current prices when they change.
    llm_usd_per_mtok_in: float = 4.0  # claude-opus-5-5
    llm_usd_per_mtok_out: float = 20.0
    llm_usd_per_mtok_cache_read: float = 0.2
    scribe_usd_per_hour: float = 0.40  # ElevenLabs Scribe API, plan-dependent

    # Cut rules (see CLAUDE.md): long pause = 0.8 s+, keep 0.2 s padding each side.
    min_pause_s: float = 0.8
    pause_pad_s: float = 0.2

    # Learning from keep/undo (services/calibration.py): off in e2e/verify runs; since = ignore older decisions
    calibration_enabled: bool = True
    calibration_since: datetime | None = None

    @model_validator(mode="after")
    def _llm_backend_fits_env(self) -> "Settings":
        # Claude Code subscription may not serve customers: production must use the API key.
        if self.app_env == "production" and self.whisper_model:
            raise ValueError("WHISPER_MODEL is for development only")
        if self.app_env == "production" and self.llm_backend != "api":
            raise ValueError("APP_ENV=production needs LLM_BACKEND=api")
        if self.llm_backend == "api" and not self.anthropic_api_key:
            raise ValueError("LLM_BACKEND=api needs ANTHROPIC_API_KEY")
        if self.llm_backend not in ("", "cli", "api"):
            raise ValueError(f"unknown LLM_BACKEND={self.llm_backend!r}")
        return self
