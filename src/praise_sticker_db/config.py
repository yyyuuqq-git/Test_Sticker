"""Environment-isolated database configuration with production protection guards."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path
from urllib.parse import urlparse

from praise_sticker_db.exceptions import ConfigurationError, ProductionIsolationError
from praise_sticker_db.isolation import PRODUCTION_SUPABASE_REFS, AppNamespace


class EnvironmentMode(StrEnum):
    """Explicit runtime environment classification."""

    LOCAL = "local"
    TEST = "test"
    STAGING = "staging"
    PRODUCTION = "production"


class BackendType(StrEnum):
    """Database storage backend selector. SQLite remains the safe local default."""

    SQLITE = "sqlite"
    SUPABASE = "supabase"


def _extract_supabase_ref(url: str) -> str | None:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if host.endswith(".supabase.co"):
        return host.split(".", 1)[0]
    return None


@dataclass(frozen=True, slots=True)
class DatabaseConfig:
    """Validated database configuration with secret redaction and isolation guards."""

    environment: EnvironmentMode = EnvironmentMode.LOCAL
    backend: BackendType = BackendType.SQLITE
    app_namespace: AppNamespace = AppNamespace.TEST
    sqlite_path: Path = field(default_factory=lambda: Path("./data/test_sticker_local.sqlite3"))
    supabase_url: str | None = None
    supabase_project_ref: str | None = None
    supabase_publishable_key: str | None = field(default=None, repr=False)
    supabase_secret_key: str | None = field(default=None, repr=False)
    timeout_seconds: float = 5.0
    max_retries: int = 2
    allow_production_target: bool = False

    def __post_init__(self) -> None:
        if not (0.5 <= self.timeout_seconds <= 60.0):
            raise ConfigurationError("SUPABASE_TIMEOUT_SECONDS must be between 0.5 and 60.0.")
        if not (0 <= self.max_retries <= 5):
            raise ConfigurationError("SUPABASE_MAX_RETRIES must be between 0 and 5.")

        if (
            self.app_namespace == AppNamespace.TEST
            and self.environment == EnvironmentMode.PRODUCTION
        ):
            raise ProductionIsolationError(
                "AppNamespace.TEST cannot be executed in EnvironmentMode.PRODUCTION."
            )

        detected_ref = (
            self.supabase_project_ref.lower().strip() if self.supabase_project_ref else None
        )
        if self.supabase_url:
            parsed = urlparse(self.supabase_url)
            if parsed.scheme not in {"https", "http"} or not parsed.netloc:
                raise ConfigurationError(f"Invalid SUPABASE_URL: {self.supabase_url!r}")
            if parsed.scheme == "http" and parsed.hostname not in {"127.0.0.1", "localhost"}:
                raise ConfigurationError("Non-localhost SUPABASE_URL must use HTTPS.")
            url_ref = _extract_supabase_ref(self.supabase_url)
            if detected_ref and url_ref and detected_ref != url_ref:
                raise ConfigurationError(
                    f"SUPABASE_PROJECT_REF ({detected_ref}) != SUPABASE_URL ({url_ref})."
                )
            detected_ref = url_ref or detected_ref

        # Hard production guard: test/local modes can NEVER touch production DB refs
        if detected_ref in PRODUCTION_SUPABASE_REFS and (
            self.environment in {EnvironmentMode.LOCAL, EnvironmentMode.TEST}
            or not self.allow_production_target
        ):
            raise ProductionIsolationError(
                f"Refusing connection to protected production Supabase project '{detected_ref}' "
                f"in '{self.environment.value}' environment."
            )

        if self.supabase_publishable_key:
            key_trimmed = self.supabase_publishable_key.strip()
            if key_trimmed.startswith("sb_secret_") or "service_role" in key_trimmed:
                raise ConfigurationError(
                    "Service-role or secret key detected in SUPABASE_PUBLISHABLE_KEY. "
                    "Never place secret keys in publishable/client configuration."
                )

        if self.backend == BackendType.SUPABASE:
            if not self.supabase_url:
                raise ConfigurationError(
                    "SUPABASE_URL is required when PRAISE_STICKER_BACKEND=supabase."
                )
            if not self.supabase_publishable_key and not self.supabase_secret_key:
                raise ConfigurationError(
                    "SUPABASE_PUBLISHABLE_KEY is required when PRAISE_STICKER_BACKEND=supabase."
                )

    @classmethod
    def from_env(cls, environ: Mapping[str, str] | None = None) -> DatabaseConfig:
        """Load and validate configuration explicitly from environment variables."""
        env = environ if environ is not None else os.environ

        raw_env_mode = env.get("PRAISE_STICKER_ENV", "local").strip().lower()
        try:
            env_mode = EnvironmentMode(raw_env_mode)
        except ValueError as exc:
            raise ConfigurationError(
                f"Invalid PRAISE_STICKER_ENV={raw_env_mode!r}. "
                f"Expected one of {[m.value for m in EnvironmentMode]}."
            ) from exc

        raw_backend = env.get("PRAISE_STICKER_BACKEND", "sqlite").strip().lower()
        try:
            backend = BackendType(raw_backend)
        except ValueError as exc:
            raise ConfigurationError(
                f"Invalid PRAISE_STICKER_BACKEND={raw_backend!r}. "
                f"Expected one of {[b.value for b in BackendType]}."
            ) from exc

        raw_ns = env.get("PRAISE_STICKER_APP_NAMESPACE", "test").strip().lower()
        try:
            namespace = AppNamespace(raw_ns)
        except ValueError as exc:
            raise ConfigurationError(f"Invalid PRAISE_STICKER_APP_NAMESPACE={raw_ns!r}.") from exc

        sqlite_raw = env.get(
            "PRAISE_STICKER_SQLITE_PATH", "./data/test_sticker_local.sqlite3"
        ).strip()
        if not sqlite_raw:
            raise ConfigurationError("PRAISE_STICKER_SQLITE_PATH must not be empty.")

        raw_timeout = env.get("SUPABASE_TIMEOUT_SECONDS", "5.0").strip()
        raw_retries = env.get("SUPABASE_MAX_RETRIES", "2").strip()
        try:
            timeout_val = float(raw_timeout)
            retries_val = int(raw_retries)
        except ValueError as exc:
            raise ConfigurationError("Invalid numeric timeout or retry setting.") from exc

        url = env.get("SUPABASE_URL", "").strip() or None
        ref = env.get("SUPABASE_PROJECT_REF", "").strip() or None
        pub_key = env.get("SUPABASE_PUBLISHABLE_KEY", "").strip() or None
        sec_key = env.get("SUPABASE_SECRET_KEY", "").strip() or None

        return cls(
            environment=env_mode,
            backend=backend,
            app_namespace=namespace,
            sqlite_path=Path(sqlite_raw),
            supabase_url=url,
            supabase_project_ref=ref,
            supabase_publishable_key=pub_key,
            supabase_secret_key=sec_key,
            timeout_seconds=timeout_val,
            max_retries=retries_val,
            allow_production_target=False,
        )

    def assert_destructive_test_operation_allowed(self) -> None:
        """Guard test cleanup / reset commands against non-test environments."""
        if self.environment not in {EnvironmentMode.LOCAL, EnvironmentMode.TEST}:
            raise ProductionIsolationError(
                f"Destructive test operation blocked in environment '{self.environment.value}'."
            )
        if (
            self.supabase_project_ref
            and self.supabase_project_ref.lower() in PRODUCTION_SUPABASE_REFS
        ):
            raise ProductionIsolationError(
                "Destructive test operation blocked for production project reference."
            )

    def to_safe_dict(self) -> dict[str, object]:
        """Return a log-safe dictionary with all secret values redacted."""
        return {
            "environment": self.environment.value,
            "backend": self.backend.value,
            "app_namespace": self.app_namespace.value,
            "sqlite_path": str(self.sqlite_path),
            "supabase_url": self.supabase_url,
            "supabase_project_ref": self.supabase_project_ref,
            "has_publishable_key": bool(self.supabase_publishable_key),
            "has_secret_key": bool(self.supabase_secret_key),
            "timeout_seconds": self.timeout_seconds,
            "max_retries": self.max_retries,
        }
