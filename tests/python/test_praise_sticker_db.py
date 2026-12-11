"""Automated tests for Python DB configuration, isolation, SQLite, and Supabase layers."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from praise_sticker_db import (
    AppNamespace,
    AuditImmutabilityError,
    AuthenticationError,
    BackendType,
    ConfigurationError,
    ConflictError,
    DatabaseConfig,
    EnvironmentMode,
    NamespaceIsolationError,
    ProductionIsolationError,
    SQLitePraiseRepository,
    SupabasePraiseRepository,
    TransientDatabaseError,
    create_repository,
    is_allowed_board_id,
    next_sequential_board_code,
)


class TestEnvironmentAndIsolationConfig:
    """Verify environment separation, production guards, and secret redaction."""

    def test_defaults_to_local_sqlite(self) -> None:
        cfg = DatabaseConfig.from_env({})
        assert cfg.environment == EnvironmentMode.LOCAL
        assert cfg.backend == BackendType.SQLITE
        assert cfg.app_namespace == AppNamespace.TEST

    def test_blocks_production_supabase_ref_in_test_and_local(self) -> None:
        for mode in ("local", "test"):
            with pytest.raises(ProductionIsolationError):
                DatabaseConfig.from_env(
                    {
                        "PRAISE_STICKER_ENV": mode,
                        "PRAISE_STICKER_BACKEND": "supabase",
                        "SUPABASE_URL": "https://uewhzfktonpasqjnlzhm.supabase.co",
                        "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test_only",
                    }
                )

    def test_blocks_test_namespace_in_production_mode(self) -> None:
        with pytest.raises(ProductionIsolationError):
            DatabaseConfig.from_env(
                {
                    "PRAISE_STICKER_ENV": "production",
                    "PRAISE_STICKER_APP_NAMESPACE": "test",
                }
            )

    def test_rejects_secret_or_service_role_in_publishable_key(self) -> None:
        with pytest.raises(ConfigurationError):
            DatabaseConfig.from_env(
                {
                    "PRAISE_STICKER_ENV": "test",
                    "PRAISE_STICKER_BACKEND": "supabase",
                    "SUPABASE_URL": "https://rpskrthnalgccaexawrh.supabase.co",
                    "SUPABASE_PUBLISHABLE_KEY": "sb_secret_leaked_key",
                }
            )

    def test_redacts_secrets_in_repr_and_safe_dict(self) -> None:
        cfg = DatabaseConfig.from_env(
            {
                "PRAISE_STICKER_ENV": "test",
                "PRAISE_STICKER_BACKEND": "supabase",
                "SUPABASE_URL": "https://rpskrthnalgccaexawrh.supabase.co",
                "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_sensitive_123",
                "SUPABASE_SECRET_KEY": "sb_secret_sensitive_456",
            }
        )
        assert "sb_publishable_sensitive_123" not in repr(cfg)
        assert "sb_secret_sensitive_456" not in repr(cfg)
        safe_str = json.dumps(cfg.to_safe_dict())
        assert "sb_publishable_sensitive_123" not in safe_str
        assert "sb_secret_sensitive_456" not in safe_str

    def test_strict_positive_whitelist_zero_cross_app_leakage(self) -> None:
        samples = {
            AppNamespace.TEST: ["TEST_BOARD_1", "TEST_BOARD_12"],
            AppNamespace.MOON: ["BON_WOOK", "BON_WOOK_1", "TEST-COSMIC-BOARD"],
            AppNamespace.CAT: ["CAT_1", "CAT_3"],
            AppNamespace.GUN: ["GUN_1", "GUN_4"],
            AppNamespace.CHAEDO: ["CHAEDO_", "CHAEDO_1"],
            AppNamespace.FISH: ["FISH-BOARD_1", "FISH_2", "0427"],
        }
        for owner_ns, board_ids in samples.items():
            for bid in board_ids:
                assert is_allowed_board_id(bid, owner_ns) is True
                for other_ns in AppNamespace:
                    if other_ns != owner_ns:
                        assert is_allowed_board_id(bid, other_ns) is False

        for invalid in ["", "1", "DEFAULT", "TEST-BOARD-001", "TEST_BOARD_01", "RANDOM_99"]:
            assert is_allowed_board_id(invalid, AppNamespace.TEST) is False

        assert (
            next_sequential_board_code(["TEST_BOARD_1", "TEST_BOARD_4"], AppNamespace.TEST)
            == "TEST_BOARD_5"
        )


class TestSQLitePraiseRepository:
    """Verify default SQLite backend, PIN lockout, confirmation barrier, and audit immutability."""

    def _make_repo(self, tmp_path: Path) -> SQLitePraiseRepository:
        cfg = DatabaseConfig(
            environment=EnvironmentMode.TEST,
            backend=BackendType.SQLITE,
            app_namespace=AppNamespace.TEST,
            sqlite_path=tmp_path / "test_praise.sqlite3",
        )
        repo = create_repository(cfg)
        assert isinstance(repo, SQLitePraiseRepository)
        return repo

    def test_full_lifecycle_goal_survival_and_audit_immutability(self, tmp_path: Path) -> None:
        with self._make_repo(tmp_path) as repo:
            health = repo.health_check()
            assert health.healthy is True
            assert health.backend == "sqlite"

            board, grant = repo.create_board_with_pin(
                board_id="TEST_BOARD_1",
                title="합성 테스트 보드",
                pin="4321",
                target_count=2,
                reward_text="합성 보상",
                theme_color="#0284C7",
            )
            assert board.id == "TEST_BOARD_1"
            assert grant.editor_token.startswith("pstk_")

            # Foreign board ID rejected
            with pytest.raises(NamespaceIsolationError):
                repo.get_board("BON_WOOK_1")

            # Attach 2 stickers and achieve goal
            s0 = repo.upsert_sticker(
                "TEST_BOARD_1",
                sticker_index=0,
                sticker_type=0,
                memo="첫 칭찬",
                editor_token=grant.editor_token,
            )
            s1 = repo.upsert_sticker(
                "TEST_BOARD_1",
                sticker_index=1,
                sticker_type=3,
                memo="두 번째 칭찬",
                editor_token=grant.editor_token,
            )
            assert s0.sticker_index == 0
            assert s1.sticker_type == 3
            assert len(repo.list_stickers("TEST_BOARD_1")) == 2

            goal = repo.record_goal_achievement("TEST_BOARD_1", editor_token=grant.editor_token)
            assert goal.achieved_count == 2

            # Unauthorized sticker write rejected
            with pytest.raises(AuthenticationError):
                repo.upsert_sticker(
                    "TEST_BOARD_1",
                    sticker_index=0,
                    sticker_type=1,
                    memo="침투",
                    editor_token="invalid_token_value_12345",
                )

            # One-time confirmation barrier
            repo.create_board_with_pin(
                board_id="TEST_BOARD_2",
                title="두 번째 테스트 보드",
                pin="9999",
            )
            confirm = repo.issue_delete_confirmation(
                "TEST_BOARD_1", editor_token=grant.editor_token
            )

            # Cannot use TEST_BOARD_1 confirm token to delete TEST_BOARD_2
            with pytest.raises(AuthenticationError):
                repo.delete_board_confirmed("TEST_BOARD_2", confirm_token=confirm.confirm_token)

            assert (
                repo.delete_board_confirmed("TEST_BOARD_1", confirm_token=confirm.confirm_token)
                is True
            )
            assert repo.get_board("TEST_BOARD_1") is None

            # Replaying consumed confirmation token fails
            with pytest.raises(AuthenticationError):
                repo.delete_board_confirmed("TEST_BOARD_1", confirm_token=confirm.confirm_token)

            # Audit history survives board deletion AND is immutable
            audits = repo.list_audit_logs("TEST_BOARD_1")
            ops = [a.operation for a in audits]
            assert "BOARD_CREATE" in ops
            assert "BOARD_DELETE" in ops
            for record in audits:
                dump = json.dumps(record.new_state or {}) + json.dumps(record.previous_state or {})
                assert "4321" not in dump
                assert grant.editor_token not in dump

            with pytest.raises(AuditImmutabilityError):
                repo.attempt_audit_mutation_for_test(audits[0].id)

    def test_pin_lockout_and_pin_rotation_revokes_sessions(self, tmp_path: Path) -> None:
        with self._make_repo(tmp_path) as repo:
            _, grant = repo.create_board_with_pin(
                board_id="TEST_BOARD_3",
                title="잠금 검증 보드",
                pin="1357",
            )
            # Rotate PIN -> old grant token is revoked
            repo.rotate_board_pin(
                "TEST_BOARD_3",
                current_pin="1357",
                new_pin="2468",
                editor_token=grant.editor_token,
            )
            with pytest.raises(AuthenticationError):
                repo.update_board(
                    "TEST_BOARD_3",
                    editor_token=grant.editor_token,
                    title="무효화된 토큰으로 수정",
                )

            new_grant = repo.verify_board_pin("TEST_BOARD_3", "2468")
            updated = repo.update_board(
                "TEST_BOARD_3",
                editor_token=new_grant.editor_token,
                title="새 토큰으로 정상 수정",
            )
            assert updated.title == "새 토큰으로 정상 수정"

            # 5 failed PIN attempts trigger lockout; 6th attempt fails even with valid PIN
            for _ in range(5):
                with pytest.raises(AuthenticationError):
                    repo.verify_board_pin("TEST_BOARD_3", "0000")

            with pytest.raises(AuthenticationError, match="locked"):
                repo.verify_board_pin("TEST_BOARD_3", "2468")


class TestSupabasePraiseRepository:
    """Verify Supabase repository headers, RPC contract, error mapping, and transient retries."""

    def test_headers_rpc_and_transient_retry(self) -> None:
        seen_requests: list[httpx.Request] = []
        flaky_counter = {"stickers": 0}

        def handler(request: httpx.Request) -> httpx.Response:
            seen_requests.append(request)
            assert request.headers["x-app-namespace"] == "test"
            path = request.url.path

            if path.endswith("/rpc/create_board_with_pin"):
                body = json.loads(request.content.decode("utf-8"))
                return httpx.Response(
                    200,
                    json={
                        "board": {
                            "id": body["p_board_id"],
                            "board_uuid": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                            "app_namespace": "test",
                            "title": body["p_title"],
                            "target_count": body["p_target_count"],
                            "reward_text": body["p_reward_text"],
                            "theme_color": body["p_theme_color"],
                        },
                        "editor_token": "pstk_mock_token_1234567890abcdef",
                        "expires_at": "2026-12-12T00:00:00Z",
                    },
                )

            if path.endswith("/praise_stickers") and request.method == "POST":
                flaky_counter["stickers"] += 1
                if flaky_counter["stickers"] == 1:
                    return httpx.Response(503, json={"message": "temporary upstream overload"})
                assert request.headers["x-editor-token"] == "pstk_mock_token_1234567890abcdef"
                payload: dict[str, Any] = json.loads(request.content.decode("utf-8"))
                return httpx.Response(
                    201,
                    json=[
                        {
                            "id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                            "board_id": payload["board_id"],
                            "sticker_index": payload["sticker_index"],
                            "sticker_type": payload["sticker_type"],
                            "memo": payload["memo"],
                        }
                    ],
                )

            if path.endswith("/praise_boards") and request.method == "PATCH":
                return httpx.Response(
                    403,
                    json={"code": "42501", "message": "new row violates row-level security policy"},
                )

            if path.endswith("/praise_boards") and request.method == "GET":
                return httpx.Response(200, json=[])

            return httpx.Response(404, json={"code": "P0002", "message": "not found"})

        cfg = DatabaseConfig(
            environment=EnvironmentMode.TEST,
            backend=BackendType.SUPABASE,
            app_namespace=AppNamespace.TEST,
            supabase_url="https://rpskrthnalgccaexawrh.supabase.co",
            supabase_project_ref="rpskrthnalgccaexawrh",
            supabase_publishable_key="sb_publishable_mock_test_key",
            timeout_seconds=2.0,
            max_retries=2,
        )

        with create_repository(cfg, supabase_transport=httpx.MockTransport(handler)) as repo:
            assert isinstance(repo, SupabasePraiseRepository)
            assert repo.health_check().healthy is True

            board, grant = repo.create_board_with_pin(
                board_id="TEST_BOARD_1",
                title="원격 계약 검증 보드",
                pin="1234",
            )
            assert board.id == "TEST_BOARD_1"

            # First POST gets 503, automatically retries and succeeds on 2nd attempt
            sticker = repo.upsert_sticker(
                "TEST_BOARD_1",
                sticker_index=0,
                sticker_type=2,
                memo="재시도 성공",
                editor_token=grant.editor_token,
            )
            assert sticker.memo == "재시도 성공"
            assert flaky_counter["stickers"] == 2

            # PostgREST 42501 maps cleanly to AuthenticationError
            with pytest.raises(AuthenticationError):
                repo.update_board(
                    "TEST_BOARD_1",
                    editor_token="pstk_expired_token_1234567890",
                    title="거부될 수정",
                )

            # Foreign board ID fails locally before issuing any HTTP request
            before_count = len(seen_requests)
            with pytest.raises(NamespaceIsolationError):
                repo.get_board("CAT_1")
            assert len(seen_requests) == before_count

    def test_exhausted_retries_raise_transient_error(self) -> None:
        def always_timeout(request: httpx.Request) -> httpx.Response:
            raise httpx.ReadTimeout("simulated timeout", request=request)

        cfg = DatabaseConfig(
            environment=EnvironmentMode.TEST,
            backend=BackendType.SUPABASE,
            app_namespace=AppNamespace.TEST,
            supabase_url="https://rpskrthnalgccaexawrh.supabase.co",
            supabase_publishable_key="sb_publishable_mock_test_key",
            timeout_seconds=1.0,
            max_retries=1,
        )
        with (
            SupabasePraiseRepository(cfg, transport=httpx.MockTransport(always_timeout)) as repo,
            pytest.raises(TransientDatabaseError),
        ):
            repo.health_check()

    def test_duplicate_board_maps_to_conflict_error(self) -> None:
        def conflict_handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                409,
                json={"code": "23505", "message": "duplicate key value violates unique constraint"},
            )

        cfg = DatabaseConfig(
            environment=EnvironmentMode.TEST,
            backend=BackendType.SUPABASE,
            app_namespace=AppNamespace.TEST,
            supabase_url="https://rpskrthnalgccaexawrh.supabase.co",
            supabase_publishable_key="sb_publishable_mock_test_key",
        )
        with (
            SupabasePraiseRepository(cfg, transport=httpx.MockTransport(conflict_handler)) as repo,
            pytest.raises(ConflictError),
        ):
            repo.create_board_with_pin(
                board_id="TEST_BOARD_1",
                title="중복 보드",
                pin="1234",
            )
