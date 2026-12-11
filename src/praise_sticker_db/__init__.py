"""Praise Sticker database foundation package."""

from praise_sticker_db.config import BackendType, DatabaseConfig, EnvironmentMode
from praise_sticker_db.exceptions import (
    AuditImmutabilityError,
    AuthenticationError,
    ConfigurationError,
    ConflictError,
    NamespaceIsolationError,
    NotFoundError,
    PraiseStickerDBError,
    ProductionIsolationError,
    TransientDatabaseError,
    ValidationError,
)
from praise_sticker_db.factory import create_repository
from praise_sticker_db.isolation import (
    DEDICATED_TEST_SUPABASE_REF,
    PRODUCTION_SUPABASE_REFS,
    AppNamespace,
    assert_board_allowed,
    is_allowed_board_id,
    next_sequential_board_code,
)
from praise_sticker_db.models import (
    AuditRecord,
    BoardGoalHistory,
    ConfirmationGrant,
    EditorSessionGrant,
    HealthStatus,
    PraiseBoard,
    PraiseSticker,
)
from praise_sticker_db.repositories import (
    PraiseStickerRepository,
    SQLitePraiseRepository,
    SupabasePraiseRepository,
)

__all__ = [
    "DEDICATED_TEST_SUPABASE_REF",
    "PRODUCTION_SUPABASE_REFS",
    "AppNamespace",
    "AuditImmutabilityError",
    "AuditRecord",
    "AuthenticationError",
    "BackendType",
    "BoardGoalHistory",
    "ConfigurationError",
    "ConfirmationGrant",
    "ConflictError",
    "DatabaseConfig",
    "EditorSessionGrant",
    "EnvironmentMode",
    "HealthStatus",
    "NamespaceIsolationError",
    "NotFoundError",
    "PraiseBoard",
    "PraiseSticker",
    "PraiseStickerDBError",
    "PraiseStickerRepository",
    "ProductionIsolationError",
    "SQLitePraiseRepository",
    "SupabasePraiseRepository",
    "TransientDatabaseError",
    "ValidationError",
    "assert_board_allowed",
    "create_repository",
    "is_allowed_board_id",
    "next_sequential_board_code",
]
