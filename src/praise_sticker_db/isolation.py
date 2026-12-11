"""Strict Positive Whitelist isolation rules across Praise Sticker board apps."""

from __future__ import annotations

import re
from collections.abc import Sequence
from enum import StrEnum

from praise_sticker_db.exceptions import NamespaceIsolationError


class AppNamespace(StrEnum):
    """Canonical Praise Sticker application namespaces."""

    TEST = "test"
    MOON = "moon"
    CAT = "cat"
    GUN = "gun"
    CHAEDO = "chaedo"
    FISH = "fish"


# Known live production Supabase project refs that MUST NEVER be targeted by test/local modes.
PRODUCTION_SUPABASE_REFS: frozenset[str] = frozenset({"uewhzfktonpasqjnlzhm"})

# Known dedicated test Supabase project ref.
DEDICATED_TEST_SUPABASE_REF: str = "rpskrthnalgccaexawrh"

_WHITELIST_PATTERNS: dict[AppNamespace, re.Pattern[str]] = {
    AppNamespace.TEST: re.compile(r"^TEST_BOARD_[1-9][0-9]*$"),
    AppNamespace.MOON: re.compile(r"^(?:BON_WOOK(?:_[1-9][0-9]*)?|TEST-COSMIC-BOARD)$"),
    AppNamespace.CAT: re.compile(r"^CAT_[1-9][0-9]*$"),
    AppNamespace.GUN: re.compile(r"^GUN_[1-9][0-9]*$"),
    AppNamespace.CHAEDO: re.compile(r"^CHAEDO_(?:[1-9][0-9]*)?$"),
    AppNamespace.FISH: re.compile(r"^(?:FISH(?:-BOARD)?_[1-9][0-9]*|0427)$"),
}

_DEFAULT_PREFIXES: dict[AppNamespace, str] = {
    AppNamespace.TEST: "TEST_BOARD",
    AppNamespace.MOON: "BON_WOOK",
    AppNamespace.CAT: "CAT",
    AppNamespace.GUN: "GUN",
    AppNamespace.CHAEDO: "CHAEDO",
    AppNamespace.FISH: "FISH",
}

_FOREIGN_PREFIXES_BY_NAMESPACE: dict[AppNamespace, tuple[str, ...]] = {
    AppNamespace.TEST: (
        "BON_WOOK",
        "MOON",
        "LUNAR",
        "COSMIC",
        "TEST-COSMIC-BOARD",
        "CAT",
        "KITTY",
        "MEOW",
        "GUN",
        "CHAEDO",
        "VEGE",
        "VEGETABLE",
        "FISH",
        "TEST-BOARD",
    ),
    AppNamespace.MOON: (
        "CAT",
        "KITTY",
        "MEOW",
        "GUN",
        "CHAEDO",
        "VEGE",
        "FISH",
        "TEST_BOARD",
        "TEST-BOARD",
    ),
    AppNamespace.CAT: ("BON_WOOK", "MOON", "LUNAR", "GUN", "CHAEDO", "VEGE", "FISH", "TEST_"),
    AppNamespace.GUN: (
        "BON_WOOK",
        "MOON",
        "LUNAR",
        "CAT",
        "KITTY",
        "CHAEDO",
        "VEGE",
        "FISH",
        "TEST_",
    ),
    AppNamespace.CHAEDO: ("BON_WOOK", "MOON", "LUNAR", "CAT", "KITTY", "GUN", "FISH", "TEST_"),
    AppNamespace.FISH: (
        "BON_WOOK",
        "MOON",
        "LUNAR",
        "CAT",
        "KITTY",
        "GUN",
        "CHAEDO",
        "VEGE",
        "TEST_",
    ),
}

_FOREIGN_EXACT_IDS_BY_NAMESPACE: dict[AppNamespace, frozenset[str]] = {
    AppNamespace.TEST: frozenset({"0427", "1", "TEST-COSMIC-BOARD", "DEFAULT"}),
    AppNamespace.MOON: frozenset({"0427", "1"}),
    AppNamespace.CAT: frozenset({"0427", "1", "TEST-COSMIC-BOARD"}),
    AppNamespace.GUN: frozenset({"0427", "1", "TEST-COSMIC-BOARD"}),
    AppNamespace.CHAEDO: frozenset({"0427", "1", "TEST-COSMIC-BOARD"}),
    AppNamespace.FISH: frozenset({"1", "TEST-COSMIC-BOARD"}),
}

_FORBIDDEN_TITLE_KEYWORDS_IN_TEST: tuple[str, ...] = (
    "고양이",
    "야옹",
    "수산시장",
    "물고기",
    "생선",
    "어시장",
    "양건",
    "채소",
    "야채",
    "당근",
    "채건",
    "우주",
    "스티치",
    "욱이",
    "째욱",
    "업보",
)


def is_allowed_board_id(
    board_id: str,
    namespace: AppNamespace = AppNamespace.TEST,
    *,
    title: str | None = None,
) -> bool:
    """Validate a board ID against the 3-stage Strict Positive Whitelist.

    Stage 1: Explicit exclusion of opposing app prefixes, exact IDs, and forbidden titles.
    Stage 2: Positive regex whitelist match for the target namespace.
    Stage 3: Default fallback False.
    """
    if not isinstance(board_id, str):
        return False
    normalized = board_id.strip().upper()
    if not normalized or len(normalized) > 64:
        return False

    # Stage 1: Hard exclusions
    if normalized in _FOREIGN_EXACT_IDS_BY_NAMESPACE[namespace]:
        return False
    for bad_prefix in _FOREIGN_PREFIXES_BY_NAMESPACE[namespace]:
        if normalized.startswith(bad_prefix):
            return False

    if title and namespace == AppNamespace.TEST:
        upper_title = title.strip().upper()
        for keyword in _FORBIDDEN_TITLE_KEYWORDS_IN_TEST:
            if keyword in upper_title:
                return False

    # Stage 2 & 3: Strict positive whitelist with default False fallback
    pattern = _WHITELIST_PATTERNS[namespace]
    return pattern.fullmatch(normalized) is not None


def assert_board_allowed(
    board_id: str,
    namespace: AppNamespace = AppNamespace.TEST,
    *,
    title: str | None = None,
) -> str:
    """Normalize and validate board_id or raise NamespaceIsolationError."""
    normalized = board_id.strip().upper() if isinstance(board_id, str) else ""
    if not is_allowed_board_id(normalized, namespace, title=title):
        raise NamespaceIsolationError(
            f"Board ID '{board_id}' (title={title!r}) is rejected by strict positive "
            f"whitelist for namespace '{namespace.value}'."
        )
    return normalized


def next_sequential_board_code(
    existing_ids: Sequence[str],
    namespace: AppNamespace = AppNamespace.TEST,
) -> str:
    """Generate the next natural-number board code (e.g., TEST_BOARD_1, TEST_BOARD_2)."""
    prefix = _DEFAULT_PREFIXES[namespace]
    seq_regex = re.compile(rf"^{re.escape(prefix)}_([1-9][0-9]*)$")
    max_num = 0
    for raw_id in existing_ids:
        norm = raw_id.strip().upper()
        match = seq_regex.fullmatch(norm)
        if match:
            max_num = max(max_num, int(match.group(1)))
    return f"{prefix}_{max_num + 1}"
