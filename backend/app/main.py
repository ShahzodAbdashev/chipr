import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import Settings
from app.db import make_sessionmaker
from app.routers import projects
from app.services import pipeline


async def _retention(sm, settings: Settings) -> None:
    """Delete old projects at startup, then every 6 hours (settings.retention_days)."""
    while True:
        try:
            await pipeline.cleanup_old(sm, settings)
        except Exception:  # a failed cleanup must not stop the server; try again next round
            logging.getLogger(__name__).exception("retention cleanup failed")
        await asyncio.sleep(6 * 3600)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        app.state.settings = settings
        app.state.sessionmaker = make_sessionmaker(settings.database_url)
        await pipeline.recover(app.state.sessionmaker)  # jobs killed by a crash: failed, not "working" forever
        retention = asyncio.create_task(_retention(app.state.sessionmaker, settings))
        yield
        retention.cancel()
        await app.state.sessionmaker.kw["bind"].dispose()

    logging.basicConfig(level=logging.INFO)
    app = FastAPI(title="chipr", lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_methods=["*"], allow_headers=["*"])
    app.include_router(projects.router)

    @app.get("/api/health")
    async def health() -> dict:
        return {"ok": True}

    return app


app = create_app()
