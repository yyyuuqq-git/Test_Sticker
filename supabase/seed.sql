-- ============================================================================
-- Synthetic Development / Test Seed Data (`supabase/seed.sql`)
-- ============================================================================
-- RULES:
-- 1. 100% synthetic test records ONLY (`TEST_BOARD_1`, `TEST_BOARD_2`).
-- 2. NEVER copy or include real production user boards or personal settings.
-- 3. Never run `--include-seed` against any production database.
-- ============================================================================

BEGIN;

SELECT set_config('app.current_namespace', 'test', true);

DO $$
DECLARE
    v_res_1 JSONB;
    v_token_1 TEXT;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.praise_boards WHERE id = 'TEST_BOARD_1') THEN
        v_res_1 := public.create_board_with_pin(
            p_board_id => 'TEST_BOARD_1',
            p_title => '합성 테스트 칭찬판 1',
            p_pin => '1234',
            p_target_count => 10,
            p_reward_text => '테스트 디저트 쿠폰',
            p_theme_color => '#EC4899'
        );
        v_token_1 := v_res_1 ->> 'editor_token';
        PERFORM set_config('app.editor_token', v_token_1, true);

        INSERT INTO public.praise_stickers (board_id, sticker_index, sticker_type, memo)
        VALUES
            ('TEST_BOARD_1', 0, 0, '[type:0] 합성 테스트 스티커 1'),
            ('TEST_BOARD_1', 1, 1, '[type:1] 합성 테스트 스티커 2');
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.praise_boards WHERE id = 'TEST_BOARD_2') THEN
        PERFORM public.create_board_with_pin(
            p_board_id => 'TEST_BOARD_2',
            p_title => '합성 테스트 칭찬판 2',
            p_pin => '5678',
            p_target_count => 20,
            p_reward_text => '테스트 커피 쿠폰',
            p_theme_color => '#0284C7'
        );
    END IF;
END $$;

COMMIT;
