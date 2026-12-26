// =========================================================
// social : 유튜브·틱톡 계정 연결과 영상 자동 업로드 (관리자 전용)
//   POST { action: "status" }                         연결 상태
//   POST { action: "connect", provider }              → { url } (계정 연결 화면 주소)
//   GET  /social/callback/{youtube|tiktok}?code&state  연결 완료 후 관리자 페이지로 돌아감
//   POST { action: "disconnect", provider }
//   POST { action: "tiktok_creator" }                 틱톡 게시 화면에 필요한 계정 정보
//   POST { action: "publish", provider, videoId, options }
//   POST { action: "tiktok_status", videoId }          틱톡 처리 상태 확인
//   POST { action: "tiktok_meta", url, videoId? }      틱톡 링크 → 영상 ID·썸네일
// 비밀값: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET (유튜브) / TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET (틱톡)
//        SITE_URL (선택, 기본 https://ckapplication.com)
// 심사 전에는 유튜브 영상이 비공개로 잠기고, 틱톡은 비공개(SELF_ONLY)로만 올라갑니다.
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const env = (k: string) => Deno.env.get(k) || "";
const site = () => (env("SITE_URL") || "https://ckapplication.com").replace(/\/$/, "");
const callbackUrl = (p: string) => `${env("SUPABASE_URL").replace(/\/$/, "")}/functions/v1/social/callback/${p}`;
type Deps = { admin?: any; fetcher?: typeof fetch };

export const ytId = (u: string) => (String(u).match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/) || [])[1] || "";
export const ttId = (u: string) => (String(u).match(/tiktok\.com\/(?:@[\w.-]+\/video|embed(?:\/v2)?|player\/v1)\/(\d{8,25})/) || [])[1] || "";

// ---------- 토큰 ----------
async function tokenRequest(f: typeof fetch, url: string, form: Record<string, string>) {
  const r = await f(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error(d.error_description || d.error?.message || d.error || `token ${r.status}`);
  return d;
}
async function accessToken(admin: any, f: typeof fetch, provider: "youtube" | "tiktok") {
  const { data: acc } = await admin.from("social_accounts").select("*").eq("provider", provider).maybeSingle();
  if (!acc?.refresh_token) throw new Error(`${provider === "youtube" ? "유튜브" : "틱톡"} 계정이 연결되어 있지 않습니다.`);
  if (acc.access_token && acc.expires_at && new Date(acc.expires_at).getTime() - Date.now() > 120_000) return acc;
  const d = provider === "youtube"
    ? await tokenRequest(f, "https://oauth2.googleapis.com/token", { client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), refresh_token: acc.refresh_token, grant_type: "refresh_token" })
    : await tokenRequest(f, "https://open.tiktokapis.com/v2/oauth/token/", { client_key: env("TIKTOK_CLIENT_KEY"), client_secret: env("TIKTOK_CLIENT_SECRET"), refresh_token: acc.refresh_token, grant_type: "refresh_token" });
  const patch: Record<string, unknown> = { access_token: d.access_token, expires_at: new Date(Date.now() + (d.expires_in || 3600) * 1000).toISOString(), updated_at: new Date().toISOString() };
  if (d.refresh_token) patch.refresh_token = d.refresh_token;   // 틱톡은 새로 고칠 때마다 바뀜
  if (d.refresh_expires_in) patch.refresh_expires_at = new Date(Date.now() + d.refresh_expires_in * 1000).toISOString();
  await admin.from("social_accounts").update(patch).eq("provider", provider);
  return { ...acc, ...patch };
}

// ---------- 계정 연결 ----------
function authorizeUrl(provider: string, state: string) {
  if (provider === "youtube") {
    if (!env("GOOGLE_CLIENT_ID") || !env("GOOGLE_CLIENT_SECRET")) throw new Error("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET 비밀값이 없습니다.");
    const q = new URLSearchParams({ client_id: env("GOOGLE_CLIENT_ID"), redirect_uri: callbackUrl("youtube"), response_type: "code", access_type: "offline", prompt: "consent", include_granted_scopes: "true", state,
      scope: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly" });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
  }
  if (!env("TIKTOK_CLIENT_KEY") || !env("TIKTOK_CLIENT_SECRET")) throw new Error("TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET 비밀값이 없습니다.");
  const q = new URLSearchParams({ client_key: env("TIKTOK_CLIENT_KEY"), response_type: "code", scope: "user.info.basic,video.publish", redirect_uri: callbackUrl("tiktok"), state });
  return `https://www.tiktok.com/v2/auth/authorize/?${q}`;
}

async function callback(provider: string, url: URL, admin: any, f: typeof fetch) {
  const back = (q: string) => Response.redirect(`${site()}/admin.html?tab=videos&${q}`, 302);
  const state = url.searchParams.get("state") || "", code = url.searchParams.get("code") || "";
  if (url.searchParams.get("error") || !code) return back(`social_error=${encodeURIComponent(url.searchParams.get("error_description") || url.searchParams.get("error") || "연결이 취소되었습니다.")}`);
  const { data: st } = await admin.from("oauth_states").select("*").eq("state", state).maybeSingle();
  await admin.from("oauth_states").delete().eq("state", state);
  if (!st || st.provider !== provider || Date.now() - new Date(st.created_at).getTime() > 15 * 60_000) return back("social_error=" + encodeURIComponent("연결 요청이 만료되었습니다. 다시 시도해 주세요."));
  try {
    let row: Record<string, unknown>;
    if (provider === "youtube") {
      const d = await tokenRequest(f, "https://oauth2.googleapis.com/token", { client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), code, redirect_uri: callbackUrl("youtube"), grant_type: "authorization_code" });
      if (!d.refresh_token) throw new Error("갱신 토큰을 받지 못했습니다. 구글 계정의 ‘타사 연결’에서 앱 연결을 해제한 뒤 다시 연결해 주세요.");
      const ch = await (await f("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { Authorization: `Bearer ${d.access_token}` } })).json().catch(() => ({}));
      row = { access_token: d.access_token, refresh_token: d.refresh_token, expires_at: new Date(Date.now() + (d.expires_in || 3600) * 1000).toISOString(), scope: d.scope || "",
        account_id: ch?.items?.[0]?.id || "", account_name: ch?.items?.[0]?.snippet?.title || "(채널 없음)" };
    } else {
      const d = await tokenRequest(f, "https://open.tiktokapis.com/v2/oauth/token/", { client_key: env("TIKTOK_CLIENT_KEY"), client_secret: env("TIKTOK_CLIENT_SECRET"), code, grant_type: "authorization_code", redirect_uri: callbackUrl("tiktok") });
      const me = await (await f("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name", { headers: { Authorization: `Bearer ${d.access_token}` } })).json().catch(() => ({}));
      row = { access_token: d.access_token, refresh_token: d.refresh_token, expires_at: new Date(Date.now() + (d.expires_in || 86400) * 1000).toISOString(),
        refresh_expires_at: d.refresh_expires_in ? new Date(Date.now() + d.refresh_expires_in * 1000).toISOString() : null, scope: d.scope || "",
        account_id: d.open_id || "", account_name: me?.data?.user?.display_name || "TikTok" };
    }
    await admin.from("social_accounts").upsert({ provider, ...row, connected_by: st.user_id, updated_at: new Date().toISOString() });
    return back(`connected=${provider}`);
  } catch (e) {
    console.error("callback", provider, e);
    return back("social_error=" + encodeURIComponent((e as Error).message));
  }
}

// ---------- 업로드 ----------
async function fetchVideo(f: typeof fetch, v: any) {
  if (!/^https:\/\//.test(v.video_url || "")) throw new Error("이 영상에는 업로드할 파일이 없습니다. 영상 스튜디오에서 만든 영상만 자동 업로드할 수 있습니다.");
  const r = await f(v.video_url);
  if (!r.ok) throw new Error("영상 파일을 불러오지 못했습니다.");
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.byteLength > 60 * 1024 * 1024) throw new Error("영상 파일이 너무 큽니다.");
  return { buf, type: r.headers.get("content-type") || "video/mp4" };
}

async function publishYoutube(admin: any, f: typeof fetch, v: any, o: any) {
  const acc = await accessToken(admin, f, "youtube");
  const { buf, type } = await fetchVideo(f, v);
  const privacy = ["public", "unlisted", "private"].includes(o.privacy) ? o.privacy : "private";
  const tags = String(v.hashtags || "").split(/\s+/).map((t: string) => t.replace(/^#/, "")).filter(Boolean).slice(0, 15);
  const meta = {
    snippet: { title: String(o.title || v.title).slice(0, 100), description: `${o.description ?? v.description}\n\n${v.hashtags}`.slice(0, 5000), tags, categoryId: "22" },
    status: { privacyStatus: privacy, selfDeclaredMadeForKids: false, containsSyntheticMedia: !!(o.aiGenerated ?? v.is_ai) },
  };
  const boundary = "ckvideo" + crypto.randomUUID().replace(/-/g, "");
  const enc = new TextEncoder();
  const head = enc.encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`);
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + buf.length + tail.length);
  body.set(head, 0); body.set(buf, head.length); body.set(tail, head.length + buf.length);
  const r = await f("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=multipart&part=snippet,status", {
    method: "POST", headers: { Authorization: `Bearer ${acc.access_token}`, "Content-Type": `multipart/related; boundary=${boundary}` }, body,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("유튜브 업로드 실패: " + (d?.error?.message || r.status));
  const status = d?.status?.privacyStatus || privacy;
  await admin.from("brand_videos").update({ youtube_id: d.id, youtube_status: status === "public" ? "공개" : status === "unlisted" ? "일부 공개" : "비공개", updated_at: new Date().toISOString() }).eq("id", v.id);
  return { youtubeId: d.id, privacy: status };
}

async function tiktokCreator(admin: any, f: typeof fetch) {
  const acc = await accessToken(admin, f, "tiktok");
  const r = await f("https://open.tiktokapis.com/v2/post/publish/creator_info/query/", { method: "POST", headers: { Authorization: `Bearer ${acc.access_token}`, "Content-Type": "application/json; charset=UTF-8" } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || (d?.error?.code && d.error.code !== "ok")) throw new Error("틱톡 계정 정보를 불러오지 못했습니다: " + (d?.error?.message || r.status));
  return d.data;
}

async function publishTiktok(admin: any, f: typeof fetch, v: any, o: any) {
  const creator = await tiktokCreator(admin, f);
  const options: string[] = creator?.privacy_level_options || [];
  if (!options.includes(o.privacy)) throw new Error("공개 범위를 선택해 주세요.");
  if (o.brandContent && o.privacy === "SELF_ONLY") throw new Error("브랜디드 콘텐츠는 비공개로 올릴 수 없습니다.");
  if (creator?.max_video_post_duration_sec && v.duration_sec > creator.max_video_post_duration_sec) throw new Error(`이 계정은 ${creator.max_video_post_duration_sec}초 이하 영상만 올릴 수 있습니다.`);
  const acc = await accessToken(admin, f, "tiktok");
  const { buf, type } = await fetchVideo(f, v);
  const init = await f("https://open.tiktokapis.com/v2/post/publish/video/init/", {
    method: "POST", headers: { Authorization: `Bearer ${acc.access_token}`, "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify({
      post_info: {
        title: String(o.title ?? `${v.title} ${v.hashtags}`).slice(0, 2200), privacy_level: o.privacy,
        disable_comment: !o.allowComment || !!creator.comment_disabled, disable_duet: !o.allowDuet || !!creator.duet_disabled, disable_stitch: !o.allowStitch || !!creator.stitch_disabled,
        brand_organic_toggle: !!o.yourBrand, brand_content_toggle: !!o.brandContent, video_cover_timestamp_ms: 1000, is_aigc: !!(o.aiGenerated ?? v.is_ai),
      },
      source_info: { source: "FILE_UPLOAD", video_size: buf.length, chunk_size: buf.length, total_chunk_count: 1 },
    }),
  });
  const d = await init.json().catch(() => ({}));
  if (!init.ok || (d?.error?.code && d.error.code !== "ok")) {
    const c = d?.error?.code || "";
    throw new Error(c === "unaudited_client_can_only_post_to_private_accounts"
      ? "틱톡 앱 심사 전에는 비공개 계정에만 올릴 수 있습니다. 틱톡 계정을 비공개로 바꾸고 ‘나만 보기’로 올리거나, 심사를 신청해 주세요."
      : "틱톡 업로드 준비 실패: " + (d?.error?.message || c || init.status));
  }
  const put = await f(d.data.upload_url, { method: "PUT", headers: { "Content-Type": type.startsWith("video/") ? type : "video/mp4", "Content-Range": `bytes 0-${buf.length - 1}/${buf.length}`, "Content-Length": String(buf.length) }, body: buf });
  if (!put.ok) throw new Error("틱톡 파일 전송 실패: " + put.status);
  await admin.from("brand_videos").update({ tiktok_publish_id: d.data.publish_id, tiktok_status: "처리 중", updated_at: new Date().toISOString() }).eq("id", v.id);
  return { publishId: d.data.publish_id };
}

async function tiktokStatus(admin: any, f: typeof fetch, v: any) {
  if (!v.tiktok_publish_id) throw new Error("틱톡 업로드 기록이 없습니다.");
  const acc = await accessToken(admin, f, "tiktok");
  const r = await f("https://open.tiktokapis.com/v2/post/publish/status/fetch/", { method: "POST", headers: { Authorization: `Bearer ${acc.access_token}`, "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify({ publish_id: v.tiktok_publish_id }) });
  const raw = await r.text();
  const d = (() => { try { return JSON.parse(raw); } catch { return {}; } })();
  const s = d?.data?.status || "";
  // 게시물 ID는 큰 정수라 JSON 숫자로 읽으면 끝자리가 틀어짐 → 원문에서 숫자 그대로 꺼냄
  const postId = (raw.match(/"public(?:a|al)?ly_available_post_id"\s*:\s*\[\s*"?(\d+)/) || [])[1] || "";
  const label = s === "PUBLISH_COMPLETE" ? (postId ? "게시 완료" : "게시 완료(비공개)") : s === "FAILED" ? "실패: " + (d?.data?.fail_reason || "") : "처리 중";
  const patch: Record<string, unknown> = { tiktok_status: label, updated_at: new Date().toISOString() };
  if (postId) {
    patch.tiktok_id = postId;
    const username = (await tiktokCreator(admin, f).catch(() => null))?.creator_username;
    if (username) patch.tiktok_url = `https://www.tiktok.com/@${username}/video/${postId}`;
  }
  await admin.from("brand_videos").update(patch).eq("id", v.id);
  return { status: s, label, tiktokId: postId };
}

// 틱톡 링크 → 영상 ID, 썸네일(사이트 저장소로 복사: 틱톡 썸네일 주소는 시간이 지나면 만료됨)
async function tiktokMeta(admin: any, f: typeof fetch, url: string, videoId: string, userId: string) {
  let full = url, id = ttId(url);
  if (!id && /^https:\/\/(vm|vt|www)\.tiktok\.com\//.test(url)) {
    const r = await f(url, { redirect: "follow" });
    full = r.url; id = ttId(full);
  }
  if (!id) throw new Error("틱톡 영상 주소를 확인해 주세요. (예: https://www.tiktok.com/@계정/video/123…)");
  let thumb = "", title = "";
  try {
    const o = await (await f(`https://www.tiktok.com/oembed?url=${encodeURIComponent(full)}`)).json();
    title = o?.title || "";
    if (o?.thumbnail_url && videoId) {
      const img = await f(o.thumbnail_url);
      if (img.ok) {
        const path = `${userId}/videos/tiktok-${id}.jpg`;
        const up = await admin.storage.from("brand-media").upload(path, new Uint8Array(await img.arrayBuffer()), { contentType: "image/jpeg", upsert: true });
        if (!up.error) thumb = admin.storage.from("brand-media").getPublicUrl(path).data.publicUrl;
      }
    }
  } catch (e) { console.warn("oembed", e); }
  return { tiktokId: id, url: full.split("?")[0], thumbnail: thumb, title };
}

// ---------- 요청 처리 ----------
export async function handle(req: Request, deps: Deps = {}) {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const f = deps.fetcher || fetch;
  const admin = deps.admin || createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
  const url = new URL(req.url);
  const cb = url.pathname.match(/\/callback\/(youtube|tiktok)\/?$/);
  if (req.method === "GET" && cb) return await callback(cb[1], url, admin, f);
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u } = await admin.auth.getUser(token);
  const user = u?.user;
  if (!user) return json({ error: "로그인이 필요합니다." }, 401);
  const { data: adm } = await admin.from("admins").select("user_id").eq("user_id", user.id).maybeSingle();
  if (!adm) return json({ error: "관리자만 사용할 수 있습니다." }, 403);

  let b: any = {};
  try { b = await req.json(); } catch { /* 빈 요청 */ }
  const provider = b.provider === "tiktok" ? "tiktok" : b.provider === "youtube" ? "youtube" : "";
  const loadVideo = async () => {
    const { data } = await admin.from("brand_videos").select("*").eq("id", String(b.videoId || "")).maybeSingle();
    if (!data) throw new Error("영상을 찾을 수 없습니다.");
    return data;
  };
  try {
    switch (b.action) {
      case "status": {
        const { data } = await admin.from("social_accounts").select("provider,account_name,updated_at,refresh_expires_at");
        const by = Object.fromEntries((data || []).map((r: any) => [r.provider, { connected: true, name: r.account_name, updatedAt: r.updated_at, refreshExpiresAt: r.refresh_expires_at }]));
        return json({
          youtube: by.youtube || { connected: false }, tiktok: by.tiktok || { connected: false },
          configured: { youtube: !!(env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET")), tiktok: !!(env("TIKTOK_CLIENT_KEY") && env("TIKTOK_CLIENT_SECRET")) },
          callbacks: { youtube: callbackUrl("youtube"), tiktok: callbackUrl("tiktok") },
        });
      }
      case "connect": {
        if (!provider) return json({ error: "잘못된 요청입니다." }, 400);
        const state = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
        const link = authorizeUrl(provider, state);
        await admin.from("oauth_states").insert({ state, provider, user_id: user.id });
        return json({ url: link });
      }
      case "disconnect":
        if (!provider) return json({ error: "잘못된 요청입니다." }, 400);
        await admin.from("social_accounts").delete().eq("provider", provider);
        return json({ ok: true });
      case "tiktok_creator":
        return json(await tiktokCreator(admin, f));
      case "publish": {
        const v = await loadVideo();
        return json(provider === "youtube" ? await publishYoutube(admin, f, v, b.options || {}) : provider === "tiktok" ? await publishTiktok(admin, f, v, b.options || {}) : (() => { throw new Error("잘못된 요청입니다."); })());
      }
      case "tiktok_status":
        return json(await tiktokStatus(admin, f, await loadVideo()));
      case "tiktok_meta":
        return json(await tiktokMeta(admin, f, String(b.url || "").trim(), String(b.videoId || ""), user.id));
      default:
        return json({ error: "잘못된 요청입니다." }, 400);
    }
  } catch (e) {
    console.error("social", b.action, e);
    return json({ error: (e as Error).message || "처리 중 오류가 발생했습니다." }, 400);
  }
}

if (!Deno.env.get("SOCIAL_TEST")) Deno.serve((req) => handle(req));
