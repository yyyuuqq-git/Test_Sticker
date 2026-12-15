import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "@supabase/supabase-js";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-app-namespace, x-editor-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const ALLOWED_MIMES: Record<string, string> = {
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
};

const MAX_BINARY_BYTES = 450 * 1024;
const MAX_CUSTOM_STICKERS_PER_BOARD = 24;

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
    },
  });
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

function decodeBase64Payload(raw: string): { mimeFromDataUrl: string | null; bytes: Uint8Array } {
  let base64Part = raw.trim();
  let mimeFromDataUrl: string | null = null;

  const dataUrlMatch = base64Part.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    mimeFromDataUrl = dataUrlMatch[1].toLowerCase();
    base64Part = dataUrlMatch[2];
  }

  const binaryStr = atob(base64Part.replace(/\s+/g, ""));
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  return { mimeFromDataUrl, bytes };
}

function extractGroupCode(boardId: string): string {
  return boardId.trim().toUpperCase().replace(/__[1-9][0-9]*$/, "");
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
    const action = String(payload?.action || "upload").trim().toLowerCase();
    const boardId = String(payload?.boardId || "").trim().toUpperCase();
    const groupCode = extractGroupCode(boardId);
    const appNamespace = (
      req.headers.get("x-app-namespace") ||
      payload?.appNamespace ||
      "stk"
    )
      .toString()
      .trim()
      .toLowerCase();
    const editorToken = (
      req.headers.get("x-editor-token") ||
      payload?.editorToken ||
      ""
    )
      .toString()
      .trim();

    if (!boardId || !editorToken) {
      return jsonResponse({ ok: false, error: "boardId and x-editor-token are required." }, 401);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAdmin = createClient(supabaseUrl, resolveSupabaseAdminKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: isAuthorized, error: authErr } = await supabaseAdmin.rpc(
      "verify_editor_session_for_board",
      {
        p_board_id: boardId,
        p_app_namespace: appNamespace,
        p_editor_token: editorToken,
      },
    );

    if (authErr || !isAuthorized) {
      return jsonResponse({ ok: false, error: "Editor session authorization failed." }, 403);
    }

    // 1. DELETE custom sticker
    if (action === "delete") {
      const customStickerId = String(payload?.customStickerId || "").trim();
      if (!customStickerId) {
        return jsonResponse({ ok: false, error: "Missing customStickerId" }, 400);
      }

      const { data: existing, error: fetchErr } = await supabaseAdmin
        .from("board_custom_stickers")
        .select("id, board_id, storage_path")
        .eq("id", customStickerId)
        .eq("app_namespace", appNamespace)
        .maybeSingle();

      if (fetchErr || !existing || extractGroupCode(existing.board_id) !== groupCode) {
        return jsonResponse({ ok: false, error: "Custom sticker not found." }, 404);
      }

      if (existing.storage_path) {
        await supabaseAdmin.storage.from("sticker-images").remove([existing.storage_path]);
      }

      const { error: delErr } = await supabaseAdmin
        .from("board_custom_stickers")
        .delete()
        .eq("id", customStickerId)
        .eq("app_namespace", appNamespace);

      if (delErr) {
        return jsonResponse({ ok: false, error: delErr.message }, 500);
      }

      return jsonResponse({ ok: true, deletedId: customStickerId });
    }

    // 2. UPDATE / REPLACE existing custom sticker (image and/or label)
    if (action === "update" || action === "replace") {
      const customStickerId = String(payload?.customStickerId || "").trim();
      if (!customStickerId) {
        return jsonResponse({ ok: false, error: "Missing customStickerId" }, 400);
      }

      const { data: existing, error: fetchErr } = await supabaseAdmin
        .from("board_custom_stickers")
        .select("*")
        .eq("id", customStickerId)
        .eq("app_namespace", appNamespace)
        .maybeSingle();

      if (fetchErr || !existing || extractGroupCode(existing.board_id) !== groupCode) {
        return jsonResponse({ ok: false, error: "Custom sticker not found." }, 404);
      }

      const nextLabel = payload?.label !== undefined
        ? (String(payload.label).trim().slice(0, 40) || existing.label)
        : existing.label;

      let nextImageUrl: string = existing.image_url;
      let nextStoragePath: string | null = existing.storage_path;
      let nextMimeType: string = existing.mime_type;

      const imageData = typeof payload?.imageData === "string" ? payload.imageData.trim() : "";
      if (imageData.length > 0) {
        const { mimeFromDataUrl, bytes } = decodeBase64Payload(imageData);
        const requestedMime = String(payload?.mimeType || mimeFromDataUrl || "image/webp")
          .trim()
          .toLowerCase();
        const ext = ALLOWED_MIMES[requestedMime];
        if (!ext) {
          return jsonResponse({ ok: false, error: "Unsupported image MIME type." }, 400);
        }
        if (bytes.byteLength < 32 || bytes.byteLength > MAX_BINARY_BYTES) {
          return jsonResponse({ ok: false, error: "Sticker image exceeds 450 KB size limit." }, 413);
        }

        const fileUuid = crypto.randomUUID();
        const storagePath = `${appNamespace}/${existing.board_id}/${fileUuid}.${ext}`;

        const { error: uploadErr } = await supabaseAdmin.storage
          .from("sticker-images")
          .upload(storagePath, bytes, {
            contentType: requestedMime,
            cacheControl: "31536000",
            upsert: false,
          });

        if (uploadErr) {
          return jsonResponse({ ok: false, error: uploadErr.message }, 500);
        }

        if (existing.storage_path) {
          await supabaseAdmin.storage.from("sticker-images").remove([existing.storage_path]);
        }

        const { data: pubUrlObj } = supabaseAdmin.storage
          .from("sticker-images")
          .getPublicUrl(storagePath);

        nextImageUrl = pubUrlObj.publicUrl;
        nextStoragePath = storagePath;
        nextMimeType = requestedMime;
      }

      const { data: updated, error: updErr } = await supabaseAdmin
        .from("board_custom_stickers")
        .update({
          label: nextLabel,
          storage_path: nextStoragePath,
          image_url: nextImageUrl,
          mime_type: nextMimeType,
        })
        .eq("id", customStickerId)
        .eq("app_namespace", appNamespace)
        .select("*")
        .single();

      if (updErr || !updated) {
        return jsonResponse({ ok: false, error: updErr?.message || "Update failed" }, 500);
      }

      // Propagate new image URL to already-attached slots referencing this custom sticker
      if (nextImageUrl !== existing.image_url) {
        await supabaseAdmin
          .from("praise_stickers")
          .update({ custom_image_url: nextImageUrl })
          .eq("custom_sticker_id", customStickerId);
      }

      return jsonResponse({ ok: true, sticker: updated });
    }

    // 3. UPLOAD new custom sticker
    const labelRaw = String(payload?.label || "내 스티커").trim().slice(0, 40) || "내 스티커";
    const imageData = String(payload?.imageData || "").trim();
    if (!imageData) {
      return jsonResponse({ ok: false, error: "Missing imageData" }, 400);
    }

    const { count: currentCount } = await supabaseAdmin
      .from("board_custom_stickers")
      .select("id", { count: "exact", head: true })
      .eq("board_id", boardId)
      .eq("app_namespace", appNamespace);

    if ((currentCount ?? 0) >= MAX_CUSTOM_STICKERS_PER_BOARD) {
      return jsonResponse(
        { ok: false, error: `보드당 최대 ${MAX_CUSTOM_STICKERS_PER_BOARD}개까지 등록할 수 있습니다.` },
        400,
      );
    }

    const { mimeFromDataUrl, bytes } = decodeBase64Payload(imageData);
    const requestedMime = String(payload?.mimeType || mimeFromDataUrl || "image/webp")
      .trim()
      .toLowerCase();
    const ext = ALLOWED_MIMES[requestedMime];

    if (!ext) {
      return jsonResponse({ ok: false, error: "Unsupported image MIME type." }, 400);
    }
    if (bytes.byteLength < 32 || bytes.byteLength > MAX_BINARY_BYTES) {
      return jsonResponse({ ok: false, error: "Sticker image exceeds 450 KB size limit." }, 413);
    }

    const fileUuid = crypto.randomUUID();
    const storagePath = `${appNamespace}/${boardId}/${fileUuid}.${ext}`;

    const { error: uploadErr } = await supabaseAdmin.storage
      .from("sticker-images")
      .upload(storagePath, bytes, {
        contentType: requestedMime,
        cacheControl: "31536000",
        upsert: false,
      });

    if (uploadErr) {
      return jsonResponse({ ok: false, error: uploadErr.message }, 500);
    }

    const { data: pubUrlObj } = supabaseAdmin.storage
      .from("sticker-images")
      .getPublicUrl(storagePath);

    const { data: inserted, error: insertErr } = await supabaseAdmin
      .from("board_custom_stickers")
      .insert({
        board_id: boardId,
        app_namespace: appNamespace,
        label: labelRaw,
        storage_path: storagePath,
        image_url: pubUrlObj.publicUrl,
        mime_type: requestedMime,
        sort_order: (currentCount ?? 0) + 1,
      })
      .select("*")
      .single();

    if (insertErr || !inserted) {
      await supabaseAdmin.storage.from("sticker-images").remove([storagePath]);
      return jsonResponse({ ok: false, error: insertErr?.message || "DB insert failed" }, 500);
    }

    return jsonResponse({ ok: true, sticker: inserted });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Internal server error";
    return jsonResponse({ ok: false, error: msg }, 500);
  }
});
