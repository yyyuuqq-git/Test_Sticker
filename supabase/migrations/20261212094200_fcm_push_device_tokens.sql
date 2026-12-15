-- ============================================================================
-- Migration 5: FCM Background Push Device Token Vault & Dispatch Gatekeepers
-- Target: Praise Sticker (TEST_Stickers APK) + FCM Background Push
-- ============================================================================

BEGIN;

ALTER TABLE public.notification_subscriptions
    DROP CONSTRAINT IF EXISTS notification_subscriptions_channel_chk;

ALTER TABLE public.notification_subscriptions
    ADD CONSTRAINT notification_subscriptions_channel_chk CHECK (
        channel_type IN ('web_push', 'telegram', 'webhook', 'fcm')
    );

ALTER TABLE app_private.audit_logs
    DROP CONSTRAINT IF EXISTS audit_logs_operation_chk;

ALTER TABLE app_private.audit_logs
    ADD CONSTRAINT audit_logs_operation_chk CHECK (
        operation IN (
            'BOARD_CREATE',
            'BOARD_UPDATE',
            'BOARD_DELETE',
            'STICKER_UPSERT',
            'STICKER_REMOVE',
            'GOAL_ACHIEVED',
            'PIN_VERIFY_SUCCESS',
            'PIN_VERIFY_FAIL',
            'PIN_LOCKOUT',
            'PIN_ROTATE',
            'CONFIRM_ISSUE',
            'CONFIRM_CONSUME',
            'CONFIRM_REJECT',
            'PUSH_SUBSCRIBE',
            'PUSH_UNSUBSCRIBE',
            'PUSH_DISPATCH'
        )
    );

CREATE TABLE IF NOT EXISTS app_private.push_device_tokens (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    board_id TEXT NOT NULL REFERENCES public.praise_boards(id) ON DELETE CASCADE,
    app_namespace TEXT NOT NULL DEFAULT 'test',
    platform TEXT NOT NULL DEFAULT 'android',
    recipient_role TEXT NOT NULL DEFAULT 'reader',
    token_hash TEXT NOT NULL,
    fcm_token TEXT NOT NULL,
    device_label TEXT,
    is_enabled BOOLEAN NOT NULL DEFAULT true,
    last_registered_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),

    CONSTRAINT push_device_tokens_board_token_unique UNIQUE (board_id, token_hash),
    CONSTRAINT push_device_tokens_namespace_chk CHECK (
        app_namespace IN ('test', 'moon', 'cat', 'gun', 'chaedo', 'fish')
        AND public.is_allowed_app_board_id(board_id, app_namespace)
    ),
    CONSTRAINT push_device_tokens_platform_chk CHECK (
        platform IN ('android', 'ios', 'web')
    ),
    CONSTRAINT push_device_tokens_role_chk CHECK (
        recipient_role IN ('reader', 'editor')
    ),
    CONSTRAINT push_device_tokens_hash_sha256_chk CHECK (
        token_hash ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT push_device_tokens_fcm_len_chk CHECK (
        pg_catalog.char_length(pg_catalog.btrim(fcm_token)) BETWEEN 20 AND 4096
    ),
    CONSTRAINT push_device_tokens_device_label_len_chk CHECK (
        device_label IS NULL OR pg_catalog.char_length(device_label) <= 120
    )
);

CREATE INDEX IF NOT EXISTS push_device_tokens_board_active_idx
    ON app_private.push_device_tokens (board_id, app_namespace)
    WHERE is_enabled = true;

CREATE INDEX IF NOT EXISTS push_device_tokens_token_hash_idx
    ON app_private.push_device_tokens (token_hash);

DROP TRIGGER IF EXISTS trg_push_device_tokens_updated_at ON app_private.push_device_tokens;
CREATE TRIGGER trg_push_device_tokens_updated_at
    BEFORE UPDATE ON app_private.push_device_tokens
    FOR EACH ROW
    EXECUTE FUNCTION app_private.set_updated_at();

ALTER TABLE app_private.push_device_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.push_device_tokens FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE 'REVOKE ALL ON TABLE app_private.push_device_tokens FROM anon';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE 'REVOKE ALL ON TABLE app_private.push_device_tokens FROM authenticated';
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.register_fcm_push_token(
    p_board_id TEXT,
    p_fcm_token TEXT,
    p_platform TEXT DEFAULT 'android',
    p_recipient_role TEXT DEFAULT 'reader',
    p_is_enabled BOOLEAN DEFAULT true,
    p_device_label TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ns TEXT := public.current_request_namespace();
    v_board_id TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_board_id, '')));
    v_token TEXT := pg_catalog.btrim(COALESCE(p_fcm_token, ''));
    v_platform TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_platform, 'android')));
    v_role TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_recipient_role, 'reader')));
    v_enabled BOOLEAN := COALESCE(p_is_enabled, true);
    v_label TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_device_label, '')), 120), '');
    v_hash TEXT;
    v_fp TEXT;
    v_now TIMESTAMPTZ := pg_catalog.timezone('utc', pg_catalog.now());
BEGIN
    IF v_ns IS NULL OR NOT public.is_allowed_app_board_id(v_board_id, v_ns) THEN
        RAISE EXCEPTION 'Push token registration denied by namespace isolation.'
            USING ERRCODE = '42501';
    END IF;

    IF pg_catalog.char_length(v_token) < 20 OR pg_catalog.char_length(v_token) > 4096 THEN
        RAISE EXCEPTION 'Invalid FCM device token length.'
            USING ERRCODE = '22023';
    END IF;

    IF v_platform NOT IN ('android', 'ios', 'web') THEN
        RAISE EXCEPTION 'Invalid push platform "%".', v_platform
            USING ERRCODE = '22023';
    END IF;

    IF v_role NOT IN ('reader', 'editor') THEN
        RAISE EXCEPTION 'Invalid recipient role "%".', v_role
            USING ERRCODE = '22023';
    END IF;

    PERFORM 1
    FROM public.praise_boards b
    WHERE b.id = v_board_id
      AND b.app_namespace = v_ns
      AND b.is_archived = false;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Board not found.'
            USING ERRCODE = 'P0002';
    END IF;

    v_hash := app_private.sha256_hex(v_token);
    v_fp := pg_catalog.left(v_hash, 16);

    INSERT INTO app_private.push_device_tokens (
        board_id, app_namespace, platform, recipient_role,
        token_hash, fcm_token, device_label, is_enabled, last_registered_at
    ) VALUES (
        v_board_id, v_ns, v_platform, v_role,
        v_hash, v_token, v_label, v_enabled, v_now
    )
    ON CONFLICT (board_id, token_hash) DO UPDATE
    SET platform = EXCLUDED.platform,
        recipient_role = EXCLUDED.recipient_role,
        fcm_token = EXCLUDED.fcm_token,
        device_label = COALESCE(EXCLUDED.device_label, app_private.push_device_tokens.device_label),
        is_enabled = EXCLUDED.is_enabled,
        last_registered_at = v_now;

    INSERT INTO app_private.audit_logs (
        actor_role, actor_user_id, operation, board_id, target_resource, new_state, result
    ) VALUES (
        COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER),
        (SELECT auth.uid()),
        CASE WHEN v_enabled THEN 'PUSH_SUBSCRIBE' ELSE 'PUSH_UNSUBSCRIBE' END,
        v_board_id,
        'app_private.push_device_tokens/' || v_board_id || '/' || v_fp,
        pg_catalog.jsonb_build_object(
            'platform', v_platform, 'recipient_role', v_role,
            'is_enabled', v_enabled, 'token_fingerprint', v_fp
        ),
        'SUCCESS'
    );

    RETURN pg_catalog.jsonb_build_object(
        'registered', true,
        'board_id', v_board_id,
        'platform', v_platform,
        'is_enabled', v_enabled,
        'token_fingerprint', v_fp
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.unregister_fcm_push_token(
    p_board_id TEXT,
    p_fcm_token TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ns TEXT := public.current_request_namespace();
    v_board_id TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_board_id, '')));
    v_token TEXT := pg_catalog.btrim(COALESCE(p_fcm_token, ''));
    v_hash TEXT;
    v_fp TEXT;
    v_deleted INTEGER := 0;
BEGIN
    IF v_ns IS NULL OR NOT public.is_allowed_app_board_id(v_board_id, v_ns) THEN
        RAISE EXCEPTION 'Push token unregistration denied by namespace isolation.'
            USING ERRCODE = '42501';
    END IF;

    IF pg_catalog.char_length(v_token) < 20 THEN
        RETURN false;
    END IF;

    v_hash := app_private.sha256_hex(v_token);
    v_fp := pg_catalog.left(v_hash, 16);

    DELETE FROM app_private.push_device_tokens
    WHERE board_id = v_board_id
      AND app_namespace = v_ns
      AND token_hash = v_hash;

    GET DIAGNOSTICS v_deleted = ROW_COUNT;

    IF v_deleted > 0 THEN
        INSERT INTO app_private.audit_logs (
            actor_role, actor_user_id, operation, board_id, target_resource, new_state, result
        ) VALUES (
            COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER),
            (SELECT auth.uid()),
            'PUSH_UNSUBSCRIBE',
            v_board_id,
            'app_private.push_device_tokens/' || v_board_id || '/' || v_fp,
            pg_catalog.jsonb_build_object('removed', true, 'token_fingerprint', v_fp),
            'SUCCESS'
        );
    END IF;

    RETURN v_deleted > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_board_fcm_dispatch_targets(
    p_board_id TEXT,
    p_app_namespace TEXT,
    p_editor_token TEXT DEFAULT NULL,
    p_allow_webhook BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_board_id TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_board_id, '')));
    v_ns TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_app_namespace, '')));
    v_board public.praise_boards;
    v_targets JSONB;
BEGIN
    IF NOT public.is_allowed_app_board_id(v_board_id, v_ns) THEN
        RAISE EXCEPTION 'Dispatch denied by namespace isolation.'
            USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_board
    FROM public.praise_boards b
    WHERE b.id = v_board_id
      AND b.app_namespace = v_ns
      AND b.is_archived = false;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Board not found.'
            USING ERRCODE = 'P0002';
    END IF;

    IF NOT COALESCE(p_allow_webhook, false) THEN
        IF NOT app_private.has_valid_editor_token(v_board_id, p_editor_token) THEN
            INSERT INTO app_private.audit_logs (
                actor_role, operation, board_id, target_resource, result, reason
            ) VALUES (
                'edge_function', 'PUSH_DISPATCH', v_board_id,
                'app_private.push_device_tokens/' || v_board_id,
                'DENIED', 'Missing or invalid editor session token for push dispatch.'
            );
            RAISE EXCEPTION 'Active editor session token required to dispatch push notification.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    SELECT COALESCE(
        pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
                'fcm_token', t.fcm_token,
                'token_hash', t.token_hash,
                'platform', t.platform,
                'recipient_role', t.recipient_role
            )
        ),
        '[]'::jsonb
    )
    INTO v_targets
    FROM app_private.push_device_tokens t
    WHERE t.board_id = v_board_id
      AND t.app_namespace = v_ns
      AND t.is_enabled = true;

    INSERT INTO app_private.audit_logs (
        actor_role, operation, board_id, target_resource, new_state, result
    ) VALUES (
        'edge_function', 'PUSH_DISPATCH', v_board_id,
        'app_private.push_device_tokens/' || v_board_id,
        pg_catalog.jsonb_build_object(
            'target_count', pg_catalog.jsonb_array_length(v_targets),
            'trigger_mode', CASE WHEN COALESCE(p_allow_webhook, false) THEN 'webhook' ELSE 'editor_rpc' END
        ),
        'SUCCESS'
    );

    RETURN pg_catalog.jsonb_build_object(
        'authorized', true,
        'board_id', v_board_id,
        'app_namespace', v_ns,
        'board_title', v_board.title,
        'targets', v_targets
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.disable_invalid_fcm_token(
    p_token_hash TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_hash TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_token_hash, '')));
    v_updated INTEGER := 0;
BEGIN
    IF v_hash !~ '^[0-9a-f]{64}$' THEN
        RETURN false;
    END IF;

    UPDATE app_private.push_device_tokens
    SET is_enabled = false
    WHERE token_hash = v_hash
      AND is_enabled = true;

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated > 0;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.register_fcm_push_token(TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.unregister_fcm_push_token(TEXT, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_board_fcm_dispatch_targets(TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.disable_invalid_fcm_token(TEXT) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        GRANT EXECUTE ON FUNCTION public.register_fcm_push_token(TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT) TO anon;
        GRANT EXECUTE ON FUNCTION public.unregister_fcm_push_token(TEXT, TEXT) TO anon;
        REVOKE EXECUTE ON FUNCTION public.get_board_fcm_dispatch_targets(TEXT, TEXT, TEXT, BOOLEAN) FROM anon;
        REVOKE EXECUTE ON FUNCTION public.disable_invalid_fcm_token(TEXT) FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        GRANT EXECUTE ON FUNCTION public.register_fcm_push_token(TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT) TO authenticated;
        GRANT EXECUTE ON FUNCTION public.unregister_fcm_push_token(TEXT, TEXT) TO authenticated;
        REVOKE EXECUTE ON FUNCTION public.get_board_fcm_dispatch_targets(TEXT, TEXT, TEXT, BOOLEAN) FROM authenticated;
        REVOKE EXECUTE ON FUNCTION public.disable_invalid_fcm_token(TEXT) FROM authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        GRANT EXECUTE ON FUNCTION public.register_fcm_push_token(TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT) TO service_role;
        GRANT EXECUTE ON FUNCTION public.unregister_fcm_push_token(TEXT, TEXT) TO service_role;
        GRANT EXECUTE ON FUNCTION public.get_board_fcm_dispatch_targets(TEXT, TEXT, TEXT, BOOLEAN) TO service_role;
        GRANT EXECUTE ON FUNCTION public.disable_invalid_fcm_token(TEXT) TO service_role;
    END IF;
END $$;

COMMIT;
