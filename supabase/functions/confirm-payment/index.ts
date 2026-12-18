// =========================================================
// confirm-payment : 토스페이먼츠 결제창에서 돌아온 결제를 '승인'합니다.
// 1) DB 주문 금액과 결제 금액이 같은지 확인  2) 토스페이먼츠 승인 API 호출
// 3) 주문을 결제 완료로 바꾸고 재고 차감
// 필요한 비밀값: TOSS_SECRET_KEY (Supabase → Edge Functions → Secrets)
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const publicOrder = (o: Record<string, unknown>) => ({
  orderNo: o.order_no, status: o.status, items: o.items, subtotal: o.subtotal,
  shippingFee: o.shipping_fee, total: o.total, paymentMethod: o.payment_method,
  receiptUrl: o.receipt_url, paidAt: o.paid_at, ordererName: o.orderer_name,
  ordererEmail: o.orderer_email, receiverName: o.receiver_name, address: o.address,
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  try {
    const secretKey = Deno.env.get("TOSS_SECRET_KEY");
    if (!secretKey) return json({ error: "결제 서버 설정(TOSS_SECRET_KEY)이 없습니다." }, 500);
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    const { paymentKey, orderId, amount } = await req.json();
    if (!paymentKey || !orderId || !Number.isFinite(Number(amount))) return json({ error: "잘못된 요청입니다." }, 400);

    const { data: order, error } = await admin.from("orders").select("*").eq("order_no", orderId).maybeSingle();
    if (error) throw error;
    if (!order) return json({ error: "주문을 찾을 수 없습니다." }, 404);

    // 새로고침 등으로 다시 호출된 경우: 이미 승인된 결제면 그대로 결과 반환
    if (["paid", "waiting_deposit"].includes(order.status) && order.payment_key === paymentKey) {
      return json({ ok: true, order: publicOrder(order) });
    }
    if (order.status !== "pending") return json({ error: "이미 처리된 주문입니다." }, 409);
    if (Number(amount) !== order.total) {
      await admin.from("orders").update({ status: "failed" }).eq("id", order.id);
      return json({ error: "결제 금액이 주문 금액과 일치하지 않습니다." }, 400);
    }

    const res = await fetch("https://api.tosspayments.com/v1/payments/confirm", {
      method: "POST",
      headers: {
        Authorization: "Basic " + btoa(secretKey + ":"),
        "Content-Type": "application/json",
        "Idempotency-Key": `confirm-${orderId}`,
      },
      body: JSON.stringify({ paymentKey, orderId, amount: order.total }),
    });
    const pay = await res.json();

    if (!res.ok) {
      console.error("toss confirm failed", pay);
      if (pay?.code !== "ALREADY_PROCESSED_PAYMENT") {
        await admin.from("orders").update({ status: "failed" }).eq("id", order.id);
        return json({ error: pay?.message || "결제 승인에 실패했습니다.", code: pay?.code }, 400);
      }
    }

    // 결제수단 표시: 카드 / 간편결제(네이버페이·카카오페이·삼성페이 등)
    const method = pay?.easyPay?.provider
      ? `${pay.easyPay.provider}${pay.method && pay.method !== "간편결제" ? ` (${pay.method})` : ""}`
      : pay?.method || "결제";
    const waiting = pay?.status === "WAITING_FOR_DEPOSIT"; // 가상계좌 입금 대기

    const { data: updated, error: uErr } = await admin.from("orders").update({
      status: waiting ? "waiting_deposit" : "paid",
      payment_key: paymentKey,
      payment_method: method,
      receipt_url: pay?.receipt?.url ?? null,
      paid_at: waiting ? null : (pay?.approvedAt ?? new Date().toISOString()),
    }).eq("id", order.id).eq("status", "pending").select("*").maybeSingle();
    if (uErr) throw uErr;

    if (updated) {
      for (const it of order.items as { id: string; qty: number }[]) {
        await admin.rpc("decrement_stock", { p_id: it.id, p_qty: it.qty });
      }
    }
    return json({ ok: true, order: publicOrder(updated ?? order) });
  } catch (e) {
    console.error(e);
    return json({ error: "결제 확인 중 오류가 발생했습니다. 고객센터로 문의해 주세요." }, 500);
  }
});
