import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "supabase", "migrations");

const SUPABASE_BOOTSTRAP_SQL = `
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN BYPASSRLS;
    END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS auth.users (
    id UUID PRIMARY KEY,
    email TEXT UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC, anon, authenticated, service_role;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        CREATE PUBLICATION supabase_realtime;
    END IF;
END $$;
`;

async function createMigratedDb() {
    const db = new PGlite({ extensions: { pgcrypto } });
    await db.exec(SUPABASE_BOOTSTRAP_SQL);

    const files = fs
        .readdirSync(MIGRATIONS_DIR)
        .filter((f) => f.endsWith(".sql"))
        .sort();

    assert.equal(files.length, 7, "Expected 7 ordered migrations in root supabase/migrations");
    for (const f of files) {
        await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"));
    }
    return db;
}

test("Universal `stk` namespace board creation, cross-app isolation, custom stickers RLS, and FCM vault", async () => {
    const db = await createMigratedDb();
    try {
        // 1. Create sequential (`STK_1`) and random (`STK_8H4K2M`) boards under `stk` namespace
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '{"x-app-namespace":"stk"}';
        `);
        const create1 = await db.query(
            "SELECT public.create_board_with_pin('STK_1', '우리의 칭찬판', '1234', 30, '저녁 데이트', '#4F46E5') AS res;"
        );
        const create2 = await db.query(
            "SELECT public.create_board_with_pin('STK_8H4K2M', '랜덤 코드 칭찬판', '5678', 20, '커피 쿠폰', '#10B981') AS res;"
        );
        await db.exec("COMMIT;");

        const editorToken1 = create1.rows[0].res.editor_token;
        assert.ok(editorToken1.startsWith("pstk_"));
        assert.equal(create2.rows[0].res.board.id, "STK_8H4K2M");

        // 2. Reject foreign / malformed board codes under `stk` namespace
        for (const badCode of ["CAT_1", "BON_WOOK", "GUN_1", "CHAEDO_", "FISH-BOARD_1", "TEST_BOARD_1", "0427", "STK_0", "STK_01"]) {
            await db.exec(`
                BEGIN;
                SET LOCAL ROLE anon;
                SET LOCAL request.headers = '{"x-app-namespace":"stk"}';
            `);
            await assert.rejects(
                async () => {
                    await db.query("SELECT public.create_board_with_pin($1, '차단 테스트', '1234');", [badCode]);
                },
                /Whitelist|isolation/i
            );
            await db.exec("ROLLBACK;");
        }

        // 3. Cross-namespace RLS check: `moon` or `test` namespace sees 0 `stk` boards
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '{"x-app-namespace":"moon"}';
        `);
        const moonRows = await db.query("SELECT id FROM public.praise_boards;");
        await db.exec("COMMIT;");
        assert.equal(moonRows.rows.length, 0);

        // 4. Custom sticker image palette RLS: unauthenticated reader CANNOT insert, editor CAN insert, reader CAN view!
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '{"x-app-namespace":"stk"}';
        `);
        await assert.rejects(
            async () => {
                await db.query(
                    "INSERT INTO public.board_custom_stickers (board_id, app_namespace, label, image_url) VALUES ('STK_1', 'stk', '무단 업로드', 'https://example.com/a.webp');"
                );
            },
            /row-level security/i
        );
        await db.exec("ROLLBACK;");

        // Editor with valid x-editor-token inserts custom sticker & attaches slot with sticker_type=100
        const headersWithToken = JSON.stringify({
            "x-app-namespace": "stk",
            "x-editor-token": editorToken1,
        });
        await db.exec("BEGIN; SET LOCAL ROLE anon;");
        await db.query("SELECT set_config('request.headers', $1, true);", [headersWithToken]);
        const customIns = await db.query(
            `INSERT INTO public.board_custom_stickers (board_id, app_namespace, label, storage_path, image_url, mime_type)
             VALUES ('STK_1', 'stk', '우리 커스텀 도장', 'stk/STK_1/demo.webp', 'https://rpskrthnalgccaexawrh.supabase.co/storage/v1/object/public/sticker-images/stk/STK_1/demo.webp', 'image/webp')
             RETURNING id, image_url;`
        );
        const customId = customIns.rows[0].id;
        const customUrl = customIns.rows[0].image_url;

        await db.query(
            `INSERT INTO public.praise_stickers (board_id, sticker_index, sticker_type, custom_sticker_id, custom_image_url, memo)
             VALUES ('STK_1', 0, 100, $1, $2, '커스텀 이미지 스티커 첫 부착!');`,
            [customId, customUrl]
        );
        await db.exec("COMMIT;");

        // Partner reader (no editor token, only x-app-namespace='stk') sees both custom palette and attached custom sticker!
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '{"x-app-namespace":"stk"}';
        `);
        const partnerPalette = await db.query("SELECT id, label, image_url FROM public.board_custom_stickers WHERE board_id = 'STK_1';");
        const partnerStickers = await db.query("SELECT sticker_index, sticker_type, custom_image_url, memo FROM public.praise_stickers WHERE board_id = 'STK_1';");
        const fcmReg = await db.query(
            "SELECT public.register_fcm_push_token('STK_1', $1, 'android', 'reader', true, 'Partner Galaxy APK') AS res;",
            ["fcm_stk_partner_token_" + "b".repeat(60)]
        );
        await db.exec("COMMIT;");

        assert.equal(partnerPalette.rows.length, 1);
        assert.equal(partnerPalette.rows[0].label, "우리 커스텀 도장");
        assert.equal(partnerStickers.rows.length, 1);
        assert.equal(partnerStickers.rows[0].sticker_type, 100);
        assert.equal(partnerStickers.rows[0].custom_image_url, customUrl);
        assert.equal(fcmReg.rows[0].res.registered, true);

        // 5. Create sub-board under EXISTING share code (`STK_1` -> `STK_1__2`) WITHOUT generating a new share code!
        await db.exec("BEGIN; SET LOCAL ROLE anon;");
        await db.query("SELECT set_config('request.headers', $1, true);", [headersWithToken]);
        const subRes = await db.query(
            "SELECT public.create_sub_board_under_code('STK_1', '운동 칭찬판 2호', 25, '치킨 사주기', '#10B981') AS res;"
        );
        const subBoard = subRes.rows[0].res.board;
        assert.equal(subBoard.id, "STK_1__2");
        assert.equal(subBoard.group_code, "STK_1");

        // Same editor token issued for `STK_1` automatically authorizes attaching stickers on `STK_1__2`!
        await db.query(
            "INSERT INTO public.praise_stickers (board_id, sticker_index, sticker_type, memo) VALUES ('STK_1__2', 0, 1, '기존 코드 두 번째 판 첫 스티커!');"
        );
        await db.exec("COMMIT;");

        // Partner phone querying `group_code = 'STK_1'` sees BOTH boards under the same share code!
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '{"x-app-namespace":"stk"}';
        `);
        const groupBoards = await db.query(
            "SELECT id, group_code, title FROM public.praise_boards WHERE group_code = 'STK_1' ORDER BY created_at ASC;"
        );
        await db.exec("COMMIT;");
        assert.equal(groupBoards.rows.length, 2);
        assert.equal(groupBoards.rows[0].id, "STK_1");
        assert.equal(groupBoards.rows[1].id, "STK_1__2");
    } finally {
        await db.close();
    }
});
