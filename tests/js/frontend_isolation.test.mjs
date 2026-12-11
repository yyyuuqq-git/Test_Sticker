import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

function extractFunction(code, fnName) {
    const startIdx = code.indexOf(`function ${fnName}`);
    const asyncStartIdx = code.indexOf(`async function ${fnName}`);
    const actualStart = asyncStartIdx !== -1 && (startIdx === -1 || asyncStartIdx < startIdx)
        ? asyncStartIdx
        : startIdx;
    assert.notEqual(actualStart, -1, `Function ${fnName} not found in app.js`);

    let depth = 0;
    let bodyStarted = false;
    for (let i = actualStart; i < code.length; i++) {
        if (code[i] === "{") {
            depth++;
            bodyStarted = true;
        } else if (code[i] === "}") {
            depth--;
            if (bodyStarted && depth === 0) {
                return code.slice(actualStart, i + 1);
            }
        }
    }
    throw new Error(`Unclosed function ${fnName}`);
}

test("Frontend app.js contains zero hardcoded live credentials or unprefixed storage leaks", () => {
    const appCode = fs.readFileSync(path.join(REPO_ROOT, "app.js"), "utf8");
    const htmlCode = fs.readFileSync(path.join(REPO_ROOT, "index.html"), "utf8");
    const envExample = fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");
    const configExample = fs.readFileSync(path.join(REPO_ROOT, "config.example.js"), "utf8");

    // 1. No JWT anon keys or service_role keys in any tracked file
    const jwtPattern = /eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;
    const sbSecretKeyPattern = /sb_secret_[A-Za-z0-9_-]{12,}/;
    for (const [name, content] of [
        ["app.js", appCode],
        ["index.html", htmlCode],
        [".env.example", envExample],
        ["config.example.js", configExample],
    ]) {
        assert.equal(jwtPattern.test(content), false, `${name} must not contain any hardcoded JWT key`);
        assert.equal(sbSecretKeyPattern.test(content), false, `${name} must not contain any sb_secret_ key`);
    }

    // 2. Live production Supabase URL is NEVER configured as an active endpoint in app.js
    assert.equal(
        appCode.includes("https://uewhzfktonpasqjnlzhm.supabase.co"),
        false,
        "Live production Supabase URL must never be hardcoded in app.js"
    );

    // 3. Only ONE declaration of `apiGetAllBoards` exists
    const matches = appCode.match(/async function apiGetAllBoards\s*\(/g) || [];
    assert.equal(matches.length, 1, "apiGetAllBoards must be declared exactly once");

    // 4. Legacy 0-padded `TEST-BOARD-001` generator is gone
    assert.equal(appCode.includes("TEST-BOARD-"), false, "Legacy TEST-BOARD-001 pattern must be removed");
});

test("Strict Positive Whitelist, runtime production guard, and test_ storage isolation", async () => {
    const appCode = fs.readFileSync(path.join(REPO_ROOT, "app.js"), "utf8");

    const store = new Map();
    const mockLocalStorage = {
        get length() {
            return store.size;
        },
        key(i) {
            return Array.from(store.keys())[i] ?? null;
        },
        getItem(k) {
            return store.has(k) ? store.get(k) : null;
        },
        setItem(k, v) {
            store.set(k, String(v));
        },
        removeItem(k) {
            store.delete(k);
        },
    };

    const sandbox = {
        APP_NAMESPACE: "test",
        APP_STORAGE_PREFIX: "test_",
        PROTECTED_PRODUCTION_REFS: Object.freeze(["uewhzfktonpasqjnlzhm"]),
        localStorage: mockLocalStorage,
        window: {},
        console: { warn() {}, error() {}, log() {}, info() {} },
        isLocalMode: true,
        supabaseClient: null,
    };
    vm.createContext(sandbox);

    const fns = [
        "getAppStorage",
        "setAppStorage",
        "removeAppStorage",
        "loadRuntimeConfig",
        "isTestProjectBoard",
        "normalizeTestBoardCode",
        "apiGetBoard",
    ];
    for (const fn of fns) {
        vm.runInContext(extractFunction(appCode, fn), sandbox);
    }

    // 1. Strict Positive Whitelist tests
    for (const valid of ["TEST_BOARD_1", "TEST_BOARD_2", "TEST_BOARD_45", { id: "TEST_BOARD_3", title: "테스트 칭찬판 3" }]) {
        assert.equal(sandbox.isTestProjectBoard(valid), true);
    }

    const rejectedCases = [
        "BON_WOOK",
        "BON_WOOK_1",
        "CAT_1",
        "CAT_3",
        "GUN_1",
        "GUN_4",
        "CHAEDO_",
        "FISH-BOARD_1",
        "0427",
        "1",
        "DEFAULT",
        "TEST-COSMIC-BOARD",
        "TEST-BOARD-001",
        "TEST_BOARD_0",
        "TEST_BOARD_01",
        "UNKNOWN_99",
        { id: "TEST_BOARD_1", title: "욱이 칭찬판" },
        { id: "TEST_BOARD_1", title: "고양이 젤리" },
        { id: "TEST_BOARD_1", title: "양건의 수산시장" },
        { id: "TEST_BOARD_1", title: "채건이 야채가게" },
    ];
    for (const rejected of rejectedCases) {
        assert.equal(
            sandbox.isTestProjectBoard(rejected),
            false,
            `Expected rejection for ${JSON.stringify(rejected)}`
        );
    }

    // 2. Runtime production guard tests
    sandbox.window.__PRAISE_STICKER_CONFIG__ = {
        environment: "test",
        supabaseUrl: "https://uewhzfktonpasqjnlzhm.supabase.co",
        supabasePublishableKey: "sb_publishable_dummy",
    };
    const blockedProd = sandbox.loadRuntimeConfig();
    assert.equal(blockedProd.environment, "local");
    assert.equal(blockedProd.supabaseUrl, "");

    sandbox.window.__PRAISE_STICKER_CONFIG__ = {
        environment: "test",
        supabaseUrl: "https://rpskrthnalgccaexawrh.supabase.co",
        supabasePublishableKey: "sb_secret_never_in_browser",
    };
    const blockedSecret = sandbox.loadRuntimeConfig();
    assert.equal(blockedSecret.environment, "local");
    assert.equal(blockedSecret.supabasePublishableKey, "");

    // 3. Storage namespace & apiGetBoard dual guard tests
    sandbox.setAppStorage("board_TEST_BOARD_1", JSON.stringify({ id: "TEST_BOARD_1", title: "합성 테스트 1" }));
    assert.equal(store.has("test_board_TEST_BOARD_1"), true);
    assert.equal(store.has("board_TEST_BOARD_1"), false);

    // Even if a foreign board exists in storage, apiGetBoard MUST return null
    store.set("test_board_CAT_1", JSON.stringify({ id: "CAT_1", title: "침투 데이터" }));
    const blockedRead = await sandbox.apiGetBoard("CAT_1");
    assert.equal(blockedRead, null);

    const allowedRead = await sandbox.apiGetBoard("TEST_BOARD_1");
    assert.equal(allowedRead.id, "TEST_BOARD_1");
});
