"""Structured exceptions for the Praise Sticker database layer."""

from __future__ import annotations


class PraiseStickerDBError(Exception):
    """Base exception for all Praise Sticker database operations."""


class ConfigurationError(PraiseStickerDBError):
    """Raised when database configuration or environment variables are invalid."""


class ProductionIsolationError(PraiseStickerDBError):
    """Raised when a test/local runtime attempts to target production infrastructure."""


class NamespaceIsolationError(PraiseStickerDBError):
    """Raised when a board ID violates the Strict Positive Whitelist isolation rules."""


class ValidationError(PraiseStickerDBError):
    """Raised when domain input fails schema or business validation."""


class AuthenticationError(PraiseStickerDBError):
    """Raised when PIN verification, lockout, session token, or confirmation fails."""


class NotFoundError(PraiseStickerDBError):
    """Raised when a requested board or sticker record does not exist."""


class ConflictError(PraiseStickerDBError):
    """Raised on duplicate keys or conflicting concurrent state."""


class AuditImmutabilityError(PraiseStickerDBError):
    """Raised when an operation attempts to modify or delete protected audit records."""


class TransientDatabaseError(PraiseStickerDBError):
    """Raised on retryable network timeouts or temporary database unavailability."""
