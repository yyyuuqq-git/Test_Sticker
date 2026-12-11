// ==========================================
// 스티치 칭찬나라 JavaScript 핵심 기능 제어
// ==========================================

// 1. 런타임 환경 분리 및 Supabase 연동 설정 (운영 DB 하드코딩 원천 제거)
const APP_NAMESPACE = "test";
const APP_STORAGE_PREFIX = "test_";
const PROTECTED_PRODUCTION_REFS = Object.freeze(["uewhzfktonpasqjnlzhm"]);

function getAppStorage(key, fallback = null) {
    try {
        const val = localStorage.getItem(APP_STORAGE_PREFIX + key);
        return val !== null ? val : fallback;
    } catch (e) {
        console.warn("getAppStorage error:", e);
        return fallback;
    }
}

function setAppStorage(key, val) {
    try {
        localStorage.setItem(APP_STORAGE_PREFIX + key, String(val));
    } catch (e) {
        console.warn("setAppStorage error:", e);
    }
}

function removeAppStorage(key) {
    try {
        localStorage.removeItem(APP_STORAGE_PREFIX + key);
    } catch (e) {
        console.warn("removeAppStorage error:", e);
    }
}

function getEditorSessionToken(boardId) {
    if (!boardId) return null;
    try {
        const key = `${APP_STORAGE_PREFIX}editor_token_${String(boardId).trim().toUpperCase()}`;
        return (typeof sessionStorage !== "undefined" && sessionStorage.getItem(key)) || null;
    } catch (e) {
        return null;
    }
}

function setEditorSessionToken(boardId, token) {
    if (!boardId) return;
    try {
        const key = `${APP_STORAGE_PREFIX}editor_token_${String(boardId).trim().toUpperCase()}`;
        if (typeof sessionStorage !== "undefined") {
            if (token) {
                sessionStorage.setItem(key, String(token));
            } else {
                sessionStorage.removeItem(key);
            }
        }
    } catch (e) {}
}

function loadRuntimeConfig() {
    const raw = (typeof window !== "undefined" && window.__PRAISE_STICKER_CONFIG__) || {};
    const environment = String(raw.environment || "local").trim().toLowerCase();
    const supabaseUrl = String(raw.supabaseUrl || "").trim();
    const supabasePublishableKey = String(raw.supabasePublishableKey || "").trim();

    if (environment === "production") {
        console.error("[Isolation Guard] Test_Sticker 앱은 production 모드로 실행할 수 없습니다. 로컬 모드로 격리합니다.");
        return { environment: "local", supabaseUrl: "", supabasePublishableKey: "" };
    }

    for (const prodRef of PROTECTED_PRODUCTION_REFS) {
        if (supabaseUrl.toLowerCase().includes(prodRef)) {
            console.error(`[Isolation Guard] 운영 Supabase 프로젝트(${prodRef}) 연결 시도가 차단되었습니다. 로컬 모드로 전환합니다.`);
            return { environment: "local", supabaseUrl: "", supabasePublishableKey: "" };
        }
    }

    if (supabasePublishableKey.startsWith("sb_secret_") || supabasePublishableKey.includes("service_role")) {
        console.error("[Security Guard] 브라우저 설정에 service_role 또는 secret 키를 사용할 수 없습니다. 로컬 모드로 전환합니다.");
        return { environment: "local", supabaseUrl: "", supabasePublishableKey: "" };
    }

    return { environment, supabaseUrl, supabasePublishableKey };
}

const RUNTIME_CONFIG = loadRuntimeConfig();
const SUPABASE_URL = RUNTIME_CONFIG.supabaseUrl;
const SUPABASE_ANON_KEY = RUNTIME_CONFIG.supabasePublishableKey;

let supabaseClient = null;
let isLocalMode = RUNTIME_CONFIG.environment === "local" || !SUPABASE_URL || !SUPABASE_ANON_KEY;

// 테스트 프로젝트 전용 보드 판별 (엄격한 3단계 양의 화이트리스트: 기본값 return false)
function isTestProjectBoard(b) {
    if (!b) return false;
    const idStr = String(typeof b === "string" ? b : (b.id || "")).trim().toUpperCase();
    const titleStr = String(typeof b === "object" && b && b.title ? b.title : "").trim().toUpperCase();

    if (!idStr || idStr.length > 64) return false;

    // 1단계 (배제): 모든 실사용자 운영 보드 접두사, 전용 ID 및 타 앱 키워드 즉각 차단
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
        idStr.startsWith("TEST-BOARD")
    ) {
        return false;
    }

    const forbiddenTitleKeywords = [
        "고양이", "야옹", "수산시장", "물고기", "생선", "어시장", "양건",
        "채소", "야채", "당근", "채건", "달", "우주", "별", "스티치",
        "욱이", "째욱", "업보", "건이"
    ];
    for (const kw of forbiddenTitleKeywords) {
        if (titleStr.includes(kw)) return false;
    }

    // 2단계 (화이트리스트): Rule 1 (`TEST_BOARD_1`, `TEST_BOARD_2`, ... 자연수, 0-padding 금지)
    if (/^TEST_BOARD_[1-9][0-9]*$/.test(idStr)) {
        return true;
    }

    // 3단계 (기본 폴백): 일치하지 않는 모든 보드 100% 차단
    return false;
}
const isCatBoard = isTestProjectBoard;

function normalizeTestBoardCode(rawCode) {
    let cleaned = String(rawCode || "").trim().toUpperCase();
    if (!cleaned) return "";
    if (/^[1-9][0-9]*$/.test(cleaned)) {
        return `TEST_BOARD_${cleaned}`;
    }
    if (!cleaned.startsWith("TEST_BOARD_") && !/^(BON_WOOK|MOON|LUNAR|CAT|KITTY|MEOW|GUN|CHAEDO|VEGE|FISH|0427)/.test(cleaned)) {
        const suffixMatch = cleaned.replace(/^TEST[-_]?BOARD[-_]?/i, "");
        if (/^[1-9][0-9]*$/.test(suffixMatch)) {
            return `TEST_BOARD_${parseInt(suffixMatch, 10)}`;
        }
    }
    return cleaned;
}

let initialBoardId = getAppStorage("current_board_id");
if (!initialBoardId || !isTestProjectBoard(initialBoardId)) {
    initialBoardId = "TEST_BOARD_1";
    setAppStorage("current_board_id", initialBoardId);
}
let currentBoardId = initialBoardId || "TEST_BOARD_1";
let currentBoard = null;
let currentStickers = [];
let isEditorMode = getAppStorage("is_editor") === "true";
let deleteTargetIndex = null;
let deleteTargetBoardId = null;
let memoTargetIndex = null;
let editTargetIndex = null;

if (!isLocalMode) {
    try {
        if (!window.supabase) {
            throw new Error("Supabase CDN 라이브러리가 로드되지 않았습니다.");
        }
        const baseFetch = window.fetch.bind(window);
        supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
            global: {
                headers: {
                    "x-app-namespace": APP_NAMESPACE
                },
                fetch: (url, options = {}) => {
                    const headers = new Headers(options.headers || {});
                    headers.set("x-app-namespace", APP_NAMESPACE);
                    const activeToken = getEditorSessionToken(currentBoardId);
                    if (activeToken && !headers.has("x-editor-token")) {
                        headers.set("x-editor-token", activeToken);
                    }
                    return baseFetch(url, { ...options, headers });
                }
            }
        });
        console.log(`Supabase 테스트 전용 연동이 활성화되었습니다 (namespace=${APP_NAMESPACE}).`);
    } catch (e) {
        console.error("Supabase 초기화 실패. 안전한 로컬 모드로 전환합니다.", e);
        isLocalMode = true;
    }
} else {
    console.log("안전한 '로컬 모드(기기 브라우저 격리 저장)'로 구동됩니다.");
}

// 기본 보드 정보가 설정되지 않은 경우 신규 생성을 유도합니다.

// 3. HTML DOM 요소
const loadingSpinner = document.getElementById("loading-spinner");
const appContent = document.querySelector(".app-content");
const roleIcon = document.getElementById("role-icon");
const roleText = document.getElementById("role-text");
const btnToggleRole = document.getElementById("btn-toggle-role");
const boardTitle = document.getElementById("board-title");
const boardCodeDisplay = document.getElementById("board-code-display");
const progressCount = document.getElementById("progress-count");
const progressBarFill = document.getElementById("progress-bar-fill");
const celebrationBanner = document.getElementById("celebration-banner");
const celebrationRewardDetail = document.getElementById("celebration-reward-detail");
const stickerGrid = document.getElementById("sticker-grid");

// 사이드바 관련 요소 추가
const btnMenu = document.getElementById("btn-menu");
const sidebar = document.getElementById("sidebar");
const sidebarOverlay = document.getElementById("sidebar-overlay");
const btnSidebarClose = document.getElementById("btn-sidebar-close");
const boardListContainer = document.getElementById("board-list");
const btnAddBoardSidebar = document.getElementById("btn-add-board-sidebar");
const inputCreateBoardTitle = document.getElementById("input-create-board-title");

// 모달 및 입력 폼 요소
const modalPin = document.getElementById("modal-pin");
const inputPin = document.getElementById("input-pin");
const pinError = document.getElementById("pin-error");
const btnPinCancel = document.getElementById("btn-pin-cancel");
const btnPinSubmit = document.getElementById("btn-pin-submit");

const modalSettings = document.getElementById("modal-settings");
const inputSwitchBoard = document.getElementById("input-switch-board");
const btnSwitchBoard = document.getElementById("btn-switch-board");
const appMainLogo = document.getElementById("app-main-logo");
const editAppTitle = document.getElementById("edit-app-title");
const editPin = document.getElementById("edit-pin");
const editReaderName = document.getElementById("edit-reader-name");
const editEditorName = document.getElementById("edit-editor-name");
const btnSettingsClose = document.getElementById("btn-settings-close");
const btnSettingsSave = document.getElementById("btn-settings-save");

// RGB 색상 팔레트 및 알림 모달 요소
const btnToggleNotifSound = document.getElementById("btn-toggle-notif-sound");
const modalNotifHelp = document.getElementById("modal-notif-help");
const btnNotifHelpClose = document.getElementById("btn-notif-help-close");
const btnNotifHelpRetry = document.getElementById("btn-notif-help-retry");
const btnColorPalette = document.getElementById("btn-color-palette");
const modalColorPalette = document.getElementById("modal-color-palette");
const btnColorApply = document.getElementById("btn-color-apply");
const btnColorReset = document.getElementById("btn-color-reset");
const btnColorClose = document.getElementById("btn-color-close");
const rangeR = document.getElementById("range-r");
const rangeG = document.getElementById("range-g");
const rangeB = document.getElementById("range-b");
const valR = document.getElementById("val-r");
const valG = document.getElementById("val-g");
const valB = document.getElementById("val-b");
const colorPreviewBox = document.getElementById("color-preview-box");
const colorPreviewText = document.getElementById("color-preview-text");
const inputCustomColor = document.getElementById("input-custom-color");

// 칭찬판 정보 수정 모달 요소 (길게 누르기 연동)
const modalBoardEdit = document.getElementById("modal-board-edit");
const editBoardTitle = document.getElementById("edit-board-title");
const editBoardTargetCount = document.getElementById("edit-board-target-count");
const editBoardReward = document.getElementById("edit-board-reward");
const btnBoardEditClose = document.getElementById("btn-board-edit-close");
const btnBoardEditSave = document.getElementById("btn-board-edit-save");

let editTargetBoard = null;

const modalDelete = document.getElementById("modal-delete");
const deleteConfirmText = document.getElementById("delete-confirm-text");
const btnDeleteCancel = document.getElementById("btn-delete-cancel");
const btnDeleteConfirm = document.getElementById("btn-delete-confirm");

const modalShare = document.getElementById("modal-share");
const btnCreateBoard = document.getElementById("btn-create-board");
const btnShareClose = document.getElementById("btn-share-close");

const welcomeScreen = document.getElementById("welcome-screen");
const welcomeConnectCard = document.getElementById("welcome-connect-card");
const welcomeCreateCard = document.getElementById("welcome-create-card");
const welcomeInputBoardId = document.getElementById("welcome-input-board-id");
const btnWelcomeConnect = document.getElementById("btn-welcome-connect");
const btnWelcomeShowCreate = document.getElementById("btn-welcome-show-create");
const btnWelcomeBack = document.getElementById("btn-welcome-back");

const setupBoardId = document.getElementById("setup-board-id");
const setupTitle = document.getElementById("setup-title");
const setupTargetCount = document.getElementById("setup-target-count");
const setupReward = document.getElementById("setup-reward");
const setupPin = document.getElementById("setup-pin");
const btnSetupSubmit = document.getElementById("btn-setup-submit");

const modalMemoInput = document.getElementById("modal-memo-input");
const inputStickerMemo = document.getElementById("input-sticker-memo");
const btnMemoCancel = document.getElementById("btn-memo-cancel");
const btnMemoSubmit = document.getElementById("btn-memo-submit");

const modalMemoView = document.getElementById("modal-memo-view");
const viewStickerMemoText = document.getElementById("view-sticker-memo-text");
const viewStickerCreatedAt = document.getElementById("view-sticker-created-at");
const viewStickerUpdatedAt = document.getElementById("view-sticker-updated-at");
const btnMemoViewClose = document.getElementById("btn-memo-view-close");

const memoEditArea = document.getElementById("memo-edit-area");
const inputEditStickerMemo = document.getElementById("input-edit-sticker-memo");
const btnMemoEditStart = document.getElementById("btn-memo-edit-start");
const btnMemoEditCancel = document.getElementById("btn-memo-edit-cancel");
const btnMemoEditSave = document.getElementById("btn-memo-edit-save");

// 공용 버튼 트리거
const btnShare = document.getElementById("btn-share");
const btnSettings = document.getElementById("btn-settings");

// ==========================================
// 4. 데이터베이스 / 로컬스토리지 통신 매핑 API
// ==========================================

// 보드 불러오기 (Universal Rule 4: 단일 조회 화이트리스트 가드 필수)
async function apiGetBoard(boardId) {
    if (!isTestProjectBoard(boardId)) return null;
    if (isLocalMode || !supabaseClient) {
        const localData = getAppStorage(`board_${boardId}`);
        if (localData) {
            const parsed = JSON.parse(localData);
            return isTestProjectBoard(parsed) ? parsed : null;
        }
        return null;
    } else {
        try {
            const fetchPromise = supabaseClient
                .from("praise_boards")
                .select("*")
                .eq("id", boardId)
                .eq("app_namespace", APP_NAMESPACE)
                .maybeSingle();

            const timeoutPromise = new Promise((_, reject) =>
                setTimeout(() => reject(new Error("Supabase timeout")), 3500)
            );

            const { data, error } = await Promise.race([fetchPromise, timeoutPromise]);
            if (error) throw error;
            if (data && isTestProjectBoard(data)) {
                setAppStorage(`board_${boardId}`, JSON.stringify(data));
                return data;
            }
            return null;
        } catch (e) {
            console.error("보드 조회 중 서버 에러 발생, 캐시를 반환합니다.", e);
            const cached = getAppStorage(`board_${boardId}`);
            if (cached) {
                const parsed = JSON.parse(cached);
                return isTestProjectBoard(parsed) ? parsed : null;
            }
            return null;
        }
    }
}

// 보드 생성 또는 수정 (평문 PIN을 public.praise_boards에 저장하지 않고 전용 RPC/토큰 사용)
async function apiCreateBoard(board) {
    if (!board || !isTestProjectBoard(board)) return false;

    const sanitizedLocalBoard = {
        id: board.id,
        app_namespace: APP_NAMESPACE,
        title: board.title,
        app_title: board.app_title || "",
        target_count: board.target_count || 30,
        reward_text: board.reward_text || "",
        theme_color: (board.theme_color || getAppStorage(`board_theme_color_${board.id}`) || "#EC4899").toUpperCase(),
        reader_role_name: board.reader_role_name || "여자친구 모드 (조회 전용)",
        editor_role_name: board.editor_role_name || "남자친구 모드 (부착 가능)",
        created_at: board.created_at || new Date().toISOString()
    };

    if (board.editor_pin) {
        setAppStorage(`board_pin_${board.id}`, board.editor_pin);
    }

    if (isLocalMode || !supabaseClient) {
        setAppStorage(`board_${board.id}`, JSON.stringify(sanitizedLocalBoard));
        return true;
    } else {
        try {
            const existingRemote = await supabaseClient
                .from("praise_boards")
                .select("id")
                .eq("id", board.id)
                .eq("app_namespace", APP_NAMESPACE)
                .maybeSingle();

            if (!existingRemote.data) {
                const { data: createdPayload, error: rpcError } = await supabaseClient.rpc(
                    "create_board_with_pin",
                    {
                        p_board_id: sanitizedLocalBoard.id,
                        p_title: sanitizedLocalBoard.title,
                        p_pin: board.editor_pin || getAppStorage(`board_pin_${board.id}`) || "1234",
                        p_target_count: sanitizedLocalBoard.target_count,
                        p_reward_text: sanitizedLocalBoard.reward_text,
                        p_theme_color: sanitizedLocalBoard.theme_color,
                        p_reader_role_name: sanitizedLocalBoard.reader_role_name,
                        p_editor_role_name: sanitizedLocalBoard.editor_role_name
                    }
                );
                if (rpcError) throw rpcError;
                if (createdPayload && createdPayload.editor_token) {
                    setEditorSessionToken(sanitizedLocalBoard.id, createdPayload.editor_token);
                }
            } else {
                const { error: updateError } = await supabaseClient
                    .from("praise_boards")
                    .update({
                        title: sanitizedLocalBoard.title,
                        app_title: sanitizedLocalBoard.app_title || null,
                        target_count: sanitizedLocalBoard.target_count,
                        reward_text: sanitizedLocalBoard.reward_text,
                        theme_color: sanitizedLocalBoard.theme_color,
                        reader_role_name: sanitizedLocalBoard.reader_role_name,
                        editor_role_name: sanitizedLocalBoard.editor_role_name
                    })
                    .eq("id", sanitizedLocalBoard.id)
                    .eq("app_namespace", APP_NAMESPACE);
                if (updateError) throw updateError;
            }

            setAppStorage(`board_${board.id}`, JSON.stringify(sanitizedLocalBoard));
            return true;
        } catch (e) {
            console.error("보드 생성/수정 실패", e);
            setAppStorage(`board_${board.id}`, JSON.stringify(sanitizedLocalBoard));
            return true;
        }
    }
}

// 보드 및 스티커 데이터베이스/로컬 캐시 완전 삭제 (2단계 일회용 확인 토큰 배리어 적용)
async function apiDeleteBoard(boardId) {
    if (!isTestProjectBoard(boardId)) return false;

    removeAppStorage(`board_${boardId}`);
    removeAppStorage(`stickers_${boardId}`);
    removeAppStorage(`board_pin_${boardId}`);
    removeAppStorage(`board_theme_color_${boardId}`);
    removeAppStorage(`app_title_${boardId}`);

    if (isLocalMode || !supabaseClient) {
        setEditorSessionToken(boardId, null);
        return true;
    } else {
        try {
            const activeToken = getEditorSessionToken(boardId);
            const { data: confirmGrant, error: issueError } = await supabaseClient.rpc(
                "issue_board_delete_confirmation",
                {
                    p_board_id: boardId,
                    p_editor_token: activeToken
                }
            );
            if (issueError) throw issueError;

            const { error: deleteError } = await supabaseClient.rpc(
                "delete_board_confirmed",
                {
                    p_board_id: boardId,
                    p_confirm_token: confirmGrant.confirm_token
                }
            );
            if (deleteError) throw deleteError;
            setEditorSessionToken(boardId, null);
            return true;
        } catch (e) {
            console.error("보드 삭제 실패", e);
            return false;
        }
    }
}

// 부착된 스티커 목록 가져오기
async function apiGetStickers(boardId) {
    if (!isTestProjectBoard(boardId)) return [];
    if (isLocalMode || !supabaseClient) {
        const localData = getAppStorage(`stickers_${boardId}`);
        return localData ? JSON.parse(localData) : [];
    } else {
        try {
            const fetchPromise = supabaseClient
                .from("praise_stickers")
                .select("*")
                .eq("board_id", boardId)
                .order("sticker_index", { ascending: true });

            const timeoutPromise = new Promise((_, reject) =>
                setTimeout(() => reject(new Error("Supabase timeout")), 3500)
            );

            const { data, error } = await Promise.race([fetchPromise, timeoutPromise]);
            if (error) throw error;
            setAppStorage(`stickers_${boardId}`, JSON.stringify(data || []));
            return data || [];
        } catch (e) {
            console.error("스티커 리스트 조회 중 서버 에러 발생, 캐시를 반환합니다.", e);
            const cached = getAppStorage(`stickers_${boardId}`);
            return cached ? JSON.parse(cached) : [];
        }
    }
}

// 스티커 부착
async function apiAddSticker(boardId, index, memo) {
    if (!isTestProjectBoard(boardId)) return false;
    const nowISO = new Date().toISOString();
    const parsedMeta = parseStickerMemo(memo);
    const stickerType = (parsedMeta.type !== null && parsedMeta.type >= 0 && parsedMeta.type <= 19) ? parsedMeta.type : 0;
    let result = false;
    if (isLocalMode || !supabaseClient) {
        const current = await apiGetStickers(boardId);
        if (!current.some(s => s.sticker_index === index)) {
            current.push({
                board_id: boardId,
                sticker_index: index,
                sticker_type: stickerType,
                memo: memo,
                created_at: nowISO,
                updated_at: nowISO
            });
            setAppStorage(`stickers_${boardId}`, JSON.stringify(current));
        }
        result = true;
    } else {
        try {
            const { error } = await supabaseClient
                .from("praise_stickers")
                .upsert({
                    board_id: boardId,
                    sticker_index: index,
                    sticker_type: stickerType,
                    memo: memo,
                    updated_at: nowISO
                }, { onConflict: "board_id,sticker_index" });
            if (error) throw error;
            result = true;
        } catch (e) {
            console.error("스티커 부착 실패", e);
            result = false;
        }
    }

    if (result) {
        // 1. Local BroadcastChannel (동일 기기 타 탭 실시간 알림)
        if (typeof stickerBroadcastChannel !== 'undefined' && stickerBroadcastChannel) {
            try {
                stickerBroadcastChannel.postMessage({
                    boardId: boardId,
                    stickerIndex: index,
                    memo: memo,
                    senderIsEditor: true,
                    timestamp: Date.now()
                });
            } catch (e) {
                console.warn("BroadcastChannel 메시지 전송 실패:", e);
            }
        }

        // 2. Supabase Realtime Broadcast (기기 간 50ms 초고속 실시간 푸시 알림 전송)
        if (supabaseClient) {
            try {
                const bChannel = realtimeChannel || supabaseClient.channel(`praise_stickers_realtime_${boardId}`);
                bChannel.send({
                    type: 'broadcast',
                    event: 'sticker_added',
                    payload: {
                        boardId: boardId,
                        stickerIndex: index,
                        memo: memo,
                        timestamp: Date.now()
                    }
                });
            } catch (e) {
                console.warn("Supabase Realtime Broadcast 전송 에러:", e);
            }
        }
    }

    return result;
}

// 스티커 메모 수정
async function apiUpdateStickerMemo(boardId, index, memo) {
    if (!isTestProjectBoard(boardId)) return false;
    const nowISO = new Date().toISOString();
    if (isLocalMode || !supabaseClient) {
        const current = await apiGetStickers(boardId);
        const sticker = current.find(s => s.sticker_index === index);
        if (sticker) {
            sticker.memo = memo;
            sticker.updated_at = nowISO;
            setAppStorage(`stickers_${boardId}`, JSON.stringify(current));
        }
        return true;
    } else {
        try {
            const { error } = await supabaseClient
                .from("praise_stickers")
                .update({
                    memo: memo,
                    updated_at: nowISO
                })
                .eq("board_id", boardId)
                .eq("sticker_index", index);
            if (error) throw error;
            return true;
        } catch (e) {
            console.error("스티커 메모 수정 실패", e);
            return false;
        }
    }
}

// 스티커 떼기
async function apiRemoveSticker(boardId, index) {
    if (!isTestProjectBoard(boardId)) return false;
    if (isLocalMode || !supabaseClient) {
        let current = await apiGetStickers(boardId);
        current = current.filter(s => s.sticker_index !== index);
        setAppStorage(`stickers_${boardId}`, JSON.stringify(current));
        return true;
    } else {
        try {
            const { error } = await supabaseClient
                .from("praise_stickers")
                .delete()
                .eq("board_id", boardId)
                .eq("sticker_index", index);
            if (error) throw error;
            return true;
        } catch (e) {
            console.error("스티커 제거 실패", e);
            return false;
        }
    }
}

// 테마 색상 메타데이터 DB/로컬 저장
async function apiSaveThemeColor(boardId, hex) {
    if (!hex || !boardId || !isTestProjectBoard(boardId)) return false;
    hex = hex.toUpperCase();
    const memoStr = `[theme:${hex}]`;
    const nowISO = new Date().toISOString();

    setAppStorage(`board_theme_color_${boardId}`, hex);

    if (isLocalMode || !supabaseClient) {
        let current = await apiGetStickers(boardId);
        let themeSticker = current.find(s => s.sticker_index === 999);
        if (themeSticker) {
            themeSticker.memo = memoStr;
            themeSticker.updated_at = nowISO;
        } else {
            current.push({
                board_id: boardId,
                sticker_index: 999,
                memo: memoStr,
                created_at: nowISO,
                updated_at: nowISO
            });
        }
        setAppStorage(`stickers_${boardId}`, JSON.stringify(current));
        return true;
    } else {
        try {
            await supabaseClient
                .from("praise_boards")
                .update({ theme_color: hex })
                .eq("id", boardId)
                .eq("app_namespace", APP_NAMESPACE);

            const { error } = await supabaseClient
                .from("praise_stickers")
                .upsert({
                    board_id: boardId,
                    sticker_index: 999,
                    sticker_type: 0,
                    memo: memoStr,
                    updated_at: nowISO
                }, { onConflict: "board_id,sticker_index" });
            if (error) throw error;
            return true;
        } catch (e) {
            console.error("테마 색상 DB 싱크 실패", e);
            return false;
        }
    }
}

// ==========================================
// 5. 귀여운 고양이 발바닥(젤리 🐾) 스티커 10종 빌더
// ==========================================
const CAT_PAWS = [
    { id: 0, name: "딸기 핑크 젤리 🍓", emoji: "🐾" },
    { id: 1, name: "밀크 핑크 젤리 🥛", emoji: "🐾" },
    { id: 2, name: "체리 블라섬 젤리 🌸", emoji: "🐾" },
    { id: 3, name: "치즈 냥이 젤리 🧀", emoji: "🐾" },
    { id: 4, name: "삼색이 냥이 젤리 🐱", emoji: "🐾" },
    { id: 5, name: "흑임자 핑크 젤리 🖤", emoji: "🐾" },
    { id: 6, name: "사쿠라 젤리 🌺", emoji: "🐾" },
    { id: 7, name: "꿀단지 젤리 🍯", emoji: "🐾" },
    { id: 8, name: "초코 핑크 젤리 🍫", emoji: "🐾" },
    { id: 9, name: "무지개 젤리 🌈", emoji: "🐾" }
];

let selectedStickerType = 0;

function parseStickerMemo(rawMemo) {
    if (!rawMemo) return { type: null, memo: "" };
    const match = String(rawMemo).match(/^\[type:(\d+)\]\s*(.*)/s);
    if (match) {
        return { type: parseInt(match[1], 10), memo: match[2] };
    }
    return { type: null, memo: rawMemo };
}

function getCatPawGraphic(type) {
    switch (type) {
        case 0: // 🍓 딸기 핑크 젤리
            return `
                <defs>
                    <linearGradient id="paw-bg-0" x1="0%" y1="0%" x2="100%" y2="100%">
                        <stop offset="0%" stop-color="#FFF0F5" />
                        <stop offset="100%" stop-color="#FCE7F3" />
                    </linearGradient>
                    <radialGradient id="pad-pink-0" cx="35%" cy="35%" r="65%">
                        <stop offset="0%" stop-color="#FFB6C1" />
                        <stop offset="60%" stop-color="#F472B6" />
                        <stop offset="100%" stop-color="#EC4899" />
                    </radialGradient>
                </defs>
                <circle cx="50" cy="50" r="44" fill="url(#paw-bg-0)" stroke="#FBCFE8" stroke-width="2.5" />
                <ellipse cx="27" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-0)" transform="rotate(-22 27 38)" />
                <ellipse cx="42" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-0)" transform="rotate(-7 42 27)" />
                <ellipse cx="58" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-0)" transform="rotate(7 58 27)" />
                <ellipse cx="73" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-0)" transform="rotate(22 73 38)" />
                <path d="M 32 58 C 30 46 42 42 50 48 C 58 42 70 46 68 58 C 66 70 58 74 50 72 C 42 74 34 70 32 58 Z" fill="url(#pad-pink-0)" />
                <ellipse cx="46" cy="52" rx="4" ry="2" fill="#FFFFFF" opacity="0.65" transform="rotate(-15 46 52)" />
                <circle cx="40" cy="24" r="2" fill="#FFFFFF" opacity="0.6" />
            `;
        case 1: // 🥛 밀크 핑크 젤리
            return `
                <defs>
                    <linearGradient id="paw-bg-1" x1="0%" y1="0%" x2="100%" y2="100%">
                        <stop offset="0%" stop-color="#FFFFFF" />
                        <stop offset="100%" stop-color="#FFF0F5" />
                    </linearGradient>
                    <radialGradient id="pad-pink-1" cx="35%" cy="35%" r="65%">
                        <stop offset="0%" stop-color="#FFD1DC" />
                        <stop offset="70%" stop-color="#FF8DA1" />
                        <stop offset="100%" stop-color="#F43F5E" />
                    </radialGradient>
                </defs>
                <circle cx="50" cy="50" r="44" fill="url(#paw-bg-1)" stroke="#FFD1DC" stroke-width="2.5" />
                <ellipse cx="27" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-1)" transform="rotate(-22 27 38)" />
                <ellipse cx="42" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-1)" transform="rotate(-7 42 27)" />
                <ellipse cx="58" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-1)" transform="rotate(7 58 27)" />
                <ellipse cx="73" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-1)" transform="rotate(22 73 38)" />
                <path d="M 32 58 C 30 46 42 42 50 48 C 58 42 70 46 68 58 C 66 70 58 74 50 72 C 42 74 34 70 32 58 Z" fill="url(#pad-pink-1)" />
                <ellipse cx="46" cy="52" rx="4" ry="2" fill="#FFFFFF" opacity="0.7" transform="rotate(-15 46 52)" />
            `;
        case 2: // 🌸 체리 블라섬 젤리
            return `
                <defs>
                    <radialGradient id="pad-pink-2" cx="35%" cy="35%" r="65%">
                        <stop offset="0%" stop-color="#FF90B3" />
                        <stop offset="70%" stop-color="#E11D48" />
                        <stop offset="100%" stop-color="#9F1239" />
                    </radialGradient>
                </defs>
                <circle cx="50" cy="50" r="44" fill="#FFE4E6" stroke="#FDA4AF" stroke-width="2.5" />
                <ellipse cx="27" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-2)" transform="rotate(-22 27 38)" />
                <ellipse cx="42" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-2)" transform="rotate(-7 42 27)" />
                <ellipse cx="58" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-2)" transform="rotate(7 58 27)" />
                <ellipse cx="73" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-2)" transform="rotate(22 73 38)" />
                <path d="M 32 58 C 30 46 42 42 50 48 C 58 42 70 46 68 58 C 66 70 58 74 50 72 C 42 74 34 70 32 58 Z" fill="url(#pad-pink-2)" />
                <ellipse cx="46" cy="52" rx="4" ry="2" fill="#FFFFFF" opacity="0.75" transform="rotate(-15 46 52)" />
            `;
        case 3: // 🧀 치즈 냥이 젤리
            return `
                <defs>
                    <radialGradient id="pad-pink-3" cx="35%" cy="35%" r="65%">
                        <stop offset="0%" stop-color="#FFA07A" />
                        <stop offset="70%" stop-color="#FF6B81" />
                        <stop offset="100%" stop-color="#D93855" />
                    </radialGradient>
                </defs>
                <circle cx="50" cy="50" r="44" fill="#FFEDD5" stroke="#FDBA74" stroke-width="2.5" />
                <path d="M 20 25 L 30 30 M 16 35 L 26 38" stroke="#FB923C" stroke-width="3.5" stroke-linecap="round" />
                <path d="M 80 25 L 70 30 M 84 35 L 74 38" stroke="#FB923C" stroke-width="3.5" stroke-linecap="round" />
                <ellipse cx="27" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-3)" transform="rotate(-22 27 38)" />
                <ellipse cx="42" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-3)" transform="rotate(-7 42 27)" />
                <ellipse cx="58" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-3)" transform="rotate(7 58 27)" />
                <ellipse cx="73" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-3)" transform="rotate(22 73 38)" />
                <path d="M 32 58 C 30 46 42 42 50 48 C 58 42 70 46 68 58 C 66 70 58 74 50 72 C 42 74 34 70 32 58 Z" fill="url(#pad-pink-3)" />
                <ellipse cx="46" cy="52" rx="4" ry="2" fill="#FFFFFF" opacity="0.7" transform="rotate(-15 46 52)" />
            `;
        case 4: // 🐱 삼색이 냥이 젤리
            return `
                <defs>
                    <radialGradient id="pad-pink-4" cx="35%" cy="35%" r="65%">
                        <stop offset="0%" stop-color="#FFB6C1" />
                        <stop offset="70%" stop-color="#F472B6" />
                        <stop offset="100%" stop-color="#BE185D" />
                    </radialGradient>
                </defs>
                <circle cx="50" cy="50" r="44" fill="#FAFAF9" stroke="#E7E5E4" stroke-width="2.5" />
                <path d="M 16 30 C 24 16 40 20 32 40 C 20 44 12 36 16 30 Z" fill="#F97316" opacity="0.85" />
                <path d="M 82 30 C 70 16 60 28 68 40 C 80 44 88 34 82 30 Z" fill="#44403C" opacity="0.85" />
                <ellipse cx="27" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-4)" transform="rotate(-22 27 38)" />
                <ellipse cx="42" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-4)" transform="rotate(-7 42 27)" />
                <ellipse cx="58" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-4)" transform="rotate(7 58 27)" />
                <ellipse cx="73" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-4)" transform="rotate(22 73 38)" />
                <path d="M 32 58 C 30 46 42 42 50 48 C 58 42 70 46 68 58 C 66 70 58 74 50 72 C 42 74 34 70 32 58 Z" fill="url(#pad-pink-4)" />
                <ellipse cx="46" cy="52" rx="4" ry="2" fill="#FFFFFF" opacity="0.75" transform="rotate(-15 46 52)" />
            `;
        case 5: // 🖤 흑임자 핑크 젤리
            return `
                <defs>
                    <radialGradient id="pad-pink-5" cx="35%" cy="35%" r="65%">
                        <stop offset="0%" stop-color="#FF66B2" />
                        <stop offset="70%" stop-color="#FF1A8C" />
                        <stop offset="100%" stop-color="#B30059" />
                    </radialGradient>
                </defs>
                <circle cx="50" cy="50" r="44" fill="#292524" stroke="#44403C" stroke-width="2.5" />
                <ellipse cx="27" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-5)" transform="rotate(-22 27 38)" />
                <ellipse cx="42" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-5)" transform="rotate(-7 42 27)" />
                <ellipse cx="58" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-5)" transform="rotate(7 58 27)" />
                <ellipse cx="73" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-5)" transform="rotate(22 73 38)" />
                <path d="M 32 58 C 30 46 42 42 50 48 C 58 42 70 46 68 58 C 66 70 58 74 50 72 C 42 74 34 70 32 58 Z" fill="url(#pad-pink-5)" />
                <ellipse cx="46" cy="52" rx="4" ry="2" fill="#FFFFFF" opacity="0.8" transform="rotate(-15 46 52)" />
            `;
        case 6: // 🌺 사쿠라 젤리
            return `
                <defs>
                    <radialGradient id="pad-pink-6" cx="35%" cy="35%" r="65%">
                        <stop offset="0%" stop-color="#FFC2D1" />
                        <stop offset="70%" stop-color="#FF70A6" />
                        <stop offset="100%" stop-color="#D81B60" />
                    </radialGradient>
                </defs>
                <circle cx="50" cy="50" r="44" fill="#FCE7F3" stroke="#F472B6" stroke-width="2.5" />
                <ellipse cx="27" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-6)" transform="rotate(-22 27 38)" />
                <ellipse cx="42" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-6)" transform="rotate(-7 42 27)" />
                <ellipse cx="58" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-6)" transform="rotate(7 58 27)" />
                <ellipse cx="73" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-6)" transform="rotate(22 73 38)" />
                <path d="M 32 58 C 30 46 42 42 50 48 C 58 42 70 46 68 58 C 66 70 58 74 50 72 C 42 74 34 70 32 58 Z" fill="url(#pad-pink-6)" />
                <ellipse cx="46" cy="52" rx="4" ry="2" fill="#FFFFFF" opacity="0.75" transform="rotate(-15 46 52)" />
            `;
        case 7: // 🍯 꿀단지 젤리
            return `
                <defs>
                    <radialGradient id="pad-pink-7" cx="35%" cy="35%" r="65%">
                        <stop offset="0%" stop-color="#FFB3BA" />
                        <stop offset="70%" stop-color="#FF5C8A" />
                        <stop offset="100%" stop-color="#C70039" />
                    </radialGradient>
                </defs>
                <circle cx="50" cy="50" r="44" fill="#FEF3C7" stroke="#FDE047" stroke-width="2.5" />
                <ellipse cx="27" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-7)" transform="rotate(-22 27 38)" />
                <ellipse cx="42" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-7)" transform="rotate(-7 42 27)" />
                <ellipse cx="58" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-7)" transform="rotate(7 58 27)" />
                <ellipse cx="73" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-7)" transform="rotate(22 73 38)" />
                <path d="M 32 58 C 30 46 42 42 50 48 C 58 42 70 46 68 58 C 66 70 58 74 50 72 C 42 74 34 70 32 58 Z" fill="url(#pad-pink-7)" />
                <ellipse cx="46" cy="52" rx="4" ry="2" fill="#FFFFFF" opacity="0.7" transform="rotate(-15 46 52)" />
            `;
        case 8: // 🍫 초코 핑크 젤리
            return `
                <defs>
                    <radialGradient id="pad-pink-8" cx="35%" cy="35%" r="65%">
                        <stop offset="0%" stop-color="#FF85A2" />
                        <stop offset="70%" stop-color="#FF477E" />
                        <stop offset="100%" stop-color="#A61C41" />
                    </radialGradient>
                </defs>
                <circle cx="50" cy="50" r="44" fill="#78350F" stroke="#92400E" stroke-width="2.5" />
                <ellipse cx="27" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-8)" transform="rotate(-22 27 38)" />
                <ellipse cx="42" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-8)" transform="rotate(-7 42 27)" />
                <ellipse cx="58" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-8)" transform="rotate(7 58 27)" />
                <ellipse cx="73" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-8)" transform="rotate(22 73 38)" />
                <path d="M 32 58 C 30 46 42 42 50 48 C 58 42 70 46 68 58 C 66 70 58 74 50 72 C 42 74 34 70 32 58 Z" fill="url(#pad-pink-8)" />
                <ellipse cx="46" cy="52" rx="4" ry="2" fill="#FFFFFF" opacity="0.8" transform="rotate(-15 46 52)" />
            `;
        case 9: // 🌈 무지개 젤리
            return `
                <defs>
                    <linearGradient id="paw-bg-9" x1="0%" y1="0%" x2="100%" y2="100%">
                        <stop offset="0%" stop-color="#FFD1DC" />
                        <stop offset="50%" stop-color="#E0F2FE" />
                        <stop offset="100%" stop-color="#F3E8FF" />
                    </linearGradient>
                    <radialGradient id="pad-pink-9" cx="35%" cy="35%" r="65%">
                        <stop offset="0%" stop-color="#FFA6C9" />
                        <stop offset="70%" stop-color="#F472B6" />
                        <stop offset="100%" stop-color="#C084FC" />
                    </radialGradient>
                </defs>
                <circle cx="50" cy="50" r="44" fill="url(#paw-bg-9)" stroke="#FBCFE8" stroke-width="2.5" />
                <ellipse cx="27" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-9)" transform="rotate(-22 27 38)" />
                <ellipse cx="42" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-9)" transform="rotate(-7 42 27)" />
                <ellipse cx="58" cy="27" rx="8" ry="10.5" fill="url(#pad-pink-9)" transform="rotate(7 58 27)" />
                <ellipse cx="73" cy="38" rx="7.5" ry="9.5" fill="url(#pad-pink-9)" transform="rotate(22 73 38)" />
                <path d="M 32 58 C 30 46 42 42 50 48 C 58 42 70 46 68 58 C 66 70 58 74 50 72 C 42 74 34 70 32 58 Z" fill="url(#pad-pink-9)" />
                <ellipse cx="46" cy="52" rx="4" ry="2" fill="#FFFFFF" opacity="0.8" transform="rotate(-15 46 52)" />
            `;
        default:
            return "";
    }
}

function getCatStickerSvg(index, isSticker, rawMemo = "") {
    const parsed = parseStickerMemo(rawMemo);
    const type = (parsed.type !== null && parsed.type >= 0 && parsed.type < 10) ? parsed.type : (index % 10);
    
    if (!isSticker) {
        return "";
    }
    return `
        <svg viewBox="0 0 100 100" class="cat-sticker-svg active">
            ${getCatPawGraphic(type)}
        </svg>
    `;
}

function renderStickerPickerGrid() {
    const gridContainer = document.getElementById("sticker-select-grid");
    if (!gridContainer) return;
    gridContainer.innerHTML = "";
    
    CAT_PAWS.forEach(creature => {
        const isSel = creature.id === selectedStickerType;
        const item = document.createElement("div");
        item.className = `sticker-option-item ${isSel ? "selected" : ""}`;
        item.dataset.creatureId = creature.id;
        item.innerHTML = `
            <div class="sticker-option-icon">
                <svg viewBox="0 0 100 100" style="width:100%; height:100%;">
                    ${getCatPawGraphic(creature.id)}
                </svg>
            </div>
            <span class="sticker-option-label">${creature.name}</span>
        `;
        
        const selectHandler = (e) => {
            if (e) e.stopPropagation();
            selectedStickerType = creature.id;
            gridContainer.querySelectorAll(".sticker-option-item").forEach(el => el.classList.remove("selected"));
            item.classList.add("selected");
        };

        item.addEventListener("click", selectHandler);
        item.addEventListener("touchstart", selectHandler, { passive: true });
        
        gridContainer.appendChild(item);
    });
}

// ==========================================
// 5.5 등록된 보드 목록 관리 및 사이드바 렌더링
// ==========================================

// 모든 스티커판 목록 조회 (서버 및 로컬 - TEST_BOARD_x 전용 화이트리스트 보드만 반환)
async function apiGetAllBoards() {
    const collectLocalTestBoards = () => {
        const boards = [];
        const prefix = `${APP_STORAGE_PREFIX}board_`;
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith(prefix) && !key.startsWith(`${APP_STORAGE_PREFIX}board_pin_`) && !key.startsWith(`${APP_STORAGE_PREFIX}board_theme_color_`) && !key.startsWith(`${APP_STORAGE_PREFIX}board_order`)) {
                try {
                    const board = JSON.parse(localStorage.getItem(key));
                    if (board && isTestProjectBoard(board)) {
                        boards.push(board);
                    }
                } catch (e) {}
            }
        }
        boards.sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
        return boards;
    };

    if (isLocalMode || !supabaseClient) {
        return collectLocalTestBoards();
    } else {
        try {
            const fetchPromise = supabaseClient
                .from("praise_boards")
                .select("*")
                .eq("app_namespace", APP_NAMESPACE)
                .eq("is_archived", false)
                .order("created_at", { ascending: true });

            const timeoutPromise = new Promise((_, reject) =>
                setTimeout(() => reject(new Error("Supabase timeout")), 3500)
            );

            const { data, error } = await Promise.race([fetchPromise, timeoutPromise]);
            if (error) throw error;
            return (data || []).filter(b => isTestProjectBoard(b));
        } catch (e) {
            console.error("전체 보드 조회 실패", e);
            return collectLocalTestBoards();
        }
    }
}

// 다음 순차적 보드 코드 생성 (Rule 1: 무조건 TEST_BOARD_1, TEST_BOARD_2, ... 자연수, 0-padding 금지)
async function getNextSequentialBoardCode() {
    const allBoards = await apiGetAllBoards();
    const regBoards = getRegisteredBoards();
    const seen = [...allBoards, ...regBoards];
    let maxNum = 0;

    seen.forEach(b => {
        if (b && b.id) {
            const idStr = String(b.id).trim().toUpperCase();
            const match = idStr.match(/^TEST_BOARD_([1-9][0-9]*)$/);
            if (match) {
                const num = parseInt(match[1], 10);
                if (!isNaN(num) && num > maxNum) {
                    maxNum = num;
                }
            }
        }
    });

    return `TEST_BOARD_${maxNum + 1}`;
}

// 보드 이름 수정 API
async function apiUpdateBoardTitle(boardId, newTitle) {
    if (!isTestProjectBoard(boardId)) return false;
    let board = await apiGetBoard(boardId);
    if (!board) return false;

    board.title = newTitle;
    const success = await apiCreateBoard(board);
    if (success) {
        addRegisteredBoard(boardId, newTitle);
        return true;
    }
    return false;
}

// 보드 아이템 정보 수정 모달 오픈 핸들러
async function openBoardEditModal(board) {
    let fullBoard = (await apiGetBoard(board.id)) || board;
    editTargetBoard = fullBoard;
    const hasPermission = getAppStorage("is_editor") === "true";

    if (hasPermission) {
        if (editBoardTitle) editBoardTitle.disabled = false;
        if (editBoardTargetCount) editBoardTargetCount.disabled = false;
        if (editBoardReward) editBoardReward.disabled = false;
        if (btnBoardEditSave) btnBoardEditSave.classList.remove("hidden");
    } else {
        if (editBoardTitle) editBoardTitle.disabled = true;
        if (editBoardTargetCount) editBoardTargetCount.disabled = true;
        if (editBoardReward) editBoardReward.disabled = true;
        if (btnBoardEditSave) btnBoardEditSave.classList.add("hidden");
    }

    if (editBoardTitle) editBoardTitle.value = fullBoard.title || "";
    if (editBoardTargetCount) editBoardTargetCount.value = fullBoard.target_count || 30;
    if (editBoardReward) editBoardReward.value = fullBoard.reward_text || "";

    if (modalBoardEdit) {
        modalBoardEdit.classList.remove("hidden");
    }
}

// 등록된 보드 목록 관리 헬퍼 함수들 (test_ 네임스페이스 격리)
function getRegisteredBoards() {
    const list = getAppStorage("registered_boards");
    try {
        const parsed = list ? JSON.parse(list) : [];
        return Array.isArray(parsed) ? parsed.filter(b => isTestProjectBoard(b)) : [];
    } catch (e) {
        return [];
    }
}

function addRegisteredBoard(boardId, title, rewardText) {
    if (!isTestProjectBoard({ id: boardId, title: title })) return;
    let list = getRegisteredBoards();
    const existingIndex = list.findIndex(b => b.id === boardId);
    if (existingIndex !== -1) {
        list[existingIndex].title = title;
        if (rewardText !== undefined) {
            list[existingIndex].reward_text = rewardText;
        }
    } else {
        list.push({ id: boardId, title: title, reward_text: rewardText || "" });
    }
    setAppStorage("registered_boards", JSON.stringify(list));
}

function getBoardOrder() {
    const saved = getAppStorage("board_order");
    try {
        const parsed = saved ? JSON.parse(saved) : [];
        return Array.isArray(parsed) ? parsed.filter(id => isTestProjectBoard(id)) : [];
    } catch (e) {
        return [];
    }
}

function saveBoardOrder(orderedIds) {
    const filteredIds = (orderedIds || []).filter(id => isTestProjectBoard(id));
    setAppStorage("board_order", JSON.stringify(filteredIds));

    let list = getRegisteredBoards();
    list.sort((a, b) => {
        const idxA = filteredIds.indexOf(a.id);
        const idxB = filteredIds.indexOf(b.id);
        if (idxA === -1) return 1;
        if (idxB === -1) return -1;
        return idxA - idxB;
    });
    setAppStorage("registered_boards", JSON.stringify(list));
}

function removeRegisteredBoard(boardId) {
    let list = getRegisteredBoards();
    list = list.filter(b => b.id !== boardId);
    setAppStorage("registered_boards", JSON.stringify(list));

    const orderList = getBoardOrder().filter(id => id !== boardId);
    setAppStorage("board_order", JSON.stringify(orderList));

    if (currentBoardId === boardId) {
        currentBoardId = list.length > 0 ? list[0].id : "TEST_BOARD_1";
        setAppStorage("current_board_id", currentBoardId);
    }
}

let lastBoardListFingerprint = "";

// 사이드바 내부 보드 목록 동적 렌더링 (지능적 핑거프린트 대조로 깜빡임 완전 방지)
async function renderBoardList(force = false) {
    if (!boardListContainer) return;
    try {
        // 1. 서버 및 로컬 전체 보드 목록 가져오기
        let serverBoards = (await apiGetAllBoards()) || [];
        let localList = getRegisteredBoards() || [];
        
        // 통합 맵으로 중복 제거 및 병합 (서버에 새로 생성된 보드도 자동 표시되도록 함)
        const boardMap = new Map();
        serverBoards.forEach(b => {
            if (b && b.id) {
                boardMap.set(b.id, { ...b });
            }
        });
        localList.forEach(b => {
            if (b && b.id) {
                const existing = boardMap.get(b.id) || {};
                boardMap.set(b.id, { ...existing, ...b });
            }
        });
        
        const combinedList = Array.from(boardMap.values());

        // 1.5 저장된 사용자 지정 보드 순서 적용
        const orderList = getBoardOrder() || [];
        if (orderList.length > 0) {
            combinedList.sort((a, b) => {
                const idxA = orderList.indexOf(a.id);
                const idxB = orderList.indexOf(b.id);
                if (idxA !== -1 && idxB !== -1) return idxA - idxB;
                if (idxA !== -1) return -1;
                if (idxB !== -1) return 1;
                return 0;
            });
        }

        const fingerprint = combinedList.map(b => `${b.id}:${b.title}:${b.reward_text}:${b.id === currentBoardId}`).join('|');
        
        // 변경 사항이 없으면 DOM 재작성 금지 (깜빡임 완전 차단!)
        if (!force && fingerprint === lastBoardListFingerprint) {
            return;
        }
        lastBoardListFingerprint = fingerprint;

        boardListContainer.innerHTML = "";
        
        // 2. 단일 리스트로 깔끔하게 렌더링
        if (combinedList.length === 0) {
            const emptyMsg = document.createElement("div");
            emptyMsg.style.fontSize = "11px";
            emptyMsg.style.color = "var(--text-muted)";
            emptyMsg.style.textAlign = "center";
            emptyMsg.style.padding = "10px 0";
            emptyMsg.textContent = "등록된 스티커판이 없습니다. 🧸";
            boardListContainer.appendChild(emptyMsg);
        } else {
            combinedList.forEach(board => {
                const item = createBoardItemDOM(board, true);
                boardListContainer.appendChild(item);
            });
        }
    } catch (e) {
        console.error("renderBoardList 렌더링 중 오류:", e);
    }
}

// 보드 아이템 DOM 요소 생성 헬퍼
function createBoardItemDOM(board, isLocal) {
    const isActive = board.id === currentBoardId;
    const item = document.createElement("div");
    item.className = `board-item ${isActive ? "active" : ""}`;
    item.dataset.boardId = board.id;
    
    const hasPermission = getAppStorage("is_editor") === "true";

    // 수정(연필) 아이콘 버튼 HTML (언제나 노출되어 상세 정보 수정 지원)
    const editButtonHtml = `
        <button class="btn-edit-board" title="스티커판 정보 수정">
            <span class="material-icons" style="font-size: 16px;">edit</span>
        </button>
    `;

    // 삭제(휴지통) 아이콘 버튼 HTML (로컬 및 편집 권한 보유 시에만 노출)
    const deleteButtonHtml = (isLocal && hasPermission) ? `
        <button class="btn-delete-board" title="삭제">
            <span class="material-icons" style="font-size: 16px;">delete</span>
        </button>
    ` : '';

    item.innerHTML = `
        <div class="board-item-info">
            <span class="board-item-title">${board.title}</span>
            <span class="board-item-code">보상: ${board.reward_text || '없음'}</span>
        </div>
        <div class="board-item-actions">
            ${editButtonHtml}
            ${deleteButtonHtml}
        </div>
    `;

    // 1. 클릭 시 스티커판 전환 이벤트 (드래그 중에는 클릭 전환 방지)
    let isReorderDrag = false;
    item.addEventListener("click", async () => {
        if (isReorderDrag) {
            isReorderDrag = false;
            return;
        }
        if (isActive) return;
        
        loadingSpinner.classList.remove("hidden");
        sidebar.classList.remove("open");
        sidebarOverlay.classList.add("hidden");
        
        currentBoardId = board.id;
        setAppStorage("current_board_id", currentBoardId);
        isEditorMode = getAppStorage("is_editor") === "true";
        updateRoleUI();
        await refreshApp();
        
        const newUrl = `${window.location.origin}${window.location.pathname}?board=${board.id}`;
        window.history.replaceState({ path: newUrl }, "", newUrl);
    });

    // 2. 롱프레스 터치/마우스 실시간 1:1 드래그 앤 드롭 재정렬 핸들러 (편집자 전용)
    let pressTimer = null;
    let startY = 0;
    let dragStartY = 0;
    let initialLayoutTop = 0;
    let isDragging = false;

    const startDragHandler = (e) => {
        if (e.type === 'mousedown' && e.button !== 0) return;
        const targetBtn = e.target.closest("button");
        if (targetBtn) return;

        isReorderDrag = false;
        startY = e.type.startsWith('touch') ? (e.touches[0] ? e.touches[0].clientY : 0) : e.clientY;

        pressTimer = setTimeout(() => {
            const canEdit = getAppStorage("is_editor") === "true";
            if (!canEdit) {
                showToast("편집자 권한(남자친구 모드)에서만 스티커판 순서를 변경할 수 있습니다. 🔒");
                return;
            }

            isDragging = true;
            isReorderDrag = true;
            dragStartY = startY;
            initialLayoutTop = item.offsetTop;

            item.classList.add("dragging");
            if (boardListContainer) boardListContainer.classList.add("is-reordering");
            if (navigator.vibrate) navigator.vibrate(40);

            item.style.transform = `translate3d(0, 0px, 0) scale(1.03)`;

            window.addEventListener("mousemove", onMoveHandler, { passive: false });
            window.addEventListener("touchmove", onMoveHandler, { passive: false });
            window.addEventListener("mouseup", onEndHandler);
            window.addEventListener("touchend", onEndHandler);
            window.addEventListener("touchcancel", onEndHandler);
        }, 350);
    };

    const cancelTimerHandler = (e) => {
        if (!isDragging && pressTimer) {
            const currentY = e.type.startsWith('touch') ? (e.touches[0] ? e.touches[0].clientY : 0) : e.clientY;
            if (Math.abs(currentY - startY) > 8) {
                clearTimeout(pressTimer);
                pressTimer = null;
            }
        }
    };

    const onMoveHandler = (e) => {
        if (!isDragging) return;
        if (e.cancelable) e.preventDefault();

        const currentY = e.type.startsWith('touch') ? (e.touches[0] ? e.touches[0].clientY : 0) : e.clientY;
        
        const currentLayoutTop = item.offsetTop;
        const deltaY = (currentY - dragStartY) - (currentLayoutTop - initialLayoutTop);
        item.style.transform = `translate3d(0, ${deltaY}px, 0) scale(1.03)`;

        const siblings = [...boardListContainer.querySelectorAll(".board-item:not(.dragging)")];
        let nextSibling = siblings.find(sibling => {
            const box = sibling.getBoundingClientRect();
            return currentY < box.top + box.height / 2;
        });

        if (nextSibling) {
            if (nextSibling !== item.nextSibling) {
                boardListContainer.insertBefore(item, nextSibling);
            }
        } else {
            if (item.nextSibling !== null) {
                boardListContainer.appendChild(item);
            }
        }
    };

    const onEndHandler = () => {
        if (pressTimer) {
            clearTimeout(pressTimer);
            pressTimer = null;
        }

        if (isDragging) {
            isDragging = false;
            item.classList.remove("dragging");
            item.style.transform = "";
            if (boardListContainer) boardListContainer.classList.remove("is-reordering");

            window.removeEventListener("mousemove", onMoveHandler);
            window.removeEventListener("touchmove", onMoveHandler);
            window.removeEventListener("mouseup", onEndHandler);
            window.removeEventListener("touchend", onEndHandler);
            window.removeEventListener("touchcancel", onEndHandler);

            const newOrderList = Array.from(boardListContainer.querySelectorAll(".board-item"))
                .map(el => el.dataset.boardId)
                .filter(Boolean);

            saveBoardOrder(newOrderList);

            setTimeout(() => {
                isReorderDrag = false;
            }, 100);
        } else {
            isReorderDrag = false;
        }
    };

    const endPressHandler = () => {
        if (!isDragging && pressTimer) {
            clearTimeout(pressTimer);
            pressTimer = null;
        }
    };

    item.addEventListener("mousedown", startDragHandler);
    item.addEventListener("mousemove", cancelTimerHandler);
    item.addEventListener("mouseup", endPressHandler);
    item.addEventListener("mouseleave", endPressHandler);

    item.addEventListener("touchstart", startDragHandler, { passive: true });
    item.addEventListener("touchmove", cancelTimerHandler, { passive: true });
    item.addEventListener("touchend", endPressHandler);
    item.addEventListener("touchcancel", endPressHandler);

    // 3. 수정 버튼 클릭 (보드 정보 수정 모달 팝업)
    const btnEdit = item.querySelector(".btn-edit-board");
    if (btnEdit) {
        btnEdit.addEventListener("mousedown", (e) => e.stopPropagation());
        btnEdit.addEventListener("mouseup", (e) => e.stopPropagation());
        btnEdit.addEventListener("touchstart", (e) => e.stopPropagation(), { passive: true });
        btnEdit.addEventListener("touchend", (e) => e.stopPropagation(), { passive: true });

        btnEdit.addEventListener("click", (e) => {
            e.stopPropagation();
            e.preventDefault();
            openBoardEditModal(board);
        });
    }

    // 4. 삭제 버튼 클릭 (완전 삭제 - 편집 권한 보유 시에만 작동)
    if (isLocal && hasPermission) {
        const btnDelete = item.querySelector(".btn-delete-board");
        if (btnDelete) {
            btnDelete.addEventListener("mousedown", (e) => e.stopPropagation());
            btnDelete.addEventListener("mouseup", (e) => e.stopPropagation());
            btnDelete.addEventListener("touchstart", (e) => e.stopPropagation(), { passive: true });
            btnDelete.addEventListener("touchend", (e) => e.stopPropagation(), { passive: true });

            btnDelete.addEventListener("click", (e) => {
                e.stopPropagation();
                e.preventDefault();
                deleteTargetBoardId = board.id;
                deleteTargetIndex = null;
                deleteConfirmText.textContent = `'${board.title}' 판을 삭제하시겠습니까?\n(실제 데이터와 스티커가 모두 영구 삭제됩니다.)`;
                modalDelete.classList.remove("hidden");
            });
        }
    }

    return item;
}

// ==========================================
// 6. 실시간 구독 및 스티커 부착 알림 로직
// ==========================================

// BroadcastChannel (동일 브라우저 타 탭 / Local 모드 실시간 연동)
const stickerBroadcastChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('praise_sticker_events') : null;

if (stickerBroadcastChannel) {
    stickerBroadcastChannel.onmessage = (event) => {
        const data = event.data;
        if (data && data.boardId === currentBoardId) {
            handleStickerAddedNotification(data.stickerIndex, data.memo, data.senderIsEditor);
        }
    };
}

// Web Audio API 오디오 챠임 효과음
let audioContextInstance = null;
function playNotificationSound() {
    if (getAppStorage("notif_setting_sound") === "false") return;
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        if (!audioContextInstance) {
            audioContextInstance = new AudioCtx();
        }
        if (audioContextInstance.state === 'suspended') {
            audioContextInstance.resume();
        }
        const ctx = audioContextInstance;

        // 1st Tone (C5 = 523.25Hz)
        const osc1 = ctx.createOscillator();
        const gain1 = ctx.createGain();
        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(523.25, ctx.currentTime);
        gain1.gain.setValueAtTime(0, ctx.currentTime);
        gain1.gain.linearRampToValueAtTime(0.25, ctx.currentTime + 0.04);
        gain1.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
        osc1.connect(gain1);
        gain1.connect(ctx.destination);
        osc1.start(ctx.currentTime);
        osc1.stop(ctx.currentTime + 0.35);

        // 2nd Tone (G5 = 783.99Hz)
        const osc2 = ctx.createOscillator();
        const gain2 = ctx.createGain();
        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(783.99, ctx.currentTime + 0.1);
        gain2.gain.setValueAtTime(0, ctx.currentTime + 0.1);
        gain2.gain.linearRampToValueAtTime(0.35, ctx.currentTime + 0.14);
        gain2.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
        osc2.connect(gain2);
        gain2.connect(ctx.destination);
        osc2.start(ctx.currentTime + 0.1);
        osc2.stop(ctx.currentTime + 0.6);
    } catch (e) {
        console.warn("오디오 알림 재생 중 오류 발생:", e);
    }
}

// 서비스 워커 (Service Worker) 등록 - 모바일 백그라운드 푸시 알림 지원
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js')
            .then(reg => console.log('📱 모바일 서비스 워커 등록 완료:', reg.scope))
            .catch(err => console.warn('서비스 워커 등록 실패:', err));
    });
}

// 모바일 푸시 알림 트리거 (개인 알림 설정 연동)
function triggerMobilePushNotification(title, body) {
    const pushOn = getAppStorage("notif_setting_push") !== "false";
    const vibrateOn = getAppStorage("notif_setting_vibrate") !== "false";

    if (!pushOn && !vibrateOn) return;

    const finalTitle = "새로운 스티커가 붙었습니다.";
    const finalBody = body || "새로운 스티커가 붙었습니다.";

    // 1. 모바일 진동 효과 (사용자 설정이 켜져 있는 경우에만 발동)
    if (vibrateOn && 'vibrate' in navigator) {
        try {
            navigator.vibrate([200, 100, 200, 100, 200]);
        } catch (e) {
            console.warn("진동 에러:", e);
        }
    }

    if (!pushOn) return;

    // 고유 알림 태그로 스마트폰 상단 알림 덮어쓰기 방지 (매번 알림 바 팝업 강제)
    const notifTag = 'praise-sticker-notif-' + Date.now();

    // 2. 서비스 워커 푸시 알림 시도 (모바일 백그라운드 상단 알림 바)
    if ('serviceWorker' in navigator && Notification.permission === "granted") {
        navigator.serviceWorker.ready.then(registration => {
            registration.showNotification(finalTitle, {
                body: finalBody,
                icon: 'https://cdn-icons-png.flaticon.com/512/616/616408.png',
                badge: 'https://cdn-icons-png.flaticon.com/512/616/616408.png',
                vibrate: vibrateOn ? [200, 100, 200, 100, 200] : [],
                tag: notifTag,
                renotify: true
            });
        }).catch(() => {
            sendBrowserNotification(finalTitle, finalBody);
        });
    } else {
        sendBrowserNotification(finalTitle, finalBody);
    }
}

// 모바일/브라우저 알림 권한 처리 및 해제 안내 모달 연동
function requestNotificationPermission() {
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    const isHttpInsecure = window.location.protocol === 'http:' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1';

    // HTTP 비보안 연결 경고 박스 노출 여부 제어
    const httpBox = document.getElementById("http-warning-box");
    if (httpBox) {
        httpBox.style.display = isHttpInsecure ? "block" : "none";
    }

    if (isHttpInsecure) {
        showToast("⚠️ HTTP 일반 주소에서는 알림이 자동 차단됩니다. HTTPS 주소를 이용해 주세요.");
        if (modalNotifHelp) modalNotifHelp.classList.remove("hidden");
        return;
    }

    if ("Notification" in window) {
        const currentPerm = Notification.permission;

        if (currentPerm === "granted") {
            showToast("📱 이미 모바일 푸시 알림이 활성화되어 있습니다.");
            triggerMobilePushNotification("🎉 모바일 알림 정상 동작 중!", "스티커가 붙으면 모바일 상단 알림이 표시됩니다.");
            return;
        }

        if (currentPerm === "denied") {
            showToast("⚠️ 알림 권한이 차단되어 있습니다. 안내창을 확인해 주세요.");
            if (modalNotifHelp) modalNotifHelp.classList.remove("hidden");
            return;
        }

        // permission === "default"
        try {
            Notification.requestPermission().then(permission => {
                if (permission === "granted") {
                    showToast("📱 모바일 푸시 알림이 활성화되었습니다!");
                    triggerMobilePushNotification("🎉 모바일 알림 활성화!", "스티커가 등록되면 모바일로 알림이 전송됩니다.");
                } else if (permission === "denied") {
                    showToast("⚠️ 알림 권한이 거부되었습니다. 해제법을 확인해 주세요.");
                    if (modalNotifHelp) modalNotifHelp.classList.remove("hidden");
                }
            }).catch(err => {
                console.warn("알림 권한 요청 에러:", err);
                if (modalNotifHelp) modalNotifHelp.classList.remove("hidden");
            });
        } catch (e) {
            console.warn("알림 권한 요청 동기 에러:", e);
            if (modalNotifHelp) modalNotifHelp.classList.remove("hidden");
        }
    } else {
        if (isIOS && !isStandalone) {
            showToast("🍎 iPhone에서는 홈 화면에 추가 후 실행해야 알림이 발송됩니다.");
            if (modalNotifHelp) modalNotifHelp.classList.remove("hidden");
        } else {
            showToast("ℹ️ 현재 브라우저는 웹 시스템 알림을 지원하지 않지만 인앱 알림/소리/진동은 정상 작동합니다.");
        }
    }
}

function sendBrowserNotification(title, body) {
    if ("Notification" in window && Notification.permission === "granted") {
        try {
            new Notification(title, {
                body: body,
                icon: "https://cdn-icons-png.flaticon.com/512/616/616408.png",
                tag: "praise-sticker-notification"
            });
        } catch (e) {
            console.warn("데스크톱 웹 알림 발송 중 오류:", e);
        }
    }
}

// HTML 특수문자 이스케이프 헬퍼
function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}



// 신규 스티커 슬롯 Highlight Glow 애니메이션
function highlightNewStickerSlot(stickerIndex) {
    if (stickerIndex === undefined || stickerIndex === null) return;
    const slot = document.getElementById(`sticker-slot-${stickerIndex}`) || document.querySelector(`[data-index="${stickerIndex}"]`);
    if (slot) {
        slot.classList.remove("newly-added-pulse");
        void slot.offsetWidth; // reflow
        slot.classList.add("newly-added-pulse");
        setTimeout(() => {
            slot.classList.remove("newly-added-pulse");
        }, 3000);
    }
}

// 스티커 부착 실시간 0초 감지 핸들러 (편집자 부착 순간 화면 업데이트 + 푸시 알림 동시 실행)
function handleStickerAddedNotification(stickerIndex, memo, senderIsEditor = false, targetBoardId = null) {
    const isCurrentBoard = !targetBoardId || targetBoardId === currentBoardId;

    // 1. 편집자 스티커 부착 순간 즉시 알림 동시 발동 (푸시 알림 + 소리 + 진동)
    playNotificationSound();
    triggerMobilePushNotification("새로운 스티커가 붙었습니다.", "새로운 스티커가 붙었습니다.");

    // 2. 현재 열려 있는 스티커판이면 화면 UI 즉시 갱신 및 슬롯 반짝임
    if (isCurrentBoard) {
        refreshApp().then(() => {
            highlightNewStickerSlot(stickerIndex);
        });
    }
}

let realtimeChannelsMap = new Map();
let lastProcessedStickerKey = null;

// 보유한 모든 스티커판 100% 이벤트 기반 실시간 수신 (편집자 부착 순간 0초 감지)
function setupRealtimeSubscription(boardId) {
    if (!boardId) return;

    // 사용자 등록 보드 목록 전체 수집
    const registered = getRegisteredBoards() || [];
    const targetBoardIds = new Set(registered.map(b => b.id));
    targetBoardIds.add(boardId);

    if (!supabaseClient || isLocalMode) return;

    try {
        targetBoardIds.forEach(bId => {
            if (realtimeChannelsMap.has(bId)) return;

            const channel = supabaseClient
                .channel(`praise_stickers_realtime_${bId}`)
                .on(
                    'broadcast',
                    { event: 'sticker_added' },
                    (eventPayload) => {
                        const data = eventPayload.payload;
                        if (data && data.boardId) {
                            const key = `${data.boardId}_${data.stickerIndex}_${data.timestamp}`;
                            if (lastProcessedStickerKey !== key) {
                                lastProcessedStickerKey = key;
                                handleStickerAddedNotification(data.stickerIndex, data.memo, false, data.boardId);
                            }
                        }
                    }
                )
                .on(
                    'postgres_changes',
                    { event: '*', schema: 'public', table: 'praise_stickers', filter: `board_id=eq.${bId}` },
                    (payload) => {
                        const newRecord = payload.new;
                        if (newRecord && newRecord.sticker_index === 999) {
                            const match = (newRecord.memo || "").match(/\[theme:(#[0-9A-Fa-f]{6})\]/);
                            if (match && bId === currentBoardId) {
                                applyThemeColor(match[1], false);
                            }
                        } else {
                            if (newRecord && newRecord.sticker_index !== undefined && newRecord.sticker_index !== null) {
                                const key = `${newRecord.board_id}_${newRecord.sticker_index}_DB`;
                                if (lastProcessedStickerKey !== key) {
                                    lastProcessedStickerKey = key;
                                    handleStickerAddedNotification(newRecord.sticker_index, newRecord.memo, false, newRecord.board_id);
                                } else if (bId === currentBoardId) {
                                    refreshApp();
                                }
                            } else if (bId === currentBoardId) {
                                refreshApp();
                            }
                        }
                    }
                )
                .subscribe();

            realtimeChannelsMap.set(bId, channel);
        });
    } catch (e) {
        console.warn("Realtime 구독 설정 에러:", e);
    }
}

// 현재 화면 리프레시
async function refreshApp() {
    try {
        // 1. 보드 정보 로드
        let board = await apiGetBoard(currentBoardId);
        if (!board) {
            const allTestBoards = await apiGetAllBoards();
            if (allTestBoards && allTestBoards.length > 0) {
                board = allTestBoards[0];
                currentBoardId = board.id;
                setAppStorage("current_board_id", currentBoardId);
            }
        }
        if (!board) {
            appContent.classList.add("hidden");
            welcomeScreen.classList.remove("hidden");

            if (welcomeConnectCard) welcomeConnectCard.classList.remove("hidden");
            if (welcomeCreateCard) welcomeCreateCard.classList.add("hidden");
            if (welcomeInputBoardId) welcomeInputBoardId.value = "";

            const fallbackCode = isTestProjectBoard(currentBoardId) ? currentBoardId : "TEST_BOARD_1";
            setupBoardId.value = fallbackCode;
            setupTitle.value = "TEST";
            setupTargetCount.value = "30";
            setupReward.value = "맛있는 디저트 데이트! 🍦";
            setupPin.value = "1234";
            return;
        }

        // 보드가 정상적으로 로드된 경우 설정창 숨기고 콘텐츠 노출
        welcomeScreen.classList.add("hidden");
        currentBoard = board;
        setupRealtimeSubscription(board.id);

        // 로컬 보드 목록 관리 및 갱신
        addRegisteredBoard(board.id, board.title, board.reward_text);
        renderBoardList();

        // 2. 스티커 정보 로드
        const rawStickers = await apiGetStickers(currentBoardId);

        // 2.5 테마 메타데이터(sticker_index === 999) 감지 및 즉시 적용
        const themeMeta = rawStickers.find(s => s.sticker_index === 999);
        let activeThemeColor = (currentBoard && currentBoard.theme_color) || getAppStorage(`board_theme_color_${currentBoardId}`) || "#EC4899";
        if (themeMeta && themeMeta.memo) {
            const match = themeMeta.memo.match(/\[theme:(#[0-9A-Fa-f]{6})\]/);
            if (match) {
                activeThemeColor = match[1];
                setAppStorage(`board_theme_color_${currentBoardId}`, activeThemeColor);
                if (currentBoard) currentBoard.theme_color = activeThemeColor;
            }
        }
        applyThemeColor(activeThemeColor, false);

        // 실제 보드에 표시할 스티커만 필터링 (index < 100)
        currentStickers = rawStickers.filter(s => s.sticker_index < 100);
        const activeIndices = new Set(currentStickers.map(s => s.sticker_index));

        // 3. 헤더 및 요약 카드 업데이트
        boardTitle.textContent = currentBoard.title;
        boardCodeDisplay.textContent = `보상: ${currentBoard.reward_text || '없음'}`;

        const targetCount = currentBoard.target_count;
        const completedCount = currentStickers.length;
        progressCount.textContent = `${completedCount} / ${targetCount} 개`;

        const percentage = Math.min((completedCount / targetCount) * 100, 100);
        progressBarFill.style.width = `${percentage}%`;

        // 축하 배너 처리
        if (completedCount >= targetCount) {
            celebrationRewardDetail.textContent = `${currentBoard.reward_text}을(를) 획득할 시간이에요! 🎁`;
            celebrationBanner.classList.remove("hidden");
        } else {
            celebrationBanner.classList.add("hidden");
        }

        // 4. 스티커 판 격자 그리기 (개수가 보존되어 있으면 DOM을 파괴하지 않고 상태만 개별 갱신하여 깜빡임 완전 방지)
        const existingSlots = Array.from(stickerGrid.children);
        if (existingSlots.length !== targetCount) {
            stickerGrid.innerHTML = "";
            for (let i = 0; i < targetCount; i++) {
                const slot = createSlotElement(i);
                stickerGrid.appendChild(slot);
            }
        }

        const currentSlotElements = stickerGrid.children;
        for (let i = 0; i < targetCount; i++) {
            const slot = currentSlotElements[i];
            if (!slot) continue;

            const stickerData = currentStickers.find(s => s.sticker_index === i);
            const isActive = !!stickerData;
            const rawMemo = stickerData && stickerData.memo ? stickerData.memo : "";

            const prevActive = slot.classList.contains("active");
            const prevMemo = slot.getAttribute("data-memo") || "";

            // 상태가 변경되었거나 내용이 비어있는 경우에만 부분 개별 갱신
            if (prevActive !== isActive || prevMemo !== rawMemo || !slot.hasChildNodes()) {
                slot.className = `grid-slot ${isActive ? "active" : ""}`;
                slot.setAttribute("data-memo", rawMemo);
                slot.innerHTML = `
                    ${getCatStickerSvg(i, isActive, rawMemo)}
                    <span class="slot-number">${i + 1}</span>
                `;
            }
        }

        // 5. 모달 내의 필드 업데이트 (현재 설정 대입)
        const savedAppTitle = (currentBoard && currentBoard.app_title) || getAppStorage(`app_title_${currentBoardId}`) || getAppStorage("global_app_title") || "테스트 칭찬판 🧪";
        if (appMainLogo) appMainLogo.textContent = savedAppTitle;
        if (editAppTitle) editAppTitle.value = savedAppTitle;
        if (editReaderName) editReaderName.value = currentBoard.reader_role_name || "여자친구 모드 (조회 전용)";
        if (editEditorName) editEditorName.value = currentBoard.editor_role_name || "남자친구 모드 (부착 가능)";
        if (editPin) editPin.value = "";

        // 컨텐츠 표출
        appContent.classList.remove("hidden");
    } catch (err) {
        console.error("refreshApp 실행 중 오류 발생:", err);
    } finally {
        // 로딩 종료 보장
        loadingSpinner.classList.add("hidden");
    }
}

// 단일 슬롯 DOM 요소 생성 헬퍼
function createSlotElement(i) {
    const slot = document.createElement("div");
    slot.className = "grid-slot";
    slot.id = `sticker-slot-${i}`;
    slot.setAttribute("data-index", i);

    let pressTimer = null;
    let preventClick = false;

    const startPress = (e) => {
        if (e.type === 'mousedown' && e.button !== 0) return;
        preventClick = false;
        pressTimer = setTimeout(() => {
            preventClick = true;
            const stickerData = currentStickers.find(s => s.sticker_index === i);
            handleSlotLongPress(i, !!stickerData);
        }, 600);
    };

    const cancelPress = () => {
        if (pressTimer) {
            clearTimeout(pressTimer);
            pressTimer = null;
        }
    };

    const endPress = () => {
        if (pressTimer) {
            clearTimeout(pressTimer);
            pressTimer = null;
        }
    };

    slot.addEventListener("mousedown", startPress);
    slot.addEventListener("mouseup", endPress);
    slot.addEventListener("mouseleave", cancelPress);

    slot.addEventListener("touchstart", startPress, { passive: true });
    slot.addEventListener("touchend", endPress, { passive: true });
    slot.addEventListener("touchcancel", cancelPress, { passive: true });
    slot.addEventListener("touchmove", cancelPress, { passive: true });

    slot.addEventListener("click", (e) => {
        if (preventClick) {
            e.preventDefault();
            preventClick = false;
            return;
        }
        const stickerData = currentStickers.find(s => s.sticker_index === i);
        handleSlotClick(i, !!stickerData);
    });

    return slot;
}

// 날짜 포맷 함수
function formatDate(dateStr) {
    if (!dateStr) return "";
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return "";
    
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const date = String(d.getDate()).padStart(2, '0');
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    
    return `${year}년 ${month}월 ${date}일 ${hours}:${minutes}`;
}

// 스티커 슬롯 클릭 제어 (짧은 클릭: 메모 작성 또는 조회)
async function handleSlotClick(index, isActive) {
    if (isActive) {
        // 이미 붙은 스티커 클릭 시: 메모 모달창 노출
        editTargetIndex = index;
        const sticker = currentStickers.find(s => s.sticker_index === index);
        const rawMemo = sticker && sticker.memo ? sticker.memo : "";
        const parsed = parseStickerMemo(rawMemo);
        
        const displayMemoText = parsed.memo ? parsed.memo : "등록된 칭찬 메모가 없습니다. 🧸";
        const createdDate = sticker && sticker.created_at ? formatDate(sticker.created_at) : "";
        const updatedDate = sticker && sticker.updated_at ? formatDate(sticker.updated_at) : "";

        // 최초 생성 시간과 최근 수정 시간의 차이가 5초 이상인 경우에만 실제 수정된 것으로 간주
        const createdTime = sticker && sticker.created_at ? new Date(sticker.created_at).getTime() : 0;
        const updatedTime = sticker && sticker.updated_at ? new Date(sticker.updated_at).getTime() : 0;
        const isModified = createdTime && updatedTime && Math.abs(updatedTime - createdTime) > 5000;

        viewStickerMemoText.textContent = displayMemoText;
        viewStickerCreatedAt.textContent = createdDate ? `최초 작성: ${createdDate}` : "";
        
        if (updatedDate && isModified) {
            viewStickerUpdatedAt.textContent = `최근 수정: ${updatedDate}`;
            viewStickerUpdatedAt.classList.remove("hidden");
        } else {
            viewStickerUpdatedAt.textContent = "";
            viewStickerUpdatedAt.classList.add("hidden");
        }

        // 수정/저장 관련 UI 초기화
        document.querySelector("#modal-memo-view .memo-view-content").classList.remove("hidden");
        memoEditArea.classList.add("hidden");
        btnMemoEditCancel.classList.add("hidden");
        btnMemoEditSave.classList.add("hidden");
        btnMemoViewClose.classList.remove("hidden");

        if (isEditorMode) {
            btnMemoEditStart.classList.remove("hidden");
        } else {
            btnMemoEditStart.classList.add("hidden");
        }

        modalMemoView.classList.remove("hidden");
    } else {
        // 빈칸 클릭 시: 편집자만 스티커 선택 & 메모 작성 모달 노출
        if (!isEditorMode) {
            showToast("스티커 추가는 남자친구(관리자)만 가능해요! 🐾");
            return;
        }
        memoTargetIndex = index;
        selectedStickerType = index % 10; // 기본 선택 스티커
        inputStickerMemo.value = "";
        
        renderStickerPickerGrid();
        
        modalMemoInput.classList.remove("hidden");
        inputStickerMemo.focus();
    }
}

// 스티커 슬롯 롱프레스 제어 (길게 누르기: 스티커 떼기)
async function handleSlotLongPress(index, isActive) {
    if (!isActive) return; // 빈칸은 롱프레스 무시

    if (!isEditorMode) {
        showToast("스티커 제거는 남자친구(관리자)만 가능해요! 🐾");
        return;
    }

    deleteTargetIndex = index;
    deleteConfirmText.textContent = `스티커를 떼겠습니까?`;
    modalDelete.classList.remove("hidden");
}

// ==========================================
// 7. 역할 모드 토글 (인증 및 로그아웃)
// ==========================================
function updateRoleUI() {
    const globalReaderName = getAppStorage("global_reader_role_name");
    const globalEditorName = getAppStorage("global_editor_role_name");

    if (isEditorMode) {
        if (btnToggleRole) btnToggleRole.className = "sidebar-role-btn editor-mode";
        if (roleIcon) roleIcon.textContent = "edit";
        if (roleText) roleText.textContent = globalEditorName || (currentBoard && currentBoard.editor_role_name) || "남자친구 모드 (부착 가능)";

        // 설정 모달 내 필드 활성화
        document.querySelectorAll(".editor-only-field").forEach(el => el.disabled = false);
        btnSettingsSave.classList.remove("hidden");
    } else {
        if (btnToggleRole) btnToggleRole.className = "sidebar-role-btn reader-mode";
        if (roleIcon) roleIcon.textContent = "visibility";
        if (roleText) roleText.textContent = globalReaderName || (currentBoard && currentBoard.reader_role_name) || "여자친구 모드 (조회 전용)";

        // 설정 모달 내 필드 비활성화
        document.querySelectorAll(".editor-only-field").forEach(el => el.disabled = true);
        btnSettingsSave.classList.add("hidden");
    }
}

// ==========================================
// 8. 다이얼로그 모달 상호작용 및 이벤트 리스너
// ==========================================

// 토스트 메시지 띄우기
let toastTimeout = null;
function showToast(message) {
    const toast = document.getElementById("toast");
    toast.textContent = message;
    toast.classList.remove("hidden");
    toast.style.opacity = 1;

    if (toastTimeout) clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
        toast.style.opacity = 0;
        setTimeout(() => toast.classList.add("hidden"), 300);
    }, 2500);
}

// PIN 번호 확인 처리 (Supabase 연동 시 해시 검증 RPC + 세션 토큰 발급, 로컬 모드 시 격리 검증)
btnPinSubmit.addEventListener("click", async () => {
    const pin = inputPin.value.trim();
    if (!pin) {
        pinError.classList.remove("hidden");
        return;
    }

    if (!isLocalMode && supabaseClient) {
        try {
            const { data, error } = await supabaseClient.rpc("verify_board_pin", {
                p_board_id: currentBoardId,
                p_pin: pin
            });
            if (error || !data || data.authenticated === false || !data.editor_token) {
                pinError.classList.remove("hidden");
                return;
            }
            setEditorSessionToken(currentBoardId, data.editor_token);
        } catch (e) {
            pinError.classList.remove("hidden");
            return;
        }
    } else {
        const requiredPin = getAppStorage(`board_pin_${currentBoardId}`) || "1234";
        if (pin !== requiredPin) {
            pinError.classList.remove("hidden");
            return;
        }
    }

    isEditorMode = true;
    setAppStorage("is_editor", "true");
    if (isLocalMode) {
        setAppStorage(`board_pin_${currentBoardId}`, pin);
    }
    inputPin.value = "";
    pinError.classList.add("hidden");
    modalPin.classList.add("hidden");
    updateRoleUI();
    refreshApp();
    showToast("편집 권한이 승인되었습니다! 🐾");
});

btnPinCancel.addEventListener("click", () => {
    inputPin.value = "";
    pinError.classList.add("hidden");
    modalPin.classList.add("hidden");
});

// 역할 전환 버튼
btnToggleRole.addEventListener("click", () => {
    if (isEditorMode) {
        isEditorMode = false;
        removeAppStorage("is_editor");
        setEditorSessionToken(currentBoardId, null);
        updateRoleUI();
        refreshApp();
        showToast("조회 전용 모드로 복귀했습니다.");
    } else {
        modalPin.classList.remove("hidden");
        inputPin.focus();
    }
});

// 새 칭찬판 만들기 다이얼로그 노출
if (btnShare) {
    btnShare.addEventListener("click", () => {
        modalShare.classList.remove("hidden");
        inputCreateBoardTitle.value = "";
        inputCreateBoardTitle.focus();
    });
}

btnShareClose.addEventListener("click", () => {
    modalShare.classList.add("hidden");
});

// 새로운 칭찬판 생성 (Rule 1: TEST_BOARD_1 -> TEST_BOARD_2 순차 코드 자동 생성)
btnCreateBoard.addEventListener("click", async () => {
    const titleVal = inputCreateBoardTitle.value.trim();
    const finalTitle = titleVal || "테스트 칭찬판 🧪";

    if (!isTestProjectBoard({ id: "TEST_BOARD_1", title: finalTitle })) {
        showToast("테스트 앱에서는 운영 보드 전용 키워드를 제목에 사용할 수 없습니다.");
        return;
    }

    loadingSpinner.classList.remove("hidden");
    modalShare.classList.add("hidden");

    const finalCode = await getNextSequentialBoardCode();
    const activeColor = (currentBoard && currentBoard.theme_color) || getAppStorage(`board_theme_color_${currentBoardId}`) || "#EC4899";
    const activePin = getAppStorage(`board_pin_${currentBoardId}`) || "1234";

    const newBoard = {
        id: finalCode,
        title: finalTitle,
        target_count: 30,
        reward_text: "테스트 보상 쿠폰 🎁",
        editor_pin: activePin,
        theme_color: activeColor,
        reader_role_name: "여자친구 모드 (조회 전용)",
        editor_role_name: "남자친구 모드 (부착 가능)",
        created_at: new Date().toISOString()
    };

    const success = await apiCreateBoard(newBoard);
    if (success) {
        currentBoardId = finalCode;
        setAppStorage("current_board_id", finalCode);
        setAppStorage(`board_theme_color_${finalCode}`, activeColor);
        await apiSaveThemeColor(finalCode, activeColor);
        setAppStorage("is_editor", "true");
        inputCreateBoardTitle.value = "";
        isEditorMode = true;
        updateRoleUI();
        await refreshApp();

        showToast(`새 테스트 칭찬판(${finalCode})이 생성되었습니다!`);
    } else {
        showToast("칭찬판 개설에 실패했습니다.");
        loadingSpinner.classList.add("hidden");
        modalShare.classList.remove("hidden");
    }
});

// 설정 다이얼로그 노출/숨김
btnSettings.addEventListener("click", () => {
    modalSettings.classList.remove("hidden");
});

btnSettingsClose.addEventListener("click", () => {
    modalSettings.classList.add("hidden");
});

// 칭찬판 코드 스위칭 (화이트리스트 검증 필수)
btnSwitchBoard.addEventListener("click", async () => {
    const code = normalizeTestBoardCode(inputSwitchBoard.value);
    if (!code) {
        showToast("코드를 입력해 주세요.");
        return;
    }
    if (!isTestProjectBoard(code)) {
        showToast("타 앱 보드 또는 허용되지 않는 코드 형식입니다. (예: TEST_BOARD_1)");
        return;
    }

    loadingSpinner.classList.remove("hidden");
    modalSettings.classList.add("hidden");

    const board = await apiGetBoard(code);
    if (board) {
        currentBoardId = code;
        setAppStorage("current_board_id", code);
        inputSwitchBoard.value = "";
        isEditorMode = getAppStorage("is_editor") === "true";
        updateRoleUI();
        await refreshApp();
        showToast(`칭찬판 '${board.title}'을 성공적으로 불러왔습니다!`);
    } else {
        showToast("존재하지 않는 칭찬판 공유 코드입니다.");
        loadingSpinner.classList.add("hidden");
        modalSettings.classList.remove("hidden");
    }
});

// 칭찬판 세부 설정 변경 및 저장 (보안 및 라벨 전용)
btnSettingsSave.addEventListener("click", async () => {
    if (!isEditorMode) return;

    loadingSpinner.classList.remove("hidden");
    modalSettings.classList.add("hidden");

    const newAppTitle = editAppTitle ? editAppTitle.value.trim() : "";
    const newPin = editPin.value.trim();
    const newReaderName = editReaderName.value.trim();
    const newEditorName = editEditorName.value.trim();

    if (newAppTitle) {
        setAppStorage(`app_title_${currentBoardId}`, newAppTitle);
        setAppStorage("global_app_title", newAppTitle);
        if (appMainLogo) appMainLogo.textContent = newAppTitle;
    }
    if (newPin) {
        if (!isLocalMode && supabaseClient) {
            const currentKnownPin = getAppStorage(`board_pin_${currentBoardId}`) || "1234";
            try {
                await supabaseClient.rpc("rotate_board_pin", {
                    p_board_id: currentBoardId,
                    p_current_pin: currentKnownPin,
                    p_new_pin: newPin,
                    p_editor_token: getEditorSessionToken(currentBoardId)
                });
            } catch (e) {
                console.warn("PIN 교체 RPC 알림:", e);
            }
        } else {
            setAppStorage(`board_pin_${currentBoardId}`, newPin);
        }
    }
    if (newReaderName) setAppStorage("global_reader_role_name", newReaderName);
    if (newEditorName) setAppStorage("global_editor_role_name", newEditorName);

    const updated = {
        ...currentBoard,
        app_title: newAppTitle || (currentBoard && currentBoard.app_title) || "테스트 칭찬판 🧪",
        reader_role_name: newReaderName || (currentBoard && currentBoard.reader_role_name) || "여자친구 모드 (조회 전용)",
        editor_role_name: newEditorName || (currentBoard && currentBoard.editor_role_name) || "남자친구 모드 (부착 가능)"
    };

    const success = await apiCreateBoard(updated);
    if (success) {
        currentBoard = updated;
        await refreshApp();
        showToast("칭찬판 보안 및 라벨 설정이 변경되었습니다. ✨");
    } else {
        showToast("설정 저장에 실패했습니다.");
        loadingSpinner.classList.add("hidden");
        modalSettings.classList.remove("hidden");
    }
});

// 칭찬판 정보 수정 저장 처리 (길게 누르기 모달)
btnBoardEditSave.addEventListener("click", async () => {
    if (!editTargetBoard) return;
    const hasPermission = getAppStorage("is_editor") === "true";
    if (!hasPermission) return;

    const count = parseInt(editBoardTargetCount.value);
    if (isNaN(count) || count < 1 || count > 100) {
        showToast("올바른 목표 개수(1~100)를 입력하세요.");
        return;
    }

    loadingSpinner.classList.remove("hidden");
    if (modalBoardEdit) modalBoardEdit.classList.add("hidden");

    const updatedBoard = {
        ...editTargetBoard,
        title: editBoardTitle.value.trim() || editTargetBoard.title,
        target_count: count,
        reward_text: editBoardReward.value.trim()
    };

    const success = await apiCreateBoard(updatedBoard);
    if (success) {
        // 로컬 레지스트리 목록 캐시 이름 및 보상 갱신
        addRegisteredBoard(editTargetBoard.id, updatedBoard.title, updatedBoard.reward_text);

        if (editTargetBoard.id === currentBoardId) {
            currentBoard = updatedBoard;
            await refreshApp();
        } else {
            renderBoardList();
            loadingSpinner.classList.add("hidden");
        }
        showToast("칭찬판이 성공적으로 수정되었습니다! ✨");
        editTargetBoard = null;
    } else {
        showToast("설정 저장에 실패했습니다.");
        loadingSpinner.classList.add("hidden");
        if (modalBoardEdit) modalBoardEdit.classList.remove("hidden");
    }
});

btnBoardEditClose.addEventListener("click", () => {
    editTargetBoard = null;
    if (modalBoardEdit) modalBoardEdit.classList.add("hidden");
});

// 스티커 제거 또는 스티커판 삭제 확인 처리
btnDeleteConfirm.addEventListener("click", async () => {
    loadingSpinner.classList.remove("hidden");
    modalDelete.classList.add("hidden");

    // (A) 스티커판(보드) 삭제 처리
    if (deleteTargetBoardId) {
        const boardIdToDelete = deleteTargetBoardId;
        deleteTargetBoardId = null;
        const wasActive = boardIdToDelete === currentBoardId;

        await apiDeleteBoard(boardIdToDelete);
        removeRegisteredBoard(boardIdToDelete);

        if (wasActive) {
            sidebar.classList.remove("open");
            sidebarOverlay.classList.add("hidden");
            isEditorMode = getAppStorage("is_editor") === "true";
            updateRoleUI();
            const newUrl = `${window.location.origin}${window.location.pathname}?board=${currentBoardId}`;
            window.history.replaceState({ path: newUrl }, "", newUrl);
            await refreshApp();
        } else {
            renderBoardList();
            loadingSpinner.classList.add("hidden");
        }
        showToast("스티커판이 완전히 삭제되었습니다.");
        return;
    }

    // (B) 스티커 제거 처리
    if (deleteTargetIndex === null) {
        loadingSpinner.classList.add("hidden");
        return;
    }

    const success = await apiRemoveSticker(currentBoardId, deleteTargetIndex);
    if (success) {
        showToast(`${deleteTargetIndex + 1}번째 스티커를 제거했습니다.`);
        deleteTargetIndex = null;
        await refreshApp();
    } else {
        showToast("스티커 제거 실패");
        loadingSpinner.classList.add("hidden");
    }
});

btnDeleteCancel.addEventListener("click", () => {
    deleteTargetIndex = null;
    deleteTargetBoardId = null;
    modalDelete.classList.add("hidden");
});

// 칭찬 메모 입력 모달 이벤트 리스너
btnMemoSubmit.addEventListener("click", async () => {
    if (memoTargetIndex === null) return;
    const memoText = inputStickerMemo.value.trim();
    const formattedMemo = `[type:${selectedStickerType}] ${memoText}`;

    loadingSpinner.classList.remove("hidden");
    modalMemoInput.classList.add("hidden");

    const success = await apiAddSticker(currentBoardId, memoTargetIndex, formattedMemo);
    if (success) {
        const pawName = CAT_PAWS[selectedStickerType] ? CAT_PAWS[selectedStickerType].name : "고양이 젤리";
        showToast(`${memoTargetIndex + 1}번째 칸에 ${pawName} 스티커 부착 완료! 🐾💖`);
        memoTargetIndex = null;
        await refreshApp();
    } else {
        showToast("스티커 부착 중 에러가 발생했습니다.");
        loadingSpinner.classList.add("hidden");
    }
});

btnMemoCancel.addEventListener("click", () => {
    memoTargetIndex = null;
    modalMemoInput.classList.add("hidden");
});

// 칭찬 메모 확인 모달 이벤트 리스너
btnMemoViewClose.addEventListener("click", () => {
    editTargetIndex = null;
    modalMemoView.classList.add("hidden");
});

// 메모 수정 시작
btnMemoEditStart.addEventListener("click", () => {
    if (editTargetIndex === null) return;
    const sticker = currentStickers.find(s => s.sticker_index === editTargetIndex);
    const parsed = parseStickerMemo(sticker && sticker.memo ? sticker.memo : "");
    inputEditStickerMemo.value = parsed.memo;
    
    // UI 전환
    document.querySelector("#modal-memo-view .memo-view-content").classList.add("hidden");
    memoEditArea.classList.remove("hidden");
    
    btnMemoEditStart.classList.add("hidden");
    btnMemoViewClose.classList.add("hidden");
    btnMemoEditCancel.classList.remove("hidden");
    btnMemoEditSave.classList.remove("hidden");
    
    inputEditStickerMemo.focus();
});

// 메모 수정 취소
btnMemoEditCancel.addEventListener("click", () => {
    document.querySelector("#modal-memo-view .memo-view-content").classList.remove("hidden");
    memoEditArea.classList.add("hidden");
    
    btnMemoEditStart.classList.remove("hidden");
    btnMemoViewClose.classList.remove("hidden");
    btnMemoEditCancel.classList.add("hidden");
    btnMemoEditSave.classList.add("hidden");
});

// 메모 수정 저장
btnMemoEditSave.addEventListener("click", async () => {
    if (editTargetIndex === null) return;
    const newMemoText = inputEditStickerMemo.value.trim();
    
    const sticker = currentStickers.find(s => s.sticker_index === editTargetIndex);
    const parsed = parseStickerMemo(sticker ? sticker.memo : "");
    const keepType = parsed.type !== null ? parsed.type : (editTargetIndex % 10);
    const formattedMemo = `[type:${keepType}] ${newMemoText}`;

    loadingSpinner.classList.remove("hidden");
    modalMemoView.classList.add("hidden");
    
    const success = await apiUpdateStickerMemo(currentBoardId, editTargetIndex, formattedMemo);
    if (success) {
        showToast("칭찬 메모가 수정되었습니다. ✨");
        editTargetIndex = null;
        await refreshApp();
    } else {
        showToast("메모 수정에 실패했습니다.");
        loadingSpinner.classList.add("hidden");
        modalMemoView.classList.remove("hidden");
    }
});
// ==========================================
// 8.5 RGB 색상 팔레트 및 전역 테마 처리 헬퍼
// ==========================================
function hexToRgb(hex) {
    hex = hex.replace(/^#/, '');
    if (hex.length === 3) {
        hex = hex.split('').map(c => c + c).join('');
    }
    const num = parseInt(hex, 16);
    return {
        r: (num >> 16) & 255,
        g: (num >> 8) & 255,
        b: num & 255
    };
}

function rgbToHex(r, g, b) {
    const toHex = (c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function adjustColorBrightness(hex, percent) {
    const { r, g, b } = hexToRgb(hex);
    const adjust = (val) => Math.max(0, Math.min(255, Math.round(val + (255 * (percent / 100)))));
    return rgbToHex(adjust(r), adjust(g), adjust(b));
}

function updatePaletteUI(hex) {
    if (!hex) hex = "#EC4899";
    hex = hex.toUpperCase();
    const { r, g, b } = hexToRgb(hex);

    if (rangeR) rangeR.value = r;
    if (rangeG) rangeG.value = g;
    if (rangeB) rangeB.value = b;
    if (valR) {
        if ('value' in valR) valR.value = r;
        valR.textContent = r;
    }
    if (valG) {
        if ('value' in valG) valG.value = g;
        valG.textContent = g;
    }
    if (valB) {
        if ('value' in valB) valB.value = b;
        valB.textContent = b;
    }
    if (inputCustomColor) inputCustomColor.value = hex;

    if (colorPreviewBox) colorPreviewBox.style.backgroundColor = hex;
    if (colorPreviewText) {
        if (document.activeElement !== colorPreviewText) {
            if ('value' in colorPreviewText) colorPreviewText.value = hex;
            colorPreviewText.textContent = hex;
        }
    }

    const presetBtns = document.querySelectorAll(".color-preset-btn");
    presetBtns.forEach(btn => {
        if (btn.getAttribute("data-color").toUpperCase() === hex) {
            btn.classList.add("active");
        } else {
            btn.classList.remove("active");
        }
    });
}

function applyThemeColor(hex, save = false) {
    if (!hex) hex = "#EC4899";
    hex = hex.toUpperCase();

    const darkHex = adjustColorBrightness(hex, -25);
    const lightHex = adjustColorBrightness(hex, 85);
    const bgStart = adjustColorBrightness(hex, 75);
    const bgEnd = adjustColorBrightness(hex, 60);
    const { r, g, b } = hexToRgb(hex);
    const glowStr = `rgba(${r}, ${g}, ${b}, 0.35)`;

    document.documentElement.style.setProperty("--stitch-primary", hex);
    document.documentElement.style.setProperty("--stitch-primary-dark", darkHex);
    document.documentElement.style.setProperty("--stitch-primary-light", lightHex);
    document.documentElement.style.setProperty("--stitch-bg-gradient-start", bgStart);
    document.documentElement.style.setProperty("--stitch-bg-gradient-end", bgEnd);
    document.documentElement.style.setProperty("--stitch-glow", glowStr);

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", hex);

    if (save && currentBoardId) {
        setAppStorage(`board_theme_color_${currentBoardId}`, hex);
        if (currentBoard) {
            currentBoard.theme_color = hex;
        }
        apiSaveThemeColor(currentBoardId, hex);
    }
}

// 모바일 푸시 알림 및 효과음 설정 버튼 이벤트
if (btnToggleNotifSound) {
    btnToggleNotifSound.addEventListener("click", () => {
        playNotificationSound();
        requestNotificationPermission();
    });
}

if (btnNotifHelpClose) {
    btnNotifHelpClose.addEventListener("click", () => {
        if (modalNotifHelp) modalNotifHelp.classList.add("hidden");
    });
}

if (btnNotifHelpRetry) {
    btnNotifHelpRetry.addEventListener("click", () => {
        if (modalNotifHelp) modalNotifHelp.classList.add("hidden");
        requestNotificationPermission();
    });
}

// 팔레트 모달 이벤트 핸들러 바인딩
if (btnColorPalette) {
    btnColorPalette.addEventListener("click", () => {
        if (!isEditorMode) {
            modalPin.classList.remove("hidden");
            if (inputPin) inputPin.focus();
            showToast("테마 색상 변경은 편집자 권한(비밀번호 PIN 인증)이 필요합니다. 🔒");
            return;
        }
        const savedColor = (currentBoard && currentBoard.theme_color) || getAppStorage(`board_theme_color_${currentBoardId}`) || "#EC4899";
        updatePaletteUI(savedColor);
        modalColorPalette.classList.remove("hidden");
    });
}

if (btnColorClose) {
    btnColorClose.addEventListener("click", () => {
        modalColorPalette.classList.add("hidden");
    });
}

function onRgbSliderChange() {
    const r = parseInt(rangeR.value, 10) || 0;
    const g = parseInt(rangeG.value, 10) || 0;
    const b = parseInt(rangeB.value, 10) || 0;
    const hex = rgbToHex(r, g, b);
    updatePaletteUI(hex);
}

function onRgbNumInputChange(isBlur = false) {
    let r = parseInt(valR ? valR.value : "0", 10);
    let g = parseInt(valG ? valG.value : "0", 10);
    let b = parseInt(valB ? valB.value : "0", 10);

    if (isNaN(r)) r = 0;
    if (isNaN(g)) g = 0;
    if (isNaN(b)) b = 0;

    if (r > 255) r = 255;
    if (g > 255) g = 255;
    if (b > 255) b = 255;
    if (r < 0) r = 0;
    if (g < 0) g = 0;
    if (b < 0) b = 0;

    if (isBlur) {
        if (valR) valR.value = r;
        if (valG) valG.value = g;
        if (valB) valB.value = b;
    }

    if (rangeR) rangeR.value = r;
    if (rangeG) rangeG.value = g;
    if (rangeB) rangeB.value = b;

    const hex = rgbToHex(r, g, b);
    if (inputCustomColor) inputCustomColor.value = hex;
    if (colorPreviewBox) colorPreviewBox.style.backgroundColor = hex;
    if (colorPreviewText) {
        if (document.activeElement !== colorPreviewText) {
            if ('value' in colorPreviewText) colorPreviewText.value = hex;
            colorPreviewText.textContent = hex;
        }
    }

    const presetBtns = document.querySelectorAll(".color-preset-btn");
    presetBtns.forEach(btn => {
        if (btn.getAttribute("data-color").toUpperCase() === hex) {
            btn.classList.add("active");
        } else {
            btn.classList.remove("active");
        }
    });
}

function parseHexColor(val) {
    if (!val) return null;
    let s = val.trim();
    if (s.startsWith("#")) s = s.slice(1);
    s = s.toUpperCase();
    if (!/^[0-9A-F]+$/.test(s)) return null;
    if (s.length === 3) {
        return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`;
    }
    if (s.length === 6) {
        return `#${s}`;
    }
    return null;
}

function onHexInputChange(isBlur = false) {
    if (!colorPreviewText) return;
    let val = colorPreviewText.value.trim().toUpperCase();
    if (val && !val.startsWith("#")) {
        val = "#" + val;
    }

    const parsedHex = parseHexColor(val);
    if (parsedHex) {
        const { r, g, b } = hexToRgb(parsedHex);
        if (rangeR) rangeR.value = r;
        if (rangeG) rangeG.value = g;
        if (rangeB) rangeB.value = b;
        if (valR) { if ('value' in valR) valR.value = r; valR.textContent = r; }
        if (valG) { if ('value' in valG) valG.value = g; valG.textContent = g; }
        if (valB) { if ('value' in valB) valB.value = b; valB.textContent = b; }
        if (inputCustomColor) inputCustomColor.value = parsedHex;
        if (colorPreviewBox) colorPreviewBox.style.backgroundColor = parsedHex;

        const presetBtns = document.querySelectorAll(".color-preset-btn");
        presetBtns.forEach(btn => {
            if (btn.getAttribute("data-color").toUpperCase() === parsedHex) {
                btn.classList.add("active");
            } else {
                btn.classList.remove("active");
            }
        });

        if (isBlur) {
            colorPreviewText.value = parsedHex;
        }
    } else if (isBlur) {
        const r = parseInt(rangeR ? rangeR.value : "0", 10) || 0;
        const g = parseInt(rangeG ? rangeG.value : "0", 10) || 0;
        const b = parseInt(rangeB ? rangeB.value : "0", 10) || 0;
        colorPreviewText.value = rgbToHex(r, g, b);
    }
}

if (colorPreviewText && colorPreviewText.tagName === "INPUT") {
    colorPreviewText.addEventListener("input", () => onHexInputChange(false));
    colorPreviewText.addEventListener("change", () => onHexInputChange(true));
    colorPreviewText.addEventListener("blur", () => onHexInputChange(true));
    colorPreviewText.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            colorPreviewText.blur();
        }
    });
}

if (rangeR) rangeR.addEventListener("input", onRgbSliderChange);
if (rangeG) rangeG.addEventListener("input", onRgbSliderChange);
if (rangeB) rangeB.addEventListener("input", onRgbSliderChange);

if (valR) {
    valR.addEventListener("input", () => onRgbNumInputChange(false));
    valR.addEventListener("change", () => onRgbNumInputChange(true));
    valR.addEventListener("blur", () => onRgbNumInputChange(true));
}
if (valG) {
    valG.addEventListener("input", () => onRgbNumInputChange(false));
    valG.addEventListener("change", () => onRgbNumInputChange(true));
    valG.addEventListener("blur", () => onRgbNumInputChange(true));
}
if (valB) {
    valB.addEventListener("input", () => onRgbNumInputChange(false));
    valB.addEventListener("change", () => onRgbNumInputChange(true));
    valB.addEventListener("blur", () => onRgbNumInputChange(true));
}

if (inputCustomColor) {
    inputCustomColor.addEventListener("input", (e) => {
        updatePaletteUI(e.target.value);
    });
}

document.querySelectorAll(".color-preset-btn").forEach(btn => {
    btn.addEventListener("click", () => {
        const color = btn.getAttribute("data-color");
        updatePaletteUI(color);
    });
});

if (btnColorReset) {
    btnColorReset.addEventListener("click", () => {
        if (!isEditorMode) {
            showToast("편집 권한이 필요합니다. 🔒");
            return;
        }
        updatePaletteUI("#EC4899");
        applyThemeColor("#EC4899", true);
        showToast("테마 색상이 기본값(#EC4899)으로 초기화되었습니다.");
    });
}

if (btnColorApply) {
    btnColorApply.addEventListener("click", () => {
        if (!isEditorMode) {
            showToast("편집 권한이 필요합니다. 🔒");
            return;
        }
        const r = parseInt(rangeR.value, 10) || 0;
        const g = parseInt(rangeG.value, 10) || 0;
        const b = parseInt(rangeB.value, 10) || 0;
        const hex = rgbToHex(r, g, b);
        applyThemeColor(hex, true);
        modalColorPalette.classList.add("hidden");
        showToast(`테마 색상이 ${hex} (으)로 변경되었습니다! 🎨`);
    });
}

// ==========================================
// 9. 앱 초기 구동 및 실시간 데이터 싱크 폴링
// ==========================================
document.addEventListener("DOMContentLoaded", () => {
    // 1. 본 앱 네임스페이스(test_) 전용 등록 목록 자동 정제 (타 앱 캐시 일괄 삭제 루프 절대 금지)
    try {
        const boards = JSON.parse(getAppStorage("registered_boards") || "[]");
        if (Array.isArray(boards)) {
            const cleaned = boards.filter(b => isTestProjectBoard(b));
            if (cleaned.length !== boards.length) {
                setAppStorage("registered_boards", JSON.stringify(cleaned));
            }
        }
    } catch (e) {
        console.error("로컬 스토리지 칭찬판 리스트 정리 중 오류:", e);
    }

    // 2. URL 쿼리 파라미터(?board=...) 2중 방어 가드 (Universal Rule 4)
    const urlParams = new URLSearchParams(window.location.search);
    const boardParam = urlParams.get("board");
    if (boardParam) {
        const candidateId = boardParam.trim().toUpperCase();
        if (isTestProjectBoard(candidateId)) {
            currentBoardId = candidateId;
            setAppStorage("current_board_id", currentBoardId);
            isEditorMode = getAppStorage("is_editor") === "true";
        } else {
            console.warn(`[Isolation Guard] 허용되지 않는 URL 보드 파라미터(${boardParam}) 차단 및 자동 교정`);
            const reg = getRegisteredBoards();
            currentBoardId = reg.length > 0 ? reg[0].id : "TEST_BOARD_1";
            setAppStorage("current_board_id", currentBoardId);
            const correctedUrl = `${window.location.origin}${window.location.pathname}?board=${currentBoardId}`;
            window.history.replaceState({ path: correctedUrl }, "", correctedUrl);
        }
    }

    updateRoleUI();
    refreshApp();

    // 사이드바 토글 및 기능 바인딩
    if (btnMenu) {
        btnMenu.addEventListener("click", () => {
            sidebar.classList.add("open");
            sidebarOverlay.classList.remove("hidden");
            renderBoardList(true); // 열릴 때 최신 목록 렌더링
        });
    }

    if (btnSidebarClose) {
        btnSidebarClose.addEventListener("click", () => {
            sidebar.classList.remove("open");
            sidebarOverlay.classList.add("hidden");
        });
    }

    if (sidebarOverlay) {
        sidebarOverlay.addEventListener("click", () => {
            sidebar.classList.remove("open");
            sidebarOverlay.classList.add("hidden");
        });
    }
    
    if (btnAddBoardSidebar) {
        btnAddBoardSidebar.addEventListener("click", () => {
            sidebar.classList.remove("open");
            sidebarOverlay.classList.add("hidden");
            
            // 공유/생성 모달을 열고 새 보드 생성 인풋에 포커싱
            modalShare.classList.remove("hidden");
            inputCreateBoardTitle.value = "";
            inputCreateBoardTitle.focus();
        });
    }

    // 2. 웰컴 스크린 칭찬판 최초 생성 처리 (접두사 TEST_BOARD_ 자동 부여 및 화이트리스트 검증)
    btnSetupSubmit.addEventListener("click", async () => {
        const code = normalizeTestBoardCode(setupBoardId.value);
        const title = setupTitle.value.trim();
        const target = parseInt(setupTargetCount.value, 10);
        const reward = setupReward.value.trim();
        const pin = setupPin.value.trim();

        if (!code || !isTestProjectBoard({ id: code, title: title })) {
            showToast("유효한 테스트 보드 코드(예: TEST_BOARD_1)와 제목만 사용할 수 있습니다.");
            return;
        }
        if (!title) {
            showToast("칭찬판 제목을 입력해 주세요.");
            return;
        }
        if (isNaN(target) || target < 1 || target > 100) {
            showToast("올바른 목표 개수(1~100)를 입력하세요.");
            return;
        }
        if (!pin) {
            showToast("비밀번호 PIN을 입력해 주세요.");
            return;
        }

        loadingSpinner.classList.remove("hidden");
        welcomeScreen.classList.add("hidden");

        const newBoard = {
            id: code,
            title: title,
            target_count: target,
            reward_text: reward,
            editor_pin: pin,
            created_at: new Date().toISOString()
        };

        const success = await apiCreateBoard(newBoard);
        if (success) {
            currentBoardId = code;
            setAppStorage("current_board_id", code);
            setAppStorage("is_editor", "true");
            if (isLocalMode) {
                setAppStorage("global_editor_pin", pin);
            }
            isEditorMode = true;
            updateRoleUI();
            await refreshApp();
            showToast("칭찬판이 성공적으로 개설되었습니다! 🚀");

            const newUrl = `${window.location.origin}${window.location.pathname}?board=${code}`;
            window.history.replaceState({ path: newUrl }, "", newUrl);
        } else {
            showToast("칭찬판 개설에 실패했습니다.");
            welcomeScreen.classList.remove("hidden");
            loadingSpinner.classList.add("hidden");
        }
    });

    // 3. 웰컴 스크린 접속하기 처리 (화이트리스트 2중 방어)
    if (btnWelcomeConnect) {
        btnWelcomeConnect.addEventListener("click", async () => {
            const code = normalizeTestBoardCode(welcomeInputBoardId.value);
            if (!code) {
                showToast("공유 코드를 입력해 주세요.");
                return;
            }
            if (!isTestProjectBoard(code)) {
                showToast("타 앱 보드 또는 허용되지 않는 코드 형식입니다. (예: TEST_BOARD_1)");
                return;
            }

            loadingSpinner.classList.remove("hidden");
            const board = await apiGetBoard(code);
            if (board) {
                currentBoardId = code;
                setAppStorage("current_board_id", code);
                welcomeInputBoardId.value = "";
                isEditorMode = getAppStorage("is_editor") === "true";
                updateRoleUI();
                await refreshApp();
                showToast(`칭찬판 '${board.title}'을 성공적으로 불러왔습니다!`);

                const newUrl = `${window.location.origin}${window.location.pathname}?board=${code}`;
                window.history.replaceState({ path: newUrl }, "", newUrl);
            } else {
                showToast("존재하지 않는 칭찬판 공유 코드입니다.");
                loadingSpinner.classList.add("hidden");
            }
        });
    }

    // 4. 웰컴 스크린 새 스티커판 만들기 화면 전환 (Rule 1: TEST_BOARD_1, TEST_BOARD_2)
    if (btnWelcomeShowCreate) {
        btnWelcomeShowCreate.addEventListener("click", async () => {
            loadingSpinner.classList.remove("hidden");
            try {
                const finalCode = await getNextSequentialBoardCode();
                setupBoardId.value = finalCode;
                setupTitle.value = "TEST";
                setupTargetCount.value = "30";
                setupReward.value = "맛있는 디저트 데이트! 🍦";
                setupPin.value = "1234";

                if (welcomeConnectCard) welcomeConnectCard.classList.add("hidden");
                if (welcomeCreateCard) welcomeCreateCard.classList.remove("hidden");
            } finally {
                loadingSpinner.classList.add("hidden");
            }
        });
    }

    // 5. 웰컴 스크린 생성 화면에서 이전(접속) 화면으로 돌아가기
    if (btnWelcomeBack) {
        btnWelcomeBack.addEventListener("click", () => {
            if (welcomeCreateCard) welcomeCreateCard.classList.add("hidden");
            if (welcomeConnectCard) welcomeConnectCard.classList.remove("hidden");
        });
    }

// 모바일 브라우저 백그라운드/네트워크 3초 자동 동기화 헬퍼 (편집자 테마 색상 및 스티커 실시간 동기화)
let syncInterval = null;
function startAutoSync() {
    if (syncInterval) clearInterval(syncInterval);
    syncInterval = setInterval(async () => {
        if (!document.hidden && currentBoardId) {
            const rawStickers = await apiGetStickers(currentBoardId);
            const themeMeta = rawStickers.find(s => s.sticker_index === 999);
            if (themeMeta && themeMeta.memo) {
                const match = themeMeta.memo.match(/\[theme:(#[0-9A-Fa-f]{6})\]/);
                if (match) {
                    const remoteColor = match[1];
                    const localColor = getAppStorage(`board_theme_color_${currentBoardId}`);
                    if (remoteColor !== localColor) {
                        setAppStorage(`board_theme_color_${currentBoardId}`, remoteColor);
                        if (currentBoard) currentBoard.theme_color = remoteColor;
                        applyThemeColor(remoteColor, false);
                    }
                }
            }
        }
    }, 3000);
}

    // 탭 전환 시(앱으로 다시 돌아왔을 때) 1회 자동 동기화
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
            refreshApp();
        }
    });

    startAutoSync();

    // ==========================================
    // 개인 알림 설정 탭 및 토글 제어 이벤트 핸들러
    // ==========================================
    const tabBtnGeneral = document.getElementById("tab-btn-general");
    const tabBtnNotif = document.getElementById("tab-btn-notif");
    const tabContentGeneral = document.getElementById("tab-content-general");
    const tabContentNotif = document.getElementById("tab-content-notif");

    const toggleSettingPush = document.getElementById("toggle-setting-push");
    const toggleSettingSound = document.getElementById("toggle-setting-sound");
    const toggleSettingVibrate = document.getElementById("toggle-setting-vibrate");
    const toggleSettingToast = document.getElementById("toggle-setting-toast");
    const btnOpenNotifGuide = document.getElementById("btn-open-notif-guide");

    function initNotificationSettingsUI() {
        if (toggleSettingPush) toggleSettingPush.checked = getAppStorage("notif_setting_push") !== "false";
        if (toggleSettingSound) toggleSettingSound.checked = getAppStorage("notif_setting_sound") !== "false";
        if (toggleSettingVibrate) toggleSettingVibrate.checked = getAppStorage("notif_setting_vibrate") !== "false";
        if (toggleSettingToast) toggleSettingToast.checked = getAppStorage("notif_setting_toast") !== "false";
    }

    if (tabBtnGeneral && tabBtnNotif) {
        tabBtnGeneral.addEventListener("click", () => {
            tabBtnGeneral.classList.add("active");
            tabBtnNotif.classList.remove("active");
            tabBtnGeneral.style.background = "var(--stitch-primary, #EC4899)";
            tabBtnGeneral.style.color = "white";
            tabBtnNotif.style.background = "#F3F4F6";
            tabBtnNotif.style.color = "var(--text-primary, #1F2937)";
            if (tabContentGeneral) tabContentGeneral.classList.remove("hidden");
            if (tabContentNotif) tabContentNotif.classList.add("hidden");
        });

        tabBtnNotif.addEventListener("click", () => {
            tabBtnNotif.classList.add("active");
            tabBtnGeneral.classList.remove("active");
            tabBtnNotif.style.background = "var(--stitch-primary, #EC4899)";
            tabBtnNotif.style.color = "white";
            tabBtnGeneral.style.background = "#F3F4F6";
            tabBtnGeneral.style.color = "var(--text-primary, #1F2937)";
            if (tabContentNotif) tabContentNotif.classList.remove("hidden");
            if (tabContentGeneral) tabContentGeneral.classList.add("hidden");
        });
    }

    if (toggleSettingPush) {
        toggleSettingPush.addEventListener("change", function() {
            setAppStorage("notif_setting_push", this.checked ? "true" : "false");
            showToast(this.checked ? "📱 모바일 푸시 알림이 켜졌습니다." : "🔕 모바일 푸시 알림이 꺼졌습니다.");
            if (this.checked) requestNotificationPermission();
        });
    }

    if (toggleSettingSound) {
        toggleSettingSound.addEventListener("change", function() {
            setAppStorage("notif_setting_sound", this.checked ? "true" : "false");
            showToast(this.checked ? "🔔 알림 효과음이 켜졌습니다." : "🔇 알림 효과음이 꺼졌습니다.");
            if (this.checked) playNotificationSound();
        });
    }

    if (toggleSettingVibrate) {
        toggleSettingVibrate.addEventListener("change", function() {
            setAppStorage("notif_setting_vibrate", this.checked ? "true" : "false");
            showToast(this.checked ? "📳 모바일 진동이 켜졌습니다." : "📴 모바일 진동이 꺼졌습니다.");
            if (this.checked && 'vibrate' in navigator) navigator.vibrate([150, 100, 150]);
        });
    }

    if (toggleSettingToast) {
        toggleSettingToast.addEventListener("change", function() {
            setAppStorage("notif_setting_toast", this.checked ? "true" : "false");
            showToast(this.checked ? "✨ 화면 팝업 토스트가 켜졌습니다." : "🙈 화면 팝업 토스트가 꺼졌습니다.");
        });
    }

    if (btnOpenNotifGuide) {
        btnOpenNotifGuide.addEventListener("click", () => {
            if (modalSettings) modalSettings.classList.add("hidden");
            if (modalNotifHelp) modalNotifHelp.classList.remove("hidden");
        });
    }

    // 초기화 시 알림 설정 토글 상태 반영
    initNotificationSettingsUI();
});
