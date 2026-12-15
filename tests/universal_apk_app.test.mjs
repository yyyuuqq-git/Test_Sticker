import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { buildWww, validateRuntimeConfigContent } from "../scripts/build-www.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function extractFunction(code, fnName) {
    const startIdx = code.indexOf(`function ${fnName}(`);
    const asyncStartIdx = code.indexOf(`async function ${fnName}(`);
    const actualStart = asyncStartIdx !== -1 && (startIdx === -1 || asyncStartIdx < startIdx)
        ? asyncStartIdx
        : startIdx;
    assert.notEqual(actualStart, -1, `Function ${fnName} not found in app.js`);

    let depth = 0;
    let parenDepth = 0;
    let paramsDone = false;
    let bodyStarted = false;
    for (let i = actualStart; i < code.length; i++) {
        const ch = code[i];
        if (!paramsDone) {
            if (ch === "(") parenDepth++;
            else if (ch === ")") {
                parenDepth--;
                if (parenDepth === 0) paramsDone = true;
            }
            continue;
        }
        if (ch === "{") {
            depth++;
            bodyStarted = true;
        } else if (ch === "}") {
            depth--;
            if (bodyStarted && depth === 0) {
                return code.slice(actualStart, i + 1);
            }
        }
    }
    throw new Error(`Unclosed function ${fnName}`);
}

test("Root TEST_Stickers APK bundle has zero external CDNs, valid Android FCM resources, and all 3 upgraded UI sections", () => {
    buildWww();

    const html = fs.readFileSync(path.join(REPO_ROOT, "index.html"), "utf8");
    const appJs = fs.readFileSync(path.join(REPO_ROOT, "app.js"), "utf8");
    const manifest = fs.readFileSync(path.join(REPO_ROOT, "manifest.json"), "utf8");
    const sw = fs.readFileSync(path.join(REPO_ROOT, "sw.js"), "utf8");
    const capConfig = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "capacitor.config.json"), "utf8"));
    const androidManifest = fs.readFileSync(
        path.join(REPO_ROOT, "android", "app", "src", "main", "AndroidManifest.xml"),
        "utf8"
    );
    const mainActivity = fs.readFileSync(
        path.join(REPO_ROOT, "android", "app", "src", "main", "java", "com", "praisesticker", "app", "MainActivity.java"),
        "utf8"
    );

    // 1. Zero external CDNs
    for (const cdn of ["fonts.googleapis.com", "fonts.gstatic.com", "cdn.jsdelivr.net", "flaticon.com"]) {
        assert.equal(html.includes(cdn), false);
        assert.equal(manifest.includes(cdn), false);
        assert.equal(sw.includes(cdn), false);
    }

    // 2. Zero secret keys or live production URL in tracked source files
    assert.equal(/sb_secret_[A-Za-z0-9_-]{10,}/.test(appJs), false);
    assert.equal(appJs.includes("https://uewhzfktonpasqjnlzhm.supabase.co"), false);
    assert.throws(() => validateRuntimeConfigContent('supabaseUrl: "https://uewhzfktonpasqjnlzhm.supabase.co"', "test"), /Isolation Guard/);
    const mockSecretFixture = "sb_" + "secret_1234567890abcdef";
    assert.throws(() => validateRuntimeConfigContent(`key: "${mockSecretFixture}"`, "test"), /Security Guard/);

    // 3. Onboarding & Custom Sticker UI elements present in index.html
    assert.equal(html.includes('id="welcome-input-board-id"'), true, "Code input must exist");
    assert.equal(html.includes('id="btn-welcome-show-create"'), true, "Create new code button must exist");
    assert.equal(html.includes('id="input-custom-sticker-file"'), true, "Custom sticker image file input must exist");
    assert.equal(html.includes('id="default-sticker-picker"'), true, "Default sticker picker must exist");
    assert.equal(html.includes('id="custom-sticker-picker"'), true, "Custom sticker picker must exist");

    // 4. Feature 1: Sub-board creation under existing code
    assert.equal(html.includes('id="sidebar-code-value"'), true, "Sidebar current share code banner must exist");
    assert.equal(html.includes('id="btn-add-subboard-sidebar"'), true, "Add sub-board under existing code button must exist");
    assert.equal(html.includes('id="modal-create-subboard"'), true, "Create sub-board modal must exist");

    // 5. Feature 2: Board Settings custom sticker management tab
    assert.equal(html.includes('id="tab-btn-stickers"'), true, "Settings Stickers tab button must exist");
    assert.equal(html.includes('id="tab-content-stickers"'), true, "Settings Stickers tab content must exist");
    assert.equal(html.includes('id="input-settings-replace-sticker-file"'), true, "Settings replace custom sticker file input must exist");
    assert.equal(html.includes('id="settings-custom-sticker-list"'), true, "Settings custom sticker list must exist");
    assert.equal(html.includes('id="settings-preferred-sticker-grid"'), true, "Settings preferred default sticker grid must exist");

    // 6. Feature 3: Background color modal ("색상 변경" -> "맞춤 설정" + 0~255 색조/채도/값)
    assert.equal(html.includes("직접 색상 선택"), false, '"직접 색상 선택" must be replaced');
    assert.equal(html.includes('id="btn-go-custom-color"'), true, '"색상 변경" jump button must exist');
    assert.equal(html.includes("색상 변경"), true, '"색상 변경" label must exist');
    assert.equal(html.includes('id="color-tab-custom"'), true, '"맞춤 설정" tab must exist');
    assert.equal(html.includes("맞춤 설정"), true, '"맞춤 설정" label must exist');
    for (const axisId of ["input-hsv-h", "input-hsv-s", "input-hsv-v", "slider-hsv-h", "slider-hsv-s", "slider-hsv-v"]) {
        assert.equal(html.includes(`id="${axisId}"`), true, `0~255 HSV control #${axisId} must exist`);
    }

    // 7. Native Android package & FCM metadata check
    assert.equal(capConfig.appId, "com.praisesticker.app");
    assert.equal(androidManifest.includes("android.permission.POST_NOTIFICATIONS"), true);
    assert.equal(androidManifest.includes("android.permission.VIBRATE"), true);
    assert.equal(androidManifest.includes("praise_sticker_push"), true);
    assert.equal(androidManifest.includes("@drawable/ic_stat_sticker"), true);
    assert.equal(mainActivity.includes("NotificationManager.IMPORTANCE_HIGH"), true);
    assert.equal(mainActivity.includes("preventDuplicateWebViewImeShrink"), true);
    assert.equal(capConfig.plugins.Keyboard, undefined, "Keyboard.resizeOnFullScreen must be omitted for Capacitor 9 SystemBars");
});

test("Universal STK_ whitelist, sub-boards under existing code, custom sticker replacement propagation, and 0~255 HSV color engine", async () => {
    const appCode = fs.readFileSync(path.join(REPO_ROOT, "app.js"), "utf8");
    const localStore = new Map();
    const sessionStore = new Map();

    const makeStorage = (map) => ({
        get length() { return map.size; },
        key: (i) => Array.from(map.keys())[i] ?? null,
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
    });

    const elState = {
        "loading-spinner": { hidden: false },
        "welcome-screen": { hidden: true },
        "welcome-connect-card": { hidden: true },
        "welcome-create-card": { hidden: false },
        "main-board-view": { hidden: false },
        "btn-welcome-cancel-to-board": { hidden: true },
    };

    const makeClassList = (id) => ({
        add(cls) { if (cls === "hidden") elState[id].hidden = true; },
        remove(cls) { if (cls === "hidden") elState[id].hidden = false; },
        contains(cls) { return cls === "hidden" ? elState[id].hidden : false; },
    });

    const sandbox = {
        APP_NAMESPACE: "stk",
        APP_STORAGE_PREFIX: "stk_",
        DEFAULT_THEME_HEX: "#4F46E5",
        PROTECTED_PRODUCTION_REFS: Object.freeze(["uewhzfktonpasqjnlzhm"]),
        localStorage: makeStorage(localStore),
        sessionStorage: makeStorage(sessionStore),
        currentBoardId: null,
        currentGroupCode: null,
        currentBoard: null,
        currentGroupBoards: [],
        currentCustomStickers: [],
        isLocalMode: true,
        supabaseClient: null,
        crypto: globalThis.crypto,
        window: {},
        compressImageFileToStickerDataUrl: async (mockFile) => ({
            dataUrl: mockFile.mockDataUrl,
            mimeType: "image/webp",
        }),
        document: {
            getElementById(id) {
                if (!elState[id]) return null;
                return { classList: makeClassList(id) };
            },
            querySelectorAll() { return []; },
        },
        console: { error() {}, warn() {}, log() {} },
    };
    vm.createContext(sandbox);

    for (const fn of [
        "getAppStorage",
        "setAppStorage",
        "removeAppStorage",
        "extractBoardGroupCode",
        "isUniversalStickerBoard",
        "normalizeStickerBoardCode",
        "generateRandomStickerBoardCode",
        "clampByte255",
        "hexToRgb",
        "rgbToHex",
        "hexToHsv255",
        "hsv255ToRgb",
        "hsv255ToHex",
        "readStoredTokenByKey",
        "getEditorSessionToken",
        "setEditorSessionToken",
        "resolveEffectiveEditorMode",
        "getDefaultStickerSvg",
        "escapeHtml",
        "escapeHtmlAttr",
        "renderStickerVisualHtml",
        "showOnboardingScreen",
        "getRegisteredBoards",
        "saveRegisteredBoard",
        "apiGetBoard",
        "apiGetBoardsByGroupCode",
        "apiCreateBoardWithPin",
        "apiCreateSubBoardUnderExistingCode",
        "apiGetStickers",
        "apiGetCustomStickers",
        "apiUploadCustomSticker",
        "apiReplaceCustomSticker",
        "apiAttachSticker",
    ]) {
        vm.runInContext(extractFunction(appCode, fn), sandbox);
    }

    // 1. Positive whitelist & sub-board ID support + foreign app rejection
    assert.equal(sandbox.isUniversalStickerBoard("STK_1"), true);
    assert.equal(sandbox.isUniversalStickerBoard("STK_42"), true);
    assert.equal(sandbox.isUniversalStickerBoard("STK_8H4K2M"), true);
    assert.equal(sandbox.isUniversalStickerBoard("STK_8H4K2M__2"), true);
    assert.equal(sandbox.isUniversalStickerBoard("STK_8H4K2M__15"), true);
    assert.equal(sandbox.extractBoardGroupCode("STK_8H4K2M__2"), "STK_8H4K2M");
    assert.equal(sandbox.extractBoardGroupCode("STK_8H4K2M"), "STK_8H4K2M");
    assert.equal(sandbox.isUniversalStickerBoard(sandbox.generateRandomStickerBoardCode()), true);

    for (const blocked of [
        "BON_WOOK", "BON_WOOK_1", "CAT_1", "GUN_2", "CHAEDO_", "FISH-BOARD_1",
        "0427", "1", "TEST_BOARD_1", "STK_0", "STK_01", "STK_",
        "STK_8H4K2M__0", "STK_8H4K2M__01", "STK_8H4K2M__", "CAT_1__2"
    ]) {
        assert.equal(sandbox.isUniversalStickerBoard(blocked), false, `Must reject ${blocked}`);
        assert.equal(await sandbox.apiGetBoard(blocked), null);
    }

    // 2. Feature 1: Creating new sticker boards under the existing share code without generating a new code
    const rootBoard = await sandbox.apiCreateBoardWithPin({
        boardId: "STK_8H4K2M",
        title: "첫 번째 칭찬판",
        pin: "1234",
        targetCount: 20,
        rewardText: "아이스크림",
        themeColor: "#4F46E5",
    });
    assert.equal(rootBoard.id, "STK_8H4K2M");
    assert.equal(rootBoard.group_code, "STK_8H4K2M");

    const subBoard2 = await sandbox.apiCreateSubBoardUnderExistingCode({
        groupCode: "STK_8H4K2M",
        title: "두 번째 칭찬판",
        targetCount: 30,
        rewardText: "레고 세트",
        themeColor: "#10B981",
    });
    assert.equal(subBoard2.id, "STK_8H4K2M__2");
    assert.equal(subBoard2.group_code, "STK_8H4K2M");

    const subBoard3 = await sandbox.apiCreateSubBoardUnderExistingCode({
        groupCode: "STK_8H4K2M__2", // even when called while viewing sub-board 2, stays under STK_8H4K2M!
        title: "세 번째 칭찬판",
        targetCount: 15,
        rewardText: "영화 관람",
        themeColor: "#EC4899",
    });
    assert.equal(subBoard3.id, "STK_8H4K2M__3");
    assert.equal(subBoard3.group_code, "STK_8H4K2M");

    const groupBoards = await sandbox.apiGetBoardsByGroupCode("STK_8H4K2M");
    assert.deepEqual(Array.from(groupBoards, (b) => b.id), ["STK_8H4K2M", "STK_8H4K2M__2", "STK_8H4K2M__3"]);

    // 3. Group-wide durable editor session token shared automatically across sub-boards
    sandbox.isLocalMode = false;
    sandbox.supabaseClient = {};
    sandbox.setAppStorage("is_editor", "true");
    sandbox.setEditorSessionToken("STK_8H4K2M", "pstk_group_shared_token_123456", new Date(Date.now() + 3600_000).toISOString());
    sessionStore.clear();
    assert.equal(sandbox.getEditorSessionToken("STK_8H4K2M__2"), "pstk_group_shared_token_123456");
    assert.equal(sandbox.getEditorSessionToken("STK_8H4K2M__3"), "pstk_group_shared_token_123456");
    assert.equal(sandbox.resolveEffectiveEditorMode("STK_8H4K2M__2"), true);

    // 4. Feature 2: Custom sticker replacement updates palette AND propagates to already-attached slots
    sandbox.isLocalMode = true;
    sandbox.supabaseClient = null;
    const uploaded = await sandbox.apiUploadCustomSticker(
        "STK_8H4K2M",
        { name: "dog.png", mockDataUrl: "data:image/webp;base64,OLD_IMAGE" },
        "강아지 도장"
    );
    await sandbox.apiAttachSticker({
        boardId: "STK_8H4K2M",
        slotIndex: 0,
        stickerType: 100,
        customStickerId: uploaded.id,
        customImageUrl: uploaded.image_url,
        memo: "첫 번째 칭찬!",
    });
    await sandbox.apiAttachSticker({
        boardId: "STK_8H4K2M__2",
        slotIndex: 4,
        stickerType: 100,
        customStickerId: uploaded.id,
        customImageUrl: uploaded.image_url,
        memo: "서브보드 칭찬!",
    });

    const replaced = await sandbox.apiReplaceCustomSticker("STK_8H4K2M", uploaded.id, {
        file: { name: "cat.png", mockDataUrl: "data:image/webp;base64,NEW_UPDATED_IMAGE" },
        label: "고양이 도장",
    });
    assert.equal(replaced.label, "고양이 도장");
    assert.equal(replaced.image_url, "data:image/webp;base64,NEW_UPDATED_IMAGE");

    const rootStickers = await sandbox.apiGetStickers("STK_8H4K2M");
    const sub2Stickers = await sandbox.apiGetStickers("STK_8H4K2M__2");
    assert.equal(rootStickers[0].custom_image_url, "data:image/webp;base64,NEW_UPDATED_IMAGE");
    assert.equal(sub2Stickers[0].custom_image_url, "data:image/webp;base64,NEW_UPDATED_IMAGE");

    // 5. Feature 3: 0~255 Hue / Saturation / Value (색조 / 채도 / 값) clamping & conversions
    assert.equal(sandbox.clampByte255(-25), 0);
    assert.equal(sandbox.clampByte255(0), 0);
    assert.equal(sandbox.clampByte255(127.6), 128);
    assert.equal(sandbox.clampByte255(255), 255);
    assert.equal(sandbox.clampByte255(999), 255);
    assert.equal(sandbox.clampByte255("abc"), 0);

    // Pure Black (V=0), Pure White (S=0, V=255), Pure Red (H=0, S=255, V=255)
    assert.equal(sandbox.hsv255ToHex(0, 0, 0), "#000000");
    assert.equal(sandbox.hsv255ToHex(140, 0, 255), "#FFFFFF");
    assert.equal(sandbox.hsv255ToHex(0, 255, 255), "#FF0000");

    const redHsv = sandbox.hexToHsv255("#FF0000");
    assert.deepEqual({ h: redHsv.h, s: redHsv.s, v: redHsv.v }, { h: 0, s: 255, v: 255 });

    // Round-trip accuracy check within 1~2 byte quantization step for Indigo (#4F46E5)
    const indigoHsv = sandbox.hexToHsv255("#4F46E5");
    assert.equal(indigoHsv.h >= 0 && indigoHsv.h <= 255, true);
    assert.equal(indigoHsv.s >= 0 && indigoHsv.s <= 255, true);
    assert.equal(indigoHsv.v >= 0 && indigoHsv.v <= 255, true);
    const roundTripRgb = sandbox.hsv255ToRgb(indigoHsv.h, indigoHsv.s, indigoHsv.v);
    const origRgb = sandbox.hexToRgb("#4F46E5");
    assert.equal(Math.abs(roundTripRgb.r - origRgb.r) <= 3, true);
    assert.equal(Math.abs(roundTripRgb.g - origRgb.g) <= 3, true);
    assert.equal(Math.abs(roundTripRgb.b - origRgb.b) <= 3, true);

    // 6. Onboarding & Default/Custom sticker visual rendering
    sandbox.showOnboardingScreen("connect");
    assert.equal(elState["welcome-screen"].hidden, false);
    assert.equal(elState["welcome-connect-card"].hidden, false);
    assert.equal(elState["welcome-create-card"].hidden, true);
    assert.equal(elState["main-board-view"].hidden, true);

    for (let t = 0; t < 8; t++) {
        assert.equal(sandbox.renderStickerVisualHtml({ sticker_type: t }).includes("<svg"), true);
    }
});
