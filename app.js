// ============================================================================
// 칭찬 스티커판 (TEST_Stickers Universal APK) — 핵심 클라이언트 및 네이티브 브릿지
// ============================================================================

const APP_NAMESPACE = "stk";
const APP_STORAGE_PREFIX = "stk_";
const PROTECTED_PRODUCTION_REFS = Object.freeze(["uewhzfktonpasqjnlzhm"]);
const DEFAULT_THEME_HEX = "#4F46E5";

const COLOR_PRESETS = [
    { name: "인디고", hex: "#4F46E5" },
    { name: "로즈 핑크", hex: "#EC4899" },
    { name: "에메랄드", hex: "#10B981" },
    { name: "스카이 블루", hex: "#0284C7" },
    { name: "앰버 골드", hex: "#D97706" },
    { name: "바이올렛", hex: "#7C3AED" },
    { name: "코랄 레드", hex: "#F43F5E" },
    { name: "슬레이트", hex: "#334155" }
];

// ============================================================================
// 1. 스토리지 네임스페이스 격리 (`stk_*` 전용, 타 앱 캐시 간섭 0%)
// ============================================================================
function getAppStorage(key, fallback = null) {
    try {
        const val = localStorage.getItem(APP_STORAGE_PREFIX + key);
        return val !== null ? val : fallback;
    } catch (e) {
        return fallback;
    }
}

function setAppStorage(key, val) {
    try {
        localStorage.setItem(APP_STORAGE_PREFIX + key, String(val));
    } catch (e) {}
}

function removeAppStorage(key) {
    try {
        localStorage.removeItem(APP_STORAGE_PREFIX + key);
    } catch (e) {}
}

function isNativeCapacitorApp() {
    return Boolean(
        typeof window !== "undefined" &&
        window.Capacitor &&
        typeof window.Capacitor.isNativePlatform === "function" &&
        window.Capacitor.isNativePlatform()
    );
}

function getCapacitorPlugins() {
    if (typeof window !== "undefined" && window.Capacitor && window.Capacitor.Plugins) {
        return window.Capacitor.Plugins;
    }
    return {};
}

// ============================================================================
// 2. 엄격한 3단계 양의 화이트리스트 보드 검증 (`STK_` 및 서브보드 `STK_...__2`)
// ============================================================================
function extractBoardGroupCode(boardId) {
    return String(boardId || "")
        .trim()
        .toUpperCase()
        .replace(/__[1-9][0-9]*$/, "");
}

function isUniversalStickerBoard(b) {
    if (!b) return false;
    const idStr = String(typeof b === "string" ? b : (b.id || "")).trim().toUpperCase();
    if (!idStr || idStr.length > 36) return false;

    // 1단계 (배제): 기존의 모든 타 앱 접두사 및 테스트/전용 보드 즉각 차단
    if (
        idStr === "0427" ||
        idStr === "1" ||
        idStr === "DEFAULT" ||
        idStr === "TEST-COSMIC-BOARD" ||
        idStr.startsWith("BON_WOOK") ||
        idStr.startsWith("MOON") ||
        idStr.startsWith("LUNAR") ||
        idStr.includes("COSMIC") ||
        idStr.startsWith("CAT") ||
        idStr.includes("KITTY") ||
        idStr.includes("MEOW") ||
        idStr.startsWith("GUN") ||
        idStr.startsWith("CHAEDO") ||
        idStr.includes("VEGE") ||
        idStr.startsWith("FISH") ||
        idStr.startsWith("TEST_") ||
        idStr.startsWith("TEST-")
    ) {
        return false;
    }

    // 2단계 (양의 화이트리스트): `STK_코드` 및 기존 코드 내 서브보드 `STK_코드__2` 허용
    if (/^STK_(?:[1-9][0-9]*|[A-Z0-9]*[A-Z][A-Z0-9]*)(?:__[1-9][0-9]*)?$/.test(idStr)) {
        return true;
    }

    // 3단계 (기본 폴백): 무조건 차단
    return false;
}

function normalizeStickerBoardCode(rawCode) {
    const cleaned = String(rawCode || "")
        .trim()
        .toUpperCase()
        .replace(/\s+/g, "");
    if (!cleaned) return "";

    if (
        /^(0427|DEFAULT|TEST-COSMIC-BOARD)$/.test(cleaned) ||
        /^(BON_WOOK|MOON|LUNAR|COSMIC|CAT|KITTY|MEOW|GUN|CHAEDO|VEGE|FISH|TEST[_-])/.test(cleaned)
    ) {
        return cleaned;
    }

    if (cleaned.startsWith("STK_")) {
        return cleaned;
    }

    const stripped = cleaned.replace(/^STK[-_]?/, "").replace(/[^A-Z0-9]/g, "");
    if (!stripped) return "";
    if (/^[0-9]+$/.test(stripped)) {
        const num = parseInt(stripped, 10);
        return num >= 1 ? `STK_${num}` : cleaned;
    }
    return `STK_${stripped.slice(0, 20)}`;
}

function generateRandomStickerBoardCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let suffix = "";
    const randomValues = new Uint8Array(6);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
        crypto.getRandomValues(randomValues);
        for (let i = 0; i < 6; i++) {
            suffix += chars[randomValues[i] % chars.length];
        }
    } else {
        for (let i = 0; i < 6; i++) {
            suffix += chars[Math.floor(Math.random() * chars.length)];
        }
    }
    if (!/[A-Z]/.test(suffix)) {
        suffix = "S" + suffix.slice(1);
    }
    return `STK_${suffix}`;
}

// ============================================================================
// 3. 색조(H) · 채도(S) · 값(V) 0 ~ 255 정밀 변환 엔진 (요구사항 3)
// ============================================================================
function clampByte255(val) {
    const n = Number(val);
    if (Number.isNaN(n)) return 0;
    return Math.max(0, Math.min(255, Math.round(n)));
}

function hexToRgb(hex) {
    const clean = String(hex || DEFAULT_THEME_HEX).replace("#", "").trim();
    const valid = /^[0-9A-Fa-f]{6}$/.test(clean) ? clean : "4F46E5";
    const num = parseInt(valid, 16);
    return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function rgbToHex(r, g, b) {
    return (
        "#" +
        [clampByte255(r), clampByte255(g), clampByte255(b)]
            .map((v) => v.toString(16).padStart(2, "0"))
            .join("")
            .toUpperCase()
    );
}

function hexToHsv255(hex) {
    const { r, g, b } = hexToRgb(hex);
    const rf = r / 255;
    const gf = g / 255;
    const bf = b / 255;

    const max = Math.max(rf, gf, bf);
    const min = Math.min(rf, gf, bf);
    const delta = max - min;

    let hDeg = 0;
    if (delta > 0) {
        if (max === rf) {
            hDeg = 60 * (((gf - bf) / delta) % 6);
        } else if (max === gf) {
            hDeg = 60 * ((bf - rf) / delta + 2);
        } else {
            hDeg = 60 * ((rf - gf) / delta + 4);
        }
    }
    if (hDeg < 0) hDeg += 360;

    const s = max === 0 ? 0 : delta / max;
    const v = max;

    return {
        h: clampByte255((hDeg / 360) * 255),
        s: clampByte255(s * 255),
        v: clampByte255(v * 255)
    };
}

function hsv255ToRgb(h255, s255, v255) {
    const h = (clampByte255(h255) / 255) * 360;
    const s = clampByte255(s255) / 255;
    const v = clampByte255(v255) / 255;

    const hNorm = ((h % 360) + 360) % 360;
    const c = v * s;
    const x = c * (1 - Math.abs(((hNorm / 60) % 2) - 1));
    const m = v - c;

    let rf = 0;
    let gf = 0;
    let bf = 0;

    if (hNorm < 60) {
        rf = c; gf = x; bf = 0;
    } else if (hNorm < 120) {
        rf = x; gf = c; bf = 0;
    } else if (hNorm < 180) {
        rf = 0; gf = c; bf = x;
    } else if (hNorm < 240) {
        rf = 0; gf = x; bf = c;
    } else if (hNorm < 300) {
        rf = x; gf = 0; bf = c;
    } else {
        rf = c; gf = 0; bf = x;
    }

    return {
        r: clampByte255((rf + m) * 255),
        g: clampByte255((gf + m) * 255),
        b: clampByte255((bf + m) * 255)
    };
}

function hsv255ToHex(h255, s255, v255) {
    const { r, g, b } = hsv255ToRgb(h255, s255, v255);
    return rgbToHex(r, g, b);
}

// ============================================================================
// 4. 런타임 설정 로드 및 운영 DB / Secret Key 격리 가드
// ============================================================================
function loadRuntimeConfig() {
    const raw = (typeof window !== "undefined" && window.__PRAISE_STICKER_CONFIG__) || {};
    const environment = String(raw.environment || "local").trim().toLowerCase();
    const supabaseUrl = String(raw.supabaseUrl || "").trim();
    const supabasePublishableKey = String(raw.supabasePublishableKey || "").trim();
    const publicShareUrl = String(
        raw.publicShareUrl || "https://yyyuuqq-git.github.io/Test_Sticker/"
    ).trim();

    if (environment === "production") {
        console.error("[Isolation Guard] TEST_Stickers 앱은 production 모드로 실행할 수 없습니다.");
        return { environment: "local", supabaseUrl: "", supabasePublishableKey: "", publicShareUrl };
    }

    for (const prodRef of PROTECTED_PRODUCTION_REFS) {
        if (supabaseUrl.toLowerCase().includes(prodRef)) {
            console.error(`[Isolation Guard] 운영 Supabase 프로젝트(${prodRef}) 연결이 차단되었습니다.`);
            return { environment: "local", supabaseUrl: "", supabasePublishableKey: "", publicShareUrl };
        }
    }

    if (supabasePublishableKey.startsWith("sb_secret_") || supabasePublishableKey.includes("service_role")) {
        console.error("[Security Guard] 클라이언트 설정에 service_role 또는 sb_secret 키를 사용할 수 없습니다.");
        return { environment: "local", supabaseUrl: "", supabasePublishableKey: "", publicShareUrl };
    }

    return { environment, supabaseUrl, supabasePublishableKey, publicShareUrl };
}

const RUNTIME_CONFIG = loadRuntimeConfig();
const SUPABASE_URL = RUNTIME_CONFIG.supabaseUrl;
const SUPABASE_PUBLISHABLE_KEY = RUNTIME_CONFIG.supabasePublishableKey;
const PUBLIC_WEB_SHARE_URL = RUNTIME_CONFIG.publicShareUrl;

let supabaseClient = null;
let isLocalMode = RUNTIME_CONFIG.environment === "local" || !SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY;

// ============================================================================
// 5. 공유 코드 그룹 단위 편집 세션 토큰 관리 (APK 재시작 및 서브보드 간 유지)
// ============================================================================
function readStoredTokenByKey(exactId) {
    const sessionKey = `${APP_STORAGE_PREFIX}editor_token_${exactId}`;
    const durableKey = `editor_session_${exactId}`;
    try {
        const durableRaw = getAppStorage(durableKey, null);
        if (durableRaw) {
            const parsed = JSON.parse(durableRaw);
            if (parsed && typeof parsed.token === "string" && parsed.token.length >= 16) {
                if (parsed.expiresAt) {
                    const expMs = Date.parse(parsed.expiresAt);
                    if (!Number.isNaN(expMs) && expMs <= Date.now()) {
                        removeAppStorage(durableKey);
                        if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(sessionKey);
                        return null;
                    }
                }
                return parsed.token;
            }
        }
    } catch (e) {}

    try {
        return (typeof sessionStorage !== "undefined" && sessionStorage.getItem(sessionKey)) || null;
    } catch (e) {
        return null;
    }
}

function getEditorSessionToken(boardId) {
    if (!boardId) return null;
    const normalizedId = String(boardId).trim().toUpperCase();
    const groupCode = extractBoardGroupCode(normalizedId);
    return readStoredTokenByKey(normalizedId) || (groupCode !== normalizedId ? readStoredTokenByKey(groupCode) : null);
}

function setEditorSessionToken(boardId, token, expiresAt = null) {
    if (!boardId) return;
    const normalizedId = String(boardId).trim().toUpperCase();
    const groupCode = extractBoardGroupCode(normalizedId);
    const targets = groupCode !== normalizedId ? [normalizedId, groupCode] : [groupCode];

    for (const targetId of targets) {
        const sessionKey = `${APP_STORAGE_PREFIX}editor_token_${targetId}`;
        const durableKey = `editor_session_${targetId}`;

        try {
            if (typeof sessionStorage !== "undefined") {
                if (token) sessionStorage.setItem(sessionKey, String(token));
                else sessionStorage.removeItem(sessionKey);
            }
        } catch (e) {}

        try {
            if (token) {
                const effectiveExpiry = expiresAt || new Date(Date.now() + 7200 * 1000).toISOString();
                setAppStorage(
                    durableKey,
                    JSON.stringify({ token: String(token), expiresAt: String(effectiveExpiry) })
                );
            } else {
                removeAppStorage(durableKey);
            }
        } catch (e) {}
    }
}

function resolveEffectiveEditorMode(boardId) {
    if (!boardId) return false;
    const storedFlag = getAppStorage("is_editor") === "true";
    if (!storedFlag) return false;
    if (!isLocalMode && supabaseClient) {
        return Boolean(getEditorSessionToken(boardId));
    }
    return true;
}

// 앱 전역 상태
let currentBoardId = null;
let currentGroupCode = null;
let currentBoard = null;
let currentGroupBoards = [];
let currentStickers = [];
let currentCustomStickers = [];
let isEditorMode = false;
let activeFcmDeviceToken = getAppStorage("fcm_device_token") || null;
let realtimeChannel = null;
let lastHardwareBackPressAt = 0;

// 모달 및 작업 상태
let attachTargetSlotIndex = null;
let selectedPickerItem = { kind: "default", type: 0, customId: null, imageUrl: null };
let detailTargetSticker = null;
let replaceTargetCustomStickerId = null;
let pendingPostPinAction = null;

// 색상 모달 상태 (프리셋 + 맞춤 설정 HSV 0~255)
let selectedPaletteColor = DEFAULT_THEME_HEX;
let customHsvState = hexToHsv255(DEFAULT_THEME_HEX);

if (!isLocalMode && typeof window !== "undefined") {
    try {
        if (!window.supabase) {
            throw new Error("내장 Supabase 라이브러리가 로드되지 않았습니다.");
        }
        const baseFetch = window.fetch.bind(window);
        supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
            global: {
                headers: { "x-app-namespace": APP_NAMESPACE },
                fetch: (url, options = {}) => {
                    const headers = new Headers(options.headers || {});
                    headers.set("x-app-namespace", APP_NAMESPACE);
                    const activeToken = getEditorSessionToken(currentBoardId || currentGroupCode);
                    if (activeToken && !headers.has("x-editor-token")) {
                        headers.set("x-editor-token", activeToken);
                    }
                    return baseFetch(url, { ...options, headers });
                }
            }
        });
    } catch (e) {
        console.error("Supabase 초기화 실패, 오프라인 로컬 모드로 전환합니다.", e);
        isLocalMode = true;
    }
}

// ============================================================================
// 6. 특정 테마 없는 깔끔한 범용 기본 스티커 8종 (SVG 벡터 스탬프)
// ============================================================================
const DEFAULT_STICKERS = [
    { id: 0, name: "골드 스타" },
    { id: 1, name: "하트 스탬프" },
    { id: 2, name: "행운 클로버" },
    { id: 3, name: "최고예요" },
    { id: 4, name: "반짝 보석" },
    { id: 5, name: "골드 트로피" },
    { id: 6, name: "해피 스마일" },
    { id: 7, name: "참 잘했어요" }
];

function getDefaultStickerSvg(typeId) {
    switch (Number(typeId)) {
        case 0:
            return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
                <circle cx="50" cy="50" r="45" fill="#FEF3C7" stroke="#F59E0B" stroke-width="3"/>
                <polygon points="50,18 59,38 81,40 64,55 69,77 50,65 31,77 36,55 19,40 41,38" fill="#F59E0B" stroke="#D97706" stroke-width="2" stroke-linejoin="round"/>
                <circle cx="44" cy="40" r="3" fill="#FFFBEB" opacity="0.8"/>
            </svg>`;
        case 1:
            return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
                <circle cx="50" cy="50" r="45" fill="#FFE4E6" stroke="#F43F5E" stroke-width="3"/>
                <path d="M50 76 C24 58 20 39 31 29 C40 21 48 28 50 34 C52 28 60 21 69 29 C80 39 76 58 50 76 Z" fill="#F43F5E"/>
                <ellipse cx="38" cy="37" rx="5" ry="3" transform="rotate(-30 38 37)" fill="#FFFFFF" opacity="0.65"/>
            </svg>`;
        case 2:
            return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
                <circle cx="50" cy="50" r="45" fill="#DCFCE7" stroke="#10B981" stroke-width="3"/>
                <circle cx="40" cy="39" r="13" fill="#10B981"/>
                <circle cx="60" cy="39" r="13" fill="#10B981"/>
                <circle cx="40" cy="58" r="13" fill="#059669"/>
                <circle cx="60" cy="58" r="13" fill="#059669"/>
                <path d="M50 58 Q52 74 58 80" stroke="#047857" stroke-width="4" stroke-linecap="round" fill="none"/>
            </svg>`;
        case 3:
            return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
                <circle cx="50" cy="50" r="45" fill="#E0F2FE" stroke="#0284C7" stroke-width="3"/>
                <circle cx="50" cy="50" r="30" fill="#0284C7"/>
                <polyline points="35,51 46,62 66,39" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>`;
        case 4:
            return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
                <circle cx="50" cy="50" r="45" fill="#F3E8FF" stroke="#8B5CF6" stroke-width="3"/>
                <polygon points="33,30 67,30 79,45 50,77 21,45" fill="#8B5CF6"/>
                <polygon points="33,30 67,30 58,45 42,45" fill="#C4B5FD"/>
                <polygon points="42,45 58,45 50,77" fill="#A78BFA"/>
            </svg>`;
        case 5:
            return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
                <circle cx="50" cy="50" r="45" fill="#FEF9C3" stroke="#CA8A04" stroke-width="3"/>
                <path d="M33 27 H67 V45 C67 56 59 63 50 63 C41 63 33 56 33 45 Z" fill="#EAB308"/>
                <path d="M33 32 H24 C24 44 29 49 34 49" fill="none" stroke="#CA8A04" stroke-width="4" stroke-linecap="round"/>
                <path d="M67 32 H76 C76 44 71 49 66 49" fill="none" stroke="#CA8A04" stroke-width="4" stroke-linecap="round"/>
                <rect x="45" y="62" width="10" height="11" fill="#CA8A04"/>
                <rect x="35" y="73" width="30" height="6" rx="3" fill="#A16207"/>
            </svg>`;
        case 6:
            return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
                <circle cx="50" cy="50" r="45" fill="#FEF08A" stroke="#EAB308" stroke-width="3"/>
                <circle cx="37" cy="43" r="5" fill="#713F12"/>
                <circle cx="63" cy="43" r="5" fill="#713F12"/>
                <path d="M34 58 Q50 73 66 58" fill="none" stroke="#713F12" stroke-width="5" stroke-linecap="round"/>
                <circle cx="28" cy="53" r="5" fill="#F97316" opacity="0.35"/>
                <circle cx="72" cy="53" r="5" fill="#F97316" opacity="0.35"/>
            </svg>`;
        case 7:
        default:
            return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
                <circle cx="50" cy="50" r="45" fill="#FFF1F2" stroke="#E11D48" stroke-width="3" stroke-dasharray="6 3"/>
                <circle cx="50" cy="50" r="33" fill="none" stroke="#E11D48" stroke-width="2"/>
                <text x="50" y="47" text-anchor="middle" fill="#E11D48" font-size="14" font-weight="bold" font-family="sans-serif">참</text>
                <text x="50" y="64" text-anchor="middle" fill="#E11D48" font-size="13" font-weight="bold" font-family="sans-serif">잘했어요</text>
            </svg>`;
    }
}

function escapeHtml(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function escapeHtmlAttr(str) {
    return escapeHtml(str);
}

function renderStickerVisualHtml(stickerObj) {
    if (!stickerObj) return getDefaultStickerSvg(0);
    const linkedCustom = stickerObj.custom_sticker_id
        ? currentCustomStickers.find((c) => c.id === stickerObj.custom_sticker_id)
        : null;
    const customUrl = (linkedCustom && linkedCustom.image_url) || stickerObj.custom_image_url || null;

    if ((Number(stickerObj.sticker_type) === 100 || customUrl) && customUrl) {
        return `<img src="${escapeHtmlAttr(customUrl)}" alt="커스텀 스티커" class="slot-custom-img" loading="lazy">`;
    }
    return getDefaultStickerSvg(stickerObj.sticker_type || 0);
}

// ============================================================================
// 7. 기본 대표 스티커 선호 설정 (요구사항 2)
// ============================================================================
function getPreferredStickerForBoard(board) {
    const labels = (board && typeof board.custom_labels === "object" && board.custom_labels) || {};
    if (labels.preferred_sticker && typeof labels.preferred_sticker === "object") {
        const pref = labels.preferred_sticker;
        if (pref.kind === "custom" && pref.customId) {
            const found = currentCustomStickers.find((c) => c.id === pref.customId);
            if (found) {
                return { kind: "custom", type: 100, customId: found.id, imageUrl: found.image_url };
            }
        }
        if (pref.kind === "default" && typeof pref.type === "number") {
            return { kind: "default", type: pref.type, customId: null, imageUrl: null };
        }
    }

    const localRaw = getAppStorage(`preferred_sticker_${currentBoardId}`, null);
    if (localRaw) {
        try {
            const parsed = JSON.parse(localRaw);
            if (parsed.kind === "custom" && parsed.customId) {
                const found = currentCustomStickers.find((c) => c.id === parsed.customId);
                if (found) {
                    return { kind: "custom", type: 100, customId: found.id, imageUrl: found.image_url };
                }
            }
            if (parsed.kind === "default") {
                return { kind: "default", type: Number(parsed.type || 0), customId: null, imageUrl: null };
            }
        } catch (e) {}
    }

    return { kind: "default", type: 0, customId: null, imageUrl: null };
}

async function savePreferredStickerForBoard(prefObj) {
    if (!currentBoardId || !currentBoard) return;
    const cleanPref = prefObj.kind === "custom"
        ? { kind: "custom", customId: prefObj.customId }
        : { kind: "default", type: Number(prefObj.type || 0) };

    setAppStorage(`preferred_sticker_${currentBoardId}`, JSON.stringify(cleanPref));

    const nextLabels = {
        ...((typeof currentBoard.custom_labels === "object" && currentBoard.custom_labels) || {}),
        preferred_sticker: cleanPref
    };
    currentBoard.custom_labels = nextLabels;

    if (isEditorMode) {
        try {
            await apiUpdateBoardSettings(currentBoardId, { custom_labels: nextLabels });
        } catch (e) {}
    }
}

// ============================================================================
// 8. 클라이언트 이미지 리사이즈/압축 (갤러리 사진 -> 256x256 스티커 최적화)
// ============================================================================
function compressImageFileToStickerDataUrl(file) {
    return new Promise((resolve, reject) => {
        if (!file || !file.type || !file.type.startsWith("image/")) {
            reject(new Error("이미지 파일만 선택할 수 있습니다."));
            return;
        }

        const reader = new FileReader();
        reader.onerror = () => reject(new Error("이미지 파일을 읽지 못했습니다."));
        reader.onload = () => {
            const img = new Image();
            img.onerror = () => reject(new Error("손상되었거나 지원하지 않는 이미지입니다."));
            img.onload = () => {
                const TARGET = 256;
                const canvas = document.createElement("canvas");
                canvas.width = TARGET;
                canvas.height = TARGET;
                const ctx = canvas.getContext("2d");
                if (!ctx) {
                    reject(new Error("Canvas 그래픽 컨텍스트를 열 수 없습니다."));
                    return;
                }

                const minSide = Math.min(img.width, img.height);
                const sx = Math.max(0, (img.width - minSide) / 2);
                const sy = Math.max(0, (img.height - minSide) / 2);

                ctx.clearRect(0, 0, TARGET, TARGET);
                ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, TARGET, TARGET);

                let mimeType = "image/webp";
                let dataUrl = canvas.toDataURL("image/webp", 0.85);
                if (!dataUrl.startsWith("data:image/webp")) {
                    mimeType = "image/png";
                    dataUrl = canvas.toDataURL("image/png");
                }
                resolve({ dataUrl, mimeType });
            };
            img.src = String(reader.result);
        };
        reader.readAsDataURL(file);
    });
}

// ============================================================================
// 9. 등록된 공유 코드 및 스티커판 로컬 목록 관리
// ============================================================================
function getRegisteredBoards() {
    try {
        const raw = getAppStorage("registered_boards", "[]");
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((b) => b && isUniversalStickerBoard(b.id));
    } catch (e) {
        return [];
    }
}

function saveRegisteredBoard(board) {
    if (!board || !isUniversalStickerBoard(board.id)) return;
    const list = getRegisteredBoards();
    const idx = list.findIndex((item) => item.id === board.id);
    const entry = {
        id: board.id,
        group_code: board.group_code || extractBoardGroupCode(board.id),
        title: board.title || "칭찬 스티커판",
        updated_at: new Date().toISOString()
    };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    setAppStorage("registered_boards", JSON.stringify(list));
}

function removeRegisteredBoard(boardId) {
    const clean = String(boardId || "").trim().toUpperCase();
    const list = getRegisteredBoards().filter((b) => b.id !== clean);
    setAppStorage("registered_boards", JSON.stringify(list));
}

// ============================================================================
// 10. 데이터베이스 / 로컬 스토리지 API 계층 (이중 화이트리스트 방어 가드)
// ============================================================================
async function apiGetBoard(boardId) {
    const normalized = String(boardId || "").trim().toUpperCase();
    if (!isUniversalStickerBoard(normalized)) return null;

    if (isLocalMode || !supabaseClient) {
        const raw = getAppStorage(`board_${normalized}`);
        if (!raw) return null;
        try {
            const parsed = JSON.parse(raw);
            return isUniversalStickerBoard(parsed) ? parsed : null;
        } catch (e) {
            return null;
        }
    }

    try {
        const { data, error } = await supabaseClient
            .from("praise_boards")
            .select("*")
            .eq("id", normalized)
            .eq("app_namespace", APP_NAMESPACE)
            .eq("is_archived", false)
            .maybeSingle();
        if (error) throw error;
        if (!data || !isUniversalStickerBoard(data)) return null;
        setAppStorage(`board_${normalized}`, JSON.stringify(data));
        return data;
    } catch (e) {
        const cached = getAppStorage(`board_${normalized}`);
        return cached ? JSON.parse(cached) : null;
    }
}

async function apiGetBoardsByGroupCode(groupCodeRaw) {
    const groupCode = extractBoardGroupCode(normalizeStickerBoardCode(groupCodeRaw));
    if (!isUniversalStickerBoard(groupCode)) return [];

    const collectLocalGroupBoards = () => {
        const boards = [];
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && k.startsWith(`${APP_STORAGE_PREFIX}board_STK_`)) {
                    const parsed = JSON.parse(localStorage.getItem(k));
                    if (
                        parsed &&
                        isUniversalStickerBoard(parsed.id) &&
                        extractBoardGroupCode(parsed.id) === groupCode
                    ) {
                        boards.push(parsed);
                    }
                }
            }
        } catch (e) {}
        boards.sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
        return boards;
    };

    if (isLocalMode || !supabaseClient) {
        return collectLocalGroupBoards();
    }

    try {
        const { data, error } = await supabaseClient
            .from("praise_boards")
            .select("*")
            .eq("app_namespace", APP_NAMESPACE)
            .eq("group_code", groupCode)
            .eq("is_archived", false)
            .order("created_at", { ascending: true });
        if (error) throw error;
        const valid = (data || []).filter((b) => isUniversalStickerBoard(b));
        for (const b of valid) {
            setAppStorage(`board_${b.id}`, JSON.stringify(b));
            saveRegisteredBoard(b);
        }
        return valid;
    } catch (e) {
        return collectLocalGroupBoards();
    }
}

async function apiCreateBoardWithPin({ boardId, title, pin, targetCount, rewardText, themeColor }) {
    const cleanId = extractBoardGroupCode(normalizeStickerBoardCode(boardId));
    if (!isUniversalStickerBoard(cleanId)) {
        throw new Error("유효하지 않은 공유 코드 형식입니다. (예: STK_1)");
    }

    const nowIso = new Date().toISOString();
    const boardRecord = {
        id: cleanId,
        group_code: cleanId,
        app_namespace: APP_NAMESPACE,
        title: String(title || "우리의 칭찬 스티커판").trim(),
        app_title: getAppStorage("global_app_title") || "칭찬 스티커판",
        target_count: Math.min(Math.max(Number(targetCount) || 30, 1), 100),
        reward_text: String(rewardText || "").trim(),
        theme_color: (themeColor || DEFAULT_THEME_HEX).toUpperCase(),
        reader_role_name: "조회 모드 (보기 전용)",
        editor_role_name: "편집 모드 (스티커 부착)",
        custom_labels: {},
        created_at: nowIso,
        updated_at: nowIso
    };

    if (isLocalMode || !supabaseClient) {
        if (getAppStorage(`board_${cleanId}`)) {
            throw new Error("이미 사용 중인 공유 코드입니다. 랜덤 버튼으로 다른 코드를 만들어 주세요.");
        }
        setAppStorage(`board_${cleanId}`, JSON.stringify(boardRecord));
        setAppStorage(`board_pin_${cleanId}`, pin);
        return boardRecord;
    }

    const { data, error } = await supabaseClient.rpc("create_board_with_pin", {
        p_board_id: cleanId,
        p_title: boardRecord.title,
        p_pin: pin,
        p_target_count: boardRecord.target_count,
        p_reward_text: boardRecord.reward_text,
        p_theme_color: boardRecord.theme_color,
        p_reader_role_name: boardRecord.reader_role_name,
        p_editor_role_name: boardRecord.editor_role_name
    });

    if (error) {
        if (String(error.code) === "23505" || String(error.message || "").includes("duplicate")) {
            throw new Error("이미 존재하는 공유 코드입니다. 랜덤 버튼으로 새 코드를 생성해 주세요.");
        }
        throw new Error(error.message || "스티커판 생성에 실패했습니다.");
    }

    if (data && data.editor_token) {
        setEditorSessionToken(cleanId, data.editor_token, data.expires_at || null);
    }

    const createdBoard = (data && data.board) ? data.board : boardRecord;
    setAppStorage(`board_${cleanId}`, JSON.stringify(createdBoard));
    return createdBoard;
}

// 요구사항 1: 새로운 코드를 생성하지 않고 기존 코드(group_code) 안에 새 스티커판 추가!
async function apiCreateSubBoardUnderExistingCode({ groupCode, title, targetCount, rewardText, themeColor }) {
    const cleanGroup = extractBoardGroupCode(normalizeStickerBoardCode(groupCode));
    if (!isUniversalStickerBoard(cleanGroup)) {
        throw new Error("유효하지 않은 기존 공유 코드입니다.");
    }

    const cleanTitle = String(title || "새로운 칭찬 스티커판").trim();
    const cleanTarget = Math.min(Math.max(Number(targetCount) || 30, 1), 100);
    const cleanReward = String(rewardText || "").trim();
    const cleanTheme = (themeColor || (currentBoard && currentBoard.theme_color) || DEFAULT_THEME_HEX).toUpperCase();

    if (isLocalMode || !supabaseClient) {
        const siblings = await apiGetBoardsByGroupCode(cleanGroup);
        let maxSeq = 1;
        for (const sb of siblings) {
            const m = String(sb.id).match(/__([1-9][0-9]*)$/);
            if (m) {
                const n = parseInt(m[1], 10);
                if (n > maxSeq) maxSeq = n;
            }
        }
        const newId = `${cleanGroup}__${maxSeq + 1}`;
        const nowIso = new Date().toISOString();
        const baseBoard = siblings[0] || currentBoard || {};
        const created = {
            id: newId,
            group_code: cleanGroup,
            app_namespace: APP_NAMESPACE,
            title: cleanTitle,
            app_title: baseBoard.app_title || getAppStorage("global_app_title") || "칭찬 스티커판",
            target_count: cleanTarget,
            reward_text: cleanReward,
            theme_color: cleanTheme,
            reader_role_name: baseBoard.reader_role_name || "조회 모드 (보기 전용)",
            editor_role_name: baseBoard.editor_role_name || "편집 모드 (스티커 부착)",
            custom_labels: baseBoard.custom_labels || {},
            created_at: nowIso,
            updated_at: nowIso
        };
        setAppStorage(`board_${newId}`, JSON.stringify(created));
        const existingPin = getAppStorage(`board_pin_${cleanGroup}`) || "1234";
        setAppStorage(`board_pin_${newId}`, existingPin);
        return created;
    }

    const editorToken = getEditorSessionToken(cleanGroup);
    if (!editorToken) {
        throw new Error("새 스티커판을 추가하려면 편집 모드 PIN 인증이 필요합니다.");
    }

    const { data, error } = await supabaseClient.rpc("create_sub_board_under_code", {
        p_group_code: cleanGroup,
        p_title: cleanTitle,
        p_target_count: cleanTarget,
        p_reward_text: cleanReward,
        p_theme_color: cleanTheme,
        p_editor_token: editorToken
    });

    if (error || !data?.board) {
        throw new Error(error?.message || "새 스티커판 추가에 실패했습니다.");
    }

    setAppStorage(`board_${data.board.id}`, JSON.stringify(data.board));
    return data.board;
}

async function apiUpdateBoardSettings(boardId, patch) {
    if (!isUniversalStickerBoard(boardId)) return false;
    const existing = (await apiGetBoard(boardId)) || currentBoard;
    if (!existing) return false;

    const merged = {
        ...existing,
        ...patch,
        id: boardId,
        updated_at: new Date().toISOString()
    };

    if (isLocalMode || !supabaseClient) {
        setAppStorage(`board_${boardId}`, JSON.stringify(merged));
        return true;
    }

    const updatePayload = {
        title: merged.title,
        app_title: merged.app_title || null,
        target_count: merged.target_count,
        reward_text: merged.reward_text,
        theme_color: merged.theme_color,
        reader_role_name: merged.reader_role_name,
        editor_role_name: merged.editor_role_name,
        custom_labels: merged.custom_labels || {}
    };

    const { error } = await supabaseClient
        .from("praise_boards")
        .update(updatePayload)
        .eq("id", boardId)
        .eq("app_namespace", APP_NAMESPACE);

    if (error) throw error;
    setAppStorage(`board_${boardId}`, JSON.stringify(merged));
    return true;
}

async function apiDeleteBoard(boardId) {
    if (!isUniversalStickerBoard(boardId)) return false;

    if (!isLocalMode && supabaseClient) {
        const editorToken = getEditorSessionToken(boardId);
        const { data: confirmData, error: issueErr } = await supabaseClient.rpc(
            "issue_board_delete_confirmation",
            {
                p_board_id: boardId,
                p_editor_token: editorToken
            }
        );
        if (issueErr || !confirmData?.confirm_token) {
            throw new Error(issueErr?.message || "삭제 확인 토큰 발급 실패 (편집 모드 인증을 확인해 주세요)");
        }
        const { error: delErr } = await supabaseClient.rpc("delete_board_confirmed", {
            p_board_id: boardId,
            p_confirm_token: confirmData.confirm_token
        });
        if (delErr) throw new Error(delErr.message || "스티커판 삭제에 실패했습니다.");
    }

    removeAppStorage(`board_${boardId}`);
    removeAppStorage(`board_pin_${boardId}`);
    removeAppStorage(`stickers_${boardId}`);
    removeRegisteredBoard(boardId);
    return true;
}

async function apiGetStickers(boardId) {
    if (!isUniversalStickerBoard(boardId)) return [];
    if (isLocalMode || !supabaseClient) {
        const raw = getAppStorage(`stickers_${boardId}`, "[]");
        try {
            return JSON.parse(raw) || [];
        } catch (e) {
            return [];
        }
    }

    try {
        const { data, error } = await supabaseClient
            .from("praise_stickers")
            .select("*")
            .eq("board_id", boardId)
            .order("sticker_index", { ascending: true });
        if (error) throw error;
        setAppStorage(`stickers_${boardId}`, JSON.stringify(data || []));
        return data || [];
    } catch (e) {
        const raw = getAppStorage(`stickers_${boardId}`, "[]");
        return JSON.parse(raw) || [];
    }
}

async function apiGetCustomStickers(boardId) {
    if (!isUniversalStickerBoard(boardId)) return [];
    const groupCode = extractBoardGroupCode(boardId);

    if (isLocalMode || !supabaseClient) {
        const raw = getAppStorage(`custom_stickers_${groupCode}`, null) || getAppStorage(`custom_stickers_${boardId}`, "[]");
        try {
            return JSON.parse(raw) || [];
        } catch (e) {
            return [];
        }
    }

    try {
        const siblingIds = currentGroupBoards.length > 0
            ? currentGroupBoards.map((b) => b.id)
            : [boardId, groupCode];
        const uniqueIds = Array.from(new Set([...siblingIds, boardId, groupCode]));

        const { data, error } = await supabaseClient
            .from("board_custom_stickers")
            .select("*")
            .in("board_id", uniqueIds)
            .eq("app_namespace", APP_NAMESPACE)
            .order("sort_order", { ascending: true })
            .order("created_at", { ascending: true });
        if (error) throw error;
        setAppStorage(`custom_stickers_${groupCode}`, JSON.stringify(data || []));
        return data || [];
    } catch (e) {
        const raw = getAppStorage(`custom_stickers_${groupCode}`, "[]");
        return JSON.parse(raw) || [];
    }
}

async function apiUploadCustomSticker(boardId, file, labelText = "내 스티커") {
    if (!isUniversalStickerBoard(boardId)) throw new Error("유효하지 않은 보드입니다.");
    const groupCode = extractBoardGroupCode(boardId);
    const { dataUrl, mimeType } = await compressImageFileToStickerDataUrl(file);
    const cleanLabel = String(labelText || file.name.replace(/\.[^.]+$/, "") || "내 스티커")
        .trim()
        .slice(0, 30) || "내 스티커";

    if (isLocalMode || !supabaseClient) {
        const list = await apiGetCustomStickers(boardId);
        const localEntry = {
            id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            board_id: boardId,
            app_namespace: APP_NAMESPACE,
            label: cleanLabel,
            image_url: dataUrl,
            mime_type: mimeType,
            created_at: new Date().toISOString()
        };
        list.push(localEntry);
        setAppStorage(`custom_stickers_${groupCode}`, JSON.stringify(list));
        return localEntry;
    }

    const editorToken = getEditorSessionToken(boardId);
    if (!editorToken) {
        throw new Error("편집 모드 인증이 만료되었습니다. 다시 PIN을 입력해 주세요.");
    }

    const { data, error } = await supabaseClient.functions.invoke("manage-custom-sticker", {
        body: {
            action: "upload",
            boardId,
            appNamespace: APP_NAMESPACE,
            label: cleanLabel,
            mimeType,
            imageData: dataUrl
        },
        headers: {
            "x-app-namespace": APP_NAMESPACE,
            "x-editor-token": editorToken
        }
    });

    if (error || !data?.ok || !data?.sticker) {
        throw new Error(data?.error || error?.message || "커스텀 스티커 업로드에 실패했습니다.");
    }
    return data.sticker;
}

// 요구사항 2: 설정에서 기존 사용자 지정 스티커의 이미지 및 이름 변경!
async function apiReplaceCustomSticker(boardId, customStickerId, { file = null, label = undefined }) {
    if (!isUniversalStickerBoard(boardId) || !customStickerId) {
        throw new Error("변경할 스티커 정보가 올바르지 않습니다.");
    }
    const groupCode = extractBoardGroupCode(boardId);

    let compressed = null;
    if (file) {
        compressed = await compressImageFileToStickerDataUrl(file);
    }

    if (isLocalMode || !supabaseClient) {
        const list = await apiGetCustomStickers(boardId);
        const found = list.find((c) => c.id === customStickerId);
        if (!found) throw new Error("변경할 스티커를 찾지 못했습니다.");
        if (label !== undefined) {
            found.label = String(label).trim().slice(0, 30) || found.label;
        }
        if (compressed) {
            found.image_url = compressed.dataUrl;
            found.mime_type = compressed.mimeType;
            // 이미 부착된 로컬 슬롯의 이미지도 즉시 갱신
            const siblings = await apiGetBoardsByGroupCode(groupCode);
            for (const sb of siblings) {
                const stkList = await apiGetStickers(sb.id);
                let changed = false;
                for (const s of stkList) {
                    if (s.custom_sticker_id === customStickerId) {
                        s.custom_image_url = compressed.dataUrl;
                        changed = true;
                    }
                }
                if (changed) setAppStorage(`stickers_${sb.id}`, JSON.stringify(stkList));
            }
        }
        setAppStorage(`custom_stickers_${groupCode}`, JSON.stringify(list));
        return found;
    }

    const editorToken = getEditorSessionToken(boardId);
    if (!editorToken) {
        throw new Error("편집 모드 인증이 필요합니다.");
    }

    const body = {
        action: "replace",
        boardId,
        appNamespace: APP_NAMESPACE,
        customStickerId
    };
    if (label !== undefined) body.label = String(label).trim().slice(0, 30);
    if (compressed) {
        body.imageData = compressed.dataUrl;
        body.mimeType = compressed.mimeType;
    }

    const { data, error } = await supabaseClient.functions.invoke("manage-custom-sticker", {
        body,
        headers: {
            "x-app-namespace": APP_NAMESPACE,
            "x-editor-token": editorToken
        }
    });

    if (error || !data?.ok || !data?.sticker) {
        throw new Error(data?.error || error?.message || "사용자 지정 스티커 변경에 실패했습니다.");
    }
    return data.sticker;
}

async function apiDeleteCustomSticker(boardId, customStickerId) {
    if (!isUniversalStickerBoard(boardId) || !customStickerId) return false;
    const groupCode = extractBoardGroupCode(boardId);

    if (isLocalMode || !supabaseClient) {
        const list = (await apiGetCustomStickers(boardId)).filter((c) => c.id !== customStickerId);
        setAppStorage(`custom_stickers_${groupCode}`, JSON.stringify(list));
        return true;
    }

    const editorToken = getEditorSessionToken(boardId);
    if (!editorToken) throw new Error("편집 모드 인증이 필요합니다.");

    const { data, error } = await supabaseClient.functions.invoke("manage-custom-sticker", {
        body: {
            action: "delete",
            boardId,
            appNamespace: APP_NAMESPACE,
            customStickerId
        },
        headers: {
            "x-app-namespace": APP_NAMESPACE,
            "x-editor-token": editorToken
        }
    });

    if (error || !data?.ok) {
        throw new Error(data?.error || error?.message || "커스텀 스티커 삭제에 실패했습니다.");
    }
    return true;
}

async function apiAttachSticker({ boardId, slotIndex, stickerType, customStickerId, customImageUrl, memo }) {
    if (!isUniversalStickerBoard(boardId)) return false;
    const nowIso = new Date().toISOString();
    const record = {
        board_id: boardId,
        sticker_index: slotIndex,
        sticker_type: customImageUrl ? 100 : Number(stickerType || 0),
        custom_sticker_id: customStickerId || null,
        custom_image_url: customImageUrl || null,
        memo: String(memo || "").trim(),
        updated_at: nowIso
    };

    if (isLocalMode || !supabaseClient) {
        const list = (await apiGetStickers(boardId)).filter((s) => s.sticker_index !== slotIndex);
        list.push({ ...record, created_at: nowIso });
        setAppStorage(`stickers_${boardId}`, JSON.stringify(list));
        return true;
    }

    const { error } = await supabaseClient
        .from("praise_stickers")
        .upsert(record, { onConflict: "board_id,sticker_index" });
    if (error) throw error;

    try {
        if (realtimeChannel) {
            realtimeChannel.send({
                type: "broadcast",
                event: "sticker_added",
                payload: { boardId, stickerIndex: slotIndex, timestamp: Date.now() }
            });
        }
    } catch (e) {}

    if (slotIndex !== 999) {
        dispatchFcmBoardPush(boardId, slotIndex);
    }
    return true;
}

async function apiUpdateStickerMemo(boardId, slotIndex, memo) {
    if (!isUniversalStickerBoard(boardId)) return false;
    const cleanMemo = String(memo || "").trim();
    const nowIso = new Date().toISOString();

    if (isLocalMode || !supabaseClient) {
        const list = await apiGetStickers(boardId);
        const found = list.find((s) => s.sticker_index === slotIndex);
        if (found) {
            found.memo = cleanMemo;
            found.updated_at = nowIso;
            setAppStorage(`stickers_${boardId}`, JSON.stringify(list));
        }
        return true;
    }

    const { error } = await supabaseClient
        .from("praise_stickers")
        .update({ memo: cleanMemo, updated_at: nowIso })
        .eq("board_id", boardId)
        .eq("sticker_index", slotIndex);
    if (error) throw error;
    return true;
}

async function apiRemoveSticker(boardId, slotIndex) {
    if (!isUniversalStickerBoard(boardId)) return false;
    if (isLocalMode || !supabaseClient) {
        const list = (await apiGetStickers(boardId)).filter((s) => s.sticker_index !== slotIndex);
        setAppStorage(`stickers_${boardId}`, JSON.stringify(list));
        return true;
    }

    const { error } = await supabaseClient
        .from("praise_stickers")
        .delete()
        .eq("board_id", boardId)
        .eq("sticker_index", slotIndex);
    if (error) throw error;
    return true;
}

// ============================================================================
// 11. 효과음, 진동, 알림 및 FCM 백그라운드 푸시 연동
// ============================================================================
let audioCtx = null;
function playNotificationSound() {
    if (getAppStorage("notif_setting_sound") === "false") return;
    try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        if (!audioCtx) audioCtx = new Ctx();
        if (audioCtx.state === "suspended") audioCtx.resume();

        const now = audioCtx.currentTime;
        const notes = [523.25, 659.25, 783.99];
        notes.forEach((freq, idx) => {
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = "sine";
            osc.frequency.setValueAtTime(freq, now + idx * 0.09);
            gain.gain.setValueAtTime(0.14, now + idx * 0.09);
            gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.09 + 0.28);
            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start(now + idx * 0.09);
            osc.stop(now + idx * 0.09 + 0.3);
        });
    } catch (e) {}
}

function triggerDeviceVibration(pattern = [180, 90, 180]) {
    if (getAppStorage("notif_setting_vibrate") === "false") return;
    try {
        const plugins = getCapacitorPlugins();
        if (isNativeCapacitorApp() && plugins.Haptics && typeof plugins.Haptics.vibrate === "function") {
            const duration = Array.isArray(pattern) ? Math.max(pattern[0] || 180, 40) : 150;
            plugins.Haptics.vibrate({ duration }).catch(() => {});
            return;
        }
        if (typeof navigator !== "undefined" && "vibrate" in navigator) {
            navigator.vibrate(pattern);
        }
    } catch (e) {}
}

async function syncFcmTokenWithSupabase(boardId = currentBoardId, explicitEnabled = null) {
    if (isLocalMode || !supabaseClient || !activeFcmDeviceToken || !boardId) return false;
    if (!isUniversalStickerBoard(boardId)) return false;

    const pushEnabled = explicitEnabled !== null
        ? Boolean(explicitEnabled)
        : getAppStorage("notif_setting_push") !== "false";

    try {
        if (!pushEnabled) {
            await supabaseClient.rpc("unregister_fcm_push_token", {
                p_board_id: boardId,
                p_fcm_token: activeFcmDeviceToken
            });
            return true;
        }

        const platform = (window.Capacitor && typeof window.Capacitor.getPlatform === "function")
            ? window.Capacitor.getPlatform()
            : "android";

        const { error } = await supabaseClient.rpc("register_fcm_push_token", {
            p_board_id: boardId,
            p_fcm_token: activeFcmDeviceToken,
            p_platform: platform === "ios" ? "ios" : "android",
            p_recipient_role: isEditorMode ? "editor" : "reader",
            p_is_enabled: true,
            p_device_label: "Universal Praise Sticker APK"
        });
        return !error;
    } catch (e) {
        return false;
    }
}

async function dispatchFcmBoardPush(boardId, stickerIndex) {
    if (isLocalMode || !supabaseClient || !isUniversalStickerBoard(boardId)) return;
    if (stickerIndex === 999) return;
    try {
        const editorToken = getEditorSessionToken(boardId);
        if (!editorToken) return;
        await supabaseClient.functions.invoke("send-fcm-push", {
            body: { boardId, stickerIndex, appNamespace: APP_NAMESPACE },
            headers: {
                "x-app-namespace": APP_NAMESPACE,
                "x-editor-token": editorToken
            }
        });
    } catch (e) {}
}

function triggerSystemNotification(title = "새로운 스티커가 붙었습니다.", body = "새로운 스티커가 붙었습니다.") {
    const pushOn = getAppStorage("notif_setting_push") !== "false";
    triggerDeviceVibration([200, 100, 200]);
    if (!pushOn) return;

    const plugins = getCapacitorPlugins();
    if (isNativeCapacitorApp() && plugins.LocalNotifications) {
        plugins.LocalNotifications.schedule({
            notifications: [
                {
                    id: Math.floor((Date.now() % 2000000000) + 1),
                    title,
                    body,
                    channelId: "praise_sticker_push",
                    smallIcon: "ic_stat_sticker",
                    iconColor: DEFAULT_THEME_HEX,
                    extra: { boardId: currentBoardId, appNamespace: APP_NAMESPACE }
                }
            ]
        }).catch(() => {});
        return;
    }

    if ("serviceWorker" in navigator && typeof Notification !== "undefined" && Notification.permission === "granted") {
        navigator.serviceWorker.ready
            .then((reg) =>
                reg.showNotification(title, {
                    body,
                    icon: "./assets/icons/icon-192.png",
                    badge: "./assets/icons/ic-stat-sticker-96.png",
                    tag: "praise-sticker-" + Date.now()
                })
            )
            .catch(() => {});
    } else if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        try {
            new Notification(title, { body, icon: "./assets/icons/icon-192.png" });
        } catch (e) {}
    }
}

async function requestPushPermissionInteractive() {
    updateNotifHelpModalForPlatform();
    const modalHelp = document.getElementById("modal-notif-help");

    if (isNativeCapacitorApp()) {
        const plugins = getCapacitorPlugins();
        try {
            if (plugins.LocalNotifications) {
                const lp = await plugins.LocalNotifications.checkPermissions();
                if (lp.display !== "granted") await plugins.LocalNotifications.requestPermissions();
            }
            if (plugins.PushNotifications) {
                let perm = await plugins.PushNotifications.checkPermissions();
                if (perm.receive === "prompt" || perm.receive === "prompt-with-rationale") {
                    perm = await plugins.PushNotifications.requestPermissions();
                }
                if (perm.receive !== "granted") {
                    showToast("⚠️ 알림 권한이 꺼져 있습니다. 설정 방법을 확인해 주세요.");
                    if (modalHelp) modalHelp.classList.remove("hidden");
                    return;
                }
                await plugins.PushNotifications.register();
                await syncFcmTokenWithSupabase(currentBoardId, true);
                showToast("📱 백그라운드 푸시 알림이 활성화되었습니다!");
                triggerSystemNotification("🎉 푸시 알림 활성화 완료!", "앱이 꺼져 있어도 새 스티커 알림을 받습니다.");
                return;
            }
        } catch (e) {
            showToast("ℹ️ 인앱/로컬 알림 모드로 동작합니다.");
            triggerSystemNotification("🎉 알림 테스트 완료!", "스티커가 붙으면 상단 알림이 표시됩니다.");
            return;
        }
    }

    if (typeof Notification !== "undefined") {
        if (Notification.permission === "granted") {
            showToast("📱 알림이 정상 활성화되어 있습니다.");
            triggerSystemNotification("🎉 알림 정상 동작 중!", "새 스티커 부착 시 알림이 표시됩니다.");
            return;
        }
        if (Notification.permission === "denied") {
            if (modalHelp) modalHelp.classList.remove("hidden");
            return;
        }
        const res = await Notification.requestPermission();
        if (res === "granted") {
            showToast("📱 알림 권한이 허용되었습니다!");
            triggerSystemNotification("🎉 알림 활성화 완료!", "새 스티커 부착 시 알림이 표시됩니다.");
        } else if (modalHelp) {
            modalHelp.classList.remove("hidden");
        }
    }
}

function updateNotifHelpModalForPlatform() {
    const apkBox = document.getElementById("apk-native-notif-box");
    const webBox = document.getElementById("web-notif-guides-wrap");
    if (isNativeCapacitorApp()) {
        if (apkBox) apkBox.classList.remove("hidden");
        if (webBox) webBox.classList.add("hidden");
    } else {
        if (apkBox) apkBox.classList.add("hidden");
        if (webBox) webBox.classList.remove("hidden");
    }
}

// ============================================================================
// 12. 테마 색상 적용 및 맞춤 설정(HSV 0~255) UI 제어 (요구사항 3)
// ============================================================================
function adjustHexBrightness(hex, amount) {
    const { r, g, b } = hexToRgb(hex);
    const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
    const nr = clamp(r + (amount >= 0 ? (255 - r) * (amount / 100) : r * (amount / 100)));
    const ng = clamp(g + (amount >= 0 ? (255 - g) * (amount / 100) : g * (amount / 100)));
    const nb = clamp(b + (amount >= 0 ? (255 - b) * (amount / 100) : b * (amount / 100)));
    return rgbToHex(nr, ng, nb);
}

function applyThemeColor(hex) {
    const validHex = /^#[0-9A-Fa-f]{6}$/.test(String(hex || "")) ? hex.toUpperCase() : DEFAULT_THEME_HEX;
    selectedPaletteColor = validHex;
    const { r, g, b } = hexToRgb(validHex);

    document.documentElement.style.setProperty("--brand-primary", validHex);
    document.documentElement.style.setProperty("--brand-primary-dark", adjustHexBrightness(validHex, -24));
    document.documentElement.style.setProperty("--brand-primary-soft", adjustHexBrightness(validHex, 88));
    document.documentElement.style.setProperty("--bg-gradient-start", adjustHexBrightness(validHex, 86));
    document.documentElement.style.setProperty("--bg-gradient-end", adjustHexBrightness(validHex, 74));
    document.documentElement.style.setProperty("--brand-glow", `rgba(${r}, ${g}, ${b}, 0.24)`);

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", validHex);

    if (isNativeCapacitorApp()) {
        const plugins = getCapacitorPlugins();
        if (plugins.StatusBar && typeof plugins.StatusBar.setBackgroundColor === "function") {
            plugins.StatusBar.setBackgroundColor({ color: validHex }).catch(() => {});
        }
    }
}

function switchColorPaletteTab(tabName) {
    const tabPresets = document.getElementById("color-tab-presets");
    const tabCustom = document.getElementById("color-tab-custom");
    const panelPresets = document.getElementById("color-panel-presets");
    const panelCustom = document.getElementById("color-panel-custom");

    if (tabName === "custom") {
        tabCustom?.classList.add("active");
        tabPresets?.classList.remove("active");
        panelCustom?.classList.remove("hidden");
        panelPresets?.classList.add("hidden");
        renderCustomHsvControls(true);
    } else {
        tabPresets?.classList.add("active");
        tabCustom?.classList.remove("active");
        panelPresets?.classList.remove("hidden");
        panelCustom?.classList.add("hidden");
        renderColorPresets();
    }
}

function renderCustomHsvControls(syncNumberInputs = true) {
    const h = clampByte255(customHsvState.h);
    const s = clampByte255(customHsvState.s);
    const v = clampByte255(customHsvState.v);

    const hex = hsv255ToHex(h, s, v);
    const { r, g, b } = hsv255ToRgb(h, s, v);
    selectedPaletteColor = hex;

    const swatch = document.getElementById("hsv-live-swatch");
    const hexText = document.getElementById("hsv-live-hex");
    const rgbText = document.getElementById("hsv-live-rgb");
    if (swatch) swatch.style.backgroundColor = hex;
    if (hexText) hexText.textContent = hex;
    if (rgbText) rgbText.textContent = `RGB(${r}, ${g}, ${b})`;

    const sliderH = document.getElementById("slider-hsv-h");
    const sliderS = document.getElementById("slider-hsv-s");
    const sliderV = document.getElementById("slider-hsv-v");

    if (sliderH) sliderH.value = String(h);
    if (sliderS) {
        sliderS.value = String(s);
        const lowSatHex = hsv255ToHex(h, 0, v);
        const highSatHex = hsv255ToHex(h, 255, v);
        sliderS.style.background = `linear-gradient(to right, ${lowSatHex} 0%, ${highSatHex} 100%)`;
    }
    if (sliderV) {
        sliderV.value = String(v);
        const fullValHex = hsv255ToHex(h, s, 255);
        sliderV.style.background = `linear-gradient(to right, #000000 0%, ${fullValHex} 100%)`;
    }

    if (syncNumberInputs) {
        const inputH = document.getElementById("input-hsv-h");
        const inputS = document.getElementById("input-hsv-s");
        const inputV = document.getElementById("input-hsv-v");
        if (inputH) inputH.value = String(h);
        if (inputS) inputS.value = String(s);
        if (inputV) inputV.value = String(v);
    }
}

function renderColorPresets() {
    const grid = document.getElementById("color-preset-grid");
    if (!grid) return;
    grid.innerHTML = "";

    for (const preset of COLOR_PRESETS) {
        const sw = document.createElement("button");
        sw.type = "button";
        sw.className = `color-swatch ${preset.hex === selectedPaletteColor ? "selected" : ""}`;
        sw.style.backgroundColor = preset.hex;
        sw.title = preset.name;
        sw.addEventListener("click", () => {
            selectedPaletteColor = preset.hex;
            customHsvState = hexToHsv255(preset.hex);
            renderColorPresets();
        });
        grid.appendChild(sw);
    }
}

function syncBrowserAddressBarBoard(boardId) {
    if (!boardId || isNativeCapacitorApp() || typeof window === "undefined") return;
    if (!window.location || !/^https?:$/i.test(window.location.protocol)) return;
    try {
        const nextUrl = `${window.location.origin}${window.location.pathname}?board=${encodeURIComponent(boardId)}`;
        window.history.replaceState({ path: nextUrl }, "", nextUrl);
    } catch (e) {}
}

let toastTimer = null;
function showToast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    el.style.opacity = "1";
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        el.style.opacity = "0";
        setTimeout(() => el.classList.add("hidden"), 240);
    }, 2400);
}

// ============================================================================
// 13. 실시간 구독 (스티커 + 서브보드 목록 + 커스텀 이미지 동시 동기화)
// ============================================================================
function subscribeBoardRealtime(boardId) {
    if (isLocalMode || !supabaseClient || !isUniversalStickerBoard(boardId)) return;
    const groupCode = extractBoardGroupCode(boardId);

    if (realtimeChannel) {
        try {
            supabaseClient.removeChannel(realtimeChannel);
        } catch (e) {}
        realtimeChannel = null;
    }

    realtimeChannel = supabaseClient
        .channel(`universal_stk_${groupCode}_${boardId}`)
        .on("broadcast", { event: "sticker_added" }, (payload) => {
            if (payload?.payload?.boardId === currentBoardId && !isEditorMode) {
                playNotificationSound();
                triggerSystemNotification();
                refreshBoardView(false);
            }
        })
        .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "praise_stickers", filter: `board_id=eq.${boardId}` },
            (payload) => {
                if (payload.eventType === "INSERT" && payload.new?.sticker_index !== 999 && !isEditorMode) {
                    playNotificationSound();
                }
                refreshBoardView(false);
            }
        )
        .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "board_custom_stickers" },
            () => {
                refreshCustomStickersOnly();
            }
        )
        .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "praise_boards", filter: `group_code=eq.${groupCode}` },
            () => {
                refreshBoardView(false);
            }
        )
        .subscribe();
}

// ============================================================================
// 14. UI 렌더링 (온보딩, 사이드바 보드 목록, 그리드, 설정 내 스티커 관리)
// ============================================================================
function showOnboardingScreen(mode = "connect") {
    const spinner = document.getElementById("loading-spinner");
    const welcomeScreen = document.getElementById("welcome-screen");
    const connectCard = document.getElementById("welcome-connect-card");
    const createCard = document.getElementById("welcome-create-card");
    const mainView = document.getElementById("main-board-view");
    const cancelBtn = document.getElementById("btn-welcome-cancel-to-board");

    if (spinner) spinner.classList.add("hidden");
    if (mainView) mainView.classList.add("hidden");
    if (welcomeScreen) welcomeScreen.classList.remove("hidden");

    const hasActiveBoard = Boolean(currentBoard && isUniversalStickerBoard(currentBoardId));
    if (cancelBtn) {
        if (hasActiveBoard) cancelBtn.classList.remove("hidden");
        else cancelBtn.classList.add("hidden");
    }

    if (mode === "create") {
        connectCard?.classList.add("hidden");
        createCard?.classList.remove("hidden");
    } else {
        createCard?.classList.add("hidden");
        connectCard?.classList.remove("hidden");
    }
}

function updateRoleUI() {
    const btnRole = document.getElementById("btn-toggle-role");
    const roleIcon = document.getElementById("role-icon");
    const roleText = document.getElementById("role-text");
    const rolePill = document.getElementById("role-status-pill");
    const btnSaveSettings = document.getElementById("btn-settings-save");
    const dangerWrap = document.getElementById("danger-delete-board-wrap");

    const readerLabel = (currentBoard && currentBoard.reader_role_name) || "조회 모드 (보기 전용)";
    const editorLabel = (currentBoard && currentBoard.editor_role_name) || "편집 모드 (스티커 부착)";

    if (isEditorMode) {
        if (btnRole) btnRole.className = "sidebar-role-btn editor-mode";
        if (roleIcon) roleIcon.textContent = "edit";
        if (roleText) roleText.textContent = editorLabel;
        if (rolePill) {
            rolePill.className = "mode-pill editor";
            rolePill.textContent = "편집 가능";
        }
        document.querySelectorAll(".editor-only-field").forEach((el) => (el.disabled = false));
        btnSaveSettings?.classList.remove("hidden");
        dangerWrap?.classList.remove("hidden");
    } else {
        if (btnRole) btnRole.className = "sidebar-role-btn reader-mode";
        if (roleIcon) roleIcon.textContent = "visibility";
        if (roleText) roleText.textContent = readerLabel;
        if (rolePill) {
            rolePill.className = "mode-pill reader";
            rolePill.textContent = "조회 전용";
        }
        document.querySelectorAll(".editor-only-field").forEach((el) => (el.disabled = true));
        btnSaveSettings?.classList.add("hidden");
        dangerWrap?.classList.add("hidden");
    }
}

function renderSidebarBoards() {
    const listEl = document.getElementById("board-list");
    const codeBannerVal = document.getElementById("sidebar-code-value");
    if (codeBannerVal) {
        codeBannerVal.textContent = currentGroupCode || extractBoardGroupCode(currentBoardId) || "-";
    }
    if (!listEl) return;
    listEl.innerHTML = "";

    const boardsToShow = currentGroupBoards.length > 0
        ? currentGroupBoards
        : getRegisteredBoards().filter((b) => extractBoardGroupCode(b.id) === currentGroupCode);

    if (boardsToShow.length === 0) {
        listEl.innerHTML = `<div class="empty-custom-hint">등록된 스티커판이 없습니다.</div>`;
        return;
    }

    boardsToShow.forEach((item, idx) => {
        const div = document.createElement("div");
        div.className = `board-list-item ${item.id === currentBoardId ? "active" : ""}`;
        const goalInfo = item.target_count ? `목표 ${item.target_count}개` : `#${idx + 1}`;
        div.innerHTML = `
            <div class="board-item-meta">
                <span class="board-item-name">${escapeHtml(item.title || `스티커판 ${idx + 1}`)}</span>
                <span class="board-item-code">${escapeHtml(goalInfo)}${item.reward_text ? " · " + escapeHtml(item.reward_text) : ""}</span>
            </div>
            <span class="material-icons" style="font-size:18px; color:var(--text-muted);">chevron_right</span>
        `;
        div.addEventListener("click", async () => {
            closeSidebar();
            if (item.id === currentBoardId && currentBoard) return;
            await activateBoardById(item.id);
        });
        listEl.appendChild(div);
    });
}

function renderStickerGrid() {
    const gridEl = document.getElementById("sticker-grid");
    if (!gridEl || !currentBoard) return;
    gridEl.innerHTML = "";

    const target = Math.min(Math.max(Number(currentBoard.target_count) || 30, 1), 100);
    const activeStickers = currentStickers.filter((s) => s.sticker_index >= 0 && s.sticker_index < target);
    const bySlot = new Map(activeStickers.map((s) => [s.sticker_index, s]));

    const attachedCount = bySlot.size;
    const pct = Math.min(100, Math.round((attachedCount / target) * 100));
    const countEl = document.getElementById("progress-count");
    const fillEl = document.getElementById("progress-bar-fill");
    const bannerEl = document.getElementById("celebration-banner");
    const bannerRewardEl = document.getElementById("celebration-reward-detail");

    if (countEl) countEl.textContent = `${attachedCount} / ${target} 개`;
    if (fillEl) fillEl.style.width = `${pct}%`;

    if (bannerEl) {
        if (attachedCount >= target) {
            bannerEl.classList.remove("hidden");
            if (bannerRewardEl) {
                bannerRewardEl.textContent = currentBoard.reward_text
                    ? `🎁 보상: ${currentBoard.reward_text}`
                    : "목표를 완벽하게 달성했어요!";
            }
        } else {
            bannerEl.classList.add("hidden");
        }
    }

    for (let i = 0; i < target; i++) {
        const slot = document.createElement("div");
        const sticker = bySlot.get(i);

        if (sticker) {
            slot.className = "sticker-slot attached";
            const hasMemo = Boolean(sticker.memo && sticker.memo.trim().length > 0);
            slot.innerHTML = `
                <div class="slot-sticker-graphic">${renderStickerVisualHtml(sticker)}</div>
                ${hasMemo ? '<span class="slot-memo-dot" title="칭찬 메모 있음"></span>' : ""}
            `;
            slot.addEventListener("click", () => openStickerDetailModal(sticker));
        } else {
            slot.className = "sticker-slot";
            slot.innerHTML = `<span class="slot-number">${i + 1}</span>`;
            slot.addEventListener("click", () => {
                if (!isEditorMode) {
                    showToast("🔒 스티커를 붙이려면 편집 모드 PIN 인증이 필요합니다.");
                    openPinModal(() => openAttachStickerModal(i));
                    return;
                }
                openAttachStickerModal(i);
            });
        }
        gridEl.appendChild(slot);
    }
}

function renderStickerPickerModalGrids() {
    const defaultGrid = document.getElementById("default-sticker-picker");
    const customGrid = document.getElementById("custom-sticker-picker");

    if (defaultGrid) {
        defaultGrid.innerHTML = "";
        for (const def of DEFAULT_STICKERS) {
            const isSel = selectedPickerItem.kind === "default" && selectedPickerItem.type === def.id;
            const card = document.createElement("div");
            card.className = `picker-item ${isSel ? "selected" : ""}`;
            card.innerHTML = `
                <div class="picker-item-thumb">${getDefaultStickerSvg(def.id)}</div>
                <span class="picker-item-label">${escapeHtml(def.name)}</span>
            `;
            card.addEventListener("click", () => {
                selectedPickerItem = { kind: "default", type: def.id, customId: null, imageUrl: null };
                renderStickerPickerModalGrids();
            });
            defaultGrid.appendChild(card);
        }
    }

    if (customGrid) {
        customGrid.innerHTML = "";
        if (currentCustomStickers.length === 0) {
            customGrid.innerHTML = `<div class="empty-custom-hint">우측 상단 <b>'이미지 넣기'</b> 또는 <b>설정 ➔ 스티커</b>에서 나만의 이미지를 추가해 보세요!</div>`;
            return;
        }

        for (const custom of currentCustomStickers) {
            const isSel = selectedPickerItem.kind === "custom" && selectedPickerItem.customId === custom.id;
            const card = document.createElement("div");
            card.className = `picker-item ${isSel ? "selected" : ""}`;
            card.innerHTML = `
                <div class="picker-item-thumb">
                    <img src="${escapeHtmlAttr(custom.image_url)}" alt="${escapeHtmlAttr(custom.label)}">
                </div>
                <span class="picker-item-label">${escapeHtml(custom.label || "내 스티커")}</span>
            `;
            card.addEventListener("click", () => {
                selectedPickerItem = {
                    kind: "custom",
                    type: 100,
                    customId: custom.id,
                    imageUrl: custom.image_url
                };
                renderStickerPickerModalGrids();
            });
            customGrid.appendChild(card);
        }
    }
}

// 요구사항 2: 설정 모달 내 '🖼️ 스티커' 탭 렌더링 (기존 사용자 지정 스티커 이미지 변경/이름 변경/삭제/대표 스티커 선택)
function renderSettingsStickersTab() {
    const lockBanner = document.getElementById("settings-sticker-readonly-banner");
    const addBtn = document.getElementById("btn-settings-add-custom");
    const listContainer = document.getElementById("settings-custom-sticker-list");
    const prefGrid = document.getElementById("settings-preferred-sticker-grid");

    if (lockBanner) {
        if (isEditorMode) lockBanner.classList.add("hidden");
        else lockBanner.classList.remove("hidden");
    }
    if (addBtn) {
        addBtn.disabled = !isEditorMode;
        addBtn.style.opacity = isEditorMode ? "1" : "0.5";
    }

    if (listContainer) {
        listContainer.innerHTML = "";
        if (currentCustomStickers.length === 0) {
            listContainer.innerHTML = `<div class="empty-custom-hint">아직 등록된 사용자 지정 스티커가 없습니다. 상단 <b>'새 이미지 추가'</b>로 이미지를 넣어 보세요.</div>`;
        } else {
            for (const custom of currentCustomStickers) {
                const row = document.createElement("div");
                row.className = "settings-custom-row";
                row.innerHTML = `
                    <img src="${escapeHtmlAttr(custom.image_url)}" alt="${escapeHtmlAttr(custom.label)}" class="settings-custom-thumb">
                    <input
                        type="text"
                        class="settings-custom-name-input"
                        value="${escapeHtmlAttr(custom.label || "내 스티커")}"
                        maxlength="30"
                        ${isEditorMode ? "" : "disabled"}
                    >
                    <div class="settings-custom-actions">
                        <button type="button" class="btn-xs btn-xs-change" ${isEditorMode ? "" : "disabled"}>이미지 변경</button>
                        <button type="button" class="btn-xs btn-xs-delete" ${isEditorMode ? "" : "disabled"}>삭제</button>
                    </div>
                `;

                const nameInput = row.querySelector(".settings-custom-name-input");
                const btnChangeImg = row.querySelector(".btn-xs-change");
                const btnDelete = row.querySelector(".btn-xs-delete");

                nameInput?.addEventListener("change", async () => {
                    if (!isEditorMode) return;
                    const newName = nameInput.value.trim();
                    if (!newName || newName === custom.label) return;
                    try {
                        await apiReplaceCustomSticker(currentBoardId, custom.id, { label: newName });
                        await refreshCustomStickersOnly();
                        showToast("스티커 이름을 변경했습니다.");
                    } catch (err) {
                        showToast(err.message || "이름 변경 실패");
                    }
                });

                btnChangeImg?.addEventListener("click", () => {
                    if (!isEditorMode) {
                        openPinModal();
                        return;
                    }
                    replaceTargetCustomStickerId = custom.id;
                    document.getElementById("input-settings-replace-sticker-file")?.click();
                });

                btnDelete?.addEventListener("click", async () => {
                    if (!isEditorMode) return;
                    try {
                        await apiDeleteCustomSticker(currentBoardId, custom.id);
                        await refreshCustomStickersOnly();
                        showToast("사용자 지정 스티커를 삭제했습니다.");
                    } catch (err) {
                        showToast(err.message || "삭제 실패");
                    }
                });

                listContainer.appendChild(row);
            }
        }
    }

    if (prefGrid) {
        prefGrid.innerHTML = "";
        const currentPref = getPreferredStickerForBoard(currentBoard);

        for (const def of DEFAULT_STICKERS) {
            const isSel = currentPref.kind === "default" && currentPref.type === def.id;
            const item = document.createElement("div");
            item.className = `picker-item ${isSel ? "selected" : ""}`;
            item.innerHTML = `
                <div class="picker-item-thumb">${getDefaultStickerSvg(def.id)}</div>
                <span class="picker-item-label">${escapeHtml(def.name)}</span>
            `;
            item.addEventListener("click", async () => {
                const next = { kind: "default", type: def.id, customId: null, imageUrl: null };
                selectedPickerItem = next;
                await savePreferredStickerForBoard(next);
                renderSettingsStickersTab();
                showToast(`기본 대표 스티커가 '${def.name}'(으)로 변경되었습니다.`);
            });
            prefGrid.appendChild(item);
        }

        for (const custom of currentCustomStickers) {
            const isSel = currentPref.kind === "custom" && currentPref.customId === custom.id;
            const item = document.createElement("div");
            item.className = `picker-item ${isSel ? "selected" : ""}`;
            item.innerHTML = `
                <div class="picker-item-thumb">
                    <img src="${escapeHtmlAttr(custom.image_url)}" alt="${escapeHtmlAttr(custom.label)}">
                </div>
                <span class="picker-item-label">${escapeHtml(custom.label || "내 스티커")}</span>
            `;
            item.addEventListener("click", async () => {
                const next = { kind: "custom", type: 100, customId: custom.id, imageUrl: custom.image_url };
                selectedPickerItem = next;
                await savePreferredStickerForBoard(next);
                renderSettingsStickersTab();
                showToast(`기본 대표 스티커가 '${custom.label || "내 스티커"}'(으)로 변경되었습니다.`);
            });
            prefGrid.appendChild(item);
        }
    }
}

async function refreshCustomStickersOnly() {
    if (!currentBoardId) return;
    currentCustomStickers = await apiGetCustomStickers(currentBoardId);
    // 이미 붙여진 스티커 목록도 최신 이미지 URL로 재동기화
    currentStickers = await apiGetStickers(currentBoardId);

    const attachModal = document.getElementById("modal-sticker-attach");
    if (attachModal && !attachModal.classList.contains("hidden")) {
        renderStickerPickerModalGrids();
    }
    const settingsModal = document.getElementById("modal-settings");
    if (settingsModal && !settingsModal.classList.contains("hidden")) {
        renderSettingsStickersTab();
    }
    renderStickerGrid();
}

async function refreshBoardView(showLoader = true) {
    if (!currentBoardId || !isUniversalStickerBoard(currentBoardId)) {
        showOnboardingScreen("connect");
        return;
    }

    const spinner = document.getElementById("loading-spinner");
    if (showLoader && spinner) spinner.classList.remove("hidden");

    const groupCode = extractBoardGroupCode(currentBoardId);
    currentGroupCode = groupCode;

    const [board, groupBoards] = await Promise.all([
        apiGetBoard(currentBoardId),
        apiGetBoardsByGroupCode(groupCode)
    ]);

    currentGroupBoards = groupBoards;

    let activeBoard = board;
    if (!activeBoard && groupBoards.length > 0) {
        activeBoard = groupBoards[0];
        currentBoardId = activeBoard.id;
        setAppStorage("current_board_id", currentBoardId);
    }

    if (!activeBoard) {
        removeRegisteredBoard(currentBoardId);
        currentBoardId = null;
        currentBoard = null;
        removeAppStorage("current_board_id");
        showOnboardingScreen("connect");
        return;
    }

    currentBoard = activeBoard;
    saveRegisteredBoard(activeBoard);
    isEditorMode = resolveEffectiveEditorMode(currentBoardId);

    const [stickers, customStickers] = await Promise.all([
        apiGetStickers(currentBoardId),
        apiGetCustomStickers(currentBoardId)
    ]);
    currentStickers = stickers;
    currentCustomStickers = customStickers;

    const appLogo = document.getElementById("app-main-logo");
    const boardTitleEl = document.getElementById("board-title");
    const codeChipEl = document.getElementById("board-code-chip-text");
    const rewardEl = document.getElementById("board-reward-display");

    const appTitle = activeBoard.app_title || getAppStorage("global_app_title") || "칭찬 스티커판";
    if (appLogo) appLogo.textContent = appTitle;
    if (boardTitleEl) boardTitleEl.textContent = activeBoard.title || "칭찬 스티커판";
    // 상단 공유 코드 배지에는 항상 깔끔한 공유 코드(group_code) 표시!
    if (codeChipEl) codeChipEl.textContent = groupCode;
    if (rewardEl) {
        rewardEl.textContent = activeBoard.reward_text
            ? `🎁 보상: ${activeBoard.reward_text}`
            : "🎁 보상: 설정된 보상이 없습니다";
    }

    applyThemeColor(activeBoard.theme_color || DEFAULT_THEME_HEX);
    updateRoleUI();
    renderSidebarBoards();
    renderStickerGrid();

    document.getElementById("welcome-screen")?.classList.add("hidden");
    document.getElementById("main-board-view")?.classList.remove("hidden");
    spinner?.classList.add("hidden");
}

async function activateBoardById(boardOrGroupCode) {
    const cleanId = normalizeStickerBoardCode(boardOrGroupCode);
    if (!isUniversalStickerBoard(cleanId)) {
        showToast("허용되지 않는 공유 코드 형식입니다. (예: STK_1)");
        return false;
    }

    const spinner = document.getElementById("loading-spinner");
    spinner?.classList.remove("hidden");

    const groupCode = extractBoardGroupCode(cleanId);
    let targetBoard = await apiGetBoard(cleanId);
    const groupBoards = await apiGetBoardsByGroupCode(groupCode);
    currentGroupBoards = groupBoards;

    if (!targetBoard && groupBoards.length > 0) {
        targetBoard = groupBoards[0];
    }

    if (!targetBoard) {
        spinner?.classList.add("hidden");
        showToast("존재하지 않는 공유 코드입니다. 코드를 확인하거나 새로 생성해 주세요.");
        return false;
    }

    currentBoardId = targetBoard.id;
    currentGroupCode = groupCode;
    setAppStorage("current_board_id", targetBoard.id);
    setAppStorage("current_group_code", groupCode);
    saveRegisteredBoard(targetBoard);
    isEditorMode = resolveEffectiveEditorMode(targetBoard.id);
    subscribeBoardRealtime(targetBoard.id);
    await refreshBoardView(false);
    syncFcmTokenWithSupabase(targetBoard.id);
    syncBrowserAddressBarBoard(groupCode);
    return true;
}

// ============================================================================
// 15. 모달 & 사이드바 액션 헬퍼
// ============================================================================
function openSidebar() {
    renderSidebarBoards();
    document.getElementById("sidebar")?.classList.add("open");
    document.getElementById("sidebar-overlay")?.classList.remove("hidden");
}

function closeSidebar() {
    document.getElementById("sidebar")?.classList.remove("open");
    document.getElementById("sidebar-overlay")?.classList.add("hidden");
}

function openPinModal(afterAuthCallback = null) {
    pendingPostPinAction = typeof afterAuthCallback === "function" ? afterAuthCallback : null;
    const modal = document.getElementById("modal-pin");
    const input = document.getElementById("input-pin");
    document.getElementById("pin-error")?.classList.add("hidden");
    if (input) input.value = "";
    modal?.classList.remove("hidden");
    if (input) setTimeout(() => input.focus(), 60);
}

function openCreateSubBoardModal() {
    const groupCode = currentGroupCode || extractBoardGroupCode(currentBoardId);
    if (!groupCode) {
        showOnboardingScreen("create");
        return;
    }
    if (!isEditorMode) {
        showToast("🔒 새 스티커판을 추가하려면 편집 모드 PIN 인증이 필요합니다.");
        openPinModal(() => openCreateSubBoardModal());
        return;
    }

    const codeLabel = document.getElementById("subboard-parent-code-text");
    const titleInput = document.getElementById("input-subboard-title");
    const targetInput = document.getElementById("input-subboard-target");
    const rewardInput = document.getElementById("input-subboard-reward");

    if (codeLabel) codeLabel.textContent = groupCode;
    if (titleInput) titleInput.value = `스티커판 ${currentGroupBoards.length + 1}`;
    if (targetInput) targetInput.value = "30";
    if (rewardInput) rewardInput.value = "";

    document.getElementById("modal-create-subboard")?.classList.remove("hidden");
    if (titleInput) setTimeout(() => titleInput.focus(), 60);
}

function openAttachStickerModal(slotIndex) {
    attachTargetSlotIndex = slotIndex;
    const title = document.getElementById("attach-modal-title");
    const memoInput = document.getElementById("input-sticker-memo");
    if (title) title.textContent = `✨ ${slotIndex + 1}번 칸 스티커 붙이기`;
    if (memoInput) memoInput.value = "";
    selectedPickerItem = getPreferredStickerForBoard(currentBoard);
    renderStickerPickerModalGrids();
    document.getElementById("modal-sticker-attach")?.classList.remove("hidden");
}

function openStickerDetailModal(sticker) {
    detailTargetSticker = sticker;
    const modal = document.getElementById("modal-sticker-detail");
    const preview = document.getElementById("detail-sticker-preview");
    const badge = document.getElementById("detail-slot-badge");
    const dateEl = document.getElementById("detail-date-text");
    const memoBox = document.getElementById("detail-memo-box");
    const editWrap = document.getElementById("detail-edit-memo-wrap");
    const viewActions = document.getElementById("detail-actions-view");
    const editActions = document.getElementById("detail-actions-edit");
    const btnEdit = document.getElementById("btn-detail-edit");
    const btnDel = document.getElementById("btn-detail-delete");

    if (preview) preview.innerHTML = renderStickerVisualHtml(sticker);
    if (badge) badge.textContent = `${sticker.sticker_index + 1}번 칭찬 스티커`;
    if (dateEl) {
        const dt = sticker.created_at ? new Date(sticker.created_at) : null;
        dateEl.textContent = dt && !Number.isNaN(dt.getTime()) ? dt.toLocaleString("ko-KR") : "";
    }
    if (memoBox) {
        memoBox.textContent = sticker.memo && sticker.memo.trim()
            ? sticker.memo
            : "남겨진 칭찬 메모가 없습니다.";
        memoBox.classList.remove("hidden");
    }
    editWrap?.classList.add("hidden");
    viewActions?.classList.remove("hidden");
    editActions?.classList.add("hidden");

    if (isEditorMode) {
        btnEdit?.classList.remove("hidden");
        btnDel?.classList.remove("hidden");
    } else {
        btnEdit?.classList.add("hidden");
        btnDel?.classList.add("hidden");
    }

    modal?.classList.remove("hidden");
}

// ============================================================================
// 16. 안드로이드 물리 뒤로가기 계층 제어 & Capacitor 네이티브 브릿지
// ============================================================================
function handleHardwareBackNavigation() {
    const openModals = Array.from(document.querySelectorAll(".modal-overlay:not(.hidden)"));
    if (openModals.length > 0) {
        openModals[openModals.length - 1].classList.add("hidden");
        return true;
    }

    const sb = document.getElementById("sidebar");
    if (sb && sb.classList.contains("open")) {
        closeSidebar();
        return true;
    }

    const welcomeScreen = document.getElementById("welcome-screen");
    const createCard = document.getElementById("welcome-create-card");
    if (
        welcomeScreen &&
        !welcomeScreen.classList.contains("hidden") &&
        createCard &&
        !createCard.classList.contains("hidden")
    ) {
        showOnboardingScreen("connect");
        return true;
    }

    if (welcomeScreen && !welcomeScreen.classList.contains("hidden") && currentBoard) {
        welcomeScreen.classList.add("hidden");
        document.getElementById("main-board-view")?.classList.remove("hidden");
        return true;
    }

    return false;
}

async function initNativeCapacitorBridge() {
    if (!isNativeCapacitorApp()) return;
    const plugins = getCapacitorPlugins();

    if (plugins.StatusBar) {
        try {
            if (typeof plugins.StatusBar.setOverlaysWebView === "function") {
                await plugins.StatusBar.setOverlaysWebView({ overlay: false });
            }
            if (typeof plugins.StatusBar.setBackgroundColor === "function") {
                await plugins.StatusBar.setBackgroundColor({ color: selectedPaletteColor || DEFAULT_THEME_HEX });
            }
        } catch (e) {}
    }

    const channelSpec = {
        id: "praise_sticker_push",
        name: "칭찬 스티커판 실시간 알림",
        description: "새 칭찬 스티커 부착 시 백그라운드 푸시 알림을 표시합니다.",
        importance: 5,
        visibility: 1,
        vibration: true
    };
    if (plugins.LocalNotifications && typeof plugins.LocalNotifications.createChannel === "function") {
        plugins.LocalNotifications.createChannel(channelSpec).catch(() => {});
        plugins.LocalNotifications.addListener("localNotificationActionPerformed", (evt) => {
            const bId = evt?.notification?.extra?.boardId;
            if (bId && isUniversalStickerBoard(bId)) activateBoardById(bId);
        });
    }
    if (plugins.PushNotifications && typeof plugins.PushNotifications.createChannel === "function") {
        plugins.PushNotifications.createChannel(channelSpec).catch(() => {});
    }

    if (plugins.PushNotifications) {
        plugins.PushNotifications.addListener("registration", (tokenObj) => {
            const tok = tokenObj?.value ? String(tokenObj.value).trim() : "";
            if (tok.length >= 20) {
                activeFcmDeviceToken = tok;
                setAppStorage("fcm_device_token", tok);
                if (currentBoardId) syncFcmTokenWithSupabase(currentBoardId);
            }
        });

        plugins.PushNotifications.addListener("pushNotificationReceived", (notif) => {
            const bId = notif?.data?.boardId || currentBoardId;
            if (bId && isUniversalStickerBoard(bId)) {
                refreshBoardView(false);
                if (!isEditorMode) {
                    playNotificationSound();
                    triggerSystemNotification(
                        notif?.title || "새로운 스티커가 붙었습니다.",
                        notif?.body || "새로운 스티커가 붙었습니다."
                    );
                }
            }
        });

        plugins.PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
            const bId = action?.notification?.data?.boardId;
            if (bId && isUniversalStickerBoard(bId)) {
                activateBoardById(bId);
            } else if (currentBoardId) {
                refreshBoardView(false);
            }
        });

        if (getAppStorage("notif_setting_push") !== "false") {
            try {
                let perm = await plugins.PushNotifications.checkPermissions();
                if (perm.receive === "prompt") {
                    perm = await plugins.PushNotifications.requestPermissions();
                }
                if (perm.receive === "granted") {
                    await plugins.PushNotifications.register();
                }
            } catch (e) {}
        }
    }

    if (plugins.App) {
        plugins.App.addListener("backButton", () => {
            if (handleHardwareBackNavigation()) return;
            const now = Date.now();
            if (now - lastHardwareBackPressAt < 2000) {
                plugins.App.exitApp();
            } else {
                lastHardwareBackPressAt = now;
                showToast("'뒤로' 버튼을 한 번 더 누르면 앱이 종료됩니다.");
            }
        });

        plugins.App.addListener("appStateChange", ({ isActive }) => {
            if (isActive && currentBoardId) {
                isEditorMode = resolveEffectiveEditorMode(currentBoardId);
                updateRoleUI();
                refreshBoardView(false);
            }
        });

        plugins.App.addListener("appUrlOpen", (event) => {
            try {
                const u = new URL(event.url);
                const bParam = u.searchParams.get("board");
                if (bParam) activateBoardById(bParam);
            } catch (e) {}
        });
    }
}

// ============================================================================
// 17. 초기 부트스트랩 및 DOM 이벤트 바인딩
// ============================================================================
if (typeof window !== "undefined" && typeof document !== "undefined") {
    if ("serviceWorker" in navigator && !isNativeCapacitorApp()) {
        window.addEventListener("load", () => {
            navigator.serviceWorker.register("./sw.js").catch(() => {});
        });
    }

    document.addEventListener("DOMContentLoaded", async () => {
        updateNotifHelpModalForPlatform();

        const togglePush = document.getElementById("toggle-setting-push");
        const toggleSound = document.getElementById("toggle-setting-sound");
        const toggleVib = document.getElementById("toggle-setting-vibrate");
        if (togglePush) togglePush.checked = getAppStorage("notif_setting_push") !== "false";
        if (toggleSound) toggleSound.checked = getAppStorage("notif_setting_sound") !== "false";
        if (toggleVib) toggleVib.checked = getAppStorage("notif_setting_vibrate") !== "false";

        // 사이드바 열기/닫기 및 기존 코드 내 새 스티커판 추가
        document.getElementById("btn-menu")?.addEventListener("click", openSidebar);
        document.getElementById("btn-sidebar-close")?.addEventListener("click", closeSidebar);
        document.getElementById("sidebar-overlay")?.addEventListener("click", closeSidebar);

        document.getElementById("btn-add-subboard-sidebar")?.addEventListener("click", () => {
            closeSidebar();
            openCreateSubBoardModal();
        });

        document.getElementById("btn-connect-code-sidebar")?.addEventListener("click", () => {
            closeSidebar();
            showOnboardingScreen("connect");
        });

        // 요구사항 1: 기존 공유 코드 내 새 스티커판 생성 제출
        document.getElementById("btn-subboard-cancel")?.addEventListener("click", () => {
            document.getElementById("modal-create-subboard")?.classList.add("hidden");
        });

        document.getElementById("btn-subboard-submit")?.addEventListener("click", async () => {
            const groupCode = currentGroupCode || extractBoardGroupCode(currentBoardId);
            const title = (document.getElementById("input-subboard-title")?.value || "").trim();
            const targetCount = parseInt(document.getElementById("input-subboard-target")?.value || "30", 10);
            const rewardText = (document.getElementById("input-subboard-reward")?.value || "").trim();

            if (!title) {
                showToast("새 스티커판 제목을 입력해 주세요.");
                return;
            }
            if (Number.isNaN(targetCount) || targetCount < 1 || targetCount > 100) {
                showToast("목표 스티커 개수는 1~100 사이로 입력해 주세요.");
                return;
            }

            document.getElementById("modal-create-subboard")?.classList.add("hidden");
            const spinner = document.getElementById("loading-spinner");
            spinner?.classList.remove("hidden");

            try {
                const created = await apiCreateSubBoardUnderExistingCode({
                    groupCode,
                    title,
                    targetCount,
                    rewardText,
                    themeColor: (currentBoard && currentBoard.theme_color) || DEFAULT_THEME_HEX
                });
                await activateBoardById(created.id);
                showToast(`✨ 기존 코드(${groupCode})에 '${created.title}'이(가) 추가되었습니다!`);
            } catch (err) {
                spinner?.classList.add("hidden");
                showToast(err.message || "새 스티커판 추가 실패");
            }
        });

        // 온보딩: 공유 코드 입력 접속
        document.getElementById("btn-welcome-connect")?.addEventListener("click", async () => {
            const raw = document.getElementById("welcome-input-board-id")?.value || "";
            const code = normalizeStickerBoardCode(raw);
            if (!code) {
                showToast("전달받은 공유 코드를 입력해 주세요.");
                return;
            }
            if (!isUniversalStickerBoard(code)) {
                showToast("유효하지 않은 코드입니다. (예: STK_1)");
                return;
            }
            const ok = await activateBoardById(code);
            if (ok) {
                document.getElementById("welcome-input-board-id").value = "";
                showToast(`'${currentBoard.title}' 스티커판이 연결되었습니다! ✨`);
            }
        });

        async function prepareCreateBoardForm() {
            const codeInput = document.getElementById("setup-board-id");
            const titleInput = document.getElementById("setup-title");
            const targetInput = document.getElementById("setup-target-count");
            const rewardInput = document.getElementById("setup-reward");
            const pinInput = document.getElementById("setup-pin");

            if (codeInput) codeInput.value = generateRandomStickerBoardCode();
            if (titleInput && !titleInput.value) titleInput.value = "우리의 칭찬 스티커판";
            if (targetInput) targetInput.value = "30";
            if (rewardInput && !rewardInput.value) rewardInput.value = "";
            if (pinInput) pinInput.value = "";
        }

        document.getElementById("btn-welcome-show-create")?.addEventListener("click", async () => {
            await prepareCreateBoardForm();
            showOnboardingScreen("create");
        });

        document.getElementById("btn-generate-random-code")?.addEventListener("click", () => {
            const codeInput = document.getElementById("setup-board-id");
            if (codeInput) codeInput.value = generateRandomStickerBoardCode();
        });

        document.getElementById("btn-welcome-back")?.addEventListener("click", () => {
            showOnboardingScreen("connect");
        });

        document.getElementById("btn-welcome-cancel-to-board")?.addEventListener("click", () => {
            if (currentBoard && currentBoardId) {
                document.getElementById("welcome-screen")?.classList.add("hidden");
                document.getElementById("main-board-view")?.classList.remove("hidden");
            }
        });

        document.getElementById("btn-setup-submit")?.addEventListener("click", async () => {
            const rawCode = document.getElementById("setup-board-id")?.value || "";
            const code = extractBoardGroupCode(normalizeStickerBoardCode(rawCode));
            const title = (document.getElementById("setup-title")?.value || "").trim();
            const targetCount = parseInt(document.getElementById("setup-target-count")?.value || "30", 10);
            const rewardText = (document.getElementById("setup-reward")?.value || "").trim();
            const pin = (document.getElementById("setup-pin")?.value || "").trim();

            if (!code || !isUniversalStickerBoard(code)) {
                showToast("올바른 공유 코드를 입력해 주세요. (예: STK_1)");
                return;
            }
            if (!title) {
                showToast("스티커판 제목을 입력해 주세요.");
                return;
            }
            if (Number.isNaN(targetCount) || targetCount < 1 || targetCount > 100) {
                showToast("목표 스티커 개수는 1~100 사이로 입력해 주세요.");
                return;
            }
            if (!/^[0-9A-Za-z!@#$%^&*_-]{4,16}$/.test(pin)) {
                showToast("편집 비밀번호 PIN은 4~16자 영문/숫자/특수문자로 설정해 주세요.");
                return;
            }

            const spinner = document.getElementById("loading-spinner");
            spinner?.classList.remove("hidden");

            try {
                const created = await apiCreateBoardWithPin({
                    boardId: code,
                    title,
                    pin,
                    targetCount,
                    rewardText,
                    themeColor: DEFAULT_THEME_HEX
                });
                setAppStorage("is_editor", "true");
                isEditorMode = true;
                await activateBoardById(created.id);
                showToast(`공유 코드(${created.id})가 생성되었습니다! 상단 코드를 눌러 공유하세요 ✨`);
            } catch (err) {
                spinner?.classList.add("hidden");
                showToast(err.message || "스티커판 생성 실패");
            }
        });

        // 공유 코드 원탭 복사 (항상 깔끔한 group_code 복사)
        document.getElementById("btn-copy-code")?.addEventListener("click", async () => {
            const shareCode = currentGroupCode || extractBoardGroupCode(currentBoardId);
            if (!shareCode) return;
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    await navigator.clipboard.writeText(shareCode);
                    showToast(`📋 공유 코드 '${shareCode}'가 복사되었습니다!`);
                    return;
                }
            } catch (e) {}
            showToast(`공유 코드: ${shareCode}`);
        });

        // 조회 <-> 편집 모드 전환 & PIN 인증
        document.getElementById("btn-toggle-role")?.addEventListener("click", () => {
            closeSidebar();
            if (isEditorMode) {
                isEditorMode = false;
                removeAppStorage("is_editor");
                setEditorSessionToken(currentBoardId, null);
                syncFcmTokenWithSupabase(currentBoardId);
                updateRoleUI();
                showToast("조회 전용 모드로 전환되었습니다.");
            } else {
                openPinModal();
            }
        });

        document.getElementById("btn-pin-cancel")?.addEventListener("click", () => {
            pendingPostPinAction = null;
            document.getElementById("modal-pin")?.classList.add("hidden");
        });

        document.getElementById("btn-pin-submit")?.addEventListener("click", async () => {
            const pin = (document.getElementById("input-pin")?.value || "").trim();
            const errEl = document.getElementById("pin-error");
            if (!pin || !currentBoardId) {
                errEl?.classList.remove("hidden");
                return;
            }

            if (!isLocalMode && supabaseClient) {
                const { data, error } = await supabaseClient.rpc("verify_board_pin", {
                    p_board_id: currentBoardId,
                    p_pin: pin
                });
                if (error || !data || !data.authenticated || !data.editor_token) {
                    if (errEl) {
                        errEl.textContent = data?.error_code === "PIN_LOCKOUT"
                            ? "5회 오류로 15분간 잠겼습니다. 잠시 후 다시 시도해 주세요."
                            : "비밀번호 PIN이 일치하지 않습니다.";
                        errEl.classList.remove("hidden");
                    }
                    return;
                }
                setEditorSessionToken(currentBoardId, data.editor_token, data.expires_at || null);
            } else {
                const groupPin = getAppStorage(`board_pin_${extractBoardGroupCode(currentBoardId)}`);
                const localPin = getAppStorage(`board_pin_${currentBoardId}`) || groupPin || "1234";
                if (pin !== localPin) {
                    errEl?.classList.remove("hidden");
                    return;
                }
            }

            isEditorMode = true;
            setAppStorage("is_editor", "true");
            document.getElementById("modal-pin")?.classList.add("hidden");
            updateRoleUI();
            renderSettingsStickersTab();
            syncFcmTokenWithSupabase(currentBoardId);
            showToast("🔓 편집 모드가 활성화되었습니다!");

            const nextFn = pendingPostPinAction;
            pendingPostPinAction = null;
            if (nextFn) nextFn();
        });

        // 스티커 부착 모달 & 커스텀 이미지 업로드
        const closeAttachModal = () => document.getElementById("modal-sticker-attach")?.classList.add("hidden");
        document.getElementById("btn-attach-close-x")?.addEventListener("click", closeAttachModal);
        document.getElementById("btn-attach-cancel")?.addEventListener("click", closeAttachModal);

        document.getElementById("input-custom-sticker-file")?.addEventListener("change", async (e) => {
            const file = e.target.files && e.target.files[0];
            e.target.value = "";
            if (!file || !currentBoardId) return;

            showToast("이미지를 최적화하여 업로드 중입니다...");
            try {
                const uploaded = await apiUploadCustomSticker(currentBoardId, file);
                await refreshCustomStickersOnly();
                selectedPickerItem = {
                    kind: "custom",
                    type: 100,
                    customId: uploaded.id,
                    imageUrl: uploaded.image_url
                };
                renderStickerPickerModalGrids();
                showToast("✨ 새 사용자 지정 스티커가 추가되었습니다!");
            } catch (err) {
                showToast(err.message || "이미지 추가 실패");
            }
        });

        document.getElementById("btn-attach-confirm")?.addEventListener("click", async () => {
            if (attachTargetSlotIndex === null || !currentBoardId) return;
            const memo = document.getElementById("input-sticker-memo")?.value || "";
            closeAttachModal();

            try {
                await apiAttachSticker({
                    boardId: currentBoardId,
                    slotIndex: attachTargetSlotIndex,
                    stickerType: selectedPickerItem.kind === "custom" ? 100 : selectedPickerItem.type,
                    customStickerId: selectedPickerItem.kind === "custom" ? selectedPickerItem.customId : null,
                    customImageUrl: selectedPickerItem.kind === "custom" ? selectedPickerItem.imageUrl : null,
                    memo
                });
                triggerDeviceVibration(45);
                playNotificationSound();
                await refreshBoardView(false);
                showToast("✨ 스티커를 붙였습니다!");
            } catch (err) {
                showToast(err.message || "스티커 부착 실패 (편집 인증을 확인해 주세요)");
            }
        });

        // 스티커 상세 보기 / 메모 수정 / 삭제
        document.getElementById("btn-detail-close")?.addEventListener("click", () => {
            document.getElementById("modal-sticker-detail")?.classList.add("hidden");
        });

        document.getElementById("btn-detail-edit")?.addEventListener("click", () => {
            if (!detailTargetSticker) return;
            document.getElementById("detail-memo-box")?.classList.add("hidden");
            document.getElementById("detail-actions-view")?.classList.add("hidden");
            const wrap = document.getElementById("detail-edit-memo-wrap");
            const input = document.getElementById("input-edit-memo");
            if (input) input.value = detailTargetSticker.memo || "";
            wrap?.classList.remove("hidden");
            document.getElementById("detail-actions-edit")?.classList.remove("hidden");
        });

        document.getElementById("btn-detail-edit-cancel")?.addEventListener("click", () => {
            if (detailTargetSticker) openStickerDetailModal(detailTargetSticker);
        });

        document.getElementById("btn-detail-edit-save")?.addEventListener("click", async () => {
            if (!detailTargetSticker || !currentBoardId) return;
            const newMemo = document.getElementById("input-edit-memo")?.value || "";
            try {
                await apiUpdateStickerMemo(currentBoardId, detailTargetSticker.sticker_index, newMemo);
                document.getElementById("modal-sticker-detail")?.classList.add("hidden");
                await refreshBoardView(false);
                showToast("칭찬 메모를 수정했습니다.");
            } catch (err) {
                showToast("메모 수정에 실패했습니다.");
            }
        });

        document.getElementById("btn-detail-delete")?.addEventListener("click", async () => {
            if (!detailTargetSticker || !currentBoardId) return;
            try {
                await apiRemoveSticker(currentBoardId, detailTargetSticker.sticker_index);
                document.getElementById("modal-sticker-detail")?.classList.add("hidden");
                await refreshBoardView(false);
                showToast("스티커를 떼어냈습니다.");
            } catch (err) {
                showToast("스티커 제거에 실패했습니다.");
            }
        });

        // 설정 모달 (3개 탭: 보드/보안 | 스티커 | 알림)
        function switchSettingsTab(tabKey) {
            const btnGen = document.getElementById("tab-btn-general");
            const btnStk = document.getElementById("tab-btn-stickers");
            const btnNotif = document.getElementById("tab-btn-notif");
            const contentGen = document.getElementById("tab-content-general");
            const contentStk = document.getElementById("tab-content-stickers");
            const contentNotif = document.getElementById("tab-content-notif");

            btnGen?.classList.toggle("active", tabKey === "general");
            btnStk?.classList.toggle("active", tabKey === "stickers");
            btnNotif?.classList.toggle("active", tabKey === "notif");

            contentGen?.classList.toggle("hidden", tabKey !== "general");
            contentStk?.classList.toggle("hidden", tabKey !== "stickers");
            contentNotif?.classList.toggle("hidden", tabKey !== "notif");

            if (tabKey === "stickers") {
                renderSettingsStickersTab();
            }
        }

        document.getElementById("btn-settings")?.addEventListener("click", () => {
            closeSidebar();
            if (!currentBoard) return;
            document.getElementById("edit-app-title").value =
                currentBoard.app_title || getAppStorage("global_app_title") || "칭찬 스티커판";
            document.getElementById("edit-board-title").value = currentBoard.title || "";
            document.getElementById("edit-target-count").value = String(currentBoard.target_count || 30);
            document.getElementById("edit-reward-text").value = currentBoard.reward_text || "";
            document.getElementById("edit-reader-name").value = currentBoard.reader_role_name || "조회 모드 (보기 전용)";
            document.getElementById("edit-editor-name").value = currentBoard.editor_role_name || "편집 모드 (스티커 부착)";
            document.getElementById("edit-new-pin").value = "";
            document.getElementById("edit-current-pin").value = "";
            updateRoleUI();
            switchSettingsTab("general");
            document.getElementById("modal-settings")?.classList.remove("hidden");
        });

        document.getElementById("btn-settings-close")?.addEventListener("click", () => {
            document.getElementById("modal-settings")?.classList.add("hidden");
        });

        document.getElementById("tab-btn-general")?.addEventListener("click", () => switchSettingsTab("general"));
        document.getElementById("tab-btn-stickers")?.addEventListener("click", () => switchSettingsTab("stickers"));
        document.getElementById("tab-btn-notif")?.addEventListener("click", () => switchSettingsTab("notif"));

        // 요구사항 2: 설정 탭 내 사용자 지정 스티커 추가 및 기존 이미지 교체 이벤트
        document.getElementById("btn-settings-unlock-editor")?.addEventListener("click", () => {
            openPinModal(() => renderSettingsStickersTab());
        });

        document.getElementById("btn-settings-add-custom")?.addEventListener("click", () => {
            if (!isEditorMode) {
                openPinModal(() => document.getElementById("input-settings-add-sticker-file")?.click());
                return;
            }
            document.getElementById("input-settings-add-sticker-file")?.click();
        });

        document.getElementById("input-settings-add-sticker-file")?.addEventListener("change", async (e) => {
            const file = e.target.files && e.target.files[0];
            e.target.value = "";
            if (!file || !currentBoardId) return;

            showToast("새 사용자 지정 스티커를 업로드 중입니다...");
            try {
                await apiUploadCustomSticker(currentBoardId, file);
                await refreshCustomStickersOnly();
                showToast("✨ 새 사용자 지정 스티커가 등록되었습니다!");
            } catch (err) {
                showToast(err.message || "스티커 추가 실패");
            }
        });

        document.getElementById("input-settings-replace-sticker-file")?.addEventListener("change", async (e) => {
            const file = e.target.files && e.target.files[0];
            e.target.value = "";
            const targetStickerId = replaceTargetCustomStickerId;
            replaceTargetCustomStickerId = null;
            if (!file || !targetStickerId || !currentBoardId) return;

            showToast("사용자 지정 스티커 이미지를 변경 중입니다...");
            try {
                await apiReplaceCustomSticker(currentBoardId, targetStickerId, { file });
                await refreshCustomStickersOnly();
                showToast("✨ 사용자 지정 스티커 이미지가 변경되었습니다!");
            } catch (err) {
                showToast(err.message || "이미지 변경 실패");
            }
        });

        document.getElementById("btn-settings-save")?.addEventListener("click", async () => {
            if (!isEditorMode || !currentBoardId) return;
            const appTitle = document.getElementById("edit-app-title").value.trim() || "칭찬 스티커판";
            const boardTitle = document.getElementById("edit-board-title").value.trim() || currentBoard.title;
            const targetCount = Math.min(Math.max(parseInt(document.getElementById("edit-target-count").value || "30", 10), 1), 100);
            const rewardText = document.getElementById("edit-reward-text").value.trim();
            const readerName = document.getElementById("edit-reader-name").value.trim() || "조회 모드 (보기 전용)";
            const editorName = document.getElementById("edit-editor-name").value.trim() || "편집 모드 (스티커 부착)";
            const newPin = document.getElementById("edit-new-pin").value.trim();
            const curPin = document.getElementById("edit-current-pin").value.trim();

            try {
                if (newPin) {
                    if (!/^[0-9A-Za-z!@#$%^&*_-]{4,16}$/.test(newPin)) {
                        showToast("새 PIN은 4~16자로 입력해 주세요.");
                        return;
                    }
                    if (!isLocalMode && supabaseClient) {
                        if (!curPin) {
                            showToast("PIN 변경 시 현재 PIN을 함께 입력해 주세요.");
                            return;
                        }
                        const { error: pinErr } = await supabaseClient.rpc("rotate_board_pin", {
                            p_board_id: currentBoardId,
                            p_current_pin: curPin,
                            p_new_pin: newPin,
                            p_editor_token: getEditorSessionToken(currentBoardId)
                        });
                        if (pinErr) throw new Error(pinErr.message || "현재 PIN이 일치하지 않습니다.");
                        const { data: reAuth } = await supabaseClient.rpc("verify_board_pin", {
                            p_board_id: currentBoardId,
                            p_pin: newPin
                        });
                        if (reAuth?.editor_token) {
                            setEditorSessionToken(currentBoardId, reAuth.editor_token, reAuth.expires_at || null);
                        }
                    } else {
                        const groupCode = extractBoardGroupCode(currentBoardId);
                        setAppStorage(`board_pin_${groupCode}`, newPin);
                        setAppStorage(`board_pin_${currentBoardId}`, newPin);
                    }
                }

                setAppStorage("global_app_title", appTitle);
                await apiUpdateBoardSettings(currentBoardId, {
                    app_title: appTitle,
                    title: boardTitle,
                    target_count: targetCount,
                    reward_text: rewardText,
                    reader_role_name: readerName,
                    editor_role_name: editorName,
                    custom_labels: currentBoard.custom_labels || {}
                });
                document.getElementById("modal-settings")?.classList.add("hidden");
                await refreshBoardView(false);
                showToast("설정이 저장되었습니다! ✨");
            } catch (err) {
                showToast(err.message || "설정 저장 실패");
            }
        });

        // 현재 스티커판 삭제
        document.getElementById("btn-delete-current-board")?.addEventListener("click", () => {
            document.getElementById("modal-settings")?.classList.add("hidden");
            document.getElementById("modal-confirm-delete")?.classList.remove("hidden");
        });
        document.getElementById("btn-confirm-delete-cancel")?.addEventListener("click", () => {
            document.getElementById("modal-confirm-delete")?.classList.add("hidden");
        });
        document.getElementById("btn-confirm-delete-ok")?.addEventListener("click", async () => {
            if (!currentBoardId) return;
            const targetId = currentBoardId;
            const groupCode = extractBoardGroupCode(targetId);
            document.getElementById("modal-confirm-delete")?.classList.add("hidden");
            try {
                await apiDeleteBoard(targetId);
                showToast("스티커판이 삭제되었습니다.");
                const remainingInGroup = await apiGetBoardsByGroupCode(groupCode);
                if (remainingInGroup.length > 0) {
                    await activateBoardById(remainingInGroup[0].id);
                } else {
                    currentBoardId = null;
                    currentGroupCode = null;
                    currentBoard = null;
                    currentGroupBoards = [];
                    removeAppStorage("current_board_id");
                    showOnboardingScreen("connect");
                }
            } catch (err) {
                showToast(err.message || "삭제 실패");
            }
        });

        // 요구사항 3: 배경 색상 변경 모달 ("색상 변경" 버튼 -> 즉시 "맞춤 설정" 탭 + 색조/채도/값 0~255 직접 입력)
        document.getElementById("btn-color-palette")?.addEventListener("click", () => {
            const currentHex = (currentBoard && currentBoard.theme_color) || selectedPaletteColor || DEFAULT_THEME_HEX;
            selectedPaletteColor = currentHex;
            customHsvState = hexToHsv255(currentHex);
            switchColorPaletteTab("presets");
            document.getElementById("modal-color-palette")?.classList.remove("hidden");
        });

        document.getElementById("color-tab-presets")?.addEventListener("click", () => switchColorPaletteTab("presets"));
        document.getElementById("color-tab-custom")?.addEventListener("click", () => switchColorPaletteTab("custom"));

        // "색상 변경" 클릭 시 즉시 "맞춤 설정" 탭으로 전환!
        document.getElementById("btn-go-custom-color")?.addEventListener("click", () => {
            switchColorPaletteTab("custom");
        });

        const bindHsvChannel = (channelKey, sliderId, numberInputId) => {
            const sliderEl = document.getElementById(sliderId);
            const numEl = document.getElementById(numberInputId);

            sliderEl?.addEventListener("input", () => {
                customHsvState[channelKey] = clampByte255(sliderEl.value);
                renderCustomHsvControls(true);
            });

            numEl?.addEventListener("input", () => {
                const raw = numEl.value.trim();
                if (raw === "") return; // 타이핑 중 빈 칸일 때는 커서 방해하지 않음
                const clamped = clampByte255(raw);
                customHsvState[channelKey] = clamped;
                if (Number(raw) > 255 || Number(raw) < 0) {
                    numEl.value = String(clamped);
                }
                renderCustomHsvControls(false);
            });

            numEl?.addEventListener("change", () => {
                const clamped = clampByte255(numEl.value);
                customHsvState[channelKey] = clamped;
                numEl.value = String(clamped);
                renderCustomHsvControls(true);
            });
        };

        bindHsvChannel("h", "slider-hsv-h", "input-hsv-h");
        bindHsvChannel("s", "slider-hsv-s", "input-hsv-s");
        bindHsvChannel("v", "slider-hsv-v", "input-hsv-v");

        document.getElementById("btn-color-reset")?.addEventListener("click", () => {
            selectedPaletteColor = DEFAULT_THEME_HEX;
            customHsvState = hexToHsv255(DEFAULT_THEME_HEX);
            renderColorPresets();
            renderCustomHsvControls(true);
        });

        document.getElementById("btn-color-close")?.addEventListener("click", () => {
            if (currentBoard) applyThemeColor(currentBoard.theme_color || DEFAULT_THEME_HEX);
            document.getElementById("modal-color-palette")?.classList.add("hidden");
        });

        document.getElementById("btn-color-apply")?.addEventListener("click", async () => {
            applyThemeColor(selectedPaletteColor);
            document.getElementById("modal-color-palette")?.classList.add("hidden");
            if (currentBoardId && isEditorMode) {
                try {
                    await apiUpdateBoardSettings(currentBoardId, { theme_color: selectedPaletteColor });
                    if (currentBoard) currentBoard.theme_color = selectedPaletteColor;
                    showToast(`🎨 테마 색상(${selectedPaletteColor})이 적용·동기화되었습니다.`);
                } catch (e) {}
            } else {
                showToast(`🎨 화면 색상(${selectedPaletteColor})이 적용되었습니다.`);
            }
        });

        // 알림 버튼 & 토글
        document.getElementById("btn-toggle-notif-sound")?.addEventListener("click", () => {
            playNotificationSound();
            requestPushPermissionInteractive();
        });
        document.getElementById("btn-open-notif-guide")?.addEventListener("click", () => {
            updateNotifHelpModalForPlatform();
            document.getElementById("modal-settings")?.classList.add("hidden");
            document.getElementById("modal-notif-help")?.classList.remove("hidden");
        });
        document.getElementById("btn-notif-help-close")?.addEventListener("click", () => {
            document.getElementById("modal-notif-help")?.classList.add("hidden");
        });
        document.getElementById("btn-notif-help-retry")?.addEventListener("click", () => {
            document.getElementById("modal-notif-help")?.classList.add("hidden");
            requestPushPermissionInteractive();
        });

        togglePush?.addEventListener("change", function () {
            setAppStorage("notif_setting_push", this.checked ? "true" : "false");
            if (this.checked) requestPushPermissionInteractive();
            else syncFcmTokenWithSupabase(currentBoardId, false);
        });
        toggleSound?.addEventListener("change", function () {
            setAppStorage("notif_setting_sound", this.checked ? "true" : "false");
            if (this.checked) playNotificationSound();
        });
        toggleVib?.addEventListener("change", function () {
            setAppStorage("notif_setting_vibrate", this.checked ? "true" : "false");
            if (this.checked) triggerDeviceVibration([150, 80, 150]);
        });

        // URL 파라미터(?board=...) 2중 방어 가드 & 첫 사용자 온보딩 분기
        const params = new URLSearchParams(window.location.search);
        const paramBoard = params.get("board");
        if (paramBoard) {
            const normalized = normalizeStickerBoardCode(paramBoard);
            if (isUniversalStickerBoard(normalized)) {
                const ok = await activateBoardById(normalized);
                if (!ok) showOnboardingScreen("connect");
            } else {
                console.warn(`[Isolation Guard] 타 앱 또는 잘못된 URL 보드 코드(${paramBoard}) 차단`);
                syncBrowserAddressBarBoard("");
                showOnboardingScreen("connect");
            }
        } else {
            const savedId = getAppStorage("current_board_id");
            const registered = getRegisteredBoards();
            if (savedId && isUniversalStickerBoard(savedId)) {
                await activateBoardById(savedId);
            } else if (registered.length > 0) {
                await activateBoardById(registered[0].id);
            } else {
                showOnboardingScreen("connect");
            }
        }

        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible" && currentBoardId) {
                refreshBoardView(false);
            }
        });

        // 모바일 소프트 키보드 활성화 시 포커스된 입력칸 자동 중앙 정렬
        document.addEventListener("focusin", (e) => {
            const target = e.target;
            if (
                target &&
                (target.tagName === "INPUT" || target.tagName === "TEXTAREA") &&
                target.type !== "checkbox" &&
                target.type !== "color" &&
                target.type !== "file" &&
                target.type !== "range"
            ) {
                setTimeout(() => {
                    try {
                        target.scrollIntoView({ behavior: "smooth", block: "center" });
                    } catch (err) {}
                }, 220);
            }
        });

        initNativeCapacitorBridge();
    });
}
