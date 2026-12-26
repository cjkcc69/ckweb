// =========================================================
// film-gen : AI 필름 장면 생성 (관리자 전용, Google Gemini Omni Flash)
//   POST { action: "usage" }                                   이번 달 사용액·상한·단가
//   POST { action: "start", itemId, scene, resolution, prompt?, instruction?, parentClipId? }
//        → 예산 확인 후 생성 시작 (parentClipId + instruction 이면 그 장면을 대화로 수정)
//   POST { action: "poll", clipId }                            완성되면 영상을 저장소에 저장
// 월 예산 상한은 app_settings.ai_video.monthly_cap_usd (관리자 화면에서 변경)
// 필요한 비밀값: GEMINI_API_KEY (선택: OMNI_MODEL, 기본 gemini-omni-1.1-flash)
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const API = "https://generativelanguage.googleapis.com/v1beta";
const RES = ["360p", "720p", "1080p", "4k"];
const DEFAULT = { monthly_cap_usd: 30, est_seconds: 10, rates: { "360p": 0.1, "720p": 0.1, "1080p": 0.2, "4k": 0.4 } as Record<string, number> };

// 한국 시간 기준 이번 달 1일 0시
export function monthStartKST(now = new Date()) {
  const k = new Date(now.getTime() + 9 * 3600_000);
  return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), 1) - 9 * 3600_000).toISOString();
}
async function settings(admin: any) {
  const { data } = await admin.from("app_settings").select("value").eq("key", "ai_video").maybeSingle();
  const v = data?.value || {};
  return { monthly_cap_usd: Number(v.monthly_cap_usd ?? DEFAULT.monthly_cap_usd), est_seconds: Number(v.est_seconds ?? DEFAULT.est_seconds), rates: { ...DEFAULT.rates, ...(v.rates || {}) } };
}
async function spent(admin: any) {
  const { data } = await admin.from("ai_clips").select("cost_usd").gte("created_at", monthStartKST()).neq("status", "failed");
  return Math.round((data || []).reduce((a: number, r: any) => a + Number(r.cost_usd || 0), 0) * 100) / 100;
}

// 응답 어디에 있든 영상(mime video/*)을 찾아냄
export function findVideo(o: any): { data?: string; uri?: string; mime: string } | null {
  if (!o || typeof o !== "object") return null;
  if (typeof o.mime_type === "string" && o.mime_type.startsWith("video/") && (o.data || o.uri)) return { data: o.data, uri: o.uri, mime: o.mime_type };
  if (o.type === "video" && (o.data || o.uri)) return { data: o.data, uri: o.uri, mime: o.mime_type || "video/mp4" };
  for (const v of Array.isArray(o) ? o : Object.values(o)) { const f = findVideo(v); if (f) return f; }
  return null;
}
function b64ToBytes(b64: string) {
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes: Uint8Array) {
  let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function handle(req: Request, deps: { admin?: any; fetcher?: typeof fetch } = {}) {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const f = deps.fetcher || fetch;
  const admin = deps.admin || createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u } = await admin.auth.getUser(token);
  const user = u?.user;
  if (!user) return json({ error: "로그인이 필요합니다." }, 401);
  const { data: adm } = await admin.from("admins").select("user_id").eq("user_id", user.id).maybeSingle();
  if (!adm) return json({ error: "관리자만 사용할 수 있습니다." }, 403);
  const key = Deno.env.get("GEMINI_API_KEY") || "";
  const model = Deno.env.get("OMNI_MODEL") || "gemini-omni-1.1-flash";
  let b: any = {};
  try { b = await req.json(); } catch { /* 빈 요청 */ }
  const H = { "x-goog-api-key": key, "Content-Type": "application/json" };

  // 완성된 응답 → 저장소에 저장
  async function finish(clip: any, inter: any) {
    let v = findVideo(inter);
    if (v && !v.data && v.uri) {                                   // 큰 영상은 주소로 올 수 있음 → 내려받기
      const r = await f(v.uri.includes("?") ? v.uri + "&alt=media" : v.uri + "?alt=media", { headers: { "x-goog-api-key": key } });
      if (r.ok) v = { data: bytesToB64(new Uint8Array(await r.arrayBuffer())), mime: v.mime };
    }
    if (!v?.data) {
      await admin.from("ai_clips").update({ status: "failed", error: "영상이 만들어지지 않았습니다 (안전 정책에 걸렸거나 응답 오류).", cost_usd: 0, updated_at: new Date().toISOString() }).eq("id", clip.id);
      return { ...clip, status: "failed", error: "영상이 만들어지지 않았습니다. 지시문을 바꿔 다시 시도해 주세요." };
    }
    const path = `${user!.id}/films/${clip.item_id}/${clip.id}.mp4`;
    const up = await admin.storage.from("brand-media").upload(path, b64ToBytes(v.data), { contentType: v.mime.startsWith("video/") ? v.mime : "video/mp4", upsert: true });
    if (up.error) throw new Error("영상 저장 실패: " + up.error.message);
    const video_url = admin.storage.from("brand-media").getPublicUrl(path).data.publicUrl;
    await admin.from("ai_clips").update({ status: "done", video_url, interaction_id: inter.id || clip.interaction_id, updated_at: new Date().toISOString() }).eq("id", clip.id);
    return { ...clip, status: "done", video_url };
  }

  try {
    if (b.action === "usage") {
      const s = await settings(admin);
      return json({ spent: await spent(admin), cap: s.monthly_cap_usd, rates: s.rates, estSeconds: s.est_seconds, configured: !!key, model });
    }

    if (b.action === "start") {
      if (!key) return json({ error: "AI 설정(GEMINI_API_KEY)이 없습니다." }, 500);
      const { data: item } = await admin.from("content_items").select("*").eq("id", String(b.itemId || "")).maybeSingle();
      if (!item || item.kind !== "ai_film") return json({ error: "AI 필름 기획을 찾을 수 없습니다." }, 404);
      const scene = Math.max(0, Math.floor(Number(b.scene) || 0));
      const sc = item.plan?.scenes?.[scene];
      const resolution = RES.includes(b.resolution) ? b.resolution : "720p";
      const s = await settings(admin);
      const cost = Math.round(s.est_seconds * Number(s.rates[resolution] ?? 0.4) * 100) / 100;   // 최대 길이 기준 추정
      const used = await spent(admin);
      if (used + cost > s.monthly_cap_usd)
        return json({ error: `이번 달 AI 영상 예산 상한($${s.monthly_cap_usd})을 넘습니다. (사용 $${used} + 이번 $${cost}) 설정에서 상한을 늘리거나 다음 달에 시도해 주세요.` }, 402);

      let input: any, parent = null;
      if (b.parentClipId) {
        parent = (await admin.from("ai_clips").select("*").eq("id", String(b.parentClipId)).maybeSingle()).data;
        if (!parent?.interaction_id || parent.status !== "done") return json({ error: "수정할 원본 장면이 없습니다." }, 400);
        input = `${String(b.instruction || "").slice(0, 600)} Keep everything else the same.`;
      } else {
        const people = item.plan?.people === false ? " No people." : " Any people must be fictional and must not resemble real or famous persons.";
        const prompt = String(b.prompt || sc?.prompt_en || "").slice(0, 1600);
        if (!prompt) return json({ error: "장면 지시문이 없습니다." }, 400);
        const text = `${prompt}\n\nStyle: ${String(item.plan?.style || "").slice(0, 600)}\nNo on-screen text, captions, logos or watermarks.${people} Single continuous shot, about 8 seconds.`;
        const refs = (sc?.uses_product !== false ? (item.ref_images || []) : []).filter((x: string) => /^https:\/\//.test(x)).slice(0, 3);
        const parts: any[] = [];
        for (const url of refs) {
          const r = await f(url);
          if (!r.ok) continue;
          const bytes = new Uint8Array(await r.arrayBuffer());
          if (bytes.length > 7 * 1024 * 1024) continue;
          parts.push({ type: "image", data: bytesToB64(bytes), mime_type: r.headers.get("content-type") || "image/jpeg" });
        }
        input = parts.length ? [...parts, { type: "text", text: text + (parts.length ? "\nThe product shown in <IMAGE_REF_0> must keep its exact shape, colors and label; show it accurately without exaggerated effects." : "") }] : text;
      }

      const { data: clip, error: insErr } = await admin.from("ai_clips").insert({
        item_id: item.id, scene, resolution, prompt: typeof input === "string" ? input : input.at(-1).text, cost_usd: cost, status: "running",
        parent_interaction_id: parent?.interaction_id || "",
      }).select("*").single();
      if (insErr) throw insErr;

      const body: any = { model, input, response_format: { type: "video", aspect_ratio: item.aspect === "16:9" ? "16:9" : "9:16", resolution }, background: true, store: true };
      if (parent) body.previous_interaction_id = parent.interaction_id;
      let r = await f(`${API}/interactions`, { method: "POST", headers: H, body: JSON.stringify(body) });
      if (r.status === 400) {                                       // 백그라운드 생성을 지원하지 않으면 바로 생성
        const e = await r.clone().json().catch(() => ({}));
        if (/background/i.test(JSON.stringify(e))) { body.background = false; r = await f(`${API}/interactions`, { method: "POST", headers: H, body: JSON.stringify(body) }); }
      }
      const inter = await r.json().catch(() => ({}));
      if (!r.ok) {
        const msg = inter?.error?.message || `생성 요청 실패 (${r.status})`;
        await admin.from("ai_clips").update({ status: "failed", error: msg, cost_usd: 0 }).eq("id", clip.id);
        return json({ error: r.status === 429 ? "AI 사용량이 많아 잠시 후 다시 시도해 주세요." : "AI 영상 생성 실패: " + msg }, 502);
      }
      await admin.from("ai_clips").update({ interaction_id: inter.id || "" }).eq("id", clip.id);
      await admin.from("content_items").update({ status: item.status === "idea" ? "producing" : item.status, updated_at: new Date().toISOString() }).eq("id", item.id);
      if (inter.status === "completed" || findVideo(inter)) return json({ clip: await finish({ ...clip, interaction_id: inter.id }, inter) });
      return json({ clip: { ...clip, interaction_id: inter.id, status: "running" } });
    }

    if (b.action === "poll") {
      const { data: clip } = await admin.from("ai_clips").select("*").eq("id", String(b.clipId || "")).maybeSingle();
      if (!clip) return json({ error: "장면을 찾을 수 없습니다." }, 404);
      if (clip.status !== "running") return json({ clip });
      if (!clip.interaction_id) return json({ clip });
      const r = await f(`${API}/interactions/${encodeURIComponent(clip.interaction_id)}`, { headers: { "x-goog-api-key": key } });
      const inter = await r.json().catch(() => ({}));
      const st = String(inter.status || "");
      if (r.ok && (st === "completed" || findVideo(inter))) return json({ clip: await finish(clip, inter) });
      if (!r.ok || ["failed", "cancelled", "incomplete"].includes(st)) {
        const msg = inter?.error?.message || `생성 실패 (${st || r.status})`;
        await admin.from("ai_clips").update({ status: "failed", error: msg, cost_usd: 0, updated_at: new Date().toISOString() }).eq("id", clip.id);
        return json({ clip: { ...clip, status: "failed", error: msg } });
      }
      // 30분 넘게 끝나지 않으면 실패 처리
      if (Date.now() - new Date(clip.created_at).getTime() > 30 * 60_000) {
        await admin.from("ai_clips").update({ status: "failed", error: "시간 초과", cost_usd: 0 }).eq("id", clip.id);
        return json({ clip: { ...clip, status: "failed", error: "시간 초과" } });
      }
      return json({ clip });
    }
    return json({ error: "잘못된 요청입니다." }, 400);
  } catch (e) {
    console.error("film-gen", b.action, e);
    return json({ error: (e as Error).message || "처리 중 오류가 발생했습니다." }, 500);
  }
}

if (!Deno.env.get("FILM_GEN_TEST")) Deno.serve((req) => handle(req));
