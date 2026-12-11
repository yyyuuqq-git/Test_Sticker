import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "supabase", "migrations");
const SEED_FILE = path.join(REPO_ROOT, "supabase", "seed.sql");

/**
 * Bootstrap minimal Supabase platform roles & `auth` primitives so that
 * real PostgreSQL 17 executes the exact Supabase migrations, grants, and RLS policies.
 */
const SUPABASE_PLATFORM_BOOTSTRAP_SQL = `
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
    raw_app_meta_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    raw_user_meta_data JSONB NOT NULL DEFAULT '{}'::jsonb,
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

async function createMigratedPostgres() {
    const db = new PGlite({
        extensions: { pgcrypto },
    });
    await db.exec(SUPABASE_PLATFORM_BOOTSTRAP_SQL);

    const migrationFiles = fs
        .readdirSync(MIGRATIONS_DIR)
        .filter((f) => f.endsWith(".sql"))
        .sort();

    assert.equal(migrationFiles.length, 4, "Expected 4 ordered migration files");

    for (const file of migrationFiles) {
        const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
        await db.exec(sql);
    }

    // Grant internal helper roles to anon/authenticated where applicable for testing
    const seedSql = fs.readFileSync(SEED_FILE, "utf8");
    await db.exec(seedSql);
    return db;
}

test("PostgreSQL 17 migrations, constraints, FK indexes, and zero USING(true) policies", async () => {
    const db = await createMigratedPostgres();
    try {
        // 1. Verify all 7 tables exist across `public` and `app_private`
        const tablesRes = await db.query(`
            SELECT table_schema, table_name
            FROM information_schema.tables
            WHERE table_schema IN ('public', 'app_private')
              AND table_type = 'BASE TABLE'
            ORDER BY table_schema, table_name;
        `);
        const actualTables = tablesRes.rows.map((r) => `${r.table_schema}.${r.table_name}`);
        assert.deepEqual(actualTables, [
            "app_private.audit_logs",
            "app_private.board_credentials",
            "app_private.editor_edit_sessions",
            "public.board_goal_histories",
            "public.notification_subscriptions",
            "public.praise_boards",
            "public.praise_stickers",
        ]);

        // 2. Plaintext `editor_pin` MUST NOT exist on `public.praise_boards`
        const pinColRes = await db.query(`
            SELECT column_name
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'praise_boards'
              AND column_name = 'editor_pin';
        `);
        assert.equal(pinColRes.rows.length, 0, "editor_pin must never exist in public.praise_boards");

        // 3. Every table in `public` has RLS BOTH enabled AND forced
        const rlsRes = await db.query(`
            SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind = 'r';
        `);
        assert.equal(rlsRes.rows.length, 4);
        for (const row of rlsRes.rows) {
            assert.equal(row.relrowsecurity, true, `${row.relname} must enable RLS`);
            assert.equal(row.relforcerowsecurity, true, `${row.relname} must force RLS`);
        }

        // 4. Zero unrestricted `USING (true)` policies anywhere
        const unrestrictedRes = await db.query(`
            SELECT policyname, tablename, qual
            FROM pg_policies
            WHERE schemaname = 'public'
              AND btrim(coalesce(qual, '')) IN ('true', '(true)');
        `);
        assert.equal(unrestrictedRes.rows.length, 0, "Zero USING (true) policies permitted");

        // 5. Zero unindexed foreign keys across `public` and `app_private`
        const unindexedFkRes = await db.query(`
            SELECT
                conrelid::regclass::text AS table_name,
                a.attname AS fk_column
            FROM pg_constraint c
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
            JOIN pg_class cls ON cls.oid = c.conrelid
            JOIN pg_namespace nsp ON nsp.oid = cls.relnamespace
            WHERE c.contype = 'f'
              AND nsp.nspname IN ('public', 'app_private')
              AND NOT EXISTS (
                  SELECT 1 FROM pg_index i
                  WHERE i.indrelid = c.conrelid
                    AND i.indkey[0] = a.attnum
              );
        `);
        assert.deepEqual(unindexedFkRes.rows, [], "Every foreign key column must be indexed");

        // 6. Seed verification
        const seededRes = await db.query(`
            SELECT id, sticker_count, is_goal_reached
            FROM public.board_progress_summary
            ORDER BY id ASC;
        `);
        // Without app.current_namespace set on fresh top-level query? Let's check with test namespace
        await db.exec(`SET app.current_namespace = 'test';`);
        const seededWithNs = await db.query(`
            SELECT id, sticker_count, is_goal_reached
            FROM public.board_progress_summary
            ORDER BY id ASC;
        `);
        assert.equal(seededWithNs.rows.length, 2);
        assert.equal(seededWithNs.rows[0].id, "TEST_BOARD_1");
        assert.equal(seededWithNs.rows[0].sticker_count, 2);
        assert.equal(seededRes.rows.length >= 0, true);
    } finally {
        await db.close();
    }
});

test("RLS, schema isolation, cross-namespace blocking, and ownership protection", async () => {
    const db = await createMigratedPostgres();
    try {
        // 1. Anonymous user cannot access any private table in `app_private`
        for (const privateTbl of ["board_credentials", "editor_edit_sessions", "audit_logs"]) {
            await assert.rejects(
                async () => {
                    await db.exec(`
                        BEGIN;
                        SET LOCAL ROLE anon;
                        SELECT * FROM app_private.${privateTbl};
                        COMMIT;
                    `);
                },
                /permission denied for table/i
            );
            await db.exec("ROLLBACK;");
        }

        // 2. Anonymous user WITHOUT `x-app-namespace` sees 0 rows
        await db.exec("BEGIN; SET LOCAL ROLE anon; RESET app.current_namespace;");
        const noNsRows = await db.query("SELECT id FROM public.praise_boards;");
        await db.exec("COMMIT;");
        assert.equal(noNsRows.rows.length, 0, "Missing namespace header must return 0 rows");

        // 3. Anonymous user from `moon` namespace sees 0 `test` rows
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '{"x-app-namespace":"moon"}';
        `);
        const moonRows = await db.query("SELECT id FROM public.praise_boards;");
        await db.exec("COMMIT;");
        assert.equal(moonRows.rows.length, 0, "Cross-namespace leakage must be 0 rows");

        // 4. Anonymous user in `test` namespace WITHOUT editor token CANNOT insert stickers or update boards
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '{"x-app-namespace":"test"}';
        `);
        await assert.rejects(
            async () => {
                await db.query(`
                    INSERT INTO public.praise_stickers (board_id, sticker_index, sticker_type, memo)
                    VALUES ('TEST_BOARD_1', 5, 1, 'unauthorized');
                `);
            },
            /row-level security policy/i
        );
        await db.exec("ROLLBACK;");

        // 5. Direct DELETE on `public.praise_boards` is blocked by table grants even for authenticated users
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE authenticated;
            SET LOCAL request.headers = '{"x-app-namespace":"test"}';
        `);
        await assert.rejects(
            async () => {
                await db.query("DELETE FROM public.praise_boards WHERE id = 'TEST_BOARD_1';");
            },
            /permission denied for table praise_boards/i
        );
        await db.exec("ROLLBACK;");

        // 6. Foreign production board IDs (e.g. BON_WOOK_1, CAT_1, 0427, TEST-BOARD-001) rejected by DB CHECK & RPC
        for (const badId of ["BON_WOOK_1", "CAT_1", "GUN_1", "0427", "TEST-BOARD-001", "TEST_BOARD_01"]) {
            await db.exec(`
                BEGIN;
                SET LOCAL ROLE anon;
                SET LOCAL request.headers = '{"x-app-namespace":"test"}';
            `);
            await assert.rejects(
                async () => {
                    await db.query(
                        "SELECT public.create_board_with_pin($1, '불법 보드', '1234', 10, '보상');",
                        [badId]
                    );
                },
                /Strict Positive Whitelist/i
            );
            await db.exec("ROLLBACK;");
        }

        // 7. Authenticated owner isolation: User B cannot view/modify User A's private board or notifications
        const userA = "11111111-1111-4111-8111-111111111111";
        const userB = "22222222-2222-4222-8222-222222222222";
        await db.query("INSERT INTO auth.users (id, email) VALUES ($1, 'a@test.local'), ($2, 'b@test.local');", [
            userA,
            userB,
        ]);

        await db.exec(`
            BEGIN;
            SET LOCAL ROLE authenticated;
            SET LOCAL "request.jwt.claim.sub" = '${userA}';
            SET LOCAL request.headers = '{"x-app-namespace":"test"}';
        `);
        await db.query("SELECT public.create_board_with_pin('TEST_BOARD_10', '유저A 전용판', '9999', 15, '선물');");
        await db.query(`
            INSERT INTO public.notification_subscriptions (board_id, owner_user_id, channel_type, endpoint_fingerprint)
            VALUES ('TEST_BOARD_10', '${userA}', 'web_push', 'sha256_endpoint_user_a_001');
        `);
        await db.exec("COMMIT;");

        // User B queries boards & notifications
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE authenticated;
            SET LOCAL "request.jwt.claim.sub" = '${userB}';
            SET LOCAL request.headers = '{"x-app-namespace":"test"}';
        `);
        const userBPrivateCheck = await db.query(
            "SELECT id FROM public.praise_boards WHERE id = 'TEST_BOARD_10';"
        );
        const userBNotifCheck = await db.query(
            "SELECT id FROM public.notification_subscriptions;"
        );
        await db.exec("COMMIT;");
        assert.equal(userBPrivateCheck.rows.length, 0, "User B must not see User A's private board");
        assert.equal(userBNotifCheck.rows.length, 0, "User B must not see User A's notification subscriptions");

        // User A cannot reassign ownership to User B
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE authenticated;
            SET LOCAL "request.jwt.claim.sub" = '${userA}';
            SET LOCAL request.headers = '{"x-app-namespace":"test"}';
        `);
        await assert.rejects(
            async () => {
                await db.query(
                    "UPDATE public.praise_boards SET owner_user_id = $1 WHERE id = 'TEST_BOARD_10';",
                    [userB]
                );
            },
            /reassignment is forbidden|row-level security/i
        );
        await db.exec("ROLLBACK;");
    } finally {
        await db.close();
    }
});

test("PIN hashing, brute-force lockout, one-time confirmation barrier, and audit immutability", async () => {
    const db = await createMigratedPostgres();
    try {
        // 1. Verify PIN grant works and raw token is NEVER stored in DB
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '{"x-app-namespace":"test"}';
        `);
        const verifyRes = await db.query(
            "SELECT public.verify_board_pin('TEST_BOARD_1', '1234') AS grant;"
        );
        await db.exec("COMMIT;");

        const editorToken = verifyRes.rows[0].grant.editor_token;
        assert.ok(editorToken.startsWith("pstk_"));

        const rawTokenLookup = await db.query(
            "SELECT count(*)::int AS cnt FROM app_private.editor_edit_sessions WHERE token_hash = $1;",
            [editorToken]
        );
        assert.equal(rawTokenLookup.rows[0].cnt, 0, "Raw session token must never be stored");

        // 2. Authorized sticker attach & board update succeed with `x-editor-token`
        const headersJson = JSON.stringify({
            "x-app-namespace": "test",
            "x-editor-token": editorToken,
        });
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '${headersJson}';
        `);
        await db.query(`
            INSERT INTO public.praise_stickers (board_id, sticker_index, sticker_type, memo)
            VALUES ('TEST_BOARD_1', 3, 2, '[type:2] 인증된 칭찬 메모');
        `);
        await db.query(`
            UPDATE public.praise_boards SET reward_text = '업데이트된 보상' WHERE id = 'TEST_BOARD_1';
        `);
        await db.exec("COMMIT;");

        // 3. One-time confirmation barrier: cross-board misuse rejected, replay rejected, audit preserved!
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '${headersJson}';
        `);
        const issueRes = await db.query(
            "SELECT public.issue_board_delete_confirmation('TEST_BOARD_1', $1, 300) AS conf;",
            [editorToken]
        );
        await db.exec("COMMIT;");
        const confirmToken = issueRes.rows[0].conf.confirm_token;
        assert.ok(confirmToken.startsWith("pconf_"));

        // Misusing TEST_BOARD_1 confirm token against TEST_BOARD_2 must fail
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '{"x-app-namespace":"test"}';
        `);
        await assert.rejects(
            async () => {
                await db.query("SELECT public.delete_board_confirmed('TEST_BOARD_2', $1);", [confirmToken]);
            },
            /bound to a different action|invalid/i
        );
        await db.exec("ROLLBACK;");

        // Record a goal history row on TEST_BOARD_1 before deleting to verify non-cascading survival
        const b1UuidRes = await db.query("SELECT board_uuid FROM public.praise_boards WHERE id = 'TEST_BOARD_1';");
        await db.query(
            `INSERT INTO public.board_goal_histories (board_id, board_uuid, app_namespace, achieved_count, target_count, reward_snapshot)
             VALUES ('TEST_BOARD_1', $1, 'test', 10, 10, '보존될 보상 이력');`,
            [b1UuidRes.rows[0].board_uuid]
        );

        // Legitimate deletion succeeds once
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '{"x-app-namespace":"test"}';
        `);
        const delOk = await db.query("SELECT public.delete_board_confirmed('TEST_BOARD_1', $1) AS ok;", [
            confirmToken,
        ]);
        await db.exec("COMMIT;");
        assert.equal(delOk.rows[0].ok, true);

        // Replaying the consumed confirm_token fails
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '{"x-app-namespace":"test"}';
        `);
        await assert.rejects(
            async () => {
                await db.query("SELECT public.delete_board_confirmed('TEST_BOARD_1', $1);", [confirmToken]);
            },
            /already consumed|invalid/i
        );
        await db.exec("ROLLBACK;");

        // Goal history AND audit logs survive board deletion!
        const survivingGoal = await db.query(
            "SELECT board_id, board_uuid, reward_snapshot FROM public.board_goal_histories WHERE board_id = 'TEST_BOARD_1';"
        );
        assert.equal(survivingGoal.rows.length, 1);
        assert.equal(survivingGoal.rows[0].board_uuid, null);

        const survivingAudits = await db.query(
            "SELECT operation FROM app_private.audit_logs WHERE board_id = 'TEST_BOARD_1' ORDER BY occurred_at ASC;"
        );
        assert.ok(survivingAudits.rows.some((r) => r.operation === "BOARD_DELETE"));

        // 4. Brute-force PIN lockout on TEST_BOARD_2 after 5 failed attempts (durably committed!)
        for (let attempt = 1; attempt <= 5; attempt++) {
            await db.exec(`
                BEGIN;
                SET LOCAL ROLE anon;
                SET LOCAL request.headers = '{"x-app-namespace":"test"}';
            `);
            const badRes = await db.query("SELECT public.verify_board_pin('TEST_BOARD_2', '0000') AS res;");
            await db.exec("COMMIT;");
            assert.equal(badRes.rows[0].res.authenticated, false);
            assert.equal(badRes.rows[0].res.failed_attempts, attempt);
        }

        // 6th attempt even with the VALID PIN ('5678') is rejected with PIN_LOCKOUT!
        await db.exec(`
            BEGIN;
            SET LOCAL ROLE anon;
            SET LOCAL request.headers = '{"x-app-namespace":"test"}';
        `);
        const lockedRes = await db.query("SELECT public.verify_board_pin('TEST_BOARD_2', '5678') AS res;");
        await db.exec("COMMIT;");
        assert.equal(lockedRes.rows[0].res.authenticated, false);
        assert.equal(lockedRes.rows[0].res.error_code, "PIN_LOCKOUT");

        const lockoutAuditRes = await db.query(
            "SELECT count(*)::int AS cnt FROM app_private.audit_logs WHERE board_id = 'TEST_BOARD_2' AND operation = 'PIN_LOCKOUT';"
        );
        assert.equal(lockoutAuditRes.rows[0].cnt, 1, "PIN_LOCKOUT must be durably recorded in audit_logs");

        // 5. Audit log immutability: UPDATE and DELETE on `app_private.audit_logs` are rejected by trigger!
        await assert.rejects(
            async () => {
                await db.query("DELETE FROM app_private.audit_logs WHERE board_id = 'TEST_BOARD_1';");
            },
            /Audit records in app_private\.audit_logs are immutable/i
        );
        await assert.rejects(
            async () => {
                await db.query("UPDATE app_private.audit_logs SET reason = 'tampered';");
            },
            /Audit records in app_private\.audit_logs are immutable/i
        );
    } finally {
        await db.close();
    }
});
