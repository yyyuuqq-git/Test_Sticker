import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "@supabase/supabase-js";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-app-namespace, x-editor-token, x-webhook-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface FirebaseCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

interface DispatchTarget {
  fcm_token: string;
  token_hash: string;
  platform: string;
  recipient_role: string;
}

let cachedAccessToken: { token: string; expiresAtMs: number } | null = null;

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
    },
  });
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  if (aBytes.length !== bBytes.length || aBytes.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

function resolveSupabaseAdminKey(): string {
  const directKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (directKey && directKey.trim().length > 0) {
    return directKey.trim();
  }
  const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretKeysRaw) {
    try {
      const parsed = JSON.parse(secretKeysRaw);
      if (parsed && typeof parsed.default === "string" && parsed.default.trim().length > 0) {
        return parsed.default.trim();
      }
    } catch {
      // Ignore fallback error
    }
  }
  throw new Error("Supabase service_role key is unavailable in Edge Runtime.");
}

function loadFirebaseCredentials(): FirebaseCredentials | null {
  const rawJson = Deno.env.get("FIREBASE_SERVICE_ACCOUNT_JSON");
  if (rawJson && rawJson.trim().length > 0) {
    const parsed = JSON.parse(rawJson);
    if (parsed.project_id && parsed.client_email && parsed.private_key) {
      return {
        projectId: String(parsed.project_id).trim(),
        clientEmail: String(parsed.client_email).trim(),
        privateKey: String(parsed.private_key).replace(/\\n/g, "\n"),
      };
    }
  }

  const projectId = Deno.env.get("FIREBASE_PROJECT_ID")?.trim() || "";
  const clientEmail = Deno.env.get("FIREBASE_CLIENT_EMAIL")?.trim() || "";
  const privateKeyRaw = Deno.env.get("FIREBASE_PRIVATE_KEY")?.trim() || "";

  if (projectId && clientEmail && privateKeyRaw) {
    return {
      projectId,
      clientEmail,
      privateKey: privateKeyRaw.replace(/\\n/g, "\n"),
    };
  }

  return null;
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlEncodeJson(obj: Record<string, unknown>): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getFirebaseAccessToken(creds: FirebaseCredentials): Promise<string> {
  const nowMs = Date.now();
  if (cachedAccessToken && cachedAccessToken.expiresAtMs - 60_000 > nowMs) {
    return cachedAccessToken.token;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claimSet = {
    iss: creds.clientEmail,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: nowSec,
    exp: nowSec + 3600,
  };

  const unsignedJwt = `${base64UrlEncodeJson(header)}.${base64UrlEncodeJson(claimSet)}`;
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(creds.privateKey),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    new TextEncoder().encode(unsignedJwt),
  );
  const assertion = `${unsignedJwt}.${base64UrlEncodeBytes(new Uint8Array(signature))}`;

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });

  const tokenData = await tokenRes.json();
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(`Google OAuth2 token exchange failed (${tokenRes.status})`);
  }

  const expiresInSec = Number(tokenData.expires_in || 3600);
  cachedAccessToken = {
    token: String(tokenData.access_token),
    expiresAtMs: nowMs + expiresInSec * 1000,
  };
  return cachedAccessToken.token;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  }

  try {
    const payload = await req.json().catch(() => ({}));
    const configuredWebhookSecret = Deno.env.get("FCM_WEBHOOK_SECRET")?.trim() || "";
    const providedWebhookSecret = req.headers.get("x-webhook-secret")?.trim() || "";
    const isVerifiedWebhook =
      configuredWebhookSecret.length >= 16 &&
      timingSafeEqualStr(configuredWebhookSecret, providedWebhookSecret);

    let boardId = "";
    let stickerIndex: number | null = null;
    let appNamespace = (req.headers.get("x-app-namespace") || "stk").trim().toLowerCase();

    if (payload && payload.type === "INSERT" && payload.record && typeof payload.record === "object") {
      boardId = String(payload.record.board_id || "").trim().toUpperCase();
      stickerIndex = typeof payload.record.sticker_index === "number"
        ? payload.record.sticker_index
        : Number(payload.record.sticker_index ?? -1);
      if (payload.record.app_namespace) {
        appNamespace = String(payload.record.app_namespace).trim().toLowerCase();
      }
    } else {
      boardId = String(payload?.boardId || payload?.board_id || "").trim().toUpperCase();
      stickerIndex = payload?.stickerIndex !== undefined
        ? Number(payload.stickerIndex)
        : null;
      if (payload?.appNamespace) {
        appNamespace = String(payload.appNamespace).trim().toLowerCase();
      }
    }

    if (!boardId) {
      return jsonResponse({ ok: false, error: "Missing boardId" }, 400);
    }

    if (stickerIndex === 999) {
      return jsonResponse({ ok: true, status: "ignored_theme_sync_slot" }, 200);
    }

    const editorToken =
      req.headers.get("x-editor-token")?.trim() ||
      (typeof payload?.editorToken === "string" ? payload.editorToken.trim() : "");

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAdmin = createClient(supabaseUrl, resolveSupabaseAdminKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: dispatchInfo, error: rpcError } = await supabaseAdmin.rpc(
      "get_board_fcm_dispatch_targets",
      {
        p_board_id: boardId,
        p_app_namespace: appNamespace,
        p_editor_token: editorToken || null,
        p_allow_webhook: isVerifiedWebhook,
      },
    );

    if (rpcError || !dispatchInfo?.authorized) {
      return jsonResponse(
        {
          ok: false,
          error: rpcError?.message || "Unauthorized push dispatch request",
        },
        403,
      );
    }

    const targets: DispatchTarget[] = Array.isArray(dispatchInfo.targets)
      ? dispatchInfo.targets
      : [];

    if (targets.length === 0) {
      return jsonResponse({
        ok: true,
        status: "no_registered_devices",
        boardId,
        sentCount: 0,
      });
    }

    const firebaseCreds = loadFirebaseCredentials();
    if (!firebaseCreds) {
      return jsonResponse(
        {
          ok: true,
          status: "skipped_missing_firebase_secrets",
          boardId,
          targetCount: targets.length,
          message:
            "Configure FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY) in Supabase Secrets to enable live FCM HTTP v1 push delivery.",
        },
        202,
      );
    }

    const accessToken = await getFirebaseAccessToken(firebaseCreds);
    const fcmEndpoint =
      `https://fcm.googleapis.com/v1/projects/${firebaseCreds.projectId}/messages:send`;

    const notificationTitle = "새로운 스티커가 붙었습니다.";
    const notificationBody = "새로운 스티커가 붙었습니다.";

    let sentCount = 0;
    let prunedCount = 0;

    await Promise.all(
      targets.map(async (target) => {
        const fcmRes = await fetch(fcmEndpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            message: {
              token: target.fcm_token,
              notification: {
                title: notificationTitle,
                body: notificationBody,
              },
              data: {
                type: "STICKER_ADDED",
                boardId,
                appNamespace,
                stickerIndex: stickerIndex !== null ? String(stickerIndex) : "",
              },
              android: {
                priority: "high",
                ttl: "86400s",
                notification: {
                  channel_id: "praise_sticker_push",
                  sound: "default",
                  default_vibrate_timings: true,
                  notification_priority: "PRIORITY_HIGH",
                  visibility: "PUBLIC",
                  tag: `praise-sticker-${boardId}`,
                },
              },
            },
          }),
        });

        if (fcmRes.ok) {
          sentCount++;
          return;
        }

        const errPayload = await fcmRes.json().catch(() => ({}));
        const errStatus = String(errPayload?.error?.status || "");
        const details: Array<Record<string, unknown>> = Array.isArray(errPayload?.error?.details)
          ? errPayload.error.details
          : [];
        const fcmErrorCode = String(
          details.find((d) => typeof d.errorCode === "string")?.errorCode || "",
        );

        if (
          fcmRes.status === 404 ||
          errStatus === "NOT_FOUND" ||
          fcmErrorCode === "UNREGISTERED" ||
          fcmErrorCode === "INVALID_ARGUMENT"
        ) {
          await supabaseAdmin.rpc("disable_invalid_fcm_token", {
            p_token_hash: target.token_hash,
          });
          prunedCount++;
        }
      }),
    );

    return jsonResponse({
      ok: true,
      status: "dispatched",
      boardId,
      targetCount: targets.length,
      sentCount,
      prunedCount,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Internal server error";
    return jsonResponse({ ok: false, error: msg }, 500);
  }
});
