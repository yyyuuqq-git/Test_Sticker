-- ============================================================================
-- pgTAP Database & Security Verification Suite (`supabase test db`)
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT extensions.plan(20);

-- 1. Core tables exist
SELECT extensions.has_table('public', 'praise_boards', 'public.praise_boards exists');
SELECT extensions.has_table('public', 'praise_stickers', 'public.praise_stickers exists');
SELECT extensions.has_table('public', 'board_goal_histories', 'public.board_goal_histories exists');
SELECT extensions.has_table('public', 'notification_subscriptions', 'public.notification_subscriptions exists');
SELECT extensions.has_table('app_private', 'board_credentials', 'app_private.board_credentials exists');
SELECT extensions.has_table('app_private', 'editor_edit_sessions', 'app_private.editor_edit_sessions exists');
SELECT extensions.has_table('app_private', 'audit_logs', 'app_private.audit_logs exists');

-- 2. Sensitive plaintext PIN column MUST NOT exist on exposed `public.praise_boards`
SELECT extensions.hasnt_column(
    'public', 'praise_boards', 'editor_pin',
    'public.praise_boards never stores or exposes plaintext editor_pin'
);

-- 3. Primary keys & indexes
SELECT extensions.col_is_pk('public', 'praise_boards', 'id', 'praise_boards PK is id');
SELECT extensions.col_is_pk('public', 'praise_stickers', 'id', 'praise_stickers PK is UUID id');
SELECT extensions.has_index('public', 'praise_stickers', 'praise_stickers_board_id_idx', 'FK index on praise_stickers.board_id');
SELECT extensions.has_index('app_private', 'audit_logs', 'audit_logs_board_occurred_idx', 'Chronological audit index exists');

-- 4. Strict Positive Whitelist function behavior
SELECT extensions.ok(
    public.is_allowed_app_board_id('TEST_BOARD_1', 'test'),
    'TEST_BOARD_1 accepted in test namespace'
);
SELECT extensions.ok(
    NOT public.is_allowed_app_board_id('TEST-BOARD-001', 'test'),
    '0-padded hyphenated TEST-BOARD-001 rejected'
);
SELECT extensions.ok(
    NOT public.is_allowed_app_board_id('BON_WOOK_1', 'test'),
    'Production Moon board BON_WOOK_1 rejected in test namespace'
);
SELECT extensions.ok(
    NOT public.is_allowed_app_board_id('CAT_1', 'test'),
    'Production Cat board CAT_1 rejected in test namespace'
);
SELECT extensions.ok(
    NOT public.is_allowed_app_board_id('0427', 'test'),
    'Production Fish board 0427 rejected in test namespace'
);

-- 5. Private table privilege isolation: `anon` and `authenticated` cannot read/write `app_private` tables
SELECT extensions.ok(
    NOT pg_catalog.has_table_privilege('anon', 'app_private.board_credentials', 'SELECT')
    AND NOT pg_catalog.has_table_privilege('anon', 'app_private.editor_edit_sessions', 'SELECT')
    AND NOT pg_catalog.has_table_privilege('anon', 'app_private.audit_logs', 'SELECT'),
    'anon has zero table privileges in app_private'
);
SELECT extensions.ok(
    NOT pg_catalog.has_table_privilege('authenticated', 'app_private.board_credentials', 'SELECT')
    AND NOT pg_catalog.has_table_privilege('authenticated', 'app_private.editor_edit_sessions', 'SELECT')
    AND NOT pg_catalog.has_table_privilege('authenticated', 'app_private.audit_logs', 'SELECT'),
    'authenticated has zero table privileges in app_private'
);

-- 6. Zero unrestricted `USING (true)` RLS policies in public schema
SELECT extensions.is(
    (
        SELECT count(*)::integer
        FROM pg_policies
        WHERE schemaname = 'public'
          AND btrim(coalesce(qual, '')) IN ('true', '(true)')
    ),
    0,
    'Zero unrestricted USING (true) RLS policies exist on public tables'
);

SELECT * FROM extensions.finish();

ROLLBACK;
