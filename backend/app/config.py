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
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]

    elevenlabs_api_key: str = ""
    scribe_model: str = "scribe_v2"
    anthropic_api_key: str = ""
    llm_backend: str = "cli"  # "cli" Claude Code subscription (dev) · "api" Claude API (production) · "" off
    llm_model: str = "claude-sonnet-5-5"
    llm_model_cli: str = "sonnet"

    # Cut rules (see CLAUDE.md): long pause = 0.8 s+, keep 0.2 s padding each side.
    min_pause_s: float = 0.8
    pause_pad_s: float = 0.2
    silence_db: float = -35.0

    @model_validator(mode="after")
    def _llm_backend_fits_env(self) -> "Settings":
        # Claude Code subscription may not serve customers: production must use the API key.
        if self.app_env == "production" and self.llm_backend != "api":
            raise ValueError("APP_ENV=production needs LLM_BACKEND=api")
        if self.llm_backend == "api" and not self.anthropic_api_key:
            raise ValueError("LLM_BACKEND=api needs ANTHROPIC_API_KEY")
        if self.llm_backend not in ("", "cli", "api"):
            raise ValueError(f"unknown LLM_BACKEND={self.llm_backend!r}")
        return self
