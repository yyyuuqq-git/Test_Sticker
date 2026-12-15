-- ============================================================================
-- Migration 6: Universal `stk` APK Namespace, Custom Sticker Images Table
--              & Supabase Storage Bucket (`sticker-images`)
-- Target: TEST_Stickers Universal Android APK + Real-Time Custom Image Sync
-- ============================================================================

BEGIN;

-- 1. Upgrade Strict Positive Whitelist to support isolated `stk` namespace (`STK_1`, `STK_A8F3K2`, ...)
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
            -- Stage 1: Hard block all other app prefixes, test prefixes, & reserved IDs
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
            -- Stage 2: Strict positive match `STK_<natural_number>` OR `STK_<alphanumeric_code>` (no leading 0-only numbers)
            RETURN pg_catalog.char_length(v_id) <= 28
               AND v_id ~ '^STK_(?:[1-9][0-9]*|[A-Z0-9]*[A-Z][A-Z0-9]*)$';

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

-- 2. Allow `stk` in `public.current_request_namespace()`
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
    v_ns := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('app.current_namespace', true)), '');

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
    IF v_ns IN ('stk', 'test', 'moon', 'cat', 'gun', 'chaedo', 'fish') THEN
        RETURN v_ns;
    END IF;

    RETURN NULL;
END;
$$;

-- 3. Update `app_namespace` constraints on existing tables to include `stk`
ALTER TABLE public.praise_boards
    DROP CONSTRAINT IF EXISTS praise_boards_app_namespace_chk;

ALTER TABLE public.praise_boards
    ADD CONSTRAINT praise_boards_app_namespace_chk CHECK (
        app_namespace IN ('stk', 'test', 'moon', 'cat', 'gun', 'chaedo', 'fish')
    );

ALTER TABLE public.board_goal_histories
    DROP CONSTRAINT IF EXISTS board_goal_histories_namespace_chk;

ALTER TABLE public.board_goal_histories
    ADD CONSTRAINT board_goal_histories_namespace_chk CHECK (
        app_namespace IN ('stk', 'test', 'moon', 'cat', 'gun', 'chaedo', 'fish')
        AND public.is_allowed_app_board_id(board_id, app_namespace)
    );

ALTER TABLE app_private.push_device_tokens
    DROP CONSTRAINT IF EXISTS push_device_tokens_namespace_chk;

ALTER TABLE app_private.push_device_tokens
    ADD CONSTRAINT push_device_tokens_namespace_chk CHECK (
        app_namespace IN ('stk', 'test', 'moon', 'cat', 'gun', 'chaedo', 'fish')
        AND public.is_allowed_app_board_id(board_id, app_namespace)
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
            'PUSH_DISPATCH',
            'CUSTOM_STICKER_ADD',
            'CUSTOM_STICKER_REMOVE'
        )
    );

-- 4. New Table: `public.board_custom_stickers` (Board-scoped custom uploaded sticker palette)
CREATE TABLE IF NOT EXISTS public.board_custom_stickers (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    board_id TEXT NOT NULL REFERENCES public.praise_boards(id) ON DELETE CASCADE,
    app_namespace TEXT NOT NULL DEFAULT 'stk',
    label TEXT NOT NULL DEFAULT '내 스티커',
    storage_path TEXT,
    image_url TEXT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT 'image/webp',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.timezone('utc', pg_catalog.now()),

    CONSTRAINT board_custom_stickers_namespace_chk CHECK (
        app_namespace IN ('stk', 'test', 'moon', 'cat', 'gun', 'chaedo', 'fish')
        AND public.is_allowed_app_board_id(board_id, app_namespace)
    ),
    CONSTRAINT board_custom_stickers_label_chk CHECK (
        pg_catalog.char_length(pg_catalog.btrim(label)) BETWEEN 1 AND 40
    ),
    CONSTRAINT board_custom_stickers_mime_chk CHECK (
        mime_type IN ('image/webp', 'image/png', 'image/jpeg', 'image/gif')
    ),
    CONSTRAINT board_custom_stickers_url_chk CHECK (
        pg_catalog.char_length(pg_catalog.btrim(image_url)) BETWEEN 8 AND 200000
        AND (image_url LIKE 'https://%' OR image_url LIKE 'data:image/%')
    ),
    CONSTRAINT board_custom_stickers_storage_path_chk CHECK (
        storage_path IS NULL OR pg_catalog.char_length(pg_catalog.btrim(storage_path)) BETWEEN 5 AND 256
    )
);

COMMENT ON TABLE public.board_custom_stickers IS
    'User-uploaded custom sticker images scoped per board and synchronized across partner devices.';

CREATE INDEX IF NOT EXISTS board_custom_stickers_board_sort_idx
    ON public.board_custom_stickers (board_id, sort_order ASC, created_at ASC);

CREATE INDEX IF NOT EXISTS board_custom_stickers_created_by_idx
    ON public.board_custom_stickers (created_by_user_id)
    WHERE created_by_user_id IS NOT NULL;

ALTER TABLE public.board_custom_stickers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.board_custom_stickers FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.board_custom_stickers FROM PUBLIC;
GRANT SELECT ON TABLE public.board_custom_stickers TO praise_app_readonly;
GRANT INSERT, UPDATE, DELETE ON TABLE public.board_custom_stickers TO praise_app_runtime;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.board_custom_stickers TO anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.board_custom_stickers TO authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.board_custom_stickers TO service_role;
    END IF;
END $$;

DROP POLICY IF EXISTS board_custom_stickers_select_isolated ON public.board_custom_stickers;
CREATE POLICY board_custom_stickers_select_isolated
    ON public.board_custom_stickers
    FOR SELECT
    TO anon, authenticated, praise_app_readonly
    USING (
        app_namespace = (SELECT public.current_request_namespace())
        AND board_id IN (
            SELECT b.id
            FROM public.praise_boards b
            WHERE b.is_archived = false
              AND b.app_namespace = (SELECT public.current_request_namespace())
        )
    );

DROP POLICY IF EXISTS board_custom_stickers_insert_editor_only ON public.board_custom_stickers;
CREATE POLICY board_custom_stickers_insert_editor_only
    ON public.board_custom_stickers
    FOR INSERT
    TO anon, authenticated, praise_app_runtime
    WITH CHECK (
        app_namespace = (SELECT public.current_request_namespace())
        AND public.is_allowed_app_board_id(board_id, app_namespace)
        AND (
            created_by_user_id IS NULL
            OR created_by_user_id = (SELECT auth.uid())
        )
        AND board_id IN (
            SELECT b.id
            FROM public.praise_boards b
            WHERE b.is_archived = false
              AND b.app_namespace = (SELECT public.current_request_namespace())
              AND (
                  ((SELECT auth.uid()) IS NOT NULL AND b.owner_user_id = (SELECT auth.uid()))
                  OR (SELECT app_private.has_valid_editor_token(b.id))
              )
        )
    );

DROP POLICY IF EXISTS board_custom_stickers_update_editor_only ON public.board_custom_stickers;
CREATE POLICY board_custom_stickers_update_editor_only
    ON public.board_custom_stickers
    FOR UPDATE
    TO anon, authenticated, praise_app_runtime
    USING (
        app_namespace = (SELECT public.current_request_namespace())
        AND board_id IN (
            SELECT b.id
            FROM public.praise_boards b
            WHERE b.is_archived = false
              AND b.app_namespace = (SELECT public.current_request_namespace())
              AND (
                  ((SELECT auth.uid()) IS NOT NULL AND b.owner_user_id = (SELECT auth.uid()))
                  OR (SELECT app_private.has_valid_editor_token(b.id))
              )
        )
    )
    WITH CHECK (
        app_namespace = (SELECT public.current_request_namespace())
        AND public.is_allowed_app_board_id(board_id, app_namespace)
        AND board_id IN (
            SELECT b.id
            FROM public.praise_boards b
            WHERE b.is_archived = false
              AND b.app_namespace = (SELECT public.current_request_namespace())
              AND (
                  ((SELECT auth.uid()) IS NOT NULL AND b.owner_user_id = (SELECT auth.uid()))
                  OR (SELECT app_private.has_valid_editor_token(b.id))
              )
        )
    );

DROP POLICY IF EXISTS board_custom_stickers_delete_editor_only ON public.board_custom_stickers;
CREATE POLICY board_custom_stickers_delete_editor_only
    ON public.board_custom_stickers
    FOR DELETE
    TO anon, authenticated, praise_app_runtime
    USING (
        app_namespace = (SELECT public.current_request_namespace())
        AND board_id IN (
            SELECT b.id
            FROM public.praise_boards b
            WHERE b.is_archived = false
              AND b.app_namespace = (SELECT public.current_request_namespace())
              AND (
                  ((SELECT auth.uid()) IS NOT NULL AND b.owner_user_id = (SELECT auth.uid()))
                  OR (SELECT app_private.has_valid_editor_token(b.id))
              )
        )
    );

-- 5. Extend `public.praise_stickers` to support custom sticker images (`sticker_type = 100`)
ALTER TABLE public.praise_stickers
    DROP CONSTRAINT IF EXISTS praise_stickers_type_range_chk;

ALTER TABLE public.praise_stickers
    ADD CONSTRAINT praise_stickers_type_range_chk CHECK (
        (sticker_type BETWEEN 0 AND 19) OR sticker_type = 100
    );

ALTER TABLE public.praise_stickers
    ADD COLUMN IF NOT EXISTS custom_sticker_id UUID REFERENCES public.board_custom_stickers(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS custom_image_url TEXT;

ALTER TABLE public.praise_stickers
    DROP CONSTRAINT IF EXISTS praise_stickers_custom_image_url_chk;

ALTER TABLE public.praise_stickers
    ADD CONSTRAINT praise_stickers_custom_image_url_chk CHECK (
        custom_image_url IS NULL
        OR (
            pg_catalog.char_length(pg_catalog.btrim(custom_image_url)) BETWEEN 8 AND 200000
            AND (custom_image_url LIKE 'https://%' OR custom_image_url LIKE 'data:image/%')
        )
    );

CREATE INDEX IF NOT EXISTS praise_stickers_custom_sticker_id_idx
    ON public.praise_stickers (custom_sticker_id)
    WHERE custom_sticker_id IS NOT NULL;

-- 6. Service-role-only helper RPC for `manage-custom-sticker` Edge Function
CREATE OR REPLACE FUNCTION public.verify_editor_session_for_board(
    p_board_id TEXT,
    p_app_namespace TEXT,
    p_editor_token TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_board_id TEXT := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_board_id, '')));
    v_ns TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_app_namespace, '')));
BEGIN
    IF NOT public.is_allowed_app_board_id(v_board_id, v_ns) THEN
        RETURN false;
    END IF;

    PERFORM 1
    FROM public.praise_boards b
    WHERE b.id = v_board_id
      AND b.app_namespace = v_ns
      AND b.is_archived = false;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    RETURN app_private.has_valid_editor_token(v_board_id, p_editor_token);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.verify_editor_session_for_board(TEXT, TEXT, TEXT) FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE EXECUTE ON FUNCTION public.verify_editor_session_for_board(TEXT, TEXT, TEXT) FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE EXECUTE ON FUNCTION public.verify_editor_session_for_board(TEXT, TEXT, TEXT) FROM authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        GRANT EXECUTE ON FUNCTION public.verify_editor_session_for_board(TEXT, TEXT, TEXT) TO service_role;
    END IF;
END $$;

-- 7. Register `public.board_custom_stickers` in Realtime Publication
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        IF NOT EXISTS (
            SELECT 1 FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = 'board_custom_stickers'
        ) THEN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.board_custom_stickers;
        END IF;
    END IF;
END $$;

-- 8. Provision Supabase Storage bucket `sticker-images` (512 KB max, image MIME types only)
--    Write operations are performed exclusively via `manage-custom-sticker` Edge Function
--    after `verify_editor_session_for_board` succeeds; public read serves synced partner images.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'storage'
          AND table_name = 'buckets'
    ) THEN
        INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        VALUES (
            'sticker-images',
            'sticker-images',
            true,
            524288,
            ARRAY['image/webp', 'image/png', 'image/jpeg', 'image/gif']
        )
        ON CONFLICT (id) DO UPDATE
        SET public = EXCLUDED.public,
            file_size_limit = EXCLUDED.file_size_limit,
            allowed_mime_types = EXCLUDED.allowed_mime_types;

        EXECUTE 'DROP POLICY IF EXISTS sticker_images_public_read ON storage.objects';
        EXECUTE 'CREATE POLICY sticker_images_public_read ON storage.objects FOR SELECT TO anon, authenticated USING (bucket_id = ''sticker-images'')';
    END IF;
END $$;

COMMIT;
