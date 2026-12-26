// =========================================================
// content-ai : 투 트랙 콘텐츠 기획 (관리자 전용, Google Gemini)
//   POST { action: "film_concept", ciId?, brandSlug?, aspect, hint?, people? }  AI 필름 콘셉트·작품 설정집·장면 연출
//   POST { action: "film_bible",   itemId }                                     기존 필름 기획에 작품 설정집 추가 (저장까지)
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

// 연출 에이전트: 짧은 요청 → 작품 설정집(고정 묘사) + 장면 설계
function filmPrompt(brief: string, aspect: string, hint: string, people: boolean, existing?: any) {
  return `${existing ? "아래 [기존 기획]의 장면 수·순서·제목·자막·분위기를 유지하면서, 장면들이 한 편의 영상처럼 이어지도록 '작품 설정집'을 만들고 장면 지시문을 다시 쓰세요." : "이 브랜드의 '고급스럽고 아름다운, 상상력을 최대한 발휘한' AI 브랜드 필름(총 20~30초)을 기획하세요."}

[작품 설정집 bible] — 모든 장면에 글자 그대로 반복해서 넣을 '고정 묘사'입니다. 장면이 바뀌어도 같은 사람·장소·톤으로 보이게 하는 것이 목적입니다.
- characters: ${people ? "등장인물 0~2명(최대 3명). 모두 지어낸 가상의 인물이며 실존 인물·유명인과 닮지 않아야 합니다. name은 짧은 영어 이름. look_en은 나이대, 얼굴형, 머리 모양·색, 피부 톤, 체형, 눈에 띄는 특징을 30~50단어로 아주 구체적으로. wardrobe_en은 옷·소재·색을 15~30단어로 정확하게(장면마다 바뀌지 않음)." : "사람은 등장시키지 않습니다. characters는 빈 배열."}
- location: desc_en에 건축·재질·소품·시간대·날씨를 40~70단어로.
- look: style_en(매체·필름 질감·전체 미감), lighting_en(광원·방향·색온도), palette_en(브랜드 컬러를 반영한 3~5색), lens_en(렌즈·심도). 각 10~30단어.

[장면 scenes] — 장면 3~4개, 각 6~10초의 끊김 없는 한 컷.
- prompt_en(50~90단어, 현재형): 화면 크기·렌즈 → 등장인물은 '이름'으로만 지칭(외모·옷 다시 묘사 금지, 설정집이 대신함) → 한 가지 분명한 동작을 움직임 동사와 순서로 → 카메라 움직임 → 빛·공기의 변화 → 소리. 제품은 'the product'라고 부르고 모양·색·라벨을 바꾸지 않으며, 제품에 없는 효과를 보여 주지 않습니다.
- 첫 장면은 첫 2초 안에 스크롤을 멈추게 하는 강한 이미지(훅)로 시작합니다. 마지막 장면은 제품이 주인공인 정돈된 컷으로 끝냅니다.
- keyframe_en(30~60단어): 그 장면의 '첫 프레임' 정지 화면 구도 — 피사체 위치, 화면 크기, 앵글, 빛.
- characters: 그 장면에 나오는 인물 이름 배열. uses_product: 제품이 보이면 true.
- transition: 앞 장면과 같은 순간·공간이 이어지면 "continue", 시간·장소가 바뀌면 "cut" (첫 장면은 "cut").
- 영상 안에 글자·로고·자막을 넣지 마세요(나중에 따로 넣음). 화면 비율 ${aspect}.
${hint ? `- 요청사항: ${hint}\n` : ""}
JSON: {"title":"필름 제목","logline":"한 줄 콘셉트","mood":"분위기 설명","music":"어울리는 음악 방향(한국어)","bible":{"characters":[{"name":"Mina","summary_ko":"인물 소개(한국어)","look_en":"...","wardrobe_en":"..."}],"location":{"summary_ko":"장소 소개(한국어)","desc_en":"..."},"look":{"style_en":"...","lighting_en":"...","palette_en":"...","lens_en":"..."}},"scenes":[{"title":"장면 이름","description_ko":"장면 설명(한국어)","prompt_en":"...","keyframe_en":"...","camera":"카메라 연출 요약(한국어)","characters":["Mina"],"transition":"cut","caption_ko":"짧은 자막(선택, 14자 이내)","uses_product":true}],"end_caption":"마지막 화면 문구(20자 이내)"}

[브랜드 정보]
${brief}${existing ? `

[기존 기획]
${JSON.stringify({ title: existing.title, logline: existing.logline, mood: existing.mood, style: existing.style, scenes: (existing.scenes || []).map((x: any) => ({ title: x.title, description_ko: x.description_ko, prompt_en: x.prompt_en, caption_ko: x.caption_ko, uses_product: x.uses_product })) })}` : ""}`;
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

export function shapeBible(raw: any, people = true) {
  const characters = people ? arr(raw?.characters, 3).map((c: any, i: number) => ({
    id: "c" + (i + 1), name: str(c?.name, 24).replace(/[<>]/g, "") || "Lead" + (i + 1), summary_ko: str(c?.summary_ko, 200),
    look_en: str(c?.look_en, 500), wardrobe_en: str(c?.wardrobe_en, 300),
  })).filter((c: any) => c.look_en) : [];
  return {
    characters,
    location: { summary_ko: str(raw?.location?.summary_ko, 200), desc_en: str(raw?.location?.desc_en, 600) },
    look: { style_en: str(raw?.look?.style_en, 300), lighting_en: str(raw?.look?.lighting_en, 300), palette_en: str(raw?.look?.palette_en, 300), lens_en: str(raw?.look?.lens_en, 200) },
  };
}
export function shapeFilm(raw: any, people = true) {
  const bible = raw?.bible ? shapeBible(raw.bible, people) : null;
  const byName = (n: unknown) => bible?.characters.find((c: any) => c.name.toLowerCase() === String(n).toLowerCase() || c.id === n)?.id;
  const scenes = arr(raw?.scenes, 5).map((s: any, i: number) => ({
    title: str(s.title, 40), description_ko: str(s.description_ko, 300), prompt_en: str(s.prompt_en, 1400), camera: str(s.camera, 160),
    caption_ko: str(s.caption_ko, 30), uses_product: s.uses_product !== false,
    ...(bible ? {
      keyframe_en: str(s.keyframe_en, 600),
      characters: [...new Set(arr(s.characters, 3).map(byName).filter(Boolean))],
      transition: i > 0 && s.transition === "continue" ? "continue" : "cut",
    } : {}),
  })).filter((s) => s.prompt_en);
  if (!scenes.length) throw new Error("AI가 장면을 만들지 못했습니다. 다시 시도해 주세요.");
  const style = str(raw.style, 600) || (bible ? [bible.look.style_en, bible.look.lighting_en].filter(Boolean).join(". ") : "");
  return { title: str(raw.title, 60), logline: str(raw.logline, 200), mood: str(raw.mood, 300), style, music: str(raw.music, 200), ...(bible ? { bible } : {}), scenes, end_caption: str(raw.end_caption, 40) };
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
  if (!["film_concept", "film_bible", "real_ideas"].includes(b.action)) return json({ error: "잘못된 요청입니다." }, 400);
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) return json({ error: "AI 설정(GEMINI_API_KEY)이 없습니다." }, 500);
  const model = Deno.env.get("GEMINI_MODEL") || "gemini-flash-latest";
  let item: any = null;
  if (b.action === "film_bible") {
    item = (await admin.from("content_items").select("*").eq("id", str(b.itemId, 60)).maybeSingle()).data;
    if (!item || item.kind !== "ai_film") return json({ error: "AI 필름 기획을 찾을 수 없습니다." }, 404);
  }
  const brief = await brandBrief(admin, str(b.ciId || item?.ci_id, 60), str(b.brandSlug || item?.brand_slug, 60));
  if (!brief.name) return json({ error: "브랜드를 선택해 주세요." }, 400);
  try {
    if (b.action === "film_bible") {
      const old = item.plan || {}, people = old.people !== false;
      const got = shapeFilm(await callGemini(filmPrompt(brief.text, item.aspect === "16:9" ? "16:9" : "9:16", "", people, old), apiKey, model, deps.fetcher), people);
      if (!got.bible) throw new Error("AI가 설정집을 만들지 못했습니다. 다시 시도해 주세요.");
      // 장면 수·자막·제품 여부는 기존 기획을 지킴
      const scenes = (old.scenes || []).map((sc: any, i: number) => {
        const g: any = got.scenes[i] || {};
        return { ...sc, prompt_en: g.prompt_en || sc.prompt_en, keyframe_en: g.keyframe_en || "", characters: g.characters || [], transition: i > 0 && g.transition === "continue" ? "continue" : "cut" };
      });
      const plan = { ...old, bible: got.bible, style: old.style || got.style, scenes };
      await admin.from("content_items").update({ plan, updated_at: new Date().toISOString() }).eq("id", item.id);
      return json({ plan });
    }
    if (b.action === "film_concept") {
      const people = b.people !== false;
      const plan: any = shapeFilm(await callGemini(filmPrompt(brief.text, b.aspect === "16:9" ? "16:9" : "9:16", str(b.hint, 300), people), apiKey, model, deps.fetcher), people);
      return json({ plan, warnings: checkTexts([plan.title, plan.logline, plan.end_caption, ...plan.scenes.map((s: any) => s.caption_ko)]), brandSlug: brief.slug });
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
