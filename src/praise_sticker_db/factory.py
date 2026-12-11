"""Explicit repository factory retaining SQLite as the safe default backend."""

from __future__ import annotations

import httpx

from praise_sticker_db.config import BackendType, DatabaseConfig
from praise_sticker_db.repositories.base import PraiseStickerRepository
from praise_sticker_db.repositories.sqlite_repo import SQLitePraiseRepository
from praise_sticker_db.repositories.supabase_repo import SupabasePraiseRepository


def create_repository(
    config: DatabaseConfig | None = None,
    *,
    supabase_transport: httpx.BaseTransport | None = None,
) -> PraiseStickerRepository:
    """Create a repository instance from validated configuration.

    Defaults to SQLite (`BackendType.SQLITE`) unless `PRAISE_STICKER_BACKEND=supabase`
    is explicitly configured and passes all production-isolation checks.
    """
    resolved = config if config is not None else DatabaseConfig.from_env()
    if resolved.backend == BackendType.SUPABASE:
        return SupabasePraiseRepository(resolved, transport=supabase_transport)
    return SQLitePraiseRepository(resolved)
