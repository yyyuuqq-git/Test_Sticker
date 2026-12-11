-- ============================================================================
-- Migration 3: Private Credentials, Hashed Session/Confirmation Tokens,
--              Immutable Audit Logs & Gatekeeper RPCs
-- Target: Praise Sticker (Test_Sticker) PostgreSQL 17 Foundation
-- ============================================================================

BEGIN;

-- 1. Private Table 1: `app_private.board_credentials` (Salted bcrypt PIN hashes + Lockout)
CREATE TABLE IF NOT EXISTS app_private.board_credentials (
    board_id TEXT PRIMARY KEY REFERENCES public.praise_boards(id) ON DELETE CASCADE,
    pin_hash TEXT NOT NULL,
    failed_attempts SMALLINT NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    rotated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),

    CONSTRAINT board_credentials_pin_hash_chk CHECK (
        pg_catalog.char_length(pin_hash) >= 29
        AND pin_hash LIKE '$2%'
    ),
    CONSTRAINT board_credentials_failed_attempts_chk CHECK (
        failed_attempts >= 0
    )
);

DROP TRIGGER IF EXISTS trg_board_credentials_updated_at ON app_private.board_credentials;
CREATE TRIGGER trg_board_credentials_updated_at
    BEFORE UPDATE ON app_private.board_credentials
    FOR EACH ROW
    EXECUTE FUNCTION app_private.set_updated_at();

-- 2. Private Table 2: `app_private.editor_edit_sessions`
--    Stores ONLY SHA-256 hex digests of opaque editor session tokens & one-time confirmation tokens.
CREATE TABLE IF NOT EXISTS app_private.editor_edit_sessions (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    board_id TEXT NOT NULL REFERENCES public.praise_boards(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL,
    scope TEXT NOT NULL,
    action_fingerprint TEXT,
    issued_to_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,

    CONSTRAINT editor_edit_sessions_token_hash_unique UNIQUE (token_hash),
    CONSTRAINT editor_edit_sessions_token_hash_sha256_chk CHECK (
        token_hash ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT editor_edit_sessions_scope_chk CHECK (
        scope IN ('editor_session', 'delete_board_confirm', 'pin_rotate_confirm')
    ),
    CONSTRAINT editor_edit_sessions_expiry_chk CHECK (
        expires_at > created_at
    ),
    CONSTRAINT editor_edit_sessions_confirm_fingerprint_chk CHECK (
        (scope = 'editor_session')
        OR (action_fingerprint IS NOT NULL AND pg_catalog.char_length(pg_catalog.btrim(action_fingerprint)) >= 5)
    )
);

CREATE INDEX IF NOT EXISTS editor_edit_sessions_board_active_idx
    ON app_private.editor_edit_sessions (board_id, scope, expires_at)
    WHERE revoked_at IS NULL AND consumed_at IS NULL;

CREATE INDEX IF NOT EXISTS editor_edit_sessions_issued_to_user_idx
    ON app_private.editor_edit_sessions (issued_to_user_id)
    WHERE issued_to_user_id IS NOT NULL;

-- 3. Private Table 3: `app_private.audit_logs` (Append-only immutable audit history)
--    NOTE: Intentionally NO foreign key `ON DELETE CASCADE` to `praise_boards`,
--    so deleting a board NEVER erases its security/operation audit history.
CREATE TABLE IF NOT EXISTS app_private.audit_logs (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),
    actor_role TEXT NOT NULL,
    actor_user_id UUID,
    operation TEXT NOT NULL,
    board_id TEXT NOT NULL,
    target_resource TEXT NOT NULL,
    previous_state JSONB,
    new_state JSONB,
    result TEXT NOT NULL,
    reason TEXT,
    correlation_id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),

    CONSTRAINT audit_logs_operation_chk CHECK (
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
            'CONFIRM_REJECT'
        )
    ),
    CONSTRAINT audit_logs_result_chk CHECK (
        result IN ('SUCCESS', 'DENIED', 'ERROR')
    )
);

CREATE INDEX IF NOT EXISTS audit_logs_board_occurred_idx
    ON app_private.audit_logs (board_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS audit_logs_correlation_idx
    ON app_private.audit_logs (correlation_id);

CREATE INDEX IF NOT EXISTS audit_logs_operation_result_idx
    ON app_private.audit_logs (operation, result, occurred_at DESC);

-- 4. Immutability trigger blocking UPDATE or DELETE on `app_private.audit_logs`
CREATE OR REPLACE FUNCTION app_private.prevent_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION 'Audit records in app_private.audit_logs are immutable and cannot be %d.', TG_OP
        USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON app_private.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
    BEFORE UPDATE OR DELETE ON app_private.audit_logs
    FOR EACH ROW
    EXECUTE FUNCTION app_private.prevent_audit_mutation();

-- 5. Internal token extraction & SHA-256 verification helper
--    SECURITY DEFINER rationale: Required so RLS policies on `public` tables can validate
--    board-scoped session tokens without granting `anon`/`authenticated` SELECT access
--    to `app_private.editor_edit_sessions`. Direct EXECUTE is revoked from PUBLIC.
CREATE OR REPLACE FUNCTION app_private.extract_request_editor_token()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_token TEXT;
    v_headers_raw TEXT;
BEGIN
    v_token := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('app.editor_token', true)), '');
    IF v_token IS NULL THEN
        v_headers_raw := pg_catalog.current_setting('request.headers', true);
        IF v_headers_raw IS NOT NULL AND v_headers_raw <> '' THEN
            BEGIN
                v_token := NULLIF(
                    pg_catalog.btrim((v_headers_raw::pg_catalog.jsonb ->> 'x-editor-token')),
                    ''
                );
            EXCEPTION
                WHEN OTHERS THEN
                    v_token := NULL;
            END;
        END IF;
    END IF;
    RETURN v_token;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.sha256_hex(p_raw TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT pg_catalog.encode(extensions.digest(pg_catalog.convert_to(p_raw, 'UTF8'), 'sha256'), 'hex');
$$;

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
BEGIN
    IF p_board_id IS NULL THEN
        RETURN false;
    END IF;

    v_board_id := pg_catalog.upper(pg_catalog.btrim(p_board_id));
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
          AND s.board_id = v_board_id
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

-- 6. Automatic audit triggers for public board & sticker mutations (redacted, zero secrets)
CREATE OR REPLACE FUNCTION app_private.audit_board_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        INSERT INTO app_private.audit_logs (
            actor_role, actor_user_id, operation, board_id, target_resource,
            previous_state, new_state, result
        ) VALUES (
            COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER),
            (SELECT auth.uid()),
            'BOARD_UPDATE',
            NEW.id,
            'public.praise_boards/' || NEW.id,
            pg_catalog.jsonb_build_object(
                'title', OLD.title,
                'target_count', OLD.target_count,
                'reward_text', OLD.reward_text,
                'theme_color', OLD.theme_color,
                'is_archived', OLD.is_archived
            ),
            pg_catalog.jsonb_build_object(
                'title', NEW.title,
                'target_count', NEW.target_count,
                'reward_text', NEW.reward_text,
                'theme_color', NEW.theme_color,
                'is_archived', NEW.is_archived
            ),
            'SUCCESS'
        );
        RETURN NEW;
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_praise_boards_audit ON public.praise_boards;
CREATE TRIGGER trg_praise_boards_audit
    AFTER UPDATE ON public.praise_boards
    FOR EACH ROW
    EXECUTE FUNCTION app_private.audit_board_changes();

CREATE OR REPLACE FUNCTION app_private.audit_sticker_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
        INSERT INTO app_private.audit_logs (
            actor_role, actor_user_id, operation, board_id, target_resource,
            previous_state, new_state, result
        ) VALUES (
            COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER),
            (SELECT auth.uid()),
            'STICKER_UPSERT',
            NEW.board_id,
            'public.praise_stickers/' || NEW.board_id || '/' || NEW.sticker_index::text,
            CASE WHEN TG_OP = 'UPDATE' THEN
                pg_catalog.jsonb_build_object('sticker_type', OLD.sticker_type, 'memo', OLD.memo)
            ELSE NULL END,
            pg_catalog.jsonb_build_object('sticker_type', NEW.sticker_type, 'memo', NEW.memo),
            'SUCCESS'
        );
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        INSERT INTO app_private.audit_logs (
            actor_role, actor_user_id, operation, board_id, target_resource,
            previous_state, new_state, result
        ) VALUES (
            COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER),
            (SELECT auth.uid()),
            'STICKER_REMOVE',
            OLD.board_id,
            'public.praise_stickers/' || OLD.board_id || '/' || OLD.sticker_index::text,
            pg_catalog.jsonb_build_object('sticker_type', OLD.sticker_type, 'memo', OLD.memo),
            NULL,
            'SUCCESS'
        );
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_praise_stickers_audit ON public.praise_stickers;
CREATE TRIGGER trg_praise_stickers_audit
    AFTER INSERT OR UPDATE OR DELETE ON public.praise_stickers
    FOR EACH ROW
    EXECUTE FUNCTION app_private.audit_sticker_changes();

-- 7. Gatekeeper RPC 1: `public.create_board_with_pin`
--    Atomically creates a namespace-validated board, hashes PIN into `app_private.board_credentials`,
--    issues a time-limited `editor_session` token (storing only SHA-256 hash), and writes audit log.
CREATE OR REPLACE FUNCTION public.create_board_with_pin(
    p_board_id TEXT,
    p_title TEXT,
    p_pin TEXT,
    p_target_count INTEGER DEFAULT 30,
    p_reward_text TEXT DEFAULT '',
    p_theme_color TEXT DEFAULT '#EC4899',
    p_reader_role_name TEXT DEFAULT '여자친구 모드 (조회 전용)',
    p_editor_role_name TEXT DEFAULT '남자친구 모드 (부착 가능)',
    p_session_ttl_seconds INTEGER DEFAULT 7200
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ns TEXT := public.current_request_namespace();
    v_board_id TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_board_id, '')));
    v_pin TEXT := pg_catalog.btrim(COALESCE(p_pin, ''));
    v_theme TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_theme_color, '#EC4899')));
    v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_session_ttl_seconds, 7200), 60), 86400);
    v_raw_token TEXT;
    v_token_hash TEXT;
    v_expires_at TIMESTAMPTZ;
    v_board public.praise_boards;
BEGIN
    IF v_ns IS NULL THEN
        RAISE EXCEPTION 'Missing or invalid x-app-namespace header.'
            USING ERRCODE = '42501';
    END IF;

    IF NOT public.is_allowed_app_board_id(v_board_id, v_ns) THEN
        RAISE EXCEPTION 'Board ID "%" violates Strict Positive Whitelist for namespace "%".', v_board_id, v_ns
            USING ERRCODE = '23514';
    END IF;

    IF v_pin !~ '^[0-9A-Za-z!@#$%^&*_-]{4,16}$' THEN
        RAISE EXCEPTION 'Editor PIN must be 4 to 16 valid characters.'
            USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.praise_boards (
        id, app_namespace, owner_user_id, title, target_count,
        reward_text, theme_color, reader_role_name, editor_role_name
    ) VALUES (
        v_board_id,
        v_ns,
        (SELECT auth.uid()),
        pg_catalog.btrim(p_title),
        COALESCE(p_target_count, 30),
        COALESCE(p_reward_text, ''),
        v_theme,
        pg_catalog.btrim(COALESCE(p_reader_role_name, '여자친구 모드 (조회 전용)')),
        pg_catalog.btrim(COALESCE(p_editor_role_name, '남자친구 모드 (부착 가능)'))
    )
    RETURNING * INTO v_board;

    INSERT INTO app_private.board_credentials (board_id, pin_hash)
    VALUES (v_board_id, extensions.crypt(v_pin, extensions.gen_salt('bf', 10)));

    v_raw_token := 'pstk_' || pg_catalog.encode(extensions.gen_random_bytes(24), 'hex');
    v_token_hash := app_private.sha256_hex(v_raw_token);
    v_expires_at := pg_catalog.timezone('utc', pg_catalog.now()) + (v_ttl || ' seconds')::interval;

    INSERT INTO app_private.editor_edit_sessions (
        board_id, token_hash, scope, issued_to_user_id, expires_at
    ) VALUES (
        v_board_id, v_token_hash, 'editor_session', (SELECT auth.uid()), v_expires_at
    );

    INSERT INTO app_private.audit_logs (
        actor_role, actor_user_id, operation, board_id, target_resource,
        new_state, result
    ) VALUES (
        COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER),
        (SELECT auth.uid()),
        'BOARD_CREATE',
        v_board_id,
        'public.praise_boards/' || v_board_id,
        pg_catalog.jsonb_build_object(
            'app_namespace', v_ns,
            'title', v_board.title,
            'target_count', v_board.target_count
        ),
        'SUCCESS'
    );

    RETURN pg_catalog.jsonb_build_object(
        'board', pg_catalog.to_jsonb(v_board),
        'editor_token', v_raw_token,
        'expires_at', v_expires_at
    );
END;
$$;

-- 8. Gatekeeper RPC 2: `public.verify_board_pin` (Brute-force lockout + hashed token issuance)
CREATE OR REPLACE FUNCTION public.verify_board_pin(
    p_board_id TEXT,
    p_pin TEXT,
    p_session_ttl_seconds INTEGER DEFAULT 7200
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ns TEXT := public.current_request_namespace();
    v_board_id TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_board_id, '')));
    v_cred app_private.board_credentials;
    v_now TIMESTAMPTZ := pg_catalog.timezone('utc', pg_catalog.now());
    v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_session_ttl_seconds, 7200), 60), 86400);
    v_new_failures SMALLINT;
    v_raw_token TEXT;
    v_expires_at TIMESTAMPTZ;
BEGIN
    IF v_ns IS NULL OR NOT public.is_allowed_app_board_id(v_board_id, v_ns) THEN
        RAISE EXCEPTION 'Board access denied by namespace isolation.'
            USING ERRCODE = '42501';
    END IF;

    PERFORM 1
    FROM public.praise_boards b
    WHERE b.id = v_board_id AND b.app_namespace = v_ns AND b.is_archived = false;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Board not found.'
            USING ERRCODE = 'P0002';
    END IF;

    SELECT * INTO v_cred
    FROM app_private.board_credentials c
    WHERE c.board_id = v_board_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Board credentials not configured.'
            USING ERRCODE = '42501';
    END IF;

    IF v_cred.locked_until IS NOT NULL AND v_cred.locked_until > v_now THEN
        INSERT INTO app_private.audit_logs (
            actor_role, actor_user_id, operation, board_id, target_resource,
            result, reason
        ) VALUES (
            COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER), (SELECT auth.uid()), 'PIN_LOCKOUT',
            v_board_id, 'app_private.board_credentials/' || v_board_id,
            'DENIED', 'Board PIN verification temporarily locked.'
        );
        RETURN pg_catalog.jsonb_build_object(
            'authenticated', false,
            'board_id', v_board_id,
            'error_code', 'PIN_LOCKOUT',
            'locked_until', v_cred.locked_until
        );
    END IF;

    IF extensions.crypt(COALESCE(p_pin, ''), v_cred.pin_hash) <> v_cred.pin_hash THEN
        v_new_failures := v_cred.failed_attempts + 1;
        UPDATE app_private.board_credentials
        SET failed_attempts = v_new_failures,
            locked_until = CASE
                WHEN v_new_failures >= 5 THEN v_now + interval '15 minutes'
                ELSE NULL
            END
        WHERE board_id = v_board_id;

        INSERT INTO app_private.audit_logs (
            actor_role, actor_user_id, operation, board_id, target_resource,
            result, reason
        ) VALUES (
            COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER), (SELECT auth.uid()), 'PIN_VERIFY_FAIL',
            v_board_id, 'app_private.board_credentials/' || v_board_id,
            'DENIED', 'Invalid PIN attempt #' || v_new_failures::text
        );

        RETURN pg_catalog.jsonb_build_object(
            'authenticated', false,
            'board_id', v_board_id,
            'error_code', CASE WHEN v_new_failures >= 5 THEN 'PIN_LOCKOUT' ELSE 'INVALID_PIN' END,
            'failed_attempts', v_new_failures
        );
    END IF;

    UPDATE app_private.board_credentials
    SET failed_attempts = 0,
        locked_until = NULL
    WHERE board_id = v_board_id;

    v_raw_token := 'pstk_' || pg_catalog.encode(extensions.gen_random_bytes(24), 'hex');
    v_expires_at := v_now + (v_ttl || ' seconds')::interval;

    INSERT INTO app_private.editor_edit_sessions (
        board_id, token_hash, scope, issued_to_user_id, expires_at
    ) VALUES (
        v_board_id, app_private.sha256_hex(v_raw_token), 'editor_session', (SELECT auth.uid()), v_expires_at
    );

    INSERT INTO app_private.audit_logs (
        actor_role, actor_user_id, operation, board_id, target_resource,
        result
    ) VALUES (
        COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER), (SELECT auth.uid()), 'PIN_VERIFY_SUCCESS',
        v_board_id, 'app_private.board_credentials/' || v_board_id,
        'SUCCESS'
    );

    RETURN pg_catalog.jsonb_build_object(
        'authenticated', true,
        'board_id', v_board_id,
        'editor_token', v_raw_token,
        'expires_at', v_expires_at
    );
END;
$$;

-- 9. Gatekeeper RPC 3: `public.rotate_board_pin`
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
    v_new_pin TEXT := pg_catalog.btrim(COALESCE(p_new_pin, ''));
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
            actor_role, actor_user_id, operation, board_id, target_resource,
            result, reason
        ) VALUES (
            COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER), (SELECT auth.uid()), 'PIN_ROTATE',
            v_board_id, 'app_private.board_credentials/' || v_board_id,
            'DENIED', 'Current PIN mismatch during rotation.'
        );
        RAISE EXCEPTION 'Current PIN verification failed.'
            USING ERRCODE = '42501';
    END IF;

    UPDATE app_private.board_credentials
    SET pin_hash = extensions.crypt(v_new_pin, extensions.gen_salt('bf', 10)),
        failed_attempts = 0,
        locked_until = NULL,
        rotated_at = pg_catalog.timezone('utc', pg_catalog.now())
    WHERE board_id = v_board_id;

    -- Revoke older sessions so compromised tokens cannot survive PIN rotation
    UPDATE app_private.editor_edit_sessions
    SET revoked_at = pg_catalog.timezone('utc', pg_catalog.now())
    WHERE board_id = v_board_id
      AND revoked_at IS NULL;

    INSERT INTO app_private.audit_logs (
        actor_role, actor_user_id, operation, board_id, target_resource,
        result
    ) VALUES (
        COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER), (SELECT auth.uid()), 'PIN_ROTATE',
        v_board_id, 'app_private.board_credentials/' || v_board_id,
        'SUCCESS'
    );

    RETURN true;
END;
$$;

-- 10. Gatekeeper RPC 4 & 5: One-Time Confirmation Barrier for Destructive Board Deletion
CREATE OR REPLACE FUNCTION public.issue_board_delete_confirmation(
    p_board_id TEXT,
    p_editor_token TEXT DEFAULT NULL,
    p_ttl_seconds INTEGER DEFAULT 300
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ns TEXT := public.current_request_namespace();
    v_board_id TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_board_id, '')));
    v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_ttl_seconds, 300), 30), 900);
    v_fingerprint TEXT;
    v_confirm_token TEXT;
    v_expires_at TIMESTAMPTZ;
BEGIN
    IF v_ns IS NULL OR NOT public.is_allowed_app_board_id(v_board_id, v_ns) THEN
        RAISE EXCEPTION 'Board access denied by namespace isolation.'
            USING ERRCODE = '42501';
    END IF;

    IF NOT app_private.has_valid_editor_token(v_board_id, p_editor_token) THEN
        RAISE EXCEPTION 'Valid editor session required to request deletion confirmation.'
            USING ERRCODE = '42501';
    END IF;

    PERFORM 1 FROM public.praise_boards WHERE id = v_board_id AND app_namespace = v_ns;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Board not found.'
            USING ERRCODE = 'P0002';
    END IF;

    v_fingerprint := 'delete_board:' || v_ns || ':' || v_board_id;
    v_confirm_token := 'pconf_' || pg_catalog.encode(extensions.gen_random_bytes(24), 'hex');
    v_expires_at := pg_catalog.timezone('utc', pg_catalog.now()) + (v_ttl || ' seconds')::interval;

    INSERT INTO app_private.editor_edit_sessions (
        board_id, token_hash, scope, action_fingerprint, issued_to_user_id, expires_at
    ) VALUES (
        v_board_id,
        app_private.sha256_hex(v_confirm_token),
        'delete_board_confirm',
        v_fingerprint,
        (SELECT auth.uid()),
        v_expires_at
    );

    INSERT INTO app_private.audit_logs (
        actor_role, actor_user_id, operation, board_id, target_resource,
        new_state, result
    ) VALUES (
        COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER), (SELECT auth.uid()), 'CONFIRM_ISSUE',
        v_board_id, 'public.praise_boards/' || v_board_id,
        pg_catalog.jsonb_build_object('action_fingerprint', v_fingerprint, 'expires_at', v_expires_at),
        'SUCCESS'
    );

    RETURN pg_catalog.jsonb_build_object(
        'board_id', v_board_id,
        'action_fingerprint', v_fingerprint,
        'confirm_token', v_confirm_token,
        'expires_at', v_expires_at
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_board_confirmed(
    p_board_id TEXT,
    p_confirm_token TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ns TEXT := public.current_request_namespace();
    v_board_id TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_board_id, '')));
    v_raw_token TEXT := pg_catalog.btrim(COALESCE(p_confirm_token, ''));
    v_expected_fp TEXT;
    v_session app_private.editor_edit_sessions;
    v_board public.praise_boards;
    v_now TIMESTAMPTZ := pg_catalog.timezone('utc', pg_catalog.now());
BEGIN
    IF v_ns IS NULL OR NOT public.is_allowed_app_board_id(v_board_id, v_ns) THEN
        RAISE EXCEPTION 'Board deletion denied by namespace isolation.'
            USING ERRCODE = '42501';
    END IF;

    IF pg_catalog.char_length(v_raw_token) < 16 THEN
        RAISE EXCEPTION 'Invalid confirmation token.'
            USING ERRCODE = '42501';
    END IF;

    v_expected_fp := 'delete_board:' || v_ns || ':' || v_board_id;

    SELECT * INTO v_session
    FROM app_private.editor_edit_sessions s
    WHERE s.token_hash = app_private.sha256_hex(v_raw_token)
      AND s.scope = 'delete_board_confirm'
    FOR UPDATE;

    IF NOT FOUND
       OR v_session.board_id <> v_board_id
       OR v_session.action_fingerprint <> v_expected_fp
       OR v_session.consumed_at IS NOT NULL
       OR v_session.revoked_at IS NOT NULL
       OR v_session.expires_at <= v_now THEN
        INSERT INTO app_private.audit_logs (
            actor_role, actor_user_id, operation, board_id, target_resource,
            result, reason
        ) VALUES (
            COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER), (SELECT auth.uid()), 'CONFIRM_REJECT',
            v_board_id, 'public.praise_boards/' || v_board_id,
            'DENIED', 'Invalid, expired, already-consumed, or mismatched confirmation token.'
        );
        RAISE EXCEPTION 'Confirmation token is invalid, expired, already consumed, or bound to a different action.'
            USING ERRCODE = '42501';
    END IF;

    -- Consume one-time token BEFORE deletion (and preserve audit trail)
    UPDATE app_private.editor_edit_sessions
    SET consumed_at = v_now
    WHERE id = v_session.id;

    SELECT * INTO v_board
    FROM public.praise_boards
    WHERE id = v_board_id AND app_namespace = v_ns;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Board not found.'
            USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO app_private.audit_logs (
        actor_role, actor_user_id, operation, board_id, target_resource,
        new_state, result
    ) VALUES (
        COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER), (SELECT auth.uid()), 'CONFIRM_CONSUME',
        v_board_id, 'public.praise_boards/' || v_board_id,
        pg_catalog.jsonb_build_object('action_fingerprint', v_expected_fp),
        'SUCCESS'
    );

    DELETE FROM public.praise_boards
    WHERE id = v_board_id AND app_namespace = v_ns;

    INSERT INTO app_private.audit_logs (
        actor_role, actor_user_id, operation, board_id, target_resource,
        previous_state, result
    ) VALUES (
        COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), SESSION_USER), (SELECT auth.uid()), 'BOARD_DELETE',
        v_board_id, 'public.praise_boards/' || v_board_id,
        pg_catalog.jsonb_build_object(
            'title', v_board.title,
            'target_count', v_board.target_count,
            'app_namespace', v_board.app_namespace
        ),
        'SUCCESS'
    );

    RETURN true;
END;
$$;

COMMIT;
