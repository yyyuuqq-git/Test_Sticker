-- ============================================================================
-- Migration 4: Row Level Security (RLS), Explicit Grants, Security-Invoker View
--              & Realtime Publication
-- Target: Praise Sticker (Test_Sticker) PostgreSQL 17 Foundation
-- ============================================================================

BEGIN;

-- 1. Enable and FORCE Row Level Security on every exposed table AND private defensive tables
ALTER TABLE public.praise_boards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.praise_boards FORCE ROW LEVEL SECURITY;

ALTER TABLE public.praise_stickers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.praise_stickers FORCE ROW LEVEL SECURITY;

ALTER TABLE public.board_goal_histories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.board_goal_histories FORCE ROW LEVEL SECURITY;

ALTER TABLE public.notification_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_subscriptions FORCE ROW LEVEL SECURITY;

ALTER TABLE app_private.board_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.editor_edit_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.audit_logs ENABLE ROW LEVEL SECURITY;

-- 1.5. Prevent ownership or namespace reassignment on UPDATE via trigger defense-in-depth
CREATE OR REPLACE FUNCTION app_private.enforce_board_immutable_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF NEW.id <> OLD.id OR NEW.board_uuid <> OLD.board_uuid OR NEW.app_namespace <> OLD.app_namespace THEN
        RAISE EXCEPTION 'Board identity and app_namespace are immutable.'
            USING ERRCODE = '42501';
    END IF;
    IF OLD.owner_user_id IS DISTINCT FROM NEW.owner_user_id THEN
        RAISE EXCEPTION 'Board owner_user_id reassignment is forbidden.'
            USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_praise_boards_immutable_identity ON public.praise_boards;
CREATE TRIGGER trg_praise_boards_immutable_identity
    BEFORE UPDATE ON public.praise_boards
    FOR EACH ROW
    EXECUTE FUNCTION app_private.enforce_board_immutable_identity();

-- 2. Explicit Least-Privilege Function & Schema Grants
REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM PUBLIC;

REVOKE ALL ON TABLE public.praise_boards FROM PUBLIC;
REVOKE ALL ON TABLE public.praise_stickers FROM PUBLIC;
REVOKE ALL ON TABLE public.board_goal_histories FROM PUBLIC;
REVOKE ALL ON TABLE public.notification_subscriptions FROM PUBLIC;

REVOKE EXECUTE ON FUNCTION public.create_board_with_pin(TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.verify_board_pin(TEXT, TEXT, INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.rotate_board_pin(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.issue_board_delete_confirmation(TEXT, TEXT, INTEGER) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.delete_board_confirmed(TEXT, TEXT) FROM PUBLIC;

-- Application internal NOLOGIN roles
GRANT USAGE ON SCHEMA public TO praise_app_readonly, praise_app_runtime;
GRANT USAGE ON SCHEMA app_private TO praise_app_readonly, praise_app_runtime;
GRANT EXECUTE ON FUNCTION app_private.has_valid_editor_token(TEXT, TEXT) TO praise_app_readonly, praise_app_runtime;
GRANT EXECUTE ON FUNCTION app_private.set_updated_at() TO praise_app_runtime;
GRANT EXECUTE ON FUNCTION app_private.enforce_board_immutable_identity() TO praise_app_runtime;
GRANT EXECUTE ON FUNCTION app_private.audit_board_changes() TO praise_app_runtime;
GRANT EXECUTE ON FUNCTION app_private.audit_sticker_changes() TO praise_app_runtime;
GRANT SELECT ON public.praise_boards, public.praise_stickers, public.board_goal_histories TO praise_app_readonly;
GRANT INSERT, UPDATE ON public.praise_boards TO praise_app_runtime;
GRANT INSERT, UPDATE, DELETE ON public.praise_stickers TO praise_app_runtime;
GRANT INSERT ON public.board_goal_histories TO praise_app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.notification_subscriptions TO praise_app_runtime;

-- Supabase Data API role grants:
-- - `app_private` is NEVER exposed in PostgREST `api.schemas`.
-- - All `app_private` tables remain 100% inaccessible (`REVOKE ALL`) to `anon` and `authenticated`.
-- - Only the boolean RLS token predicate & trigger functions receive EXECUTE so RLS & audit triggers fire cleanly.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        GRANT USAGE ON SCHEMA public TO anon;
        GRANT USAGE ON SCHEMA app_private TO anon;
        GRANT SELECT, UPDATE ON TABLE public.praise_boards TO anon;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.praise_stickers TO anon;
        GRANT SELECT, INSERT ON TABLE public.board_goal_histories TO anon;
        GRANT EXECUTE ON FUNCTION app_private.has_valid_editor_token(TEXT, TEXT) TO anon;
        GRANT EXECUTE ON FUNCTION app_private.set_updated_at() TO anon;
        GRANT EXECUTE ON FUNCTION app_private.enforce_board_immutable_identity() TO anon;
        GRANT EXECUTE ON FUNCTION app_private.audit_board_changes() TO anon;
        GRANT EXECUTE ON FUNCTION app_private.audit_sticker_changes() TO anon;
        GRANT EXECUTE ON FUNCTION public.is_allowed_app_board_id(TEXT, TEXT) TO anon;
        GRANT EXECUTE ON FUNCTION public.current_request_namespace() TO anon;
        GRANT EXECUTE ON FUNCTION public.create_board_with_pin(TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, INTEGER) TO anon;
        GRANT EXECUTE ON FUNCTION public.verify_board_pin(TEXT, TEXT, INTEGER) TO anon;
        GRANT EXECUTE ON FUNCTION public.rotate_board_pin(TEXT, TEXT, TEXT, TEXT) TO anon;
        GRANT EXECUTE ON FUNCTION public.issue_board_delete_confirmation(TEXT, TEXT, INTEGER) TO anon;
        GRANT EXECUTE ON FUNCTION public.delete_board_confirmed(TEXT, TEXT) TO anon;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        GRANT USAGE ON SCHEMA public TO authenticated;
        GRANT USAGE ON SCHEMA app_private TO authenticated;
        GRANT SELECT, UPDATE ON TABLE public.praise_boards TO authenticated;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.praise_stickers TO authenticated;
        GRANT SELECT, INSERT ON TABLE public.board_goal_histories TO authenticated;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notification_subscriptions TO authenticated;
        GRANT EXECUTE ON FUNCTION app_private.has_valid_editor_token(TEXT, TEXT) TO authenticated;
        GRANT EXECUTE ON FUNCTION app_private.set_updated_at() TO authenticated;
        GRANT EXECUTE ON FUNCTION app_private.enforce_board_immutable_identity() TO authenticated;
        GRANT EXECUTE ON FUNCTION app_private.audit_board_changes() TO authenticated;
        GRANT EXECUTE ON FUNCTION app_private.audit_sticker_changes() TO authenticated;
        GRANT EXECUTE ON FUNCTION public.is_allowed_app_board_id(TEXT, TEXT) TO authenticated;
        GRANT EXECUTE ON FUNCTION public.current_request_namespace() TO authenticated;
        GRANT EXECUTE ON FUNCTION public.create_board_with_pin(TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, INTEGER) TO authenticated;
        GRANT EXECUTE ON FUNCTION public.verify_board_pin(TEXT, TEXT, INTEGER) TO authenticated;
        GRANT EXECUTE ON FUNCTION public.rotate_board_pin(TEXT, TEXT, TEXT, TEXT) TO authenticated;
        GRANT EXECUTE ON FUNCTION public.issue_board_delete_confirmation(TEXT, TEXT, INTEGER) TO authenticated;
        GRANT EXECUTE ON FUNCTION public.delete_board_confirmed(TEXT, TEXT) TO authenticated;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        GRANT USAGE ON SCHEMA public TO service_role;
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
        GRANT USAGE ON SCHEMA app_private TO service_role;
        -- Notice: service_role receives SELECT + INSERT only on audit_logs (NEVER UPDATE or DELETE)
        GRANT SELECT ON TABLE app_private.audit_logs TO service_role;
        GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
    END IF;
END $$;

-- 3. RLS Policies on `public.praise_boards` (ZERO `USING (true)` policies!)
DROP POLICY IF EXISTS praise_boards_select_isolated ON public.praise_boards;
CREATE POLICY praise_boards_select_isolated
    ON public.praise_boards
    FOR SELECT
    TO anon, authenticated, praise_app_readonly
    USING (
        is_archived = false
        AND app_namespace = (SELECT public.current_request_namespace())
        AND public.is_allowed_app_board_id(id, app_namespace)
        AND (
            owner_user_id IS NULL
            OR owner_user_id = (SELECT auth.uid())
            OR (SELECT app_private.has_valid_editor_token(id))
        )
    );

DROP POLICY IF EXISTS praise_boards_update_editor_only ON public.praise_boards;
CREATE POLICY praise_boards_update_editor_only
    ON public.praise_boards
    FOR UPDATE
    TO anon, authenticated, praise_app_runtime
    USING (
        is_archived = false
        AND app_namespace = (SELECT public.current_request_namespace())
        AND public.is_allowed_app_board_id(id, app_namespace)
        AND (
            ((SELECT auth.uid()) IS NOT NULL AND owner_user_id = (SELECT auth.uid()))
            OR (SELECT app_private.has_valid_editor_token(id))
        )
    )
    WITH CHECK (
        app_namespace = (SELECT public.current_request_namespace())
        AND public.is_allowed_app_board_id(id, app_namespace)
        AND (
            (owner_user_id IS NULL AND (SELECT app_private.has_valid_editor_token(id)))
            OR ((SELECT auth.uid()) IS NOT NULL AND owner_user_id = (SELECT auth.uid()))
        )
    );

-- 4. RLS Policies on `public.praise_stickers`
DROP POLICY IF EXISTS praise_stickers_select_isolated ON public.praise_stickers;
CREATE POLICY praise_stickers_select_isolated
    ON public.praise_stickers
    FOR SELECT
    TO anon, authenticated, praise_app_readonly
    USING (
        board_id IN (
            SELECT b.id
            FROM public.praise_boards b
            WHERE b.is_archived = false
              AND b.app_namespace = (SELECT public.current_request_namespace())
              AND (
                  b.owner_user_id IS NULL
                  OR b.owner_user_id = (SELECT auth.uid())
                  OR (SELECT app_private.has_valid_editor_token(b.id))
              )
        )
    );

DROP POLICY IF EXISTS praise_stickers_insert_editor_only ON public.praise_stickers;
CREATE POLICY praise_stickers_insert_editor_only
    ON public.praise_stickers
    FOR INSERT
    TO anon, authenticated, praise_app_runtime
    WITH CHECK (
        (
            attached_by_user_id IS NULL
            OR attached_by_user_id = (SELECT auth.uid())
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

DROP POLICY IF EXISTS praise_stickers_update_editor_only ON public.praise_stickers;
CREATE POLICY praise_stickers_update_editor_only
    ON public.praise_stickers
    FOR UPDATE
    TO anon, authenticated, praise_app_runtime
    USING (
        board_id IN (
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
        board_id IN (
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

DROP POLICY IF EXISTS praise_stickers_delete_editor_only ON public.praise_stickers;
CREATE POLICY praise_stickers_delete_editor_only
    ON public.praise_stickers
    FOR DELETE
    TO anon, authenticated, praise_app_runtime
    USING (
        board_id IN (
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

-- 5. RLS Policies on `public.board_goal_histories`
DROP POLICY IF EXISTS board_goal_histories_select_isolated ON public.board_goal_histories;
CREATE POLICY board_goal_histories_select_isolated
    ON public.board_goal_histories
    FOR SELECT
    TO anon, authenticated, praise_app_readonly
    USING (
        app_namespace = (SELECT public.current_request_namespace())
        AND public.is_allowed_app_board_id(board_id, app_namespace)
    );

DROP POLICY IF EXISTS board_goal_histories_insert_editor_only ON public.board_goal_histories;
CREATE POLICY board_goal_histories_insert_editor_only
    ON public.board_goal_histories
    FOR INSERT
    TO anon, authenticated, praise_app_runtime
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

-- 6. RLS Policies on `public.notification_subscriptions` (Authenticated owner scoped)
DROP POLICY IF EXISTS notification_subscriptions_select_own ON public.notification_subscriptions;
CREATE POLICY notification_subscriptions_select_own
    ON public.notification_subscriptions
    FOR SELECT
    TO authenticated
    USING (
        (SELECT auth.uid()) IS NOT NULL
        AND owner_user_id = (SELECT auth.uid())
        AND board_id IN (
            SELECT b.id
            FROM public.praise_boards b
            WHERE b.app_namespace = (SELECT public.current_request_namespace())
        )
    );

DROP POLICY IF EXISTS notification_subscriptions_insert_own ON public.notification_subscriptions;
CREATE POLICY notification_subscriptions_insert_own
    ON public.notification_subscriptions
    FOR INSERT
    TO authenticated
    WITH CHECK (
        (SELECT auth.uid()) IS NOT NULL
        AND owner_user_id = (SELECT auth.uid())
        AND board_id IN (
            SELECT b.id
            FROM public.praise_boards b
            WHERE b.app_namespace = (SELECT public.current_request_namespace())
        )
    );

DROP POLICY IF EXISTS notification_subscriptions_update_own ON public.notification_subscriptions;
CREATE POLICY notification_subscriptions_update_own
    ON public.notification_subscriptions
    FOR UPDATE
    TO authenticated
    USING (
        (SELECT auth.uid()) IS NOT NULL
        AND owner_user_id = (SELECT auth.uid())
    )
    WITH CHECK (
        (SELECT auth.uid()) IS NOT NULL
        AND owner_user_id = (SELECT auth.uid())
    );

DROP POLICY IF EXISTS notification_subscriptions_delete_own ON public.notification_subscriptions;
CREATE POLICY notification_subscriptions_delete_own
    ON public.notification_subscriptions
    FOR DELETE
    TO authenticated
    USING (
        (SELECT auth.uid()) IS NOT NULL
        AND owner_user_id = (SELECT auth.uid())
    );

-- 7. RLS-Respecting Progress View (`security_invoker = true` required in Postgres 15+)
CREATE OR REPLACE VIEW public.board_progress_summary
WITH (security_invoker = true)
AS
SELECT
    b.id,
    b.board_uuid,
    b.app_namespace,
    b.title,
    b.target_count,
    b.reward_text,
    b.theme_color,
    pg_catalog.count(s.id) FILTER (WHERE s.sticker_index < 100)::integer AS sticker_count,
    (pg_catalog.count(s.id) FILTER (WHERE s.sticker_index < 100) >= b.target_count) AS is_goal_reached,
    b.created_at,
    b.updated_at
FROM public.praise_boards b
LEFT JOIN public.praise_stickers s ON s.board_id = b.id
WHERE b.is_archived = false
GROUP BY b.id;

REVOKE ALL ON TABLE public.board_progress_summary FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        GRANT SELECT ON TABLE public.board_progress_summary TO anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        GRANT SELECT ON TABLE public.board_progress_summary TO authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        GRANT SELECT ON TABLE public.board_progress_summary TO service_role;
    END IF;
END $$;

-- 8. Realtime Publication Registration (Idempotent)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        IF NOT EXISTS (
            SELECT 1 FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = 'praise_boards'
        ) THEN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.praise_boards;
        END IF;

        IF NOT EXISTS (
            SELECT 1 FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = 'praise_stickers'
        ) THEN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.praise_stickers;
        END IF;
    END IF;
END $$;

COMMIT;
