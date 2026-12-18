// =========================================================
// delete-account : 회원 탈퇴 (로그인한 본인만 가능)
// 회원 정보와 프로필은 삭제되고, 주문 기록은 전자상거래법 보관 기간(5년) 동안
// 회원 연결만 끊긴 채 남습니다.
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
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data } = await admin.auth.getUser(token);
    const user = data?.user;
    if (!user) return json({ error: "로그인이 필요합니다." }, 401);

    const { error } = await admin.auth.admin.deleteUser(user.id);
    if (error) throw error;
    return json({ ok: true });
  } catch (e) {
    console.error(e);
    return json({ error: "탈퇴 처리 중 오류가 발생했습니다. 고객센터로 문의해 주세요." }, 500);
  }
});
