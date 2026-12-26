// =========================================================
// brand-ai : 브랜드 CI 스튜디오의 AI 생성 (Google Gemini)
// 요청: { ciId, section, instruction? }
//   section = names | identity | story | tone | visual | logos
// - 판매자: 본인 CI + '작성 중' 상태 + 사용 한도 안에서만 (1회 생성 = 1회 차감)
// - 관리자: 모든 CI, 한도 차감 없음
// 필요한 비밀값: GEMINI_API_KEY  (선택: GEMINI_MODEL, 기본 gemini-flash-latest)
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const str = (v: unknown, max = 400) => String(v ?? "").replace(/\s+$/g, "").slice(0, max);
const arr = (v: unknown, n: number) => (Array.isArray(v) ? v.slice(0, n) : []);

// 로고·서체 미리보기에서 쓸 수 있는 구글 폰트 (assets/ci.js 의 FONTS 와 같게 유지)
export const FONTS: Record<string, number[]> = {
  "Noto Sans KR": [400, 700, 900], "Noto Serif KR": [400, 700, 900], "Gothic A1": [400, 700, 900],
  "IBM Plex Sans KR": [400, 700], "Nanum Gothic": [400, 700, 800], "Nanum Myeongjo": [400, 700, 800],
  "Gowun Dodum": [400], "Gowun Batang": [400, 700], "Hahmlet": [400, 700, 900], "Song Myung": [400],
  "Black Han Sans": [400], "Do Hyeon": [400], "Jua": [400], "Nanum Pen Script": [400],
  "Montserrat": [400, 700, 900], "Poppins": [400, 700, 900], "Playfair Display": [400, 700, 900], "DM Serif Display": [400],
};
const FONT_LIST = Object.entries(FONTS).map(([f, w]) => `${f} (${w.join("/")})`).join(", ");
const SECTIONS = ["names", "identity", "story", "tone", "visual", "logos"] as const;
type Section = typeof SECTIONS[number];

// ---------- SVG 안전 검사 (브라우저에서도 한 번 더 정리합니다) ----------
export function cleanSvg(svg: string): string | null {
  let s = String(svg || "").trim();
  const start = s.indexOf("<svg"), end = s.lastIndexOf("</svg>");
  if (start < 0 || end < 0) return null;
  s = s.slice(start, end + 6);
  if (s.length > 20000) return null;
  s = s.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
  if (/<\s*(script|foreignObject|iframe|image|object|embed|a|animate|set|handler|use)\b/i.test(s)) return null;
  if (/\son\w+\s*=/i.test(s) || /javascript:|data:|https?:\/\//i.test(s.replace(/xmlns(:\w+)?="http:\/\/www\.w3\.org\/[^"]*"/g, ""))) return null;
  if (!/viewBox=/i.test(s)) s = s.replace("<svg", '<svg viewBox="0 0 400 240"');
  return s;
}
const hex = (v: unknown) => (/^#[0-9a-fA-F]{6}$/.test(String(v)) ? String(v).toLowerCase() : null);
const font = (v: unknown) => (String(v) in FONTS ? String(v) : null);

// ---------- 섹션별 요청 문구와 결과 정리 ----------
function brief(ci: Record<string, any>, sub: Record<string, any> | null) {
  const i = ci.interview || {}, sel = ci.selected || {};
  const lines = [
    `브랜드명: ${sel.name || ci.brand_name || i.brand_name || "(미정 — 이름 추천 필요)"}`,
    `제품/서비스: ${i.product || sub?.product_name || ""}`,
    `카테고리: ${i.category || sub?.category || ""}`,
    `제품 설명: ${str(sub?.description || "", 1500)}`,
    `한 줄 소개: ${sub?.summary || ""}`,
    `타깃 고객: ${i.target || ""}`,
    `고객의 불편/문제: ${i.problem || ""}`,
    `원하는 느낌·키워드: ${i.feel || ""}`,
    `참고하거나 경쟁하는 브랜드: ${i.competitors || ""}`,
    `가격대: ${i.price || ""}`,
    `브랜드를 시작한 이유: ${i.origin || ""}`,
    `기타 요청: ${i.extra || ""}`,
  ];
  if (sel.identity) lines.push(`확정된 정체성: 미션 "${sel.identity.mission}", 키워드 ${arr(sel.identity.keywords, 8).join(", ")}`);
  if (sel.story?.slogan) lines.push(`확정된 슬로건: ${sel.story.slogan}`);
  if (sel.tone?.summary) lines.push(`확정된 톤: ${sel.tone.summary}`);
  if (sel.palette?.colors) lines.push(`확정된 컬러: ${arr(sel.palette.colors, 6).map((c: any) => `${c.role} ${c.hex}`).join(", ")}`);
  if (sel.fonts?.heading) lines.push(`확정된 서체: 제목 ${sel.fonts.heading}, 본문 ${sel.fonts.body}`);
  return lines.filter((l) => !/:\s*$/.test(l)).join("\n");
}

const ASK: Record<Section, string> = {
  names: `브랜드 이름 후보 8개를 제안하세요. 한국 고객이 부르기 쉽고, 제품 컨셉이 느껴지며, 유명 브랜드와 겹치지 않게.
JSON: {"names":[{"name":"한글 또는 영문 이름","romanized":"영문 표기(소문자)","meaning":"이름의 뜻과 이유 1~2문장","style":"조어형/서술형/은유형 등"}]}`,
  identity: `브랜드 정체성 안을 서로 다른 방향으로 2개 만드세요.
JSON: {"options":[{"direction":"이 안의 방향 한 줄","mission":"미션 한 문장","vision":"비전 한 문장","values":[{"title":"핵심 가치(2~6자)","desc":"설명 한 문장"}],"positioning":"포지셔닝 문장(누구에게, 무엇을, 왜 다른지)","target":"핵심 타깃 페르소나 2~3문장","keywords":["브랜드 키워드 5개"],"personality":["브랜드 성격 형용사 4개"]}]}
values는 3~4개.`,
  story: `브랜드 스토리를 서로 다른 느낌으로 3개 쓰세요. 각 스토리는 3~4문단(문단 사이 빈 줄), 과장·허위 효능 표현 금지, 사실로 확인되지 않은 수상·인증·수치 금지.
JSON: {"options":[{"title":"스토리 제목","story":"본문","slogan":"슬로건(20자 이내)"}]}`,
  tone: `브랜드 톤 앤 보이스 안을 2개 만드세요.
JSON: {"options":[{"summary":"톤 요약 한 문장","traits":["말투 특징 3~4개"],"do":["이렇게 써요 4개"],"dont":["이렇게 쓰지 않아요 4개"],"samples":{"product_intro":"상세페이지 첫 문단 예시","sns_post":"인스타그램 게시글 예시(해시태그 포함)","customer_reply":"고객 문의 답변 예시"}}]}`,
  visual: `브랜드 컬러 팔레트 3안과 서체 조합 3안을 제안하세요.
컬러는 안마다 5색: role은 primary, secondary, accent, dark, light 순서. 본문 글자색(dark)과 배경(light)은 대비가 충분해야 합니다.
서체는 반드시 다음 목록의 이름 그대로만 사용: ${FONT_LIST}
JSON: {"palettes":[{"name":"팔레트 이름","mood":"분위기 한 줄","colors":[{"hex":"#RRGGBB","role":"primary","name":"색 이름"}]}],"fonts":[{"heading":"제목 서체","body":"본문 서체","reason":"이유 한 문장"}]}`,
  logos: `브랜드 로고 시안 4개를 SVG 코드로 만드세요. 서로 다른 유형으로: 워드마크, 심볼+워드마크, 엠블럼, 모노그램.
규칙:
- <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240"> 하나, 배경 없이(투명), 20KB 이하.
- 사용 가능 요소: g, path, rect, circle, ellipse, line, polyline, polygon, text, tspan, defs, linearGradient, radialGradient, stop, clipPath. (style 속성·<style>·이미지·스크립트·외부 링크 금지)
- 글자는 <text>로 쓰고 font-family 속성은 다음 목록에서만 고르며 굵기(font-weight)는 괄호 안 값만: ${FONT_LIST}
- text-anchor="middle"로 가운데 정렬, 글자가 viewBox 밖으로 나가지 않게.
- 확정된 컬러가 있으면 그 색을 쓰고, 유명 브랜드 로고를 흉내 내지 마세요.
JSON: {"logos":[{"type":"워드마크","concept":"디자인 의도 1~2문장","svg":"<svg ...>...</svg>"}]}`,
};

function shape(section: Section, raw: any) {
  switch (section) {
    case "names":
      return arr(raw.names, 10).map((n: any) => ({ name: str(n.name, 30), romanized: str(n.romanized, 40).toLowerCase(), meaning: str(n.meaning, 300), style: str(n.style, 30) })).filter((n) => n.name);
    case "identity":
      return arr(raw.options, 3).map((o: any) => ({
        direction: str(o.direction, 120), mission: str(o.mission, 200), vision: str(o.vision, 200),
        values: arr(o.values, 5).map((v: any) => ({ title: str(v.title, 20), desc: str(v.desc, 160) })).filter((v) => v.title),
        positioning: str(o.positioning, 400), target: str(o.target, 500),
        keywords: arr(o.keywords, 8).map((k) => str(k, 20)).filter(Boolean), personality: arr(o.personality, 6).map((k) => str(k, 20)).filter(Boolean),
      })).filter((o) => o.mission);
    case "story":
      return arr(raw.options, 4).map((o: any) => ({ title: str(o.title, 80), story: str(o.story, 3000), slogan: str(o.slogan, 60) })).filter((o) => o.story);
    case "tone":
      return arr(raw.options, 3).map((o: any) => ({
        summary: str(o.summary, 200), traits: arr(o.traits, 6).map((t) => str(t, 80)).filter(Boolean),
        do: arr(o.do, 6).map((t) => str(t, 120)).filter(Boolean), dont: arr(o.dont, 6).map((t) => str(t, 120)).filter(Boolean),
        samples: { product_intro: str(o.samples?.product_intro, 800), sns_post: str(o.samples?.sns_post, 800), customer_reply: str(o.samples?.customer_reply, 800) },
      })).filter((o) => o.summary);
    case "visual":
      return {
        palettes: arr(raw.palettes, 4).map((p: any) => ({
          name: str(p.name, 40), mood: str(p.mood, 120),
          colors: arr(p.colors, 6).map((c: any) => ({ hex: hex(c.hex), role: str(c.role, 20), name: str(c.name, 30) })).filter((c) => c.hex),
        })).filter((p) => p.colors.length >= 3),
        fonts: arr(raw.fonts, 4).map((f: any) => ({ heading: font(f.heading), body: font(f.body), reason: str(f.reason, 200) })).filter((f) => f.heading && f.body),
      };
    case "logos":
      return arr(raw.logos, 6).map((l: any) => ({ type: str(l.type, 20), concept: str(l.concept, 300), svg: cleanSvg(l.svg) })).filter((l) => l.svg);
  }
}
const isEmpty = (v: any) => (Array.isArray(v) ? v.length === 0 : !v?.palettes?.length && !v?.fonts?.length);

// ---------- Gemini 호출 ----------
export async function callGemini(prompt: string, apiKey: string, model: string, fetcher = fetch) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const base = {
    systemInstruction: { parts: [{ text: "당신은 한국 시장 전문 브랜드 전략가이자 아이덴티티 디자이너입니다. 실제로 쓸 수 있는 구체적인 결과를 한국어로 만듭니다. 기존 유명 브랜드의 이름·슬로건·로고를 베끼지 않고, 사실이 아닌 효능·수상·인증을 지어내지 않습니다. 반드시 요청한 형식의 JSON 하나만 출력합니다." }] },
    contents: [{ role: "user", parts: [{ text: prompt }] }],
  };
  const post = (body: unknown) => fetcher(url, { method: "POST", headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  let res = await post({ ...base, generationConfig: { responseMimeType: "application/json" } });
  if (res.status === 400) res = await post(base); // 설정 항목이 바뀐 경우 기본 요청으로 재시도
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data?.error?.message || `Gemini ${res.status}`) as Error & { status?: number };
    e.status = res.status;
    throw e;
  }
  const text = (data?.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("");
  const m = text.replace(/```(?:json)?/g, "").match(/\{[\s\S]*\}/);
  if (!m) throw new Error("AI 응답을 읽지 못했습니다.");
  return JSON.parse(m[0]);
}

// ---------- 요청 처리 ----------
export async function handle(req: Request, deps: { admin?: any; fetcher?: typeof fetch } = {}) {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) return json({ error: "AI 설정(GEMINI_API_KEY)이 없습니다. 관리자에게 문의해 주세요." }, 500);
  const model = Deno.env.get("GEMINI_MODEL") || "gemini-flash-latest";
  const admin = deps.admin || createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u } = await admin.auth.getUser(token);
  const user = u?.user;
  if (!user) return json({ error: "로그인이 필요합니다." }, 401);

  let body: any = {};
  try { body = await req.json(); } catch { /* 빈 요청 */ }
  const section = String(body.section) as Section;
  if (!SECTIONS.includes(section)) return json({ error: "잘못된 요청입니다." }, 400);
  const instruction = str(body.instruction, 300);

  const { data: ci } = await admin.from("brand_ci").select("*").eq("id", String(body.ciId || "")).maybeSingle();
  if (!ci) return json({ error: "브랜드 CI를 찾을 수 없습니다." }, 404);
  const { data: adm } = await admin.from("admins").select("user_id").eq("user_id", user.id).maybeSingle();
  const isAdmin = !!adm;

  if (!isAdmin) {
    if (ci.seller_id !== user.id) return json({ error: "권한이 없습니다." }, 403);
    if (ci.status !== "draft") return json({ error: "검토 요청 후에는 AI 생성을 할 수 없습니다." }, 409);
    const { data: seller } = await admin.from("sellers").select("status").eq("user_id", user.id).maybeSingle();
    if (seller?.status !== "approved") return json({ error: "입점 승인된 판매자만 사용할 수 있습니다." }, 403);
    const { data: used } = await admin.rpc("ci_add_use", { p_id: ci.id, p_delta: 1 });
    if (used === null || used === undefined) return json({ error: `AI 생성 횟수(${ci.ai_limit}회)를 모두 사용했습니다. CK에 추가를 요청해 주세요.` }, 429);
    ci.ai_uses = used;
  }

  let sub = null;
  if (ci.submission_id) sub = (await admin.from("brand_submissions").select("*").eq("id", ci.submission_id).maybeSingle()).data;

  const prompt = `${ASK[section]}\n\n[브랜드 정보]\n${brief(ci, sub)}${instruction ? `\n\n[이번 요청사항]\n${instruction}` : ""}`;
  let result;
  try {
    result = shape(section, await callGemini(prompt, apiKey, model, deps.fetcher));
    if (isEmpty(result)) throw new Error("AI가 쓸 수 있는 결과를 만들지 못했습니다. 다시 시도해 주세요.");
  } catch (e) {
    if (!isAdmin) await admin.rpc("ci_add_use", { p_id: ci.id, p_delta: -1 }); // 실패하면 횟수 돌려주기
    console.error("brand-ai", section, e);
    const st = (e as any)?.status;
    const msg = st === 429 ? "AI 사용량이 많아 잠시 후 다시 시도해 주세요." : (e as Error).message?.startsWith("AI") ? (e as Error).message : "AI 생성 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.";
    return json({ error: msg }, 502);
  }

  const drafts = { ...(ci.drafts || {}), [section]: result, [`${section}_at`]: new Date().toISOString() };
  const { error } = await admin.from("brand_ci").update({ drafts }).eq("id", ci.id);
  if (error) { console.error(error); return json({ error: "결과를 저장하지 못했습니다." }, 500); }
  return json({ section, result, aiUses: ci.ai_uses, aiLimit: ci.ai_limit, admin: isAdmin });
}

// 테스트에서 불러올 때는 서버를 띄우지 않음
if (!Deno.env.get("BRAND_AI_TEST")) Deno.serve((req) => handle(req));
