"""Domain models and validation helpers for Praise Sticker storage."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from praise_sticker_db.exceptions import ValidationError
from praise_sticker_db.isolation import AppNamespace, assert_board_allowed

_HEX_COLOR_RE = re.compile(r"^#[0-9A-F]{6}$")
_PIN_RE = re.compile(r"^[0-9A-Za-z!@#$%^&*_-]{4,16}$")


def validate_hex_color(value: str) -> str:
    """Validate and normalize a 6-digit #RRGGBB theme color."""
    cleaned = value.strip().upper()
    if not _HEX_COLOR_RE.fullmatch(cleaned):
        raise ValidationError(f"Invalid theme hex color {value!r}. Expected #RRGGBB.")
    return cleaned


def validate_editor_pin(pin: str) -> str:
    """Validate an editor PIN before hashing (never persisted in plaintext)."""
    cleaned = pin.strip()
    if not _PIN_RE.fullmatch(cleaned):
        raise ValidationError("Editor PIN must be 4 to 16 characters ([0-9A-Za-z!@#$%^&*_-]).")
    return cleaned


def validate_target_count(target_count: int) -> int:
    """Validate board target sticker count (1..100)."""
    if (
        isinstance(target_count, bool)
        or not isinstance(target_count, int)
        or not (1 <= target_count <= 100)
    ):
        raise ValidationError("target_count must be an integer between 1 and 100.")
    return target_count


def validate_sticker_index(index: int, *, allow_system_meta: bool = False) -> int:
    """Validate sticker slot index (0..99, or 999 when system meta is explicitly allowed)."""
    if isinstance(index, bool) or not isinstance(index, int):
        raise ValidationError("sticker_index must be an integer.")
    if 0 <= index <= 99:
        return index
    if allow_system_meta and index == 999:
        return index
    raise ValidationError("sticker_index must be between 0 and 99 (or 999 for theme meta).")


def validate_sticker_type(sticker_type: int) -> int:
    """Validate sticker graphic type (0..19)."""
    if (
        isinstance(sticker_type, bool)
        or not isinstance(sticker_type, int)
        or not (0 <= sticker_type <= 19)
    ):
        raise ValidationError("sticker_type must be an integer between 0 and 19.")
    return sticker_type


@dataclass(frozen=True, slots=True)
class PraiseBoard:
    """Public board entity (never exposes editor PIN or PIN hash)."""

    id: str
    board_uuid: str
    app_namespace: AppNamespace
    title: str
    target_count: int = 30
    reward_text: str = ""
    theme_color: str = "#EC4899"
    app_title: str | None = None
    reader_role_name: str = "여자친구 모드 (조회 전용)"
    editor_role_name: str = "남자친구 모드 (부착 가능)"
    owner_user_id: str | None = None
    custom_labels: dict[str, Any] = field(default_factory=dict)
    is_archived: bool = False
    created_at: datetime | None = None
    updated_at: datetime | None = None

    def __post_init__(self) -> None:
        assert_board_allowed(self.id, self.app_namespace, title=self.title)
        if not self.title or not self.title.strip() or len(self.title.strip()) > 120:
            raise ValidationError("Board title must be 1..120 non-whitespace characters.")
        validate_target_count(self.target_count)
        if len(self.reward_text) > 300:
            raise ValidationError("reward_text must be <= 300 characters.")
        validate_hex_color(self.theme_color)


@dataclass(frozen=True, slots=True)
class PraiseSticker:
    """Attached sticker record within a board."""

    id: str
    board_id: str
    sticker_index: int
    sticker_type: int = 0
    memo: str = ""
    attached_by_user_id: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None

    def __post_init__(self) -> None:
        validate_sticker_index(self.sticker_index, allow_system_meta=True)
        validate_sticker_type(self.sticker_type)
        if len(self.memo) > 500:
            raise ValidationError("Sticker memo must be <= 500 characters.")


@dataclass(frozen=True, slots=True)
class BoardGoalHistory:
    """Historical snapshot of a completed praise board goal."""

    id: str
    board_id: str
    board_uuid: str | None
    achieved_count: int
    target_count: int
    reward_snapshot: str
    achieved_at: datetime
    fulfilled_at: datetime | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class EditorSessionGrant:
    """Short-lived editor session credential returned on PIN verification (raw token not stored)."""

    board_id: str
    editor_token: str = field(repr=False)
    expires_at: datetime


@dataclass(frozen=True, slots=True)
class ConfirmationGrant:
    """One-time, time-limited, action-bound confirmation token for destructive operations."""

    board_id: str
    action_fingerprint: str
    confirm_token: str = field(repr=False)
    expires_at: datetime


@dataclass(frozen=True, slots=True)
class AuditRecord:
    """Immutable audit log entry."""

    id: str
    occurred_at: datetime
    actor_role: str
    operation: str
    board_id: str
    target_resource: str
    result: str
    correlation_id: str
    actor_user_id: str | None = None
    previous_state: dict[str, Any] | None = None
    new_state: dict[str, Any] | None = None
    reason: str | None = None


@dataclass(frozen=True, slots=True)
class HealthStatus:
    """Database backend health check result."""

    healthy: bool
    backend: str
    environment: str
    app_namespace: str
    latency_ms: float
    detail: str = "ok"
