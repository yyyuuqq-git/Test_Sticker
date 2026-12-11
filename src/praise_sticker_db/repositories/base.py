"""Abstract repository contract for Praise Sticker persistence backends."""

from __future__ import annotations

from abc import ABC, abstractmethod
from types import TracebackType

from praise_sticker_db.models import (
    AuditRecord,
    BoardGoalHistory,
    ConfirmationGrant,
    EditorSessionGrant,
    HealthStatus,
    PraiseBoard,
    PraiseSticker,
)


class PraiseStickerRepository(ABC):
    """Unified repository interface shared by SQLite (default) and Supabase PostgreSQL."""

    def __enter__(self) -> PraiseStickerRepository:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc_val: BaseException | None,
        exc_tb: TracebackType | None,
    ) -> None:
        self.close()

    @abstractmethod
    def close(self) -> None:
        """Deterministically release underlying connections."""

    @abstractmethod
    def health_check(self) -> HealthStatus:
        """Verify database reachability and schema readiness."""

    @abstractmethod
    def create_board_with_pin(
        self,
        *,
        board_id: str,
        title: str,
        pin: str,
        target_count: int = 30,
        reward_text: str = "",
        theme_color: str = "#EC4899",
        reader_role_name: str = "여자친구 모드 (조회 전용)",
        editor_role_name: str = "남자친구 모드 (부착 가능)",
    ) -> tuple[PraiseBoard, EditorSessionGrant]:
        """Create a namespace-validated board, hash PIN privately, and issue editor session."""

    @abstractmethod
    def verify_board_pin(
        self,
        board_id: str,
        pin: str,
        *,
        ttl_seconds: int = 7200,
    ) -> EditorSessionGrant:
        """Verify PIN against private salted hash with lockout protection and issue token."""

    @abstractmethod
    def rotate_board_pin(
        self,
        board_id: str,
        *,
        current_pin: str,
        new_pin: str,
        editor_token: str,
    ) -> None:
        """Rotate board PIN after verifying both active editor token and current PIN."""

    @abstractmethod
    def get_board(self, board_id: str) -> PraiseBoard | None:
        """Fetch a single board if and only if it passes namespace positive whitelist."""

    @abstractmethod
    def list_boards(self) -> list[PraiseBoard]:
        """List non-archived boards strictly within the active app namespace."""

    @abstractmethod
    def update_board(
        self,
        board_id: str,
        *,
        editor_token: str,
        title: str | None = None,
        target_count: int | None = None,
        reward_text: str | None = None,
        theme_color: str | None = None,
        app_title: str | None = None,
        reader_role_name: str | None = None,
        editor_role_name: str | None = None,
    ) -> PraiseBoard:
        """Update mutable board metadata when authorized by a valid board-scoped editor token."""

    @abstractmethod
    def issue_delete_confirmation(
        self,
        board_id: str,
        *,
        editor_token: str,
        ttl_seconds: int = 300,
    ) -> ConfirmationGrant:
        """Issue a one-time, time-limited confirmation token bound to `delete_board:<board_id>`."""

    @abstractmethod
    def delete_board_confirmed(
        self,
        board_id: str,
        *,
        confirm_token: str,
    ) -> bool:
        """Consume a valid one-time confirmation token and delete board while keeping audits."""

    @abstractmethod
    def list_stickers(
        self,
        board_id: str,
        *,
        include_system_meta: bool = False,
    ) -> list[PraiseSticker]:
        """List stickers for a namespace-validated board in slot order."""

    @abstractmethod
    def upsert_sticker(
        self,
        board_id: str,
        *,
        sticker_index: int,
        sticker_type: int,
        memo: str,
        editor_token: str,
    ) -> PraiseSticker:
        """Idempotently attach or update a sticker slot when authorized."""

    @abstractmethod
    def remove_sticker(
        self,
        board_id: str,
        *,
        sticker_index: int,
        editor_token: str,
    ) -> bool:
        """Detach a sticker slot when authorized."""

    @abstractmethod
    def record_goal_achievement(
        self,
        board_id: str,
        *,
        editor_token: str,
    ) -> BoardGoalHistory:
        """Record an immutable goal completion snapshot when target_count is reached."""

    @abstractmethod
    def list_audit_logs(self, board_id: str | None = None) -> list[AuditRecord]:
        """List protected audit records (privileged diagnostic/verification view)."""
