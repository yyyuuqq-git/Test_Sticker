// ============================================================================
// Praise Sticker (Test_Sticker) — Browser Runtime Configuration Template
// ============================================================================
// Copy this file to `config.js` (gitignored) ONLY when testing against a
// dedicated non-production Supabase project (e.g., `rpskrthnalgccaexawrh`).
//
// SECURITY RULES:
// 1. Without `config.js`, the app runs safely in 100% offline Local Mode.
// 2. NEVER put a `service_role` or `sb_secret_*` key in browser files.
// 3. NEVER put the live production `sticker` project (`uewhzfktonpasqjnlzhm`)
//    into this test repository; the runtime isolation guard blocks it.
// ============================================================================
window.__PRAISE_STICKER_CONFIG__ = {
    environment: "local", // "local" | "test"
    appNamespace: "test",
    supabaseUrl: "", // e.g., "https://rpskrthnalgccaexawrh.supabase.co"
    supabasePublishableKey: "" // e.g., "sb_publishable_..." (or anon key for test project only)
};
