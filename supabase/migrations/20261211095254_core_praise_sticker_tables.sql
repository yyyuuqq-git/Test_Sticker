-- ============================================================================
-- Migration 2: Universal Isolation Functions, Core Domain Tables & Indexes
-- Target: Praise Sticker (Test_Sticker) PostgreSQL 17 Foundation
-- ============================================================================

BEGIN;

-- 1. Database-enforced Strict Positive Whitelist (Sticker Board Universal Isolation Rules)
CREATE OR REPLACE FUNCTION public.is_allowed_app_board_id(
    p_board_id TEXT,
    p_app_namespace TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_id TEXT;
    v_ns TEXT;
BEGIN
    IF p_board_id IS NULL OR p_app_namespace IS NULL THEN
        RETURN false;
    END IF;

    v_id := pg_catalog.upper(pg_catalog.btrim(p_board_id));
    v_ns := pg_catalog.lower(pg_catalog.btrim(p_app_namespace));

    IF pg_catalog.char_length(v_id) < 1 OR pg_catalog.char_length(v_id) > 64 THEN
        RETURN false;
    END IF;

    -- Positive whitelist per canonical Praise Sticker application namespace
    CASE v_ns
        WHEN 'test' THEN
            -- Stage 1: Hard block all live production prefixes & IDs
            IF v_id IN ('0427', '1', 'TEST-COSMIC-BOARD', 'DEFAULT')
               OR v_id LIKE 'BON_WOOK%'
               OR v_id LIKE 'MOON%'
               OR v_id LIKE 'LUNAR%'
               OR v_id LIKE 'COSMIC%'
               OR v_id LIKE 'CAT%'
               OR v_id LIKE 'KITTY%'
               OR v_id LIKE 'MEOW%'
               OR v_id LIKE 'GUN%'
               OR v_id LIKE 'CHAEDO%'
               OR v_id LIKE 'VEGE%'
               OR v_id LIKE 'FISH%'
               OR v_id LIKE 'TEST-BOARD%' THEN
                RETURN false;
            END IF;
            -- Stage 2: Strict positive match `TEST_BOARD_x` (natural number, no 0-padding)
            RETURN v_id ~ '^TEST_BOARD_[1-9][0-9]*$';

        WHEN 'moon' THEN
            IF v_id IN ('0427', '1')
               OR v_id LIKE 'CAT%'
               OR v_id LIKE 'GUN%'
               OR v_id LIKE 'CHAEDO%'
               OR v_id LIKE 'VEGE%'
               OR v_id LIKE 'FISH%'
               OR v_id LIKE 'TEST_BOARD%'
               OR v_id LIKE 'TEST-BOARD%' THEN
                RETURN false;
            END IF;
            RETURN v_id ~ '^(BON_WOOK(_[1-9][0-9]*)?|TEST-COSMIC-BOARD)$';

        WHEN 'cat' THEN
            RETURN v_id ~ '^CAT_[1-9][0-9]*$';

        WHEN 'gun' THEN
            RETURN v_id ~ '^GUN_[1-9][0-9]*$';

        WHEN 'chaedo' THEN
            RETURN v_id ~ '^CHAEDO_([1-9][0-9]*)?$';

        WHEN 'fish' THEN
            RETURN v_id ~ '^(FISH(-BOARD)?_[1-9][0-9]*|0427)$';

        ELSE
            -- Stage 3: Default fallback denies unknown namespaces
            RETURN false;
    END CASE;
END;
$$;

COMMENT ON FUNCTION public.is_allowed_app_board_id(TEXT, TEXT) IS
    'Enforces the 3-stage Strict Positive Whitelist board ID isolation rules across all Praise Sticker apps.';

-- 2. Extract and validate caller''s declared app namespace from request headers or session config
CREATE OR REPLACE FUNCTION public.current_request_namespace()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_headers_raw TEXT;
    v_ns TEXT;
BEGIN
    -- 1. Check explicit Postgres transaction/session setting first (used by backend/tests)
    v_ns := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('app.current_namespace', true)), '');

    -- 2. Otherwise inspect PostgREST request.headers JSON (`x-app-namespace`)
    IF v_ns IS NULL THEN
        v_headers_raw := pg_catalog.current_setting('request.headers', true);
        IF v_headers_raw IS NOT NULL AND v_headers_raw <> '' THEN
            BEGIN
                v_ns := NULLIF(
                    pg_catalog.btrim((v_headers_raw::pg_catalog.jsonb ->> 'x-app-namespace')),
                    ''
                );
            EXCEPTION
                WHEN OTHERS THEN
                    v_ns := NULL;
            END;
        END IF;
    END IF;

    IF v_ns IS NULL THEN
        RETURN NULL;
    END IF;

    v_ns := pg_catalog.lower(v_ns);
    IF v_ns IN ('test', 'moon', 'cat', 'gun', 'chaedo', 'fish') THEN
        RETURN v_ns;
    END IF;

    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.current_request_namespace() IS
    'Returns the validated Praise Sticker namespace declared via app.current_namespace or x-app-namespace header.';

-- 3. Core Table 1: `public.praise_boards` (NO plaintext PIN column!)
CREATE TABLE IF NOT EXISTS public.praise_boards (
    id TEXT PRIMARY KEY,
    board_uuid UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
    app_namespace TEXT NOT NULL DEFAULT 'test',
    owner_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    app_title TEXT,
    target_count INTEGER NOT NULL DEFAULT 30,
    reward_text TEXT NOT NULL DEFAULT '',
    theme_color TEXT NOT NULL DEFAULT '#EC4899',
    reader_role_name TEXT NOT NULL DEFAULT '여자친구 모드 (조회 전용)',
    editor_role_name TEXT NOT NULL DEFAULT '남자친구 모드 (부착 가능)',
    custom_labels JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_archived BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),

    CONSTRAINT praise_boards_board_uuid_unique UNIQUE (board_uuid),
    CONSTRAINT praise_boards_id_uppercase_chk CHECK (
        pg_catalog.char_length(id) BETWEEN 1 AND 64
        AND id = pg_catalog.upper(pg_catalog.btrim(id))
    ),
    CONSTRAINT praise_boards_app_namespace_chk CHECK (
        app_namespace IN ('test', 'moon', 'cat', 'gun', 'chaedo', 'fish')
    ),
    CONSTRAINT praise_boards_namespace_whitelist_chk CHECK (
        public.is_allowed_app_board_id(id, app_namespace)
    ),
    CONSTRAINT praise_boards_title_len_chk CHECK (
        pg_catalog.char_length(pg_catalog.btrim(title)) BETWEEN 1 AND 120
    ),
    CONSTRAINT praise_boards_app_title_len_chk CHECK (
        app_title IS NULL OR pg_catalog.char_length(pg_catalog.btrim(app_title)) BETWEEN 1 AND 120
    ),
    CONSTRAINT praise_boards_target_count_chk CHECK (
        target_count BETWEEN 1 AND 100
    ),
    CONSTRAINT praise_boards_reward_len_chk CHECK (
        pg_catalog.char_length(reward_text) <= 300
    ),
    CONSTRAINT praise_boards_theme_color_hex_chk CHECK (
        theme_color ~ '^#[0-9A-F]{6}$'
    ),
    CONSTRAINT praise_boards_reader_role_len_chk CHECK (
        pg_catalog.char_length(pg_catalog.btrim(reader_role_name)) BETWEEN 1 AND 80
    ),
    CONSTRAINT praise_boards_editor_role_len_chk CHECK (
        pg_catalog.char_length(pg_catalog.btrim(editor_role_name)) BETWEEN 1 AND 80
    ),
    CONSTRAINT praise_boards_custom_labels_obj_chk CHECK (
        pg_catalog.jsonb_typeof(custom_labels) = 'object'
    )
);

COMMENT ON TABLE public.praise_boards IS
    'Praise sticker board metadata isolated by app_namespace whitelist. Editor PIN hashes are isolated in app_private.board_credentials.';

-- 4. Core Table 2: `public.praise_stickers`
CREATE TABLE IF NOT EXISTS public.praise_stickers (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    board_id TEXT NOT NULL REFERENCES public.praise_boards(id) ON DELETE CASCADE,
    sticker_index INTEGER NOT NULL,
    sticker_type SMALLINT NOT NULL DEFAULT 0,
    memo TEXT NOT NULL DEFAULT '',
    attached_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),

    CONSTRAINT praise_stickers_board_slot_unique UNIQUE (board_id, sticker_index),
    CONSTRAINT praise_stickers_slot_range_chk CHECK (
        (sticker_index BETWEEN 0 AND 99) OR sticker_index = 999
    ),
    CONSTRAINT praise_stickers_type_range_chk CHECK (
        sticker_type BETWEEN 0 AND 19
    ),
    CONSTRAINT praise_stickers_memo_len_chk CHECK (
        pg_catalog.char_length(memo) <= 500
    )
);

COMMENT ON TABLE public.praise_stickers IS
    'Attached stickers per board slot (0..99) plus legacy-compatible theme sync slot (999).';

-- 5. Core Table 3: `public.board_goal_histories` (No destructive cascade delete!)
CREATE TABLE IF NOT EXISTS public.board_goal_histories (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    board_id TEXT NOT NULL,
    board_uuid UUID REFERENCES public.praise_boards(board_uuid) ON DELETE SET NULL,
    app_namespace TEXT NOT NULL DEFAULT 'test',
    achieved_count INTEGER NOT NULL,
    target_count INTEGER NOT NULL,
    reward_snapshot TEXT NOT NULL DEFAULT '',
    achieved_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),
    fulfilled_at TIMESTAMPTZ,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,

    CONSTRAINT board_goal_histories_namespace_chk CHECK (
        app_namespace IN ('test', 'moon', 'cat', 'gun', 'chaedo', 'fish')
        AND public.is_allowed_app_board_id(board_id, app_namespace)
    ),
    CONSTRAINT board_goal_histories_counts_chk CHECK (
        target_count BETWEEN 1 AND 100
        AND achieved_count >= target_count
    ),
    CONSTRAINT board_goal_histories_reward_len_chk CHECK (
        pg_catalog.char_length(reward_snapshot) <= 300
    ),
    CONSTRAINT board_goal_histories_fulfilled_order_chk CHECK (
        fulfilled_at IS NULL OR fulfilled_at >= achieved_at
    ),
    CONSTRAINT board_goal_histories_metadata_obj_chk CHECK (
        pg_catalog.jsonb_typeof(metadata) = 'object'
    )
);

COMMENT ON TABLE public.board_goal_histories IS
    'Durable history of completed praise board goals and rewards. Preserved across board resets or deletions.';

-- 6. Core Table 4: `public.notification_subscriptions` (External notification metadata without raw secrets)
CREATE TABLE IF NOT EXISTS public.notification_subscriptions (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    board_id TEXT NOT NULL REFERENCES public.praise_boards(id) ON DELETE CASCADE,
    owner_user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    channel_type TEXT NOT NULL,
    recipient_role TEXT NOT NULL DEFAULT 'reader',
    endpoint_fingerprint TEXT NOT NULL,
    vault_secret_id UUID,
    is_enabled BOOLEAN NOT NULL DEFAULT true,
    preferences JSONB NOT NULL DEFAULT '{"push": true, "sound": true, "vibrate": true}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),

    CONSTRAINT notification_subscriptions_board_endpoint_unique UNIQUE (
        board_id, channel_type, endpoint_fingerprint
    ),
    CONSTRAINT notification_subscriptions_channel_chk CHECK (
        channel_type IN ('web_push', 'telegram', 'webhook')
    ),
    CONSTRAINT notification_subscriptions_role_chk CHECK (
        recipient_role IN ('reader', 'editor')
    ),
    CONSTRAINT notification_subscriptions_fingerprint_chk CHECK (
        pg_catalog.char_length(pg_catalog.btrim(endpoint_fingerprint)) BETWEEN 8 AND 128
    ),
    CONSTRAINT notification_subscriptions_prefs_obj_chk CHECK (
        pg_catalog.jsonb_typeof(preferences) = 'object'
    )
);

COMMENT ON TABLE public.notification_subscriptions IS
    'External notification subscription metadata (Web Push / Telegram / Webhook). Raw tokens/keys must live in Vault, never in table columns.';

-- 7. Foreign Key & Query-Pattern Indexes
CREATE INDEX IF NOT EXISTS praise_boards_owner_user_id_idx
    ON public.praise_boards (owner_user_id)
    WHERE owner_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS praise_boards_active_ns_created_idx
    ON public.praise_boards (app_namespace, created_at ASC)
    WHERE is_archived = false;

CREATE INDEX IF NOT EXISTS praise_stickers_board_id_idx
    ON public.praise_stickers (board_id);

CREATE INDEX IF NOT EXISTS praise_stickers_attached_by_user_id_idx
    ON public.praise_stickers (attached_by_user_id)
    WHERE attached_by_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS praise_stickers_active_slots_idx
    ON public.praise_stickers (board_id, sticker_index ASC)
    WHERE sticker_index < 100;

CREATE INDEX IF NOT EXISTS board_goal_histories_board_uuid_idx
    ON public.board_goal_histories (board_uuid)
    WHERE board_uuid IS NOT NULL;

CREATE INDEX IF NOT EXISTS board_goal_histories_ns_board_achieved_idx
    ON public.board_goal_histories (app_namespace, board_id, achieved_at DESC);

CREATE INDEX IF NOT EXISTS notification_subscriptions_board_id_idx
    ON public.notification_subscriptions (board_id);

CREATE INDEX IF NOT EXISTS notification_subscriptions_owner_user_id_idx
    ON public.notification_subscriptions (owner_user_id)
    WHERE owner_user_id IS NOT NULL;

-- 8. Attach UTC `updated_at` triggers
DROP TRIGGER IF EXISTS trg_praise_boards_updated_at ON public.praise_boards;
CREATE TRIGGER trg_praise_boards_updated_at
    BEFORE UPDATE ON public.praise_boards
    FOR EACH ROW
    EXECUTE FUNCTION app_private.set_updated_at();

DROP TRIGGER IF EXISTS trg_praise_stickers_updated_at ON public.praise_stickers;
CREATE TRIGGER trg_praise_stickers_updated_at
    BEFORE UPDATE ON public.praise_stickers
    FOR EACH ROW
    EXECUTE FUNCTION app_private.set_updated_at();

DROP TRIGGER IF EXISTS trg_notification_subscriptions_updated_at ON public.notification_subscriptions;
CREATE TRIGGER trg_notification_subscriptions_updated_at
    BEFORE UPDATE ON public.notification_subscriptions
    FOR EACH ROW
    EXECUTE FUNCTION app_private.set_updated_at();

COMMIT;
