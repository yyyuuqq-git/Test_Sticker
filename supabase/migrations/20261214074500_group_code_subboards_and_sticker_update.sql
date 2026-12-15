-- ============================================================================
-- Migration 7: Multi-Board Under Existing Share Code (`group_code`) &
--              Group-Wide Editor Authorization / Custom Sticker Replacement
-- Target: TEST_Stickers Universal Android APK
-- ============================================================================

BEGIN;

-- 1. Expand `is_allowed_app_board_id` for `stk` so sub-boards (`STK_CODE__2`, `STK_CODE__3`)
--    created under an existing share code (`STK_CODE`) pass the Strict Positive Whitelist.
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

    CASE v_ns
        WHEN 'stk' THEN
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
               OR v_id LIKE 'TEST%' THEN
                RETURN false;
            END IF;
            RETURN pg_catalog.char_length(v_id) <= 36
               AND v_id ~ '^STK_(?:[1-9][0-9]*|[A-Z0-9]*[A-Z][A-Z0-9]*)(?:__[1-9][0-9]*)?$';

        WHEN 'test' THEN
            IF v_id IN ('0427', '1', 'TEST-COSMIC-BOARD', 'DEFAULT')
               OR v_id LIKE 'STK_%'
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
            RETURN v_id ~ '^TEST_BOARD_[1-9][0-9]*$';

        WHEN 'moon' THEN
            IF v_id IN ('0427', '1')
               OR v_id LIKE 'STK_%'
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
            RETURN false;
    END CASE;
END;
$$;

-- 2. Helper to extract canonical share code (`group_code`) from any board ID (`STK_ABC__2` -> `STK_ABC`)
CREATE OR REPLACE FUNCTION public.extract_board_group_code(p_board_id TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT pg_catalog.regexp_replace(
        pg_catalog.upper(pg_catalog.btrim(COALESCE(p_board_id, ''))),
        '__[1-9][0-9]*$',
        ''
    );
$$;

GRANT EXECUTE ON FUNCTION public.extract_board_group_code(TEXT) TO anon, authenticated, service_role, praise_app_readonly, praise_app_runtime;

-- 3. Add `group_code` column to `public.praise_boards` so multiple boards share one user-facing code
ALTER TABLE public.praise_boards
    ADD COLUMN IF NOT EXISTS group_code TEXT;

UPDATE public.praise_boards
SET group_code = public.extract_board_group_code(id)
WHERE group_code IS NULL;

ALTER TABLE public.praise_boards
    ALTER COLUMN group_code SET NOT NULL;

ALTER TABLE public.praise_boards
    DROP CONSTRAINT IF EXISTS praise_boards_group_code_chk;

ALTER TABLE public.praise_boards
    ADD CONSTRAINT praise_boards_group_code_chk CHECK (
        group_code = public.extract_board_group_code(id)
        AND public.is_allowed_app_board_id(group_code, app_namespace)
    );

CREATE INDEX IF NOT EXISTS praise_boards_active_ns_group_created_idx
    ON public.praise_boards (app_namespace, group_code, created_at ASC)
    WHERE is_archived = false;

-- Auto-populate `group_code` on INSERT and keep `group_code` immutable on UPDATE
CREATE OR REPLACE FUNCTION app_private.set_default_board_group_code()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF NEW.group_code IS NULL OR pg_catalog.btrim(NEW.group_code) = '' THEN
        NEW.group_code := public.extract_board_group_code(NEW.id);
    ELSE
        NEW.group_code := pg_catalog.upper(pg_catalog.btrim(NEW.group_code));
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_praise_boards_set_group_code ON public.praise_boards;
CREATE TRIGGER trg_praise_boards_set_group_code
    BEFORE INSERT ON public.praise_boards
    FOR EACH ROW
    EXECUTE FUNCTION app_private.set_default_board_group_code();

CREATE OR REPLACE FUNCTION app_private.enforce_board_immutable_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF NEW.id <> OLD.id
       OR NEW.board_uuid <> OLD.board_uuid
       OR NEW.app_namespace <> OLD.app_namespace
       OR NEW.group_code <> OLD.group_code THEN
        RAISE EXCEPTION 'Board identity, group_code, and app_namespace are immutable.'
            USING ERRCODE = '42501';
    END IF;
    IF OLD.owner_user_id IS DISTINCT FROM NEW.owner_user_id THEN
        RAISE EXCEPTION 'Board owner_user_id reassignment is forbidden.'
            USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        GRANT EXECUTE ON FUNCTION app_private.set_default_board_group_code() TO anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        GRANT EXECUTE ON FUNCTION app_private.set_default_board_group_code() TO authenticated;
    END IF;
    GRANT EXECUTE ON FUNCTION app_private.set_default_board_group_code() TO praise_app_runtime;
END $$;

-- 4. Upgrade `app_private.has_valid_editor_token` so a session token issued for any board in a
--    share-code group (`STK_ABC`) authorizes all sub-boards (`STK_ABC__2`, `STK_ABC__3`) in that group!
CREATE OR REPLACE FUNCTION app_private.has_valid_editor_token(
    p_board_id TEXT,
    p_explicit_token TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_raw_token TEXT;
    v_hash TEXT;
    v_board_id TEXT;
    v_group_code TEXT;
BEGIN
    IF p_board_id IS NULL THEN
        RETURN false;
    END IF;

    v_board_id := pg_catalog.upper(pg_catalog.btrim(p_board_id));
    v_group_code := public.extract_board_group_code(v_board_id);

    v_raw_token := COALESCE(
        NULLIF(pg_catalog.btrim(p_explicit_token), ''),
        app_private.extract_request_editor_token()
    );

    IF v_raw_token IS NULL OR pg_catalog.char_length(v_raw_token) < 16 THEN
        RETURN false;
    END IF;

    v_hash := app_private.sha256_hex(v_raw_token);

    RETURN EXISTS (
        SELECT 1
        FROM app_private.editor_edit_sessions s
        WHERE s.token_hash = v_hash
          AND (
              s.board_id = v_board_id
              OR public.extract_board_group_code(s.board_id) = v_group_code
          )
          AND s.scope = 'editor_session'
          AND s.revoked_at IS NULL
          AND s.consumed_at IS NULL
          AND s.expires_at > pg_catalog.timezone('utc', pg_catalog.now())
          AND (
              s.issued_to_user_id IS NULL
              OR s.issued_to_user_id = (SELECT auth.uid())
          )
    );
END;
$$;

-- 5. Gatekeeper RPC: `public.create_sub_board_under_code`
--    Creates a new sticker board inside an EXISTING share code (`p_group_code`) without generating
--    a new share code, automatically inheriting the group's PIN credentials and role settings.
CREATE OR REPLACE FUNCTION public.create_sub_board_under_code(
    p_group_code TEXT,
    p_title TEXT,
    p_target_count INTEGER DEFAULT 30,
    p_reward_text TEXT DEFAULT '',
    p_theme_color TEXT DEFAULT '#4F46E5',
    p_editor_token TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ns TEXT := public.current_request_namespace();
    v_group_code TEXT := public.extract_board_group_code(p_group_code);
    v_theme TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_theme_color, '#4F46E5')));
    v_template_board public.praise_boards;
    v_pin_hash TEXT;
    v_max_seq INTEGER := 1;
    v_new_board_id TEXT;
    v_created public.praise_boards;
BEGIN
    IF v_ns IS NULL OR NOT public.is_allowed_app_board_id(v_group_code, v_ns) THEN
        RAISE EXCEPTION 'Sub-board creation denied by namespace isolation.'
            USING ERRCODE = '42501';
    END IF;

    IF NOT app_private.has_valid_editor_token(v_group_code, p_editor_token) THEN
        RAISE EXCEPTION 'Active editor session required to create a new board under this code.'
            USING ERRCODE = '42501';
    END IF;

    -- Lock existing boards in this share-code group to compute a race-free sequential suffix
    SELECT b.* INTO v_template_board
    FROM public.praise_boards b
    WHERE b.app_namespace = v_ns
      AND b.group_code = v_group_code
      AND b.is_archived = false
    ORDER BY b.created_at ASC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Existing share code "%" has no active boards.', v_group_code
            USING ERRCODE = 'P0002';
    END IF;

    SELECT c.pin_hash INTO v_pin_hash
    FROM app_private.board_credentials c
    JOIN public.praise_boards b ON b.id = c.board_id
    WHERE b.app_namespace = v_ns
      AND b.group_code = v_group_code
    ORDER BY c.rotated_at DESC
    LIMIT 1;

    IF v_pin_hash IS NULL THEN
        RAISE EXCEPTION 'Group credentials not found for "%".', v_group_code
            USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(
        MAX(
            CASE
                WHEN b.id = v_group_code THEN 1
                WHEN b.id ~ '__[1-9][0-9]*$' THEN (SUBSTRING(b.id FROM '__([1-9][0-9]*)$'))::integer
                ELSE 1
            END
        ),
        1
    )
    INTO v_max_seq
    FROM public.praise_boards b
    WHERE b.app_namespace = v_ns
      AND b.group_code = v_group_code;

    v_new_board_id := v_group_code || '__' || (v_max_seq + 1)::text;

    IF NOT public.is_allowed_app_board_id(v_new_board_id, v_ns) THEN
        RAISE EXCEPTION 'Generated sub-board ID "%" failed whitelist validation.', v_new_board_id
            USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.praise_boards (
        id,
        group_code,
        app_namespace,
        owner_user_id,
        title,
        app_title,
        target_count,
        reward_text,
        theme_color,
        reader_role_name,
        editor_role_name,
        custom_labels
    ) VALUES (
        v_new_board_id,
        v_group_code,
        v_ns,
        COALESCE((SELECT auth.uid()), v_template_board.owner_user_id),
        pg_catalog.btrim(p_title),
        v_template_board.app_title,
        COALESCE(p_target_count, 30),
        COALESCE(p_reward_text, ''),
        v_theme,
        v_template_board.reader_role_name,
        v_template_board.editor_role_name,
        v_template_board.custom_labels
    )
    RETURNING * INTO v_created;

    INSERT INTO app_private.board_credentials (board_id, pin_hash)
    VALUES (v_new_board_id, v_pin_hash);

    INSERT INTO app_private.audit_logs (
        actor_role, actor_user_id, operation, board_id, target_resource, new_state, result
    ) VALUES (
        COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER),
        (SELECT auth.uid()),
        'BOARD_CREATE',
        v_new_board_id,
        'public.praise_boards/' || v_new_board_id,
        pg_catalog.jsonb_build_object(
            'group_code', v_group_code,
            'title', v_created.title,
            'target_count', v_created.target_count
        ),
        'SUCCESS'
    );

    RETURN pg_catalog.jsonb_build_object(
        'board', pg_catalog.to_jsonb(v_created),
        'group_code', v_group_code
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_sub_board_under_code(TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT) FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        GRANT EXECUTE ON FUNCTION public.create_sub_board_under_code(TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT) TO anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        GRANT EXECUTE ON FUNCTION public.create_sub_board_under_code(TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT) TO authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        GRANT EXECUTE ON FUNCTION public.create_sub_board_under_code(TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT) TO service_role;
    END IF;
END $$;

-- 6. Upgrade `public.rotate_board_pin` to synchronize PIN rotation across all boards sharing `group_code`
CREATE OR REPLACE FUNCTION public.rotate_board_pin(
    p_board_id TEXT,
    p_current_pin TEXT,
    p_new_pin TEXT,
    p_editor_token TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ns TEXT := public.current_request_namespace();
    v_board_id TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_board_id, '')));
    v_group_code TEXT := public.extract_board_group_code(v_board_id);
    v_new_pin TEXT := pg_catalog.btrim(COALESCE(p_new_pin, ''));
    v_new_hash TEXT;
    v_cred app_private.board_credentials;
BEGIN
    IF v_ns IS NULL OR NOT public.is_allowed_app_board_id(v_board_id, v_ns) THEN
        RAISE EXCEPTION 'Board access denied by namespace isolation.'
            USING ERRCODE = '42501';
    END IF;

    IF NOT app_private.has_valid_editor_token(v_board_id, p_editor_token) THEN
        RAISE EXCEPTION 'Active editor session token required to rotate PIN.'
            USING ERRCODE = '42501';
    END IF;

    IF v_new_pin !~ '^[0-9A-Za-z!@#$%^&*_-]{4,16}$' THEN
        RAISE EXCEPTION 'New editor PIN must be 4 to 16 valid characters.'
            USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_cred
    FROM app_private.board_credentials
    WHERE board_id = v_board_id
    FOR UPDATE;

    IF NOT FOUND OR extensions.crypt(COALESCE(p_current_pin, ''), v_cred.pin_hash) <> v_cred.pin_hash THEN
        INSERT INTO app_private.audit_logs (
            actor_role, actor_user_id, operation, board_id, target_resource, result, reason
        ) VALUES (
            COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER),
            (SELECT auth.uid()),
            'PIN_ROTATE',
            v_board_id,
            'app_private.board_credentials/' || v_board_id,
            'DENIED',
            'Current PIN mismatch during rotation.'
        );
        RAISE EXCEPTION 'Current PIN verification failed.'
            USING ERRCODE = '42501';
    END IF;

    v_new_hash := extensions.crypt(v_new_pin, extensions.gen_salt('bf', 10));

    -- Update credentials for ALL boards under the same share code (`group_code`)
    UPDATE app_private.board_credentials c
    SET pin_hash = v_new_hash,
        failed_attempts = 0,
        locked_until = NULL,
        rotated_at = pg_catalog.timezone('utc', pg_catalog.now())
    FROM public.praise_boards b
    WHERE b.id = c.board_id
      AND b.app_namespace = v_ns
      AND b.group_code = v_group_code;

    UPDATE app_private.editor_edit_sessions s
    SET revoked_at = pg_catalog.timezone('utc', pg_catalog.now())
    WHERE public.extract_board_group_code(s.board_id) = v_group_code
      AND s.revoked_at IS NULL;

    INSERT INTO app_private.audit_logs (
        actor_role, actor_user_id, operation, board_id, target_resource, result
    ) VALUES (
        COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER),
        (SELECT auth.uid()),
        'PIN_ROTATE',
        v_board_id,
        'app_private.board_credentials/' || v_group_code,
        'SUCCESS'
    );

    RETURN true;
END;
$$;

-- 7. Upgrade `public.get_board_fcm_dispatch_targets` so FCM push tokens registered on any board
--    within the same share-code group (`group_code`) receive background notifications!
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
    v_group_code TEXT := public.extract_board_group_code(v_board_id);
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

    -- Deduplicate by token_hash across sibling boards in the same share-code group
    SELECT COALESCE(
        pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
                'fcm_token', sub.fcm_token,
                'token_hash', sub.token_hash,
                'platform', sub.platform,
                'recipient_role', sub.recipient_role
            )
        ),
        '[]'::jsonb
    )
    INTO v_targets
    FROM (
        SELECT DISTINCT ON (t.token_hash)
            t.fcm_token,
            t.token_hash,
            t.platform,
            t.recipient_role
        FROM app_private.push_device_tokens t
        WHERE t.app_namespace = v_ns
          AND public.extract_board_group_code(t.board_id) = v_group_code
          AND t.is_enabled = true
        ORDER BY t.token_hash, t.last_registered_at DESC
    ) sub;

    INSERT INTO app_private.audit_logs (
        actor_role, operation, board_id, target_resource, new_state, result
    ) VALUES (
        'edge_function', 'PUSH_DISPATCH', v_board_id,
        'app_private.push_device_tokens/' || v_board_id,
        pg_catalog.jsonb_build_object(
            'target_count', pg_catalog.jsonb_array_length(v_targets),
            'group_code', v_group_code
        ),
        'SUCCESS'
    );

    RETURN pg_catalog.jsonb_build_object(
        'authorized', true,
        'board_id', v_board_id,
        'group_code', v_group_code,
        'app_namespace', v_ns,
        'board_title', v_board.title,
        'targets', v_targets
    );
END;
$$;

COMMIT;
