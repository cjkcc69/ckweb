// =========================================================
// film-gen : AI 필름 장면 생성 (관리자 전용, 여러 영상 모델 중 골라 쓰기)
//   POST { action: "usage" }                                   이번 달 사용액·상한·모델 목록
//   POST { action: "start", itemId, scene, modelId, resolution, duration?, prompt?, instruction?, parentClipId? }
//        → 예산 확인 후 생성 시작 (parentClipId + instruction 이면 그 장면을 대화로 수정, Gemini 모델만)
//   POST { action: "poll", clipId }                            완성되면 영상을 저장소에 저장
//   POST { action: "image", itemId, kind, ref, instruction?, baseImageId? }  미술 에이전트: 캐릭터 시트·장소·키프레임 이미지
//   POST { action: "compile", itemId, scene, modelId }         촬영 에이전트: 모델에 보낼 최종 지시문·참고 이미지 미리보기
// 모델 목록·단가·월 예산 상한은 app_settings.ai_video (관리자 화면 > 콘텐츠 스튜디오 > 설정)
//   provider "gemini": Google Gemini API (Interactions)  → 비밀값 GEMINI_API_KEY
//   provider "fal"   : fal.ai 큐 API (Kling, Wan 등)     → 비밀값 FAL_KEY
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
const FAL = "https://queue.fal.run/";
const RES = ["360p", "480p", "540p", "720p", "768p", "1080p", "4k"];

// 기본 모델 목록 (2026년 12월 정가 기준 · 설정 화면에서 고칠 수 있음)
export const DEFAULT_MODELS: any[] = [
  { id: "omni-1.2", label: "Gemini Omni 1.2 Flash", provider: "gemini", model: "gemini-omni-1.2-flash",
    rates: { "360p": 0.024, "720p": 0.0745, "1080p": 0.1093, "4k": 0.2136 }, seconds: 10, refs: "multi", edit: true, enabled: true,
    note: "기본 · 제품 사진 3장까지 참고 · 대화로 수정" },
  { id: "omni-1.1", label: "Gemini Omni 1.1 Flash", provider: "gemini", model: "gemini-omni-1.1-flash",
    rates: { "360p": 0.03, "720p": 0.1, "1080p": 0.15, "4k": 0.3 }, seconds: 10, refs: "multi", edit: true, enabled: false,
    note: "이전 버전 (2026-12-03부터 1.2로 연결됨)" },
  { id: "wan-2.5", label: "Wan 2.5", provider: "fal", t2v: "fal-ai/wan-25-preview/text-to-video", i2v: "fal-ai/wan-25-preview/image-to-video",
    rates: { "480p": 0.05, "720p": 0.1, "1080p": 0.15 }, durations: [5, 10], res_field: true, refs: "first", edit: false, enabled: true,
    note: "저렴한 시안용 · 키프레임(없으면 제품 사진)을 첫 화면으로" },
  { id: "kling-2.5", label: "Kling 2.5 Turbo Pro", provider: "fal", t2v: "fal-ai/kling-video/v2.5-turbo/pro/text-to-video", i2v: "fal-ai/kling-video/v2.5-turbo/pro/image-to-video",
    rates: { "1080p": 0.07 }, durations: [5, 10], res_field: false, refs: "first", edit: false, enabled: true,
    note: "자연스러운 움직임 · 키프레임(없으면 제품 사진)을 첫 화면으로" },
];
const DEFAULT = { monthly_cap_usd: 30, default_model: "omni-1.2" };
export const DEFAULT_IMAGE = { model: "gemini-nano-banana-2.1", size: "1K", rates: { "1K": 0.0336, "2K": 0.0504 } as Record<string, number> };
const ENDPOINT = /^[a-z0-9][\w.-]*\/[\w.\/-]+$/i;

// 설정에 저장된 모델 하나를 안전한 형태로 정리
export function cleanModel(m: any) {
  if (!m || typeof m !== "object") return null;
  const id = String(m.id || "").trim().slice(0, 40);
  const provider = m.provider === "fal" ? "fal" : m.provider === "gemini" ? "gemini" : "";
  if (!/^[\w.-]+$/.test(id) || !provider) return null;
  const rates: Record<string, number> = {};
  for (const [k, v] of Object.entries(m.rates || {})) if (RES.includes(k) && Number(v) >= 0 && Number(v) < 10) rates[k] = Number(v);
  if (!Object.keys(rates).length) return null;
  const out: any = { id, provider, label: String(m.label || id).slice(0, 60), rates, enabled: m.enabled !== false, note: String(m.note || "").slice(0, 120) };
  if (provider === "gemini") {
    out.model = /^[\w.-]+$/.test(String(m.model || "")) ? String(m.model) : "gemini-omni-1.2-flash";
    out.seconds = Math.min(15, Math.max(3, Number(m.seconds) || 10));
    out.refs = "multi"; out.edit = m.edit !== false;
  } else {
    out.t2v = ENDPOINT.test(String(m.t2v || "")) ? String(m.t2v) : "";
    out.i2v = ENDPOINT.test(String(m.i2v || "")) ? String(m.i2v) : "";
    if (!out.t2v && !out.i2v) return null;
    const d = (Array.isArray(m.durations) ? m.durations : []).map(Number).filter((x: number) => x >= 1 && x <= 30);
    out.durations = d.length ? d.slice(0, 6) : [5];
    out.res_field = !!m.res_field; out.refs = out.i2v ? "first" : "none"; out.edit = false;
  }
  return out;
}

// 한국 시간 기준 이번 달 1일 0시
export function monthStartKST(now = new Date()) {
  const k = new Date(now.getTime() + 9 * 3600_000);
  return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), 1) - 9 * 3600_000).toISOString();
}
export async function settings(admin: any) {
  const { data } = await admin.from("app_settings").select("value").eq("key", "ai_video").maybeSingle();
  const v = data?.value || {};
  const list = Array.isArray(v.models) && v.models.length ? v.models : DEFAULT_MODELS;
  const models = list.map(cleanModel).filter(Boolean);
  const ids = new Set();
  const uniq = models.filter((m: any) => !ids.has(m.id) && ids.add(m.id));
  const im = v.image || {};
  const image = {
    model: /^[\w.-]+$/.test(String(im.model || "")) ? String(im.model) : DEFAULT_IMAGE.model,
    size: ["1K", "2K"].includes(im.size) ? im.size : DEFAULT_IMAGE.size,
    rates: { ...DEFAULT_IMAGE.rates, ...Object.fromEntries(Object.entries(im.rates || {}).filter(([k, x]) => ["1K", "2K"].includes(k) && Number(x) >= 0 && Number(x) < 5).map(([k, x]) => [k, Number(x)])) },
  };
  return {
    image,
    monthly_cap_usd: Number(v.monthly_cap_usd ?? DEFAULT.monthly_cap_usd),
    default_model: uniq.some((m: any) => m.id === v.default_model && m.enabled) ? v.default_model : (uniq.find((m: any) => m.enabled)?.id || ""),
    models: uniq,
  };
}
// 예상 비용 (초 × 초당 단가) — 생성 전에 예산에서 미리 잡아 둠
export function estimate(m: any, resolution: string, duration?: number) {
  const rate = Number(m.rates[resolution] ?? 0);
  const sec = m.provider === "fal" ? (m.durations.includes(Number(duration)) ? Number(duration) : m.durations[0]) : m.seconds;
  return { cost: Math.round(sec * rate * 100) / 100, seconds: sec };
}
// 이번 달 사용액 = 영상 + 이미지 (실패는 0원)
async function spent(admin: any) {
  let total = 0;
  for (const t of ["ai_clips", "ai_images"]) {
    const { data } = await admin.from(t).select("cost_usd").gte("created_at", monthStartKST()).neq("status", "failed");
    total += (data || []).reduce((a: number, r: any) => a + Number(r.cost_usd || 0), 0);
  }
  return Math.round(total * 100) / 100;
}

// ---------- 작품 설정집 → 고정 묘사 문장 ----------
export function charLock(c: any) { return `${c.name}: ${c.look_en}${c.wardrobe_en ? ` Wearing ${c.wardrobe_en}` : ""}`.replace(/\s+/g, " ").trim(); }
export function lookLock(b: any) {
  const l = b?.look || {};
  return [l.style_en && `Style: ${l.style_en}`, l.lighting_en && `Lighting: ${l.lighting_en}`, l.palette_en && `Palette: ${l.palette_en}`, l.lens_en && `Lens: ${l.lens_en}`].filter(Boolean).join(". ");
}
// 승인된 기준 이미지 모음 { chars: {c1: url}, loc: url, keys: {"0": url} }
export function approvedAssets(rows: any[]) {
  const a: any = { chars: {}, loc: "", keys: {} };
  for (const r of rows || []) {
    if (!r.approved || r.status !== "done" || !/^https:\/\//.test(r.url || "")) continue;
    if (r.kind === "character") a.chars[r.ref] = r.url;
    else if (r.kind === "location") a.loc = r.url;
    else if (r.kind === "keyframe") a.keys[String(r.ref)] = r.url;
  }
  return a;
}

// ---------- 촬영 에이전트: 장면 + 설정집 + 기준 이미지 → 모델별 최종 지시문 ----------
// 돌려주는 값: { text, refs:[{url, role}], start? (fal 첫 화면) }
export function compileScene(item: any, sceneIdx: number, m: any, assets: any, seconds: number) {
  const plan = item.plan || {}, sc = plan.scenes?.[sceneIdx] || {}, bible = plan.bible;
  const people = plan.people === false ? " No people." : " Any people must be fictional and must not resemble real or famous persons.";
  const rules = `No on-screen text, captions, logos or watermarks.${people} Single continuous shot, about ${Math.min(seconds, 8)} seconds.`;
  const product = (sc.uses_product !== false ? (item.ref_images || []) : []).filter((x: string) => /^https:\/\//.test(x));
  const scenePrompt = String(sc.prompt_en || "").replace(/the product from <IMAGE_REF_\d+>/gi, "the product").replace(/<IMAGE_REF_\d+>/g, "the product").slice(0, 1600);

  // 설정집이 없는 예전 기획: 기존 방식 그대로
  if (!bible) {
    const text = `${scenePrompt}\n\nStyle: ${String(plan.style || "").slice(0, 600)}\n${rules}`;
    if (m.provider === "fal") {
      const start = m.i2v && product[0] ? product[0] : "";
      return { text: text + (start ? "\nThe video starts from the given product photo; the product must keep its exact shape, colors and label." : ""), refs: [], start };
    }
    const refs = product.slice(0, 3).map((url: string) => ({ url, role: "product" }));
    return { text: text + (refs.length ? "\nThe product shown in <IMAGE_REF_0> must keep its exact shape, colors and label; show it accurately without exaggerated effects." : ""), refs };
  }

  const chars = (bible.characters || []).filter((c: any) => (sc.characters || []).includes(c.id));
  const lines = [scenePrompt, ""];
  if (chars.length) lines.push("Characters (identical in every shot): " + chars.map(charLock).join(" | "));
  if (bible.location?.desc_en) lines.push("Location: " + bible.location.desc_en);
  const lk = lookLock(bible); if (lk) lines.push(lk + ".");
  lines.push(rules);
  const key = assets.keys?.[String(sceneIdx)] || "";

  if (m.provider === "fal") {
    // 사진→영상 모델은 첫 화면 한 장만 받음: 승인된 키프레임 > 제품 사진
    const start = m.i2v ? (key || product[0] || "") : "";
    const note = start ? (key ? "\nThe video starts from the given opening frame; keep every character, the location and the product exactly as shown." : "\nThe video starts from the given product photo; the product must keep its exact shape, colors and label.") : "";
    return { text: lines.join("\n") + note, refs: [], start };
  }

  // Gemini Omni: 역할 태그를 붙인 참고 이미지 (최대 7장)
  const refs: { url: string; role: string; label: string }[] = [];
  for (const c of chars) if (assets.chars?.[c.id]) refs.push({ url: assets.chars[c.id], role: "character", label: `the character reference sheet of ${c.name} — keep the face, hair, body and outfit exactly the same` });
  if (assets.loc) refs.push({ url: assets.loc, role: "location", label: "the location plate — keep the architecture, materials and props" });
  for (const u of product.slice(0, 2)) refs.push({ url: u, role: "product", label: "the product — keep its exact shape, colors and label; no exaggerated effects" });
  if (key) refs.push({ url: key, role: "keyframe", label: "the approved opening frame — start the shot from this composition" });
  const use = refs.slice(0, 7);
  const bind = use.map((r, i) => `<IMAGE_REF_${i}> is ${r.label}.`).join("\n");
  return { text: lines.join("\n") + (bind ? "\n\nReference images:\n" + bind : ""), refs: use };
}

// ---------- 미술 에이전트: 기준 이미지 지시문 ----------
export function imagePrompt(item: any, kind: string, ref: string, assets: any) {
  const plan = item.plan || {}, bible = plan.bible || {}, aspect = item.aspect === "16:9" ? "16:9" : "9:16";
  const lk = lookLock(bible);
  const refs: { url: string; label: string }[] = [];
  let text = "", ar = aspect;
  if (kind === "character") {
    const c = (bible.characters || []).find((x: any) => x.id === ref);
    if (!c) throw new Error("설정집에 없는 인물입니다.");
    ar = "16:9";
    text = `Character reference sheet of an original fictional person named ${c.name}. The person must not resemble any real or famous person.
${charLock(c)}
Show the same person four times side by side on a plain light-grey studio background: full body front view, full body three-quarter view, side profile, and a close-up of the face. Neutral relaxed expression, even soft studio light, identical outfit and hairstyle in every view. ${lk ? lk + "." : ""}
No text, labels, logos or watermarks.`;
  } else if (kind === "location") {
    text = `Establishing background plate of the location, with no people: ${bible.location?.desc_en || ""}
${lk ? lk + "." : ""} Cinematic, ${aspect} framing. No text, logos or watermarks.`;
  } else {
    const i = Math.max(0, Math.floor(Number(ref) || 0)), sc = plan.scenes?.[i];
    if (!sc) throw new Error("장면을 찾을 수 없습니다.");
    const chars = (bible.characters || []).filter((c: any) => (sc.characters || []).includes(c.id));
    for (const c of chars) if (assets.chars?.[c.id]) refs.push({ url: assets.chars[c.id], label: `the character sheet of ${c.name}: keep the face, hair, body and outfit exactly` });
    if (assets.loc) refs.push({ url: assets.loc, label: "the location: keep the architecture, materials and props" });
    if (sc.uses_product !== false) for (const u of (item.ref_images || []).filter((x: string) => /^https:\/\//.test(x)).slice(0, 2)) refs.push({ url: u, label: "the product: keep its exact shape, colors and label" });
    text = `A single cinematic still: the opening frame of a video shot (${aspect}).
Frame: ${sc.keyframe_en || sc.prompt_en || ""}
${chars.length ? "Characters: " + chars.map(charLock).join(" | ") + "\n" : ""}${bible.location?.desc_en ? "Location: " + bible.location.desc_en + "\n" : ""}${lk ? lk + ".\n" : ""}${plan.people === false ? "No people." : "Any people must be fictional and must not resemble real or famous persons."} No text, captions, logos or watermarks.`;
  }
  if (refs.length) text += "\n\nReference images in order:\n" + refs.map((r, k) => `Image ${k + 1} is ${r.label}.`).join("\n");
  return { text, refs, aspect: ar };
}

// 응답 어디에 있든 영상(video/*)·이미지(image/*)를 찾아냄
export function findMedia(o: any, prefix: string): { data?: string; uri?: string; mime: string } | null {
  if (!o || typeof o !== "object") return null;
  const t = prefix.replace("/", "");
  if (typeof o.mime_type === "string" && o.mime_type.startsWith(prefix) && (o.data || o.uri)) return { data: o.data, uri: o.uri, mime: o.mime_type };
  if (o.type === t && (o.data || o.uri)) return { data: o.data, uri: o.uri, mime: o.mime_type || (t === "video" ? "video/mp4" : "image/png") };
  for (const v of Array.isArray(o) ? o : Object.values(o)) { const f = findMedia(v, prefix); if (f) return f; }
  return null;
}
export const findVideo = (o: any) => findMedia(o, "video/");
function b64ToBytes(b64: string) {
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes: Uint8Array) {
  let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// fal 입력값 (모델마다 받는 항목이 조금씩 다름)
export function falInput(m: any, o: { prompt: string; aspect: string; resolution: string; duration: number; image?: string }) {
  const inp: any = { prompt: o.prompt.slice(0, 1500), negative_prompt: "blur, distortion, low quality, on-screen text, watermark, logo" };
  if (m.durations?.length) inp.duration = String(o.duration);
  if (m.res_field) inp.resolution = o.resolution;
  if (o.image) inp.image_url = o.image; else inp.aspect_ratio = o.aspect;
  return inp;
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
  const gKey = Deno.env.get("GEMINI_API_KEY") || "";
  const fKey = Deno.env.get("FAL_KEY") || "";
  let b: any = {};
  try { b = await req.json(); } catch { /* 빈 요청 */ }
  const GH = { "x-goog-api-key": gKey, "Content-Type": "application/json" };
  const FH = { Authorization: "Key " + fKey, "Content-Type": "application/json" };
  const now = () => new Date().toISOString();

  async function fail(clip: any, msg: string) {
    await admin.from("ai_clips").update({ status: "failed", error: msg, cost_usd: 0, updated_at: now() }).eq("id", clip.id);
    return { ...clip, status: "failed", error: msg, cost_usd: 0 };
  }
  // 영상 바이트 → 저장소
  async function store(clip: any, bytes: Uint8Array, mime: string, extra: Record<string, unknown> = {}) {
    const path = `${user!.id}/films/${clip.item_id}/${clip.id}.mp4`;
    const up = await admin.storage.from("brand-media").upload(path, bytes, { contentType: mime.startsWith("video/") ? mime : "video/mp4", upsert: true });
    if (up.error) throw new Error("영상 저장 실패: " + up.error.message);
    const video_url = admin.storage.from("brand-media").getPublicUrl(path).data.publicUrl;
    await admin.from("ai_clips").update({ status: "done", video_url, ...extra, updated_at: now() }).eq("id", clip.id);
    return { ...clip, ...extra, status: "done", video_url };
  }
  // Gemini 완성 응답 → 저장
  async function finishGemini(clip: any, inter: any) {
    let v = findVideo(inter);
    if (v && !v.data && v.uri) {                                   // 큰 영상은 주소로 올 수 있음 → 내려받기
      const r = await f(v.uri.includes("?") ? v.uri + "&alt=media" : v.uri + "?alt=media", { headers: { "x-goog-api-key": gKey } });
      if (r.ok) v = { data: bytesToB64(new Uint8Array(await r.arrayBuffer())), mime: v.mime };
    }
    if (!v?.data) return fail(clip, "영상이 만들어지지 않았습니다 (안전 정책에 걸렸거나 응답 오류). 지시문을 바꿔 다시 시도해 주세요.");
    return store(clip, b64ToBytes(v.data), v.mime, { interaction_id: inter.id || clip.interaction_id });
  }
  // fal 결과 → 저장
  async function finishFal(clip: any) {
    const url = String(clip.job?.response_url || "");
    if (!url.startsWith(FAL)) return fail(clip, "작업 주소가 올바르지 않습니다.");
    const r = await f(url, { headers: FH });
    const out = await r.json().catch(() => ({}));
    const vurl = String(out?.video?.url || out?.videos?.[0]?.url || "");
    if (!r.ok || !/^https:\/\//.test(vurl)) return fail(clip, errText(out) || `영상이 만들어지지 않았습니다 (${r.status}).`);
    const vr = await f(vurl);
    if (!vr.ok) return fail(clip, "완성된 영상을 내려받지 못했습니다.");
    return store(clip, new Uint8Array(await vr.arrayBuffer()), vr.headers.get("content-type") || out.video?.content_type || "video/mp4");
  }
  const errText = (o: any) => {
    const d = o?.detail ?? o?.error ?? o?.message;
    if (!d) return "";
    if (typeof d === "string") return d.slice(0, 300);
    if (Array.isArray(d)) return d.map((x: any) => x?.msg || JSON.stringify(x)).join(" / ").slice(0, 300);
    return String(d?.message || JSON.stringify(d)).slice(0, 300);
  };

  // 참고 이미지 내려받기 (7MB 넘는 것·실패한 것은 건너뜀)
  async function loadImages(urls: string[]) {
    const out: { url: string; part: any }[] = [];
    for (const url of urls) {
      try {
        const r = await f(url);
        if (!r.ok) continue;
        const bytes = new Uint8Array(await r.arrayBuffer());
        if (bytes.length > 7 * 1024 * 1024) continue;
        out.push({ url, part: { type: "image", data: bytesToB64(bytes), mime_type: r.headers.get("content-type") || "image/jpeg" } });
      } catch { /* 건너뜀 */ }
    }
    return out;
  }
  function filterAssets(assets: any, refs: any[], ok: any[]) {
    const good = new Set(ok.map((x: any) => x.url));
    const a = { chars: Object.fromEntries(Object.entries(assets.chars).filter(([, u]) => good.has(u as string))), loc: good.has(assets.loc) ? assets.loc : "", keys: Object.fromEntries(Object.entries(assets.keys).filter(([, u]) => good.has(u as string))) };
    return a;
  }

  try {
    if (b.action === "usage") {
      const s = await settings(admin);
      return json({ spent: await spent(admin), cap: s.monthly_cap_usd, defaultModel: s.default_model, models: s.models, defaults: DEFAULT_MODELS, image: s.image, configured: { gemini: !!gKey, fal: !!fKey } });
    }

    if (b.action === "start") {
      const { data: item } = await admin.from("content_items").select("*").eq("id", String(b.itemId || "")).maybeSingle();
      if (!item || item.kind !== "ai_film") return json({ error: "AI 필름 기획을 찾을 수 없습니다." }, 404);
      const scene = Math.max(0, Math.floor(Number(b.scene) || 0));
      const sc = item.plan?.scenes?.[scene];
      const s = await settings(admin);

      let parent: any = null;
      if (b.parentClipId) {
        parent = (await admin.from("ai_clips").select("*").eq("id", String(b.parentClipId)).maybeSingle()).data;
        if (!parent?.interaction_id || parent.status !== "done") return json({ error: "수정할 원본 장면이 없습니다." }, 400);
      }
      const modelId = String(b.modelId || parent?.model_id || s.default_model || "");
      const m = s.models.find((x: any) => x.id === modelId) || (parent && !parent.model_id ? s.models.find((x: any) => x.provider === "gemini") : null);
      if (!m) return json({ error: "선택한 영상 모델이 설정에 없습니다." }, 400);
      if (!m.enabled && !parent) return json({ error: `${m.label} 모델은 설정에서 꺼져 있습니다.` }, 400);
      if (parent && !m.edit) return json({ error: "이 모델은 대화로 수정하기를 지원하지 않습니다. 지시문을 고쳐 새로 만들어 주세요." }, 400);
      if (m.provider === "gemini" && !gKey) return json({ error: "Gemini 설정(GEMINI_API_KEY)이 없습니다." }, 500);
      if (m.provider === "fal" && !fKey) return json({ error: "fal 설정(FAL_KEY)이 없습니다. Supabase Edge Function Secrets에 등록해 주세요." }, 500);
      const resolution = m.rates[b.resolution] != null ? b.resolution : Object.keys(m.rates)[0];
      const { cost, seconds } = estimate(m, resolution, b.duration);
      const used = await spent(admin);
      if (used + cost > s.monthly_cap_usd)
        return json({ error: `이번 달 AI 영상 예산 상한($${s.monthly_cap_usd})을 넘습니다. (사용 $${used} + 이번 $${cost}) 설정에서 상한을 늘리거나 다음 달에 시도해 주세요.` }, 402);

      const { data: imgRows } = await admin.from("ai_images").select("*").eq("item_id", item.id);
      const assets = approvedAssets(imgRows || []);
      const aspect = item.aspect === "16:9" ? "16:9" : "9:16";
      let comp: any = { text: "", refs: [], start: "" };
      if (!parent) {
        if (!String(b.prompt || sc?.prompt_en || "").trim()) return json({ error: "장면 지시문이 없습니다." }, 400);
        const it2 = b.prompt ? { ...item, plan: { ...item.plan, scenes: (item.plan?.scenes || []).map((x: any, k: number) => (k === scene ? { ...x, prompt_en: String(b.prompt) } : x)) } } : item;
        comp = compileScene(it2, scene, m, assets, seconds);
      }

      // ---- fal (Kling, Wan 등) ----
      if (m.provider === "fal") {
        const image = comp.start || "";
        const endpoint = image ? m.i2v : (m.t2v || "");
        if (!endpoint) return json({ error: "이 모델은 첫 화면 사진이 있어야 합니다. 키프레임을 승인하거나 제품 사진을 골라 주세요." }, 400);
        const text = comp.text;
        const { data: clip, error: insErr } = await admin.from("ai_clips").insert({
          item_id: item.id, scene, resolution, prompt: text, cost_usd: cost, status: "running", model_id: m.id, provider: "fal", seconds,
        }).select("*").single();
        if (insErr) throw insErr;
        const r = await f(FAL + endpoint, { method: "POST", headers: FH, body: JSON.stringify(falInput(m, { prompt: text, aspect, resolution, duration: seconds, image })) });
        const out = await r.json().catch(() => ({}));
        if (!r.ok || !out.request_id) {
          const e = errText(out) || `생성 요청 실패 (${r.status})`;
          await fail(clip, e);
          return json({ error: r.status === 429 ? "AI 사용량이 많아 잠시 후 다시 시도해 주세요." : r.status === 401 || r.status === 403 ? "fal 키가 올바르지 않거나 잔액이 없습니다." : "AI 영상 생성 실패: " + e }, 502);
        }
        const job = { request_id: out.request_id, status_url: out.status_url, response_url: out.response_url, endpoint };
        await admin.from("ai_clips").update({ interaction_id: String(out.request_id), job }).eq("id", clip.id);
        await admin.from("content_items").update({ status: item.status === "idea" ? "producing" : item.status, updated_at: now() }).eq("id", item.id);
        return json({ clip: { ...clip, interaction_id: out.request_id, job, status: "running" } });
      }

      // ---- Gemini (Omni) ----
      let input: any;
      if (parent) input = `${String(b.instruction || "").slice(0, 600)} Keep everything else the same.`;
      else {
        const parts = await loadImages(comp.refs.map((r: any) => r.url));
        // 내려받지 못한 이미지가 있으면 태그 번호가 어긋나므로, 성공한 것만으로 다시 묶음
        if (parts.length !== comp.refs.length) {
          const good = new Set(parts.map((p: any) => p.url));
          comp = compileScene({ ...item, ref_images: (item.ref_images || []).filter((u: string) => good.has(u)) }, scene, m, filterAssets(assets, comp.refs, parts), seconds);
        }
        input = parts.length ? [...parts.map((p: any) => p.part), { type: "text", text: comp.text }] : comp.text;
      }
      const { data: clip, error: insErr } = await admin.from("ai_clips").insert({
        item_id: item.id, scene, resolution, prompt: typeof input === "string" ? input : input.at(-1).text, cost_usd: cost, status: "running",
        parent_interaction_id: parent?.interaction_id || "", model_id: m.id, provider: "gemini", seconds,
      }).select("*").single();
      if (insErr) throw insErr;

      const body: any = { model: m.model, input, response_format: { type: "video", aspect_ratio: aspect, resolution }, background: true, store: true };
      if (parent) body.previous_interaction_id = parent.interaction_id;
      let r = await f(`${API}/interactions`, { method: "POST", headers: GH, body: JSON.stringify(body) });
      if (r.status === 400) {                                       // 백그라운드 생성을 지원하지 않으면 바로 생성
        const e = await r.clone().json().catch(() => ({}));
        if (/background/i.test(JSON.stringify(e))) { body.background = false; r = await f(`${API}/interactions`, { method: "POST", headers: GH, body: JSON.stringify(body) }); }
      }
      const inter = await r.json().catch(() => ({}));
      if (!r.ok) {
        const msg = inter?.error?.message || `생성 요청 실패 (${r.status})`;
        await fail(clip, msg);
        return json({ error: r.status === 429 ? "AI 사용량이 많아 잠시 후 다시 시도해 주세요." : "AI 영상 생성 실패: " + msg }, 502);
      }
      await admin.from("ai_clips").update({ interaction_id: inter.id || "" }).eq("id", clip.id);
      await admin.from("content_items").update({ status: item.status === "idea" ? "producing" : item.status, updated_at: now() }).eq("id", item.id);
      if (inter.status === "completed" || findVideo(inter)) return json({ clip: await finishGemini({ ...clip, interaction_id: inter.id }, inter) });
      return json({ clip: { ...clip, interaction_id: inter.id, status: "running" } });
    }

    if (b.action === "compile") {
      const { data: item } = await admin.from("content_items").select("*").eq("id", String(b.itemId || "")).maybeSingle();
      if (!item) return json({ error: "기획을 찾을 수 없습니다." }, 404);
      const s = await settings(admin);
      const m = s.models.find((x: any) => x.id === String(b.modelId || s.default_model));
      if (!m) return json({ error: "모델이 없습니다." }, 400);
      const { data: imgRows } = await admin.from("ai_images").select("*").eq("item_id", item.id);
      const scene = Math.max(0, Math.floor(Number(b.scene) || 0));
      const { seconds } = estimate(m, Object.keys(m.rates)[0], b.duration);
      const c = compileScene(item, scene, m, approvedAssets(imgRows || []), seconds);
      return json({ text: c.text, refs: c.refs, start: c.start || "" });
    }

    if (b.action === "image") {
      if (!gKey) return json({ error: "Gemini 설정(GEMINI_API_KEY)이 없습니다." }, 500);
      const { data: item } = await admin.from("content_items").select("*").eq("id", String(b.itemId || "")).maybeSingle();
      if (!item || item.kind !== "ai_film") return json({ error: "AI 필름 기획을 찾을 수 없습니다." }, 404);
      if (!item.plan?.bible) return json({ error: "먼저 작품 설정집을 만들어 주세요." }, 400);
      const kind = ["character", "location", "keyframe"].includes(b.kind) ? b.kind : "";
      if (!kind) return json({ error: "잘못된 이미지 종류입니다." }, 400);
      const ref = kind === "location" ? "loc" : String(b.ref ?? "").slice(0, 20);
      const s = await settings(admin);
      const cost = Math.round(Number(s.image.rates[s.image.size] ?? 0.05) * 10000) / 10000;
      const used = await spent(admin);
      if (used + cost > s.monthly_cap_usd) return json({ error: `이번 달 AI 예산 상한($${s.monthly_cap_usd})을 넘습니다. 설정에서 상한을 늘려 주세요.` }, 402);
      const { data: imgRows } = await admin.from("ai_images").select("*").eq("item_id", item.id);
      let pr: any;
      try { pr = imagePrompt(item, kind, ref, approvedAssets(imgRows || [])); } catch (e) { return json({ error: (e as Error).message }, 400); }
      let text = pr.text, urls = pr.refs.map((r: any) => r.url);
      const base = b.baseImageId ? (imgRows || []).find((r: any) => r.id === String(b.baseImageId) && r.status === "done") : null;
      const ins = String(b.instruction || "").slice(0, 500).trim();
      if (base) { text = `Edit the first image: ${ins || "refine it"}. Keep everything else, including the person's identity, exactly the same.\n\nFor reference, the original brief was:\n${pr.text}`; urls = [base.url, ...urls]; }
      else if (ins) text += `\n\nAdditional direction: ${ins}`;
      const parts = await loadImages(urls.slice(0, 8));
      const { data: row, error: insErr } = await admin.from("ai_images").insert({ item_id: item.id, kind, ref, prompt: text, cost_usd: cost, status: "running" }).select("*").single();
      if (insErr) throw insErr;
      const body = { model: s.image.model, input: [...parts.map((p) => p.part), { type: "text", text }], response_format: { type: "image", aspect_ratio: pr.aspect, image_size: s.image.size } };
      const r = await f(`${API}/interactions`, { method: "POST", headers: GH, body: JSON.stringify(body) });
      const out = await r.json().catch(() => ({}));
      const img = findMedia(out, "image/");
      if (!r.ok || !img?.data) {
        const msg = out?.error?.message || (r.ok ? "이미지가 만들어지지 않았습니다 (안전 정책에 걸렸을 수 있음). 설명을 바꿔 다시 시도해 주세요." : `이미지 생성 실패 (${r.status})`);
        await admin.from("ai_images").update({ status: "failed", error: msg, cost_usd: 0 }).eq("id", row.id);
        return json({ error: r.status === 429 ? "AI 사용량이 많아 잠시 후 다시 시도해 주세요." : msg }, 502);
      }
      const ext = img.mime.includes("jpeg") ? "jpg" : img.mime.includes("webp") ? "webp" : "png";
      const path = `${user!.id}/films/${item.id}/img-${row.id}.${ext}`;
      const up = await admin.storage.from("brand-media").upload(path, b64ToBytes(img.data), { contentType: img.mime, upsert: true });
      if (up.error) { await admin.from("ai_images").update({ status: "failed", error: up.error.message, cost_usd: 0 }).eq("id", row.id); throw new Error("이미지 저장 실패: " + up.error.message); }
      const url = admin.storage.from("brand-media").getPublicUrl(path).data.publicUrl;
      // 첫 이미지는 자동 승인 (나중에 다른 후보로 바꿀 수 있음)
      const first = !(imgRows || []).some((x: any) => x.kind === kind && x.ref === ref && x.approved);
      await admin.from("ai_images").update({ status: "done", url, approved: first }).eq("id", row.id);
      return json({ image: { ...row, status: "done", url, approved: first } });
    }

    if (b.action === "poll") {
      const { data: clip } = await admin.from("ai_clips").select("*").eq("id", String(b.clipId || "")).maybeSingle();
      if (!clip) return json({ error: "장면을 찾을 수 없습니다." }, 404);
      if (clip.status !== "running" || !clip.interaction_id) return json({ clip });
      const timedOut = Date.now() - new Date(clip.created_at).getTime() > 30 * 60_000;   // 30분 넘으면 실패 처리

      if (clip.provider === "fal") {
        if (!fKey) return json({ clip });
        const su = String(clip.job?.status_url || "");
        if (!su.startsWith(FAL)) return json({ clip: await fail(clip, "작업 주소가 올바르지 않습니다.") });
        const r = await f(su, { headers: FH });
        const st = await r.json().catch(() => ({}));
        if (r.ok && st.status === "COMPLETED") {
          if (st.error) return json({ clip: await fail(clip, String(st.error).slice(0, 300)) });
          return json({ clip: await finishFal(clip) });
        }
        if (!r.ok && r.status !== 429 && r.status < 500) return json({ clip: await fail(clip, errText(st) || `생성 실패 (${r.status})`) });
        if (timedOut) return json({ clip: await fail(clip, "시간 초과") });
        return json({ clip });
      }

      const r = await f(`${API}/interactions/${encodeURIComponent(clip.interaction_id)}`, { headers: { "x-goog-api-key": gKey } });
      const inter = await r.json().catch(() => ({}));
      const st = String(inter.status || "");
      if (r.ok && (st === "completed" || findVideo(inter))) return json({ clip: await finishGemini(clip, inter) });
      if (!r.ok || ["failed", "cancelled", "incomplete"].includes(st)) return json({ clip: await fail(clip, inter?.error?.message || `생성 실패 (${st || r.status})`) });
      if (timedOut) return json({ clip: await fail(clip, "시간 초과") });
      return json({ clip });
    }
    return json({ error: "잘못된 요청입니다." }, 400);
  } catch (e) {
    console.error("film-gen", b.action, e);
    return json({ error: (e as Error).message || "처리 중 오류가 발생했습니다." }, 500);
  }
}

if (!Deno.env.get("FILM_GEN_TEST")) Deno.serve((req) => handle(req));
