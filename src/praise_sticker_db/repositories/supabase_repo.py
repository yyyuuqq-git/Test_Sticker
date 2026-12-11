"""Supabase PostgreSQL Data API + RPC repository implementation."""

from __future__ import annotations

import time
from datetime import UTC, datetime
from typing import Any

import httpx

from praise_sticker_db.config import BackendType, DatabaseConfig
from praise_sticker_db.exceptions import (
    AuthenticationError,
    ConfigurationError,
    ConflictError,
    NotFoundError,
    PraiseStickerDBError,
    TransientDatabaseError,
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

_RETRYABLE_STATUS_CODES: frozenset[int] = frozenset({429, 502, 503, 504})


def _parse_dt(raw: str | None) -> datetime | None:
    if not raw:
        return None
    normalized = raw.replace("Z", "+00:00")
    dt = datetime.fromisoformat(normalized)
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


class SupabasePraiseRepository(PraiseStickerRepository):
    """Supabase PostgREST + RPC repository with transient retry and namespace headers."""

    def __init__(
        self,
        config: DatabaseConfig,
        *,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        if config.backend != BackendType.SUPABASE:
            raise ConfigurationError("SupabasePraiseRepository requires BackendType.SUPABASE.")
        if not config.supabase_url:
            raise ConfigurationError("SUPABASE_URL is required.")

        api_key = config.supabase_publishable_key or config.supabase_secret_key
        if not api_key:
            raise ConfigurationError("A publishable or backend secret key is required.")

        self._config = config
        self._base_url = config.supabase_url.rstrip("/")
        self._api_key = api_key
        self._client = httpx.Client(
            base_url=f"{self._base_url}/rest/v1",
            timeout=httpx.Timeout(config.timeout_seconds),
            transport=transport,
            headers={
                "apikey": api_key,
                "Authorization": f"Bearer {api_key}",
                "x-app-namespace": config.app_namespace.value,
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
        )
        self._closed = False

    def close(self) -> None:
        if not self._closed:
            self._client.close()
            self._closed = True

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, str] | None = None,
        json_body: dict[str, Any] | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> Any:
        attempts = self._config.max_retries + 1
        last_exc: Exception | None = None

        for attempt in range(1, attempts + 1):
            try:
                response = self._client.request(
                    method=method,
                    url=path,
                    params=params,
                    json=json_body,
                    headers=extra_headers,
                )
            except (httpx.TimeoutException, httpx.NetworkError) as exc:
                last_exc = exc
                if attempt < attempts:
                    time.sleep(0.05 * (2 ** (attempt - 1)))
                    continue
                raise TransientDatabaseError(
                    f"Supabase request timed out or failed after {attempts} attempt(s): "
                    f"{type(exc).__name__}"
                ) from exc

            if response.status_code in _RETRYABLE_STATUS_CODES:
                if attempt < attempts:
                    time.sleep(0.05 * (2 ** (attempt - 1)))
                    continue
                raise TransientDatabaseError(
                    f"Supabase service unavailable (HTTP {response.status_code})."
                )

            if response.status_code >= 400:
                self._raise_mapped_error(response)

            if response.status_code == 204 or not response.content:
                return None
            return response.json()

        raise TransientDatabaseError("Supabase request exhausted retry budget.") from last_exc

    def _raise_mapped_error(self, response: httpx.Response) -> None:
        code = ""
        message = f"HTTP {response.status_code}"
        try:
            payload = response.json()
            if isinstance(payload, dict):
                code = str(payload.get("code", ""))
                message = str(payload.get("message") or payload.get("error") or message)
        except ValueError:
            message = response.text or message

        if response.status_code in {401, 403} or code == "42501":
            raise AuthenticationError(message)
        if response.status_code == 404 or code == "P0002":
            raise NotFoundError(message)
        if response.status_code == 409 or code == "23505":
            raise ConflictError(message)
        if code in {"22023", "23514"} or response.status_code == 422:
            raise ValidationError(message)
        raise PraiseStickerDBError(f"Supabase error ({code or response.status_code}): {message}")

    def _dict_to_board(self, data: dict[str, Any]) -> PraiseBoard:
        return PraiseBoard(
            id=str(data["id"]),
            board_uuid=str(data["board_uuid"]),
            app_namespace=AppNamespace(
                str(data.get("app_namespace", self._config.app_namespace.value))
            ),
            owner_user_id=data.get("owner_user_id"),
            title=str(data["title"]),
            app_title=data.get("app_title"),
            target_count=int(data.get("target_count", 30)),
            reward_text=str(data.get("reward_text", "")),
            theme_color=str(data.get("theme_color", "#EC4899")),
            reader_role_name=str(data.get("reader_role_name", "여자친구 모드 (조회 전용)")),
            editor_role_name=str(data.get("editor_role_name", "남자친구 모드 (부착 가능)")),
            custom_labels=dict(data.get("custom_labels") or {}),
            is_archived=bool(data.get("is_archived", False)),
            created_at=_parse_dt(data.get("created_at")),
            updated_at=_parse_dt(data.get("updated_at")),
        )

    def _dict_to_sticker(self, data: dict[str, Any]) -> PraiseSticker:
        return PraiseSticker(
            id=str(data["id"]),
            board_id=str(data["board_id"]),
            sticker_index=int(data["sticker_index"]),
            sticker_type=int(data.get("sticker_type", 0)),
            memo=str(data.get("memo", "")),
            attached_by_user_id=data.get("attached_by_user_id"),
            created_at=_parse_dt(data.get("created_at")),
            updated_at=_parse_dt(data.get("updated_at")),
        )

    def health_check(self) -> HealthStatus:
        started = time.perf_counter()
        self._request(
            "GET",
            "/praise_boards",
            params={"select": "id", "limit": "1"},
        )
        elapsed_ms = (time.perf_counter() - started) * 1000.0
        return HealthStatus(
            healthy=True,
            backend="supabase",
            environment=self._config.environment.value,
            app_namespace=self._config.app_namespace.value,
            latency_ms=round(elapsed_ms, 3),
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
        cleaned_pin = validate_editor_pin(pin)
        validate_target_count(target_count)
        cleaned_color = validate_hex_color(theme_color)

        payload = self._request(
            "POST",
            "/rpc/create_board_with_pin",
            json_body={
                "p_board_id": norm_id,
                "p_title": title.strip(),
                "p_pin": cleaned_pin,
                "p_target_count": target_count,
                "p_reward_text": reward_text,
                "p_theme_color": cleaned_color,
                "p_reader_role_name": reader_role_name.strip(),
                "p_editor_role_name": editor_role_name.strip(),
            },
        )
        board = self._dict_to_board(payload["board"])
        expires_at = _parse_dt(payload["expires_at"]) or datetime.now(UTC)
        return board, EditorSessionGrant(
            board_id=board.id,
            editor_token=str(payload["editor_token"]),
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
        payload = self._request(
            "POST",
            "/rpc/verify_board_pin",
            json_body={
                "p_board_id": norm_id,
                "p_pin": pin.strip(),
                "p_session_ttl_seconds": ttl_seconds,
            },
        )
        if not payload or payload.get("authenticated") is False or not payload.get("editor_token"):
            err_code = (
                payload.get("error_code", "INVALID_PIN")
                if isinstance(payload, dict)
                else "INVALID_PIN"
            )
            raise AuthenticationError(f"PIN verification rejected ({err_code}).")
        expires_at = _parse_dt(payload["expires_at"]) or datetime.now(UTC)
        return EditorSessionGrant(
            board_id=str(payload["board_id"]),
            editor_token=str(payload["editor_token"]),
            expires_at=expires_at,
        )

    def rotate_board_pin(
        self,
        board_id: str,
        *,
        current_pin: str,
        new_pin: str,
        editor_token: str,
    ) -> None:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        cleaned_new = validate_editor_pin(new_pin)
        self._request(
            "POST",
            "/rpc/rotate_board_pin",
            json_body={
                "p_board_id": norm_id,
                "p_current_pin": current_pin.strip(),
                "p_new_pin": cleaned_new,
                "p_editor_token": editor_token.strip(),
            },
            extra_headers={"x-editor-token": editor_token.strip()},
        )

    def get_board(self, board_id: str) -> PraiseBoard | None:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        rows = self._request(
            "GET",
            "/praise_boards",
            params={
                "select": "*",
                "id": f"eq.{norm_id}",
                "app_namespace": f"eq.{self._config.app_namespace.value}",
                "limit": "1",
            },
        )
        if not rows:
            return None
        return self._dict_to_board(rows[0])

    def list_boards(self) -> list[PraiseBoard]:
        rows = self._request(
            "GET",
            "/praise_boards",
            params={
                "select": "*",
                "app_namespace": f"eq.{self._config.app_namespace.value}",
                "is_archived": "eq.false",
                "order": "created_at.asc",
            },
        )
        return [self._dict_to_board(item) for item in (rows or [])]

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
        if not editor_token.strip():
            raise AuthenticationError("Missing editor session token.")

        patch: dict[str, Any] = {}
        if title is not None:
            patch["title"] = title.strip()
        if target_count is not None:
            patch["target_count"] = validate_target_count(target_count)
        if reward_text is not None:
            patch["reward_text"] = reward_text
        if theme_color is not None:
            patch["theme_color"] = validate_hex_color(theme_color)
        if app_title is not None:
            patch["app_title"] = app_title.strip()
        if reader_role_name is not None:
            patch["reader_role_name"] = reader_role_name.strip()
        if editor_role_name is not None:
            patch["editor_role_name"] = editor_role_name.strip()

        rows = self._request(
            "PATCH",
            "/praise_boards",
            params={
                "id": f"eq.{norm_id}",
                "app_namespace": f"eq.{self._config.app_namespace.value}",
            },
            json_body=patch,
            extra_headers={
                "x-editor-token": editor_token.strip(),
                "Prefer": "return=representation",
            },
        )
        if not rows:
            raise AuthenticationError(
                f"Update rejected by RLS or board '{norm_id}' does not exist."
            )
        return self._dict_to_board(rows[0])

    def issue_delete_confirmation(
        self,
        board_id: str,
        *,
        editor_token: str,
        ttl_seconds: int = 300,
    ) -> ConfirmationGrant:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        payload = self._request(
            "POST",
            "/rpc/issue_board_delete_confirmation",
            json_body={
                "p_board_id": norm_id,
                "p_editor_token": editor_token.strip(),
                "p_ttl_seconds": ttl_seconds,
            },
            extra_headers={"x-editor-token": editor_token.strip()},
        )
        expires_at = _parse_dt(payload["expires_at"]) or datetime.now(UTC)
        return ConfirmationGrant(
            board_id=str(payload["board_id"]),
            action_fingerprint=str(payload["action_fingerprint"]),
            confirm_token=str(payload["confirm_token"]),
            expires_at=expires_at,
        )

    def delete_board_confirmed(
        self,
        board_id: str,
        *,
        confirm_token: str,
    ) -> bool:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        result = self._request(
            "POST",
            "/rpc/delete_board_confirmed",
            json_body={
                "p_board_id": norm_id,
                "p_confirm_token": confirm_token.strip(),
            },
        )
        return bool(result)

    def list_stickers(
        self,
        board_id: str,
        *,
        include_system_meta: bool = False,
    ) -> list[PraiseSticker]:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        params: dict[str, str] = {
            "select": "*",
            "board_id": f"eq.{norm_id}",
            "order": "sticker_index.asc",
        }
        if not include_system_meta:
            params["sticker_index"] = "lt.100"
        rows = self._request("GET", "/praise_stickers", params=params)
        return [self._dict_to_sticker(item) for item in (rows or [])]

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
        validate_sticker_index(sticker_index, allow_system_meta=True)
        validate_sticker_type(sticker_type)
        if not editor_token.strip():
            raise AuthenticationError("Missing editor session token.")

        rows = self._request(
            "POST",
            "/praise_stickers",
            params={"on_conflict": "board_id,sticker_index"},
            json_body={
                "board_id": norm_id,
                "sticker_index": sticker_index,
                "sticker_type": sticker_type,
                "memo": memo,
            },
            extra_headers={
                "x-editor-token": editor_token.strip(),
                "Prefer": "resolution=merge-duplicates,return=representation",
            },
        )
        if not rows:
            raise AuthenticationError("Sticker upsert rejected by RLS.")
        return self._dict_to_sticker(rows[0])

    def remove_sticker(
        self,
        board_id: str,
        *,
        sticker_index: int,
        editor_token: str,
    ) -> bool:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        validate_sticker_index(sticker_index, allow_system_meta=True)
        if not editor_token.strip():
            raise AuthenticationError("Missing editor session token.")

        rows = self._request(
            "DELETE",
            "/praise_stickers",
            params={
                "board_id": f"eq.{norm_id}",
                "sticker_index": f"eq.{sticker_index}",
            },
            extra_headers={
                "x-editor-token": editor_token.strip(),
                "Prefer": "return=representation",
            },
        )
        return bool(rows)

    def record_goal_achievement(
        self,
        board_id: str,
        *,
        editor_token: str,
    ) -> BoardGoalHistory:
        norm_id = assert_board_allowed(board_id, self._config.app_namespace)
        board = self.get_board(norm_id)
        if board is None:
            raise NotFoundError(f"Board '{norm_id}' not found.")
        stickers = self.list_stickers(norm_id, include_system_meta=False)
        if len(stickers) < board.target_count:
            raise ValidationError("Board target_count has not been reached.")

        rows = self._request(
            "POST",
            "/board_goal_histories",
            json_body={
                "board_id": norm_id,
                "board_uuid": board.board_uuid,
                "app_namespace": self._config.app_namespace.value,
                "achieved_count": len(stickers),
                "target_count": board.target_count,
                "reward_snapshot": board.reward_text,
            },
            extra_headers={
                "x-editor-token": editor_token.strip(),
                "Prefer": "return=representation",
            },
        )
        if not rows:
            raise AuthenticationError("Goal history insertion rejected by RLS.")
        row = rows[0]
        return BoardGoalHistory(
            id=str(row["id"]),
            board_id=str(row["board_id"]),
            board_uuid=row.get("board_uuid"),
            achieved_count=int(row["achieved_count"]),
            target_count=int(row["target_count"]),
            reward_snapshot=str(row.get("reward_snapshot", "")),
            achieved_at=_parse_dt(row.get("achieved_at")) or datetime.now(UTC),
            fulfilled_at=_parse_dt(row.get("fulfilled_at")),
            metadata=dict(row.get("metadata") or {}),
        )

    def list_audit_logs(self, board_id: str | None = None) -> list[AuditRecord]:
        if not self._config.supabase_secret_key:
            raise AuthenticationError(
                "Audit logs reside in non-exposed schema app_private and require "
                "privileged backend access."
            )
        params: dict[str, str] = {"select": "*", "order": "occurred_at.asc"}
        if board_id is not None:
            norm_id = assert_board_allowed(board_id, self._config.app_namespace)
            params["board_id"] = f"eq.{norm_id}"
        rows = self._request(
            "GET",
            "/audit_logs",
            params=params,
            extra_headers={"Accept-Profile": "app_private"},
        )
        return [
            AuditRecord(
                id=str(r["id"]),
                occurred_at=_parse_dt(r.get("occurred_at")) or datetime.now(UTC),
                actor_role=str(r["actor_role"]),
                actor_user_id=r.get("actor_user_id"),
                operation=str(r["operation"]),
                board_id=str(r["board_id"]),
                target_resource=str(r["target_resource"]),
                previous_state=r.get("previous_state"),
                new_state=r.get("new_state"),
                result=str(r["result"]),
                reason=r.get("reason"),
                correlation_id=str(r["correlation_id"]),
            )
            for r in (rows or [])
        ]
