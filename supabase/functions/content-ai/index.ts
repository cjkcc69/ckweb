// =========================================================
// content-ai : 투 트랙 콘텐츠 기획 (관리자 전용, Google Gemini)
//   POST { action: "film_concept", ciId?, brandSlug?, aspect, hint?, people? }  AI 필름 콘셉트·장면 연출
//   POST { action: "real_ideas",   ciId?, brandSlug?, hint?, count? }           재미있는 실사 숏폼 아이디어·대본
//   POST { action: "check", texts: [] }                                          광고 금지 표현 검사
// 필요한 비밀값: GEMINI_API_KEY (선택: GEMINI_MODEL)
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const str = (v: unknown, max = 400) => String(v ?? "").trim().slice(0, max);
const arr = (v: unknown, n: number) => (Array.isArray(v) ? v.slice(0, n) : []);

// ---------- 광고 금지·주의 표현 (화장품법·식품표시광고법·표시광고법 기준의 대표 예시) ----------
const RULES: { re: RegExp; why: string }[] = [
  { re: /치료|치유|완치|처방|의약|약효|병원\s?급/, why: "의약품으로 오인될 수 있는 표현 (화장품·식품 광고 금지)" },
  { re: /재생|세포\s?(재생|활성)|줄기\s?세포|DNA\s?복구/, why: "피부 재생 등 의약적 효능 표현 (화장품 광고 금지)" },
  { re: /여드름|아토피|염증|습진|탈모\s?(치료|방지)|흉터\s?(제거|치료)/, why: "질환명과 효능을 연결한 표현 (금지)" },
  { re: /질병|예방|면역(력)?\s?(강화|증진)|혈당|혈압|콜레스테롤|암\s?(예방|억제)/, why: "질병 예방·치료 효능 표현 (일반 식품 광고 금지)" },
  { re: /디톡스|독소\s?(배출|제거)|체지방\s?(감소|분해)|살\s?빠/, why: "검증되지 않은 신체 변화 표현" },
  { re: /최고|최초|1위|유일|넘버\s?원|No\.?\s?1|가장\s?(좋|뛰어)/i, why: "객관적 근거가 필요한 최상급 표현" },
  { re: /100\s?%|부작용\s?(없|zero|0)|무독성|완벽/, why: "절대적 표현 (근거 없으면 과장 광고)" },
  { re: /FDA|식약처\s?(인증|승인)|특허|임상\s?(완료|입증)|피부과\s?(테스트|인증)/i, why: "인증·특허·시험 표현 — 실제 증빙이 있을 때만 사용" },
];
export function checkTexts(texts: string[]) {
  const out: { text: string; match: string; why: string }[] = [];
  for (const t of texts) for (const r of RULES) { const m = String(t || "").match(r.re); if (m) out.push({ text: String(t).slice(0, 120), match: m[0], why: r.why }); }
  return out;
}
const allText = (v: unknown): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(allText) : v && typeof v === "object" ? Object.values(v).flatMap(allText) : []);

// ---------- Gemini ----------
export async function callGemini(prompt: string, apiKey: string, model: string, fetcher = fetch) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const base = {
    systemInstruction: { parts: [{ text: "당신은 한국 시장의 숏폼 콘텐츠 디렉터이자 브랜드 필름 감독입니다. 구체적이고 바로 찍을 수 있는 결과를 만듭니다. 실존 인물·유명인·다른 브랜드를 등장시키거나 흉내 내지 않고, 제품에 없는 효능·수상·인증을 지어내지 않으며, 화장품·식품 광고 금지 표현(치료, 재생, 질병 예방, 최고·1위 등)을 쓰지 않습니다. 반드시 요청한 형식의 JSON 하나만 출력합니다." }] },
    contents: [{ role: "user", parts: [{ text: prompt }] }],
  };
  const post = (body: unknown) => fetcher(url, { method: "POST", headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  let res = await post({ ...base, generationConfig: { responseMimeType: "application/json" } });
  if (res.status === 400) res = await post(base);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data?.error?.message || `Gemini ${res.status}`) as Error & { status?: number }; e.status = res.status; throw e; }
  const text = (data?.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("");
  const m = text.replace(/```(?:json)?/g, "").match(/[\[{][\s\S]*[\]}]/);
  if (!m) throw new Error("AI 응답을 읽지 못했습니다.");
  return JSON.parse(m[0]);
}

async function brandBrief(admin: any, ciId: string, brandSlug: string) {
  let ci: any = null, brand: any = null;
  if (ciId) ci = (await admin.from("brand_ci").select("*").eq("id", ciId).maybeSingle()).data;
  const slug = brandSlug || ci?.brand_slug || "";
  if (slug) brand = (await admin.from("brands").select("slug,name,tagline,intro,category").eq("slug", slug).maybeSingle()).data;
  const s = ci?.selected || {}, i = ci?.interview || {};
  const products = slug ? (await admin.from("products").select("name,price,category,summary").eq("brand_slug", slug).limit(5)).data || [] : [];
  const lines = [
    `브랜드: ${s.name || brand?.name || ci?.brand_name || ""}`,
    `슬로건: ${s.story?.slogan || brand?.tagline || ""}`,
    `카테고리: ${i.category || brand?.category || ""}`,
    `제품: ${i.product || products.map((p: any) => `${p.name}(${p.price}원)`).join(", ")}`,
    `타깃: ${s.identity?.target || i.target || ""}`,
    `키워드: ${(s.identity?.keywords || []).join(", ")}`,
    `브랜드 성격: ${(s.identity?.personality || []).join(", ")}`,
    `톤: ${s.tone?.summary || ""}`,
    `컬러: ${(s.palette?.colors || []).map((c: any) => `${c.role} ${c.hex}`).join(", ")}`,
    `스토리 요약: ${str((s.story?.story || brand?.intro || "").split(/\n\s*\n/)[0], 500)}`,
  ].filter((l) => !/:\s*$/.test(l));
  return { text: lines.join("\n"), name: s.name || brand?.name || ci?.brand_name || "", slug };
}

function filmPrompt(brief: string, aspect: string, hint: string, people: boolean) {
  return `이 브랜드의 '고급스럽고 아름다운, 상상력을 최대한 발휘한' AI 브랜드 필름(총 20~30초)을 기획하세요.
- 장면 3~4개. 각 장면은 6~10초 길이의 끊김 없는 한 컷이며, AI 영상 모델에 그대로 넣을 영어 연출 지시문(prompt_en)을 씁니다.
- prompt_en에는 피사체, 동작, 카메라 움직임, 렌즈, 조명, 질감, 색감, 분위기를 구체적으로(60~110단어). 모든 장면에 같은 스타일 문장(style)을 공유해 톤을 맞춥니다.
- 제품이 나오는 장면은 'the product from <IMAGE_REF_0>' 라고 지칭하고, 제품의 모양·색·라벨을 그대로 유지하라고 씁니다. 제품이 실제로 하지 않는 효과를 보여 주지 마세요.
- 영상 안에 글자·로고·자막을 넣지 마세요(나중에 따로 넣음).
- ${people ? "가상의 인물(모델, 손 등)을 써도 됩니다. 실존 인물·유명인과 닮게 만들지 말고 'fictional' 이라고 명시하세요." : "사람은 등장시키지 마세요."}
- 화면 비율 ${aspect}.
${hint ? `- 요청사항: ${hint}\n` : ""}
JSON: {"title":"필름 제목","logline":"한 줄 콘셉트","mood":"분위기 설명","style":"English shared style sentence","music":"어울리는 음악 방향(한국어)","scenes":[{"title":"장면 이름","description_ko":"장면 설명(한국어)","prompt_en":"English prompt","camera":"카메라 연출 요약","caption_ko":"이 장면에 넣을 짧은 자막(선택, 14자 이내)","uses_product":true}],"end_caption":"마지막 화면 문구(20자 이내)"}

[브랜드 정보]
${brief}`;
}

function realPrompt(brief: string, hint: string, count: number) {
  return `이 브랜드 제품을 소재로, 휴대폰 하나로 찍을 수 있는 '재미있는' 실사 숏폼(15~40초) 아이디어 ${count}개를 서로 다른 형식으로 제안하세요.
형식 예: 상황극/공감 코미디, ASMR·질감, 솔직 리뷰("이거 왜 사요?"), 비하인드·브이로그, 밈·챌린지 패러디, 반전, 퀴즈.
- 첫 1~3초에 스크롤을 멈추게 하는 장면(hook)을 꼭 넣고, 제품은 자연스럽게 등장시키세요.
- 장면은 3~6개, 각 장면에 화면(shot), 행동(action), 대사·자막(line)을 씁니다.
- 실존 인물·유명인·다른 브랜드·저작권 음악을 쓰지 말고, 효능 과장 표현을 쓰지 마세요.
${hint ? `- 요청사항: ${hint}\n` : ""}
JSON: {"ideas":[{"title":"제목","format":"형식","hook":"첫 장면","duration_sec":25,"scenes":[{"shot":"화면","action":"행동","line":"대사 또는 자막"}],"caption":"게시글 캡션","hashtags":["#태그"],"props":["준비물"],"tips":"촬영 팁","cast":"출연(예: 대표 1명, 손만)"}]}

[브랜드 정보]
${brief}`;
}

export function shapeFilm(raw: any) {
  const scenes = arr(raw?.scenes, 5).map((s: any) => ({
    title: str(s.title, 40), description_ko: str(s.description_ko, 300), prompt_en: str(s.prompt_en, 1400), camera: str(s.camera, 160),
    caption_ko: str(s.caption_ko, 30), uses_product: s.uses_product !== false,
  })).filter((s) => s.prompt_en);
  if (!scenes.length) throw new Error("AI가 장면을 만들지 못했습니다. 다시 시도해 주세요.");
  return { title: str(raw.title, 60), logline: str(raw.logline, 200), mood: str(raw.mood, 300), style: str(raw.style, 600), music: str(raw.music, 200), scenes, end_caption: str(raw.end_caption, 40) };
}
export function shapeIdeas(raw: any) {
  const ideas = arr(raw?.ideas || raw, 8).map((d: any) => ({
    title: str(d.title, 60), format: str(d.format, 30), hook: str(d.hook, 200), duration_sec: Math.min(90, Math.max(5, Number(d.duration_sec) || 25)),
    scenes: arr(d.scenes, 8).map((s: any) => ({ shot: str(s.shot, 160), action: str(s.action, 200), line: str(s.line, 120) })),
    caption: str(d.caption, 600), hashtags: arr(d.hashtags, 12).map((h) => "#" + str(h, 30).replace(/^#+/, "").replace(/\s+/g, "")).filter((h) => h.length > 1),
    props: arr(d.props, 8).map((p) => str(p, 40)), tips: str(d.tips, 300), cast: str(d.cast, 80),
  })).filter((d) => d.title && d.scenes.length);
  if (!ideas.length) throw new Error("AI가 아이디어를 만들지 못했습니다. 다시 시도해 주세요.");
  return ideas;
}

export async function handle(req: Request, deps: { admin?: any; fetcher?: typeof fetch } = {}) {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const admin = deps.admin || createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u } = await admin.auth.getUser(token);
  if (!u?.user) return json({ error: "로그인이 필요합니다." }, 401);
  const { data: adm } = await admin.from("admins").select("user_id").eq("user_id", u.user.id).maybeSingle();
  if (!adm) return json({ error: "관리자만 사용할 수 있습니다." }, 403);
  let b: any = {};
  try { b = await req.json(); } catch { /* 빈 요청 */ }

  if (b.action === "check") return json({ warnings: checkTexts(arr(b.texts, 100).map((t) => str(t, 2000))) });
  if (!["film_concept", "real_ideas"].includes(b.action)) return json({ error: "잘못된 요청입니다." }, 400);
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) return json({ error: "AI 설정(GEMINI_API_KEY)이 없습니다." }, 500);
  const model = Deno.env.get("GEMINI_MODEL") || "gemini-flash-latest";
  const brief = await brandBrief(admin, str(b.ciId, 60), str(b.brandSlug, 60));
  if (!brief.name) return json({ error: "브랜드를 선택해 주세요." }, 400);
  try {
    if (b.action === "film_concept") {
      const plan = shapeFilm(await callGemini(filmPrompt(brief.text, b.aspect === "16:9" ? "16:9" : "9:16", str(b.hint, 300), b.people !== false), apiKey, model, deps.fetcher));
      return json({ plan, warnings: checkTexts([plan.title, plan.logline, plan.end_caption, ...plan.scenes.map((s) => s.caption_ko)]), brandSlug: brief.slug });
    }
    const ideas = shapeIdeas(await callGemini(realPrompt(brief.text, str(b.hint, 300), Math.min(8, Math.max(1, Number(b.count) || 5))), apiKey, model, deps.fetcher));
    return json({ ideas: ideas.map((d) => ({ ...d, warnings: checkTexts(allText({ t: d.title, h: d.hook, s: d.scenes.map((x) => x.line), c: d.caption })) })), brandSlug: brief.slug });
  } catch (e) {
    console.error("content-ai", e);
    const st = (e as any)?.status;
    return json({ error: st === 429 ? "AI 사용량이 많아 잠시 후 다시 시도해 주세요." : (e as Error).message?.startsWith("AI") ? (e as Error).message : "AI 기획 중 오류가 발생했습니다." }, 502);
  }
}

if (!Deno.env.get("CONTENT_AI_TEST")) Deno.serve((req) => handle(req));
