"""Local SQLite repository implementation (default backend with full security parity)."""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import sqlite3
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from praise_sticker_db.config import DatabaseConfig
from praise_sticker_db.exceptions import (
    AuditImmutabilityError,
    AuthenticationError,
    ConflictError,
    NotFoundError,
    ValidationError,
)
from praise_sticker_db.isolation import AppNamespace, assert_board_allowed
from praise_sticker_db.models import (
    AuditRecord,
    BoardGoalHistory,
    ConfirmationGrant,
    EditorSessionGrant,
    HealthStatus,
    PraiseBoard,
    PraiseSticker,
    validate_editor_pin,
    validate_hex_color,
    validate_sticker_index,
    validate_sticker_type,
    validate_target_count,
)
from praise_sticker_db.repositories.base import PraiseStickerRepository

_PBKDF2_ITERATIONS = 120_000
_MAX_PIN_ATTEMPTS = 5
_LOCKOUT_SECONDS = 900


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _to_iso(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat()


def _from_iso(raw: str | None) -> datetime | None:
    if not raw:
        return None
    parsed = datetime.fromisoformat(raw)
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def _sha256_hex(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def _hash_pin(pin: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt, _PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${_PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def _verify_pin_hash(pin: str, encoded: str) -> bool:
    try:
        algo, iter_str, salt_hex, digest_hex = encoded.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        iterations = int(iter_str)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(digest_hex)
    except (ValueError, TypeError):
        return False
    candidate = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt, iterations)
    return hmac.compare_digest(candidate, expected)


class SQLitePraiseRepository(PraiseStickerRepository):
    """Production-parity local SQLite repository preserving offline-first default storage."""

    def __init__(self, config: DatabaseConfig) -> None:
        self._config = config
        self._closed = False
        if str(config.sqlite_path) != ":memory:":
            config.sqlite_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(
            str(config.sqlite_path),
            timeout=config.timeout_seconds,
            isolation_level=None,
        )
        self._conn.row_factory = sqlite3.Row
        self._initialize_schema()

    def _initialize_schema(self) -> None:
        self._conn.execute("PRAGMA foreign_keys = ON;")
        self._conn.execute("PRAGMA journal_mode = WAL;")
        self._conn.execute("PRAGMA busy_timeout = 5000;")
        self._conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS praise_boards (
                id TEXT PRIMARY KEY,
                board_uuid TEXT NOT NULL UNIQUE,
                app_namespace TEXT NOT NULL,
                owner_user_id TEXT,
                title TEXT NOT NULL,
                app_title TEXT,
                target_count INTEGER NOT NULL DEFAULT 30 CHECK (target_count BETWEEN 1 AND 100),
                reward_text TEXT NOT NULL DEFAULT '',
                theme_color TEXT NOT NULL DEFAULT '#EC4899',
                reader_role_name TEXT NOT NULL,
                editor_role_name TEXT NOT NULL,
                custom_labels TEXT NOT NULL DEFAULT '{}',
                is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS praise_stickers (
                id TEXT PRIMARY KEY,
                board_id TEXT NOT NULL REFERENCES praise_boards(id) ON DELETE CASCADE,
                sticker_index INTEGER NOT NULL
                    CHECK ((sticker_index BETWEEN 0 AND 99) OR sticker_index = 999),
                sticker_type INTEGER NOT NULL DEFAULT 0 CHECK (sticker_type BETWEEN 0 AND 19),
                memo TEXT NOT NULL DEFAULT '',
                attached_by_user_id TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE (board_id, sticker_index)
            );

            CREATE INDEX IF NOT EXISTS praise_stickers_board_id_idx
                ON praise_stickers (board_id);

            CREATE TABLE IF NOT EXISTS board_goal_histories (
                id TEXT PRIMARY KEY,
                board_id TEXT NOT NULL,
                board_uuid TEXT REFERENCES praise_boards(board_uuid) ON DELETE SET NULL,
                app_namespace TEXT NOT NULL,
                achieved_count INTEGER NOT NULL,
                target_count INTEGER NOT NULL,
                reward_snapshot TEXT NOT NULL DEFAULT '',
                achieved_at TEXT NOT NULL,
                fulfilled_at TEXT,
                metadata TEXT NOT NULL DEFAULT '{}'
            );

            CREATE TABLE IF NOT EXISTS private_board_credentials (
                board_id TEXT PRIMARY KEY REFERENCES praise_boards(id) ON DELETE CASCADE,
                pin_hash TEXT NOT NULL,
                failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
                locked_until TEXT,
                rotated_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS private_editor_sessions (
                id TEXT PRIMARY KEY,
                board_id TEXT NOT NULL REFERENCES praise_boards(id) ON DELETE CASCADE,
                token_hash TEXT NOT NULL UNIQUE,
                scope TEXT NOT NULL CHECK (scope IN ('editor_session', 'delete_board_confirm')),
                action_fingerprint TEXT,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                consumed_at TEXT,
                revoked_at TEXT
            );

            CREATE INDEX IF NOT EXISTS private_editor_sessions_board_idx
                ON private_editor_sessions (board_id, scope, expires_at);

            CREATE TABLE IF NOT EXISTS private_audit_logs (
                id TEXT PRIMARY KEY,
                occurred_at TEXT NOT NULL,
                actor_role TEXT NOT NULL,
                actor_user_id TEXT,
                operation TEXT NOT NULL,
                board_id TEXT NOT NULL,
                target_resource TEXT NOT NULL,
                previous_state TEXT,
                new_state TEXT,
                result TEXT NOT NULL CHECK (result IN ('SUCCESS', 'DENIED', 'ERROR')),
                reason TEXT,
                correlation_id TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS private_audit_logs_board_idx
                ON private_audit_logs (board_id, occurred_at DESC);

            CREATE TRIGGER IF NOT EXISTS trg_sqlite_audit_no_update
            BEFORE UPDATE ON private_audit_logs
            BEGIN
                SELECT RAISE(ABORT, 'Audit records are immutable and cannot be updated.');
            END;

            CREATE TRIGGER IF NOT EXISTS trg_sqlite_audit_no_delete
            BEFORE DELETE ON private_audit_logs
            BEGIN
                SELECT RAISE(ABORT, 'Audit records are immutable and cannot be deleted.');
            END;
            """
        )

    def close(self) -> None:
        if not self._closed:
            self._conn.close()
            self._closed = True

    def health_check(self) -> HealthStatus:
        started = time.perf_counter()
        row = self._conn.execute("SELECT 1 AS ok;").fetchone()
        elapsed_ms = (time.perf_counter() - started) * 1000.0
        return HealthStatus(
            healthy=bool(row and row["ok"] == 1),
            backend="sqlite",
            environment=self._config.environment.value,
            app_namespace=self._config.app_namespace.value,
            latency_ms=round(elapsed_ms, 3),
        )

    def _record_audit(
        self,
        *,
        operation: str,
        board_id: str,
        target_resource: str,
        result: str,
        previous_state: dict[str, Any] | None = None,
        new_state: dict[str, Any] | None = None,
        reason: str | None = None,
    ) -> None:
        self._conn.execute(
            """
            INSERT INTO private_audit_logs (
                id, occurred_at, actor_role, actor_user_id, operation,
                board_id, target_resource, previous_state, new_state,
                result, reason, correlation_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                str(uuid.uuid4()),
                _to_iso(_utc_now()),
                "sqlite_runtime",
                None,
                operation,
                board_id,
                target_resource,
                json.dumps(previous_state, ensure_ascii=False)
                if previous_state is not None
                else None,
                json.dumps(new_state, ensure_ascii=False) if new_state is not None else None,
                result,
                reason,
                str(uuid.uuid4()),
            ),
        )

    def _require_valid_editor_token(self, board_id: str, editor_token: str) -> None:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        cleaned_token = editor_token.strip()
        if len(cleaned_token) < 16:
            raise AuthenticationError("Invalid or missing editor session token.")
        row = self._conn.execute(
            """
            SELECT expires_at, consumed_at, revoked_at
            FROM private_editor_sessions
            WHERE token_hash = ? AND board_id = ? AND scope = 'editor_session'
            """,
            (_sha256_hex(cleaned_token), norm_id),
        ).fetchone()
        if row is None or row["revoked_at"] is not None or row["consumed_at"] is not None:
            raise AuthenticationError(f"Unauthorized editor session for board '{norm_id}'.")
        expires_at = _from_iso(row["expires_at"])
        if expires_at is None or expires_at <= _utc_now():
            raise AuthenticationError("Editor session token has expired.")

    def _row_to_board(self, row: sqlite3.Row) -> PraiseBoard:
        return PraiseBoard(
            id=row["id"],
            board_uuid=row["board_uuid"],
            app_namespace=AppNamespace(row["app_namespace"]),
            owner_user_id=row["owner_user_id"],
            title=row["title"],
            app_title=row["app_title"],
            target_count=int(row["target_count"]),
            reward_text=row["reward_text"],
            theme_color=row["theme_color"],
            reader_role_name=row["reader_role_name"],
            editor_role_name=row["editor_role_name"],
            custom_labels=json.loads(row["custom_labels"] or "{}"),
            is_archived=bool(row["is_archived"]),
            created_at=_from_iso(row["created_at"]),
            updated_at=_from_iso(row["updated_at"]),
        )

    def _row_to_sticker(self, row: sqlite3.Row) -> PraiseSticker:
        return PraiseSticker(
            id=row["id"],
            board_id=row["board_id"],
            sticker_index=int(row["sticker_index"]),
            sticker_type=int(row["sticker_type"]),
            memo=row["memo"],
            attached_by_user_id=row["attached_by_user_id"],
            created_at=_from_iso(row["created_at"]),
            updated_at=_from_iso(row["updated_at"]),
        )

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
        norm_id = assert_board_allowed(board_id, self._config.app_namespace, title=title)
        cleaned_title = title.strip()
        if not cleaned_title or len(cleaned_title) > 120:
            raise ValidationError("Board title must be 1..120 non-whitespace characters.")
        cleaned_pin = validate_editor_pin(pin)
        validate_target_count(target_count)
        cleaned_color = validate_hex_color(theme_color)
        if len(reward_text) > 300:
            raise ValidationError("reward_text must be <= 300 characters.")

        now = _utc_now()
        now_iso = _to_iso(now)
        board_uuid = str(uuid.uuid4())
        raw_token = f"pstk_{secrets.token_hex(24)}"
        expires_at = now + timedelta(hours=2)

        self._conn.execute("BEGIN IMMEDIATE;")
        try:
            existing = self._conn.execute(
                "SELECT 1 FROM praise_boards WHERE id = ?", (norm_id,)
            ).fetchone()
            if existing is not None:
                raise ConflictError(f"Board '{norm_id}' already exists.")

            self._conn.execute(
                """
                INSERT INTO praise_boards (
                    id, board_uuid, app_namespace, title, target_count,
                    reward_text, theme_color, reader_role_name, editor_role_name,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    norm_id,
                    board_uuid,
                    self._config.app_namespace.value,
                    cleaned_title,
                    target_count,
                    reward_text,
                    cleaned_color,
                    reader_role_name.strip(),
                    editor_role_name.strip(),
                    now_iso,
                    now_iso,
                ),
            )
            self._conn.execute(
                """
                INSERT INTO private_board_credentials (
                    board_id, pin_hash, failed_attempts, locked_until, rotated_at, updated_at
                ) VALUES (?, ?, 0, NULL, ?, ?)
                """,
                (norm_id, _hash_pin(cleaned_pin), now_iso, now_iso),
            )
            self._conn.execute(
                """
                INSERT INTO private_editor_sessions (
                    id, board_id, token_hash, scope, created_at, expires_at
                ) VALUES (?, ?, ?, 'editor_session', ?, ?)
                """,
                (
                    str(uuid.uuid4()),
                    norm_id,
                    _sha256_hex(raw_token),
                    now_iso,
                    _to_iso(expires_at),
                ),
            )
            self._record_audit(
                operation="BOARD_CREATE",
                board_id=norm_id,
                target_resource=f"praise_boards/{norm_id}",
                result="SUCCESS",
                new_state={
                    "app_namespace": self._config.app_namespace.value,
                    "title": cleaned_title,
                    "target_count": target_count,
                },
            )
            self._conn.execute("COMMIT;")
        except Exception:
            self._conn.execute("ROLLBACK;")
            raise

        created = self.get_board(norm_id)
        if created is None:
            raise NotFoundError(f"Created board '{norm_id}' could not be reloaded.")
        return created, EditorSessionGrant(
            board_id=norm_id,
            editor_token=raw_token,
            expires_at=expires_at,
        )

    def verify_board_pin(
        self,
        board_id: str,
        pin: str,
        *,
        ttl_seconds: int = 7200,
    ) -> EditorSessionGrant:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        ttl_clamped = min(max(ttl_seconds, 60), 86400)
        now = _utc_now()

        self._conn.execute("BEGIN IMMEDIATE;")
        try:
            board_row = self._conn.execute(
                "SELECT id FROM praise_boards "
                "WHERE id = ? AND app_namespace = ? AND is_archived = 0",
                (norm_id, self._config.app_namespace.value),
            ).fetchone()
            if board_row is None:
                raise NotFoundError(f"Board '{norm_id}' does not exist.")

            cred = self._conn.execute(
                "SELECT pin_hash, failed_attempts, locked_until "
                "FROM private_board_credentials WHERE board_id = ?",
                (norm_id,),
            ).fetchone()
            if cred is None:
                raise AuthenticationError("Board credentials missing.")

            locked_until = _from_iso(cred["locked_until"])
            if locked_until is not None and locked_until > now:
                self._record_audit(
                    operation="PIN_LOCKOUT",
                    board_id=norm_id,
                    target_resource=f"private_board_credentials/{norm_id}",
                    result="DENIED",
                    reason="Board PIN verification temporarily locked.",
                )
                self._conn.execute("COMMIT;")
                raise AuthenticationError(
                    f"Board '{norm_id}' is temporarily locked due to failed PIN attempts."
                )

            if not _verify_pin_hash(pin.strip(), cred["pin_hash"]):
                failures = int(cred["failed_attempts"]) + 1
                new_lock = (
                    _to_iso(now + timedelta(seconds=_LOCKOUT_SECONDS))
                    if failures >= _MAX_PIN_ATTEMPTS
                    else None
                )
                self._conn.execute(
                    """
                    UPDATE private_board_credentials
                    SET failed_attempts = ?, locked_until = ?, updated_at = ?
                    WHERE board_id = ?
                    """,
                    (failures, new_lock, _to_iso(now), norm_id),
                )
                self._record_audit(
                    operation="PIN_VERIFY_FAIL",
                    board_id=norm_id,
                    target_resource=f"private_board_credentials/{norm_id}",
                    result="DENIED",
                    reason=f"Invalid PIN attempt #{failures}",
                )
                self._conn.execute("COMMIT;")
                raise AuthenticationError("Invalid editor PIN.")

            raw_token = f"pstk_{secrets.token_hex(24)}"
            expires_at = now + timedelta(seconds=ttl_clamped)
            self._conn.execute(
                """
                UPDATE private_board_credentials
                SET failed_attempts = 0, locked_until = NULL, updated_at = ?
                WHERE board_id = ?
                """,
                (_to_iso(now), norm_id),
            )
            self._conn.execute(
                """
                INSERT INTO private_editor_sessions (
                    id, board_id, token_hash, scope, created_at, expires_at
                ) VALUES (?, ?, ?, 'editor_session', ?, ?)
                """,
                (
                    str(uuid.uuid4()),
                    norm_id,
                    _sha256_hex(raw_token),
                    _to_iso(now),
                    _to_iso(expires_at),
                ),
            )
            self._record_audit(
                operation="PIN_VERIFY_SUCCESS",
                board_id=norm_id,
                target_resource=f"private_board_credentials/{norm_id}",
                result="SUCCESS",
            )
            self._conn.execute("COMMIT;")
            return EditorSessionGrant(
                board_id=norm_id,
                editor_token=raw_token,
                expires_at=expires_at,
            )
        except Exception:
            if self._conn.in_transaction:
                self._conn.execute("ROLLBACK;")
            raise

    def rotate_board_pin(
        self,
        board_id: str,
        *,
        current_pin: str,
        new_pin: str,
        editor_token: str,
    ) -> None:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        self._require_valid_editor_token(norm_id, editor_token)
        cleaned_new = validate_editor_pin(new_pin)
        now_iso = _to_iso(_utc_now())

        self._conn.execute("BEGIN IMMEDIATE;")
        try:
            cred = self._conn.execute(
                "SELECT pin_hash FROM private_board_credentials WHERE board_id = ?",
                (norm_id,),
            ).fetchone()
            if cred is None or not _verify_pin_hash(current_pin.strip(), cred["pin_hash"]):
                self._record_audit(
                    operation="PIN_ROTATE",
                    board_id=norm_id,
                    target_resource=f"private_board_credentials/{norm_id}",
                    result="DENIED",
                    reason="Current PIN mismatch during rotation.",
                )
                self._conn.execute("COMMIT;")
                raise AuthenticationError("Current PIN verification failed.")

            self._conn.execute(
                """
                UPDATE private_board_credentials
                SET pin_hash = ?, failed_attempts = 0, locked_until = NULL,
                    rotated_at = ?, updated_at = ?
                WHERE board_id = ?
                """,
                (_hash_pin(cleaned_new), now_iso, now_iso, norm_id),
            )
            self._conn.execute(
                """
                UPDATE private_editor_sessions
                SET revoked_at = ?
                WHERE board_id = ? AND revoked_at IS NULL
                """,
                (now_iso, norm_id),
            )
            self._record_audit(
                operation="PIN_ROTATE",
                board_id=norm_id,
                target_resource=f"private_board_credentials/{norm_id}",
                result="SUCCESS",
            )
            self._conn.execute("COMMIT;")
        except Exception:
            if self._conn.in_transaction:
                self._conn.execute("ROLLBACK;")
            raise

    def get_board(self, board_id: str) -> PraiseBoard | None:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        row = self._conn.execute(
            """
            SELECT * FROM praise_boards
            WHERE id = ? AND app_namespace = ? AND is_archived = 0
            """,
            (norm_id, self._config.app_namespace.value),
        ).fetchone()
        return self._row_to_board(row) if row is not None else None

    def list_boards(self) -> list[PraiseBoard]:
        rows = self._conn.execute(
            """
            SELECT * FROM praise_boards
            WHERE app_namespace = ? AND is_archived = 0
            ORDER BY created_at ASC
            """,
            (self._config.app_namespace.value,),
        ).fetchall()
        return [self._row_to_board(r) for r in rows]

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
        norm_id = assert_board_allowed(board_id, self._config.app_namespace, title=title)
        self._require_valid_editor_token(norm_id, editor_token)
        existing = self.get_board(norm_id)
        if existing is None:
            raise NotFoundError(f"Board '{norm_id}' not found.")

        next_title = title.strip() if title is not None else existing.title
        if not next_title or len(next_title) > 120:
            raise ValidationError("Board title must be 1..120 non-whitespace characters.")
        next_target = (
            validate_target_count(target_count)
            if target_count is not None
            else existing.target_count
        )
        next_reward = reward_text if reward_text is not None else existing.reward_text
        if len(next_reward) > 300:
            raise ValidationError("reward_text must be <= 300 characters.")
        next_color = (
            validate_hex_color(theme_color) if theme_color is not None else existing.theme_color
        )
        next_app_title = app_title.strip() if app_title is not None else existing.app_title
        next_reader = (
            reader_role_name.strip() if reader_role_name is not None else existing.reader_role_name
        )
        next_editor = (
            editor_role_name.strip() if editor_role_name is not None else existing.editor_role_name
        )
        now_iso = _to_iso(_utc_now())

        self._conn.execute("BEGIN IMMEDIATE;")
        try:
            self._conn.execute(
                """
                UPDATE praise_boards
                SET title = ?, target_count = ?, reward_text = ?, theme_color = ?,
                    app_title = ?, reader_role_name = ?, editor_role_name = ?, updated_at = ?
                WHERE id = ? AND app_namespace = ?
                """,
                (
                    next_title,
                    next_target,
                    next_reward,
                    next_color,
                    next_app_title,
                    next_reader,
                    next_editor,
                    now_iso,
                    norm_id,
                    self._config.app_namespace.value,
                ),
            )
            self._record_audit(
                operation="BOARD_UPDATE",
                board_id=norm_id,
                target_resource=f"praise_boards/{norm_id}",
                result="SUCCESS",
                previous_state={
                    "title": existing.title,
                    "target_count": existing.target_count,
                    "reward_text": existing.reward_text,
                    "theme_color": existing.theme_color,
                },
                new_state={
                    "title": next_title,
                    "target_count": next_target,
                    "reward_text": next_reward,
                    "theme_color": next_color,
                },
            )
            self._conn.execute("COMMIT;")
        except Exception:
            self._conn.execute("ROLLBACK;")
            raise

        updated = self.get_board(norm_id)
        if updated is None:
            raise NotFoundError(f"Board '{norm_id}' not found after update.")
        return updated

    def issue_delete_confirmation(
        self,
        board_id: str,
        *,
        editor_token: str,
        ttl_seconds: int = 300,
    ) -> ConfirmationGrant:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        self._require_valid_editor_token(norm_id, editor_token)
        if self.get_board(norm_id) is None:
            raise NotFoundError(f"Board '{norm_id}' not found.")

        ttl_clamped = min(max(ttl_seconds, 30), 900)
        now = _utc_now()
        expires_at = now + timedelta(seconds=ttl_clamped)
        fingerprint = f"delete_board:{self._config.app_namespace.value}:{norm_id}"
        confirm_token = f"pconf_{secrets.token_hex(24)}"

        self._conn.execute("BEGIN IMMEDIATE;")
        try:
            self._conn.execute(
                """
                INSERT INTO private_editor_sessions (
                    id, board_id, token_hash, scope, action_fingerprint, created_at, expires_at
                ) VALUES (?, ?, ?, 'delete_board_confirm', ?, ?, ?)
                """,
                (
                    str(uuid.uuid4()),
                    norm_id,
                    _sha256_hex(confirm_token),
                    fingerprint,
                    _to_iso(now),
                    _to_iso(expires_at),
                ),
            )
            self._record_audit(
                operation="CONFIRM_ISSUE",
                board_id=norm_id,
                target_resource=f"praise_boards/{norm_id}",
                result="SUCCESS",
                new_state={"action_fingerprint": fingerprint, "expires_at": _to_iso(expires_at)},
            )
            self._conn.execute("COMMIT;")
        except Exception:
            self._conn.execute("ROLLBACK;")
            raise

        return ConfirmationGrant(
            board_id=norm_id,
            action_fingerprint=fingerprint,
            confirm_token=confirm_token,
            expires_at=expires_at,
        )

    def delete_board_confirmed(
        self,
        board_id: str,
        *,
        confirm_token: str,
    ) -> bool:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        cleaned_token = confirm_token.strip()
        if len(cleaned_token) < 16:
            raise AuthenticationError("Invalid confirmation token.")

        expected_fp = f"delete_board:{self._config.app_namespace.value}:{norm_id}"
        now = _utc_now()
        now_iso = _to_iso(now)

        self._conn.execute("BEGIN IMMEDIATE;")
        try:
            sess = self._conn.execute(
                """
                SELECT id, board_id, action_fingerprint, expires_at, consumed_at, revoked_at
                FROM private_editor_sessions
                WHERE token_hash = ? AND scope = 'delete_board_confirm'
                """,
                (_sha256_hex(cleaned_token),),
            ).fetchone()

            expires_at = _from_iso(sess["expires_at"]) if sess is not None else None
            if (
                sess is None
                or sess["board_id"] != norm_id
                or sess["action_fingerprint"] != expected_fp
                or sess["consumed_at"] is not None
                or sess["revoked_at"] is not None
                or expires_at is None
                or expires_at <= now
            ):
                self._record_audit(
                    operation="CONFIRM_REJECT",
                    board_id=norm_id,
                    target_resource=f"praise_boards/{norm_id}",
                    result="DENIED",
                    reason="Invalid, expired, consumed, or mismatched confirmation token.",
                )
                self._conn.execute("COMMIT;")
                raise AuthenticationError(
                    "Confirmation token is invalid, expired, consumed, or bound to another action."
                )

            board = self.get_board(norm_id)
            if board is None:
                raise NotFoundError(f"Board '{norm_id}' not found.")

            self._conn.execute(
                "UPDATE private_editor_sessions SET consumed_at = ? WHERE id = ?",
                (now_iso, sess["id"]),
            )
            self._record_audit(
                operation="CONFIRM_CONSUME",
                board_id=norm_id,
                target_resource=f"praise_boards/{norm_id}",
                result="SUCCESS",
                new_state={"action_fingerprint": expected_fp},
            )
            self._conn.execute(
                "DELETE FROM praise_boards WHERE id = ? AND app_namespace = ?",
                (norm_id, self._config.app_namespace.value),
            )
            self._record_audit(
                operation="BOARD_DELETE",
                board_id=norm_id,
                target_resource=f"praise_boards/{norm_id}",
                result="SUCCESS",
                previous_state={
                    "title": board.title,
                    "target_count": board.target_count,
                    "app_namespace": board.app_namespace.value,
                },
            )
            self._conn.execute("COMMIT;")
            return True
        except Exception:
            if self._conn.in_transaction:
                self._conn.execute("ROLLBACK;")
            raise

    def list_stickers(
        self,
        board_id: str,
        *,
        include_system_meta: bool = False,
    ) -> list[PraiseSticker]:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        query = (
            "SELECT * FROM praise_stickers WHERE board_id = ? ORDER BY sticker_index ASC"
            if include_system_meta
            else (
                "SELECT * FROM praise_stickers "
                "WHERE board_id = ? AND sticker_index < 100 ORDER BY sticker_index ASC"
            )
        )
        rows = self._conn.execute(query, (norm_id,)).fetchall()
        return [self._row_to_sticker(r) for r in rows]

    def upsert_sticker(
        self,
        board_id: str,
        *,
        sticker_index: int,
        sticker_type: int,
        memo: str,
        editor_token: str,
    ) -> PraiseSticker:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        self._require_valid_editor_token(norm_id, editor_token)
        validate_sticker_index(sticker_index, allow_system_meta=True)
        validate_sticker_type(sticker_type)
        if len(memo) > 500:
            raise ValidationError("Sticker memo must be <= 500 characters.")

        if self.get_board(norm_id) is None:
            raise NotFoundError(f"Board '{norm_id}' not found.")

        now_iso = _to_iso(_utc_now())
        self._conn.execute("BEGIN IMMEDIATE;")
        try:
            existing = self._conn.execute(
                "SELECT * FROM praise_stickers WHERE board_id = ? AND sticker_index = ?",
                (norm_id, sticker_index),
            ).fetchone()
            if existing is not None:
                sticker_id = existing["id"]
                self._conn.execute(
                    """
                    UPDATE praise_stickers
                    SET sticker_type = ?, memo = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (sticker_type, memo, now_iso, sticker_id),
                )
                prev_state: dict[str, Any] | None = {
                    "sticker_type": existing["sticker_type"],
                    "memo": existing["memo"],
                }
            else:
                sticker_id = str(uuid.uuid4())
                self._conn.execute(
                    """
                    INSERT INTO praise_stickers (
                        id, board_id, sticker_index, sticker_type, memo, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (sticker_id, norm_id, sticker_index, sticker_type, memo, now_iso, now_iso),
                )
                prev_state = None

            self._record_audit(
                operation="STICKER_UPSERT",
                board_id=norm_id,
                target_resource=f"praise_stickers/{norm_id}/{sticker_index}",
                result="SUCCESS",
                previous_state=prev_state,
                new_state={"sticker_type": sticker_type, "memo": memo},
            )
            self._conn.execute("COMMIT;")
        except Exception:
            self._conn.execute("ROLLBACK;")
            raise

        row = self._conn.execute(
            "SELECT * FROM praise_stickers WHERE id = ?", (sticker_id,)
        ).fetchone()
        if row is None:
            raise NotFoundError("Saved sticker could not be reloaded.")
        return self._row_to_sticker(row)

    def remove_sticker(
        self,
        board_id: str,
        *,
        sticker_index: int,
        editor_token: str,
    ) -> bool:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        self._require_valid_editor_token(norm_id, editor_token)
        validate_sticker_index(sticker_index, allow_system_meta=True)

        self._conn.execute("BEGIN IMMEDIATE;")
        try:
            existing = self._conn.execute(
                "SELECT * FROM praise_stickers WHERE board_id = ? AND sticker_index = ?",
                (norm_id, sticker_index),
            ).fetchone()
            if existing is None:
                self._conn.execute("COMMIT;")
                return False

            self._conn.execute(
                "DELETE FROM praise_stickers WHERE board_id = ? AND sticker_index = ?",
                (norm_id, sticker_index),
            )
            self._record_audit(
                operation="STICKER_REMOVE",
                board_id=norm_id,
                target_resource=f"praise_stickers/{norm_id}/{sticker_index}",
                result="SUCCESS",
                previous_state={
                    "sticker_type": existing["sticker_type"],
                    "memo": existing["memo"],
                },
            )
            self._conn.execute("COMMIT;")
            return True
        except Exception:
            self._conn.execute("ROLLBACK;")
            raise

    def record_goal_achievement(
        self,
        board_id: str,
        *,
        editor_token: str,
    ) -> BoardGoalHistory:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        self._require_valid_editor_token(norm_id, editor_token)
        board = self.get_board(norm_id)
        if board is None:
            raise NotFoundError(f"Board '{norm_id}' not found.")

        stickers = self.list_stickers(norm_id, include_system_meta=False)
        if len(stickers) < board.target_count:
            raise ValidationError(
                f"Board '{norm_id}' has {len(stickers)}/{board.target_count} stickers; "
                "goal not yet reached."
            )

        now = _utc_now()
        hist_id = str(uuid.uuid4())
        self._conn.execute("BEGIN IMMEDIATE;")
        try:
            self._conn.execute(
                """
                INSERT INTO board_goal_histories (
                    id, board_id, board_uuid, app_namespace,
                    achieved_count, target_count, reward_snapshot, achieved_at, metadata
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}')
                """,
                (
                    hist_id,
                    norm_id,
                    board.board_uuid,
                    self._config.app_namespace.value,
                    len(stickers),
                    board.target_count,
                    board.reward_text,
                    _to_iso(now),
                ),
            )
            self._record_audit(
                operation="GOAL_ACHIEVED",
                board_id=norm_id,
                target_resource=f"board_goal_histories/{hist_id}",
                result="SUCCESS",
                new_state={
                    "achieved_count": len(stickers),
                    "target_count": board.target_count,
                    "reward_snapshot": board.reward_text,
                },
            )
            self._conn.execute("COMMIT;")
        except Exception:
            self._conn.execute("ROLLBACK;")
            raise

        return BoardGoalHistory(
            id=hist_id,
            board_id=norm_id,
            board_uuid=board.board_uuid,
            achieved_count=len(stickers),
            target_count=board.target_count,
            reward_snapshot=board.reward_text,
            achieved_at=now,
        )

    def list_audit_logs(self, board_id: str | None = None) -> list[AuditRecord]:
        if board_id is not None:
            norm_id = assert_board_allowed(board_id, self._config.app_namespace)
            rows = self._conn.execute(
                "SELECT * FROM private_audit_logs WHERE board_id = ? ORDER BY occurred_at ASC",
                (norm_id,),
            ).fetchall()
        else:
            rows = self._conn.execute(
                "SELECT * FROM private_audit_logs ORDER BY occurred_at ASC"
            ).fetchall()

        records: list[AuditRecord] = []
        for r in rows:
            occurred = _from_iso(r["occurred_at"]) or _utc_now()
            records.append(
                AuditRecord(
                    id=r["id"],
                    occurred_at=occurred,
                    actor_role=r["actor_role"],
                    actor_user_id=r["actor_user_id"],
                    operation=r["operation"],
                    board_id=r["board_id"],
                    target_resource=r["target_resource"],
                    previous_state=json.loads(r["previous_state"]) if r["previous_state"] else None,
                    new_state=json.loads(r["new_state"]) if r["new_state"] else None,
                    result=r["result"],
                    reason=r["reason"],
                    correlation_id=r["correlation_id"],
                )
            )
        return records

    def attempt_audit_mutation_for_test(self, audit_id: str) -> None:
        """Used exclusively by security tests to verify trigger-enforced audit immutability."""
        self._config.assert_destructive_test_operation_allowed()
        try:
            self._conn.execute("DELETE FROM private_audit_logs WHERE id = ?", (audit_id,))
        except sqlite3.IntegrityError as exc:
            raise AuditImmutabilityError(str(exc)) from exc
        except sqlite3.DatabaseError as exc:
            if "immutable" in str(exc).lower():
                raise AuditImmutabilityError(str(exc)) from exc
            raise
