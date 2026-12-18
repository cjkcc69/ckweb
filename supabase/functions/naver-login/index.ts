// =========================================================
// naver-login : 네이버 로그인 → Supabase 회원 로그인으로 연결
// 1) 네이버에서 받은 code 로 액세스 토큰 발급  2) 네이버 회원 정보(이메일, 이름, 휴대폰) 조회
// 3) 같은 이메일의 회원이 없으면 만들고, 로그인용 1회성 토큰을 돌려줌
// 필요한 비밀값: NAVER_CLIENT_ID, NAVER_CLIENT_SECRET
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const clientId = Deno.env.get("NAVER_CLIENT_ID");
    const clientSecret = Deno.env.get("NAVER_CLIENT_SECRET");
    if (!clientId || !clientSecret) return json({ error: "네이버 로그인 설정이 없습니다." }, 500);

    const { code, state } = await req.json();
    if (!code || !state) return json({ error: "잘못된 요청입니다." }, 400);

    // 1) 토큰 발급
    const tokenUrl = new URL("https://nid.naver.com/oauth2.0/token");
    tokenUrl.search = new URLSearchParams({
      grant_type: "authorization_code", client_id: clientId, client_secret: clientSecret, code, state,
    }).toString();
    const tokenRes = await fetch(tokenUrl, { method: "POST" });
    const tok = await tokenRes.json();
    if (!tok.access_token) {
      console.error("naver token error", tok);
      return json({ error: "네이버 인증에 실패했습니다. 다시 시도해 주세요." }, 400);
    }

    // 2) 회원 정보
    const meRes = await fetch("https://openapi.naver.com/v1/nid/me", {
      headers: { Authorization: `Bearer ${tok.access_token}` },
    });
    const me = await meRes.json();
    const p = me?.response || {};
    const email = String(p.email || "").toLowerCase();
    if (!email) return json({ error: "네이버 로그인 시 이메일 제공에 동의해 주세요." }, 400);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // 3) 회원 없으면 생성 (이미 있으면 그대로 사용 → 같은 이메일의 이메일/카카오/구글 계정과 하나로 연결)
    const { error: cErr } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { name: p.name || p.nickname || "", phone: String(p.mobile || "").replace(/\D/g, ""), naver_id: p.id },
      app_metadata: { provider: "naver", providers: ["naver"] },
    });
    if (cErr && !/already|registered|exists/i.test(cErr.message)) throw cErr;

    // 4) 로그인용 1회성 토큰
    const { data: link, error: lErr } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (lErr) throw lErr;
    return json({ tokenHash: link.properties.hashed_token });
  } catch (e) {
    console.error(e);
    return json({ error: "네이버 로그인 처리 중 오류가 발생했습니다." }, 500);
  }
});
