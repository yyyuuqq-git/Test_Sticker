import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const stride = width * 4 + 1;
    const raw = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        const rowStart = y * stride;
        raw[rowStart] = 0;
        rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
    }
    const compressed = zlib.deflateSync(raw, { level: 9 });

    return Buffer.concat([
        signature,
        pngChunk("IHDR", ihdr),
        pngChunk("IDAT", compressed),
        pngChunk("IEND", Buffer.alloc(0)),
    ]);
}

function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
    const t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
}

function roundedRectAlpha(nx, ny, halfSize, radius, feather) {
    const qx = Math.abs(nx - 0.5) - (halfSize - radius);
    const qy = Math.abs(ny - 0.5) - (halfSize - radius);
    const outX = Math.max(qx, 0);
    const outY = Math.max(qy, 0);
    const dist = Math.sqrt(outX * outX + outY * outY) + Math.min(Math.max(qx, qy), 0) - radius;
    return 1 - smoothstep(-feather, feather, dist);
}

/**
 * Exact 2D Signed Distance Field (SDF) to a regular 5-pointed rounded praise star.
 */
function sdPentagramStar(px, py, radius, innerRatio, cornerRound) {
    const an = Math.PI / 5;
    const en = Math.PI / 3.2;
    const acsX = Math.cos(an);
    const acsY = Math.sin(an);
    const ecsX = Math.cos(en);
    const ecsY = Math.sin(en);

    // Rotate so top star tip points straight up (-Y)
    let x = px;
    let y = -py;
    const bn = ((Math.atan2(x, y) % (2 * an)) + 2 * an) % (2 * an);
    const len = Math.hypot(x, y);
    x = len * Math.cos(bn);
    y = len * Math.abs(Math.sin(bn));

    x -= radius * acsX;
    y -= radius * acsY;

    const k = clamp01((-x * ecsX - y * ecsY) / (radius * innerRatio));
    x += ecsX * k * (radius * innerRatio);
    y += ecsY * k * (radius * innerRatio);

    return Math.hypot(x, y) * Math.sign(x) - cornerRound;
}

function starMask(nx, ny, scale = 1.0, feather = 0.01) {
    const px = (nx - 0.5) / scale;
    const py = (ny - 0.51) / scale;
    const d = sdPentagramStar(px, py, 0.25, 0.42, 0.032);
    return 1 - smoothstep(-feather, feather, d);
}

function renderUniversalIconPng(size, mode = "rounded") {
    const rgba = Buffer.alloc(size * size * 4);
    const aa = 1.35 / size;

    for (let y = 0; y < size; y++) {
        const ny = (y + 0.5) / size;
        for (let x = 0; x < size; x++) {
            const nx = (x + 0.5) / size;
            const idx = (y * size + x) * 4;

            if (mode === "monochrome") {
                const a = starMask(nx, ny, 1.08, aa * 1.4);
                rgba[idx] = 255;
                rgba[idx + 1] = 255;
                rgba[idx + 2] = 255;
                rgba[idx + 3] = Math.round(a * 255);
                continue;
            }

            if (mode === "foreground") {
                const dist = Math.hypot(nx - 0.5, ny - 0.5);
                const discAlpha = 1 - smoothstep(0.30 - aa, 0.30 + aa, dist);
                const starA = starMask(nx, ny, 0.66, aa * 1.3);

                // Crisp white badge disc (#FFFFFF) + warm gold star (#FBBF24 -> #F59E0B)
                const gT = clamp01((nx + ny) * 0.5);
                const sR = Math.round(252 * (1 - gT) + 245 * gT);
                const sG = Math.round(211 * (1 - gT) + 158 * gT);
                const sB = Math.round(77 * (1 - gT) + 11 * gT);

                rgba[idx] = Math.round(255 * (1 - starA) + sR * starA);
                rgba[idx + 1] = Math.round(255 * (1 - starA) + sG * starA);
                rgba[idx + 2] = Math.round(255 * (1 - starA) + sB * starA);
                rgba[idx + 3] = Math.round(discAlpha * 255);
                continue;
            }

            const bgAlpha = mode === "maskable"
                ? 1.0
                : mode === "circle"
                ? 1 - smoothstep(0.48 - aa, 0.48 + aa, Math.hypot(nx - 0.5, ny - 0.5))
                : roundedRectAlpha(nx, ny, 0.48, 0.115, aa);

            if (bgAlpha <= 0) {
                continue;
            }

            // Modern theme-neutral Indigo-Violet gradient (#6366F1 -> #4F46E5 -> #3730A3)
            const t = clamp01(nx * 0.45 + ny * 0.55);
            let r = Math.round(99 * (1 - t) + 55 * t);
            let g = Math.round(102 * (1 - t) + 48 * t);
            let b = Math.round(241 * (1 - t) + 163 * t);

            // Soft white sticker stamp circle
            const innerRadius = mode === "maskable" ? 0.33 : 0.37;
            const dist = Math.hypot(nx - 0.5, ny - 0.5);
            const discA = 1 - smoothstep(innerRadius - aa * 1.2, innerRadius + aa * 1.2, dist);
            if (discA > 0) {
                r = Math.round(r * (1 - discA) + 255 * discA);
                g = Math.round(g * (1 - discA) + 255 * discA);
                b = Math.round(b * (1 - discA) + 255 * discA);
            }

            // Warm golden praise star inside the stamp circle
            const starScale = mode === "maskable" ? 0.74 : 0.86;
            const starA = starMask(nx, ny, starScale, aa * 1.3);
            if (starA > 0) {
                const sR = Math.round(252 * (1 - t) + 245 * t);
                const sG = Math.round(205 * (1 - t) + 158 * t);
                const sB = Math.round(56 * (1 - t) + 11 * t);
                r = Math.round(r * (1 - starA) + sR * starA);
                g = Math.round(g * (1 - starA) + sG * starA);
                b = Math.round(b * (1 - starA) + sB * starA);
            }

            rgba[idx] = r;
            rgba[idx + 1] = g;
            rgba[idx + 2] = b;
            rgba[idx + 3] = Math.round(bgAlpha * 255);
        }
    }

    return encodeRgbaPng(size, size, rgba);
}

export function generateAllIcons() {
    const webIconsDir = path.join(REPO_ROOT, "assets", "icons");
    fs.mkdirSync(webIconsDir, { recursive: true });

    fs.writeFileSync(path.join(webIconsDir, "icon-192.png"), renderUniversalIconPng(192, "rounded"));
    fs.writeFileSync(path.join(webIconsDir, "icon-512.png"), renderUniversalIconPng(512, "rounded"));
    fs.writeFileSync(path.join(webIconsDir, "icon-maskable-512.png"), renderUniversalIconPng(512, "maskable"));
    fs.writeFileSync(path.join(webIconsDir, "ic-stat-sticker-96.png"), renderUniversalIconPng(96, "monochrome"));

    const androidResDir = path.join(REPO_ROOT, "android", "app", "src", "main", "res");
    if (fs.existsSync(androidResDir)) {
        const densities = [
            { folder: "mipmap-mdpi", launcher: 48, foreground: 108, stat: 24 },
            { folder: "mipmap-hdpi", launcher: 72, foreground: 162, stat: 36 },
            { folder: "mipmap-xhdpi", launcher: 96, foreground: 216, stat: 48 },
            { folder: "mipmap-xxhdpi", launcher: 144, foreground: 324, stat: 72 },
            { folder: "mipmap-xxxhdpi", launcher: 192, foreground: 432, stat: 96 },
        ];

        for (const d of densities) {
            const mipDir = path.join(androidResDir, d.folder);
            fs.mkdirSync(mipDir, { recursive: true });
            fs.writeFileSync(path.join(mipDir, "ic_launcher.png"), renderUniversalIconPng(d.launcher, "rounded"));
            fs.writeFileSync(path.join(mipDir, "ic_launcher_round.png"), renderUniversalIconPng(d.launcher, "circle"));
            fs.writeFileSync(path.join(mipDir, "ic_launcher_foreground.png"), renderUniversalIconPng(d.foreground, "foreground"));

            const drawDir = path.join(androidResDir, d.folder.replace("mipmap-", "drawable-"));
            fs.mkdirSync(drawDir, { recursive: true });
            fs.writeFileSync(path.join(drawDir, "ic_stat_sticker.png"), renderUniversalIconPng(d.stat, "monochrome"));
        }

        const baseDrawDir = path.join(androidResDir, "drawable");
        fs.mkdirSync(baseDrawDir, { recursive: true });
        fs.writeFileSync(path.join(baseDrawDir, "ic_stat_sticker.png"), renderUniversalIconPng(96, "monochrome"));
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    generateAllIcons();
    console.log("Generated universal Praise Sticker PWA icons and Android launcher/FCM icons.");
}
