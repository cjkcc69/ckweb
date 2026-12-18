// =========================================================
// lookup-order : 비회원 주문 조회 (주문번호 + 주문자 휴대폰 번호가 모두 맞아야 조회)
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
    const { orderNo, phone } = await req.json();
    const no = String(orderNo ?? "").trim().toUpperCase();
    const ph = String(phone ?? "").replace(/\D/g, "");
    if (!no || ph.length < 9) return json({ error: "주문번호와 휴대폰 번호를 입력해 주세요." }, 400);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: o, error } = await admin.from("orders").select("*").eq("order_no", no).maybeSingle();
    if (error) throw error;
    if (!o || o.orderer_phone !== ph || o.status === "pending") {
      return json({ error: "일치하는 주문이 없습니다. 주문번호와 휴대폰 번호를 확인해 주세요." }, 404);
    }
    return json({
      order: {
        orderNo: o.order_no, status: o.status, items: o.items, subtotal: o.subtotal,
        shippingFee: o.shipping_fee, total: o.total, paymentMethod: o.payment_method,
        receiptUrl: o.receipt_url, paidAt: o.paid_at, createdAt: o.created_at,
        receiverName: o.receiver_name, address: o.address, trackingNo: o.tracking_no,
      },
    });
  } catch (e) {
    console.error(e);
    return json({ error: "조회 중 오류가 발생했습니다." }, 500);
  }
});
