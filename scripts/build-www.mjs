import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateAllIcons } from "./generate-icons.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const VENDOR_DIR = path.join(REPO_ROOT, "vendor");
const WWW_DIR = path.join(REPO_ROOT, "www");

const PROTECTED_PRODUCTION_REFS = ["uewhzfktonpasqjnlzhm"];

function copyDirRecursive(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const srcPath = path.join(src, entry.name);
        const destPath = path.join(dest, entry.name);
        if (entry.isDirectory()) {
            copyDirRecursive(srcPath, destPath);
        } else {
            fs.copyFileSync(srcPath, destPath);
        }
    }
}

export function validateRuntimeConfigContent(content, sourceLabel) {
    const nonCommentLines = content
        .split(/\r?\n/)
        .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
        .join("\n");

    for (const prodRef of PROTECTED_PRODUCTION_REFS) {
        if (nonCommentLines.toLowerCase().includes(prodRef)) {
            throw new Error(
                `[Isolation Guard] ${sourceLabel} references protected live production Supabase project (${prodRef}). Build aborted.`
            );
        }
    }
    if (/sb_secret_[A-Za-z0-9_-]{8,}/.test(nonCommentLines) || /service_role/i.test(nonCommentLines)) {
        throw new Error(
            `[Security Guard] ${sourceLabel} contains a forbidden secret/service_role key. Never bundle secret keys into a client APK.`
        );
    }
}

export function syncVendorAssets() {
    generateAllIcons();

    const supabaseUmdSrc = path.join(
        REPO_ROOT,
        "node_modules",
        "@supabase",
        "supabase-js",
        "dist",
        "umd",
        "supabase.js"
    );
    if (!fs.existsSync(supabaseUmdSrc)) {
        throw new Error("Missing @supabase/supabase-js UMD bundle. Run `npm install` first.");
    }
    fs.mkdirSync(VENDOR_DIR, { recursive: true });
    fs.copyFileSync(supabaseUmdSrc, path.join(VENDOR_DIR, "supabase.js"));

    const fontsDir = path.join(VENDOR_DIR, "fonts");
    const juaOutDir = path.join(fontsDir, "jua");
    const nunitoOutDir = path.join(fontsDir, "nunito");
    fs.mkdirSync(juaOutDir, { recursive: true });
    fs.mkdirSync(nunitoOutDir, { recursive: true });

    const materialIconFontSrc = path.join(
        REPO_ROOT,
        "node_modules",
        "material-icons",
        "iconfont",
        "material-icons.woff2"
    );
    fs.copyFileSync(materialIconFontSrc, path.join(fontsDir, "material-icons.woff2"));

    const juaPkgDir = path.join(REPO_ROOT, "node_modules", "@fontsource", "jua");
    for (const f of fs.readdirSync(path.join(juaPkgDir, "files"))) {
        if (f.endsWith(".woff2")) {
            fs.copyFileSync(path.join(juaPkgDir, "files", f), path.join(juaOutDir, f));
        }
    }
    const juaCssLocal = fs
        .readFileSync(path.join(juaPkgDir, "index.css"), "utf8")
        .replace(/,\s*url\(\.\/files\/[^)]+\.woff\)\s*format\(['"]woff['"]\)/g, "")
        .replace(/url\(\.\/files\//g, "url(./jua/");

    const nunitoPkgDir = path.join(REPO_ROOT, "node_modules", "@fontsource", "nunito");
    for (const f of fs.readdirSync(path.join(nunitoPkgDir, "files"))) {
        if (f.endsWith(".woff2") && (f.includes("-400-normal") || f.includes("-700-normal"))) {
            fs.copyFileSync(path.join(nunitoPkgDir, "files", f), path.join(nunitoOutDir, f));
        }
    }
    const nunitoCssLocal = [
        fs.readFileSync(path.join(nunitoPkgDir, "400.css"), "utf8"),
        fs.readFileSync(path.join(nunitoPkgDir, "700.css"), "utf8"),
    ]
        .join("\n")
        .replace(/,\s*url\(\.\/files\/[^)]+\.woff\)\s*format\(['"]woff['"]\)/g, "")
        .replace(/url\(\.\/files\//g, "url(./nunito/");

    const materialCssLocal = `/* Offline Material Icons */
@font-face {
  font-family: 'Material Icons';
  font-style: normal;
  font-weight: 400;
  font-display: block;
  src: url('./material-icons.woff2') format('woff2');
}
.material-icons {
  font-family: 'Material Icons';
  font-weight: normal;
  font-style: normal;
  font-size: 24px;
  line-height: 1;
  letter-spacing: normal;
  text-transform: none;
  display: inline-block;
  white-space: nowrap;
  word-wrap: normal;
  direction: ltr;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
  font-feature-settings: 'liga';
}
`;

    fs.writeFileSync(
        path.join(fontsDir, "local-fonts.css"),
        [materialCssLocal, nunitoCssLocal, juaCssLocal].join("\n\n"),
        "utf8"
    );
}

export function buildWww() {
    syncVendorAssets();

    fs.rmSync(WWW_DIR, { recursive: true, force: true });
    fs.mkdirSync(WWW_DIR, { recursive: true });

    for (const file of ["index.html", "style.css", "app.js", "manifest.json", "sw.js"]) {
        fs.copyFileSync(path.join(REPO_ROOT, file), path.join(WWW_DIR, file));
    }

    copyDirRecursive(path.join(REPO_ROOT, "assets"), path.join(WWW_DIR, "assets"));
    copyDirRecursive(VENDOR_DIR, path.join(WWW_DIR, "vendor"));

    const localConfigPath = path.join(REPO_ROOT, "config.js");
    const envUrl = (process.env.PRAISE_SUPABASE_URL || "").trim();
    const envPubKey = (process.env.PRAISE_SUPABASE_PUBLISHABLE_KEY || "").trim();
    const envShareUrl = (process.env.PRAISE_PUBLIC_SHARE_URL || "https://yyyuuqq-git.github.io/Test_Sticker/").trim();

    if (fs.existsSync(localConfigPath)) {
        const raw = fs.readFileSync(localConfigPath, "utf8");
        validateRuntimeConfigContent(raw, "config.js");
        fs.copyFileSync(localConfigPath, path.join(WWW_DIR, "config.js"));
        console.log("[build:www] Bundled validated config.js into www/config.js");
    } else if (envUrl && envPubKey) {
        const generated = `window.__PRAISE_STICKER_CONFIG__ = ${JSON.stringify(
            {
                environment: "test",
                appNamespace: "stk",
                supabaseUrl: envUrl,
                supabasePublishableKey: envPubKey,
                publicShareUrl: envShareUrl,
            },
            null,
            4
        )};\n`;
        validateRuntimeConfigContent(generated, "PRAISE_SUPABASE_* environment variables");
        fs.writeFileSync(path.join(WWW_DIR, "config.js"), generated, "utf8");
        console.log("[build:www] Generated www/config.js from PRAISE_SUPABASE_* environment variables");
    } else {
        const fallback = fs.readFileSync(path.join(REPO_ROOT, "config.example.js"), "utf8");
        validateRuntimeConfigContent(fallback, "config.example.js");
        fs.writeFileSync(path.join(WWW_DIR, "config.js"), fallback, "utf8");
        console.log("[build:www] No config.js found; bundled offline-safe local config.example.js into www/config.js");
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    buildWww();
}
