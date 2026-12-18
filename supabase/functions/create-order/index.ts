// =========================================================
// create-order : 주문서를 받아 서버에서 금액을 다시 계산하고 '결제 대기' 주문을 만듭니다.
// 브라우저가 보낸 가격은 믿지 않고, DB의 상품 가격으로만 계산합니다.
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2";

// 배송비 정책 (assets/config.js 의 shippingFee / freeShippingOver 와 같게 맞추세요)
const SHIPPING_FEE = 3000;
const FREE_SHIPPING_OVER = 30000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");
const text = (s: unknown, max = 200) => String(s ?? "").trim().slice(0, max);

function makeOrderNo() {
  const d = new Date(Date.now() + 9 * 3600 * 1000); // KST
  const ymd = d.toISOString().slice(0, 10).replace(/-/g, "");
  const rand = crypto.getRandomValues(new Uint8Array(5));
  const code = Array.from(rand, (b) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 32]).join("");
  return `CK${ymd}-${code}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // 로그인한 회원이면 user_id 를 연결 (비회원이면 null)
    let userId: string | null = null;
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (token) {
      const { data } = await admin.auth.getUser(token);
      userId = data?.user?.id ?? null;
    }

    const body = await req.json();
    const items: { id: string; qty: number }[] = Array.isArray(body.items) ? body.items : [];
    const o = body.orderer || {};
    const s = body.shipping || {};

    if (!items.length || items.length > 50) return json({ error: "장바구니가 비어 있습니다." }, 400);
    const orderer = { name: text(o.name, 50), phone: digits(o.phone), email: text(o.email, 120) };
    const ship = {
      receiver: text(s.receiver, 50), phone: digits(s.phone), zipcode: text(s.zipcode, 10),
      address: text(s.address, 300), memo: text(s.memo, 200),
    };
    if (!orderer.name || orderer.phone.length < 9 || !/^\S+@\S+\.\S+$/.test(orderer.email)) {
      return json({ error: "주문자 이름, 휴대폰 번호, 이메일을 확인해 주세요." }, 400);
    }
    if (!ship.receiver || ship.phone.length < 9 || !ship.address) {
      return json({ error: "받는 분 정보와 배송 주소를 확인해 주세요." }, 400);
    }

    // 같은 상품이 여러 줄이면 합치기
    const qtyById = new Map<string, number>();
    for (const it of items) {
      const id = text(it.id, 64);
      const qty = Math.floor(Number(it.qty));
      if (!id || !Number.isFinite(qty) || qty < 1 || qty > 99) return json({ error: "수량이 올바르지 않습니다." }, 400);
      qtyById.set(id, (qtyById.get(id) || 0) + qty);
    }

    const { data: products, error: pErr } = await admin
      .from("products").select("id,name,volume,price,sale_price,stock,is_active")
      .in("id", [...qtyById.keys()]);
    if (pErr) throw pErr;

    const lines = [];
    let subtotal = 0;
    for (const [id, qty] of qtyById) {
      const p = products?.find((x) => x.id === id);
      if (!p || !p.is_active) return json({ error: "판매가 종료된 상품이 있습니다. 장바구니를 확인해 주세요." }, 409);
      if (p.stock < qty) return json({ error: `'${p.name}' 재고가 부족합니다. (남은 수량 ${p.stock}개)` }, 409);
      const price = p.sale_price ?? p.price;
      subtotal += price * qty;
      lines.push({ id: p.id, name: p.name, volume: p.volume, price, qty });
    }
    const shipping_fee = subtotal >= FREE_SHIPPING_OVER ? 0 : SHIPPING_FEE;
    const total = subtotal + shipping_fee;
    const orderName = lines.length > 1 ? `${lines[0].name} 외 ${lines.length - 1}건` : lines[0].name;

    let orderNo = "";
    for (let tries = 0; tries < 3; tries++) {
      orderNo = makeOrderNo();
      const { error } = await admin.from("orders").insert({
        order_no: orderNo, user_id: userId, status: "pending", items: lines,
        subtotal, shipping_fee, total,
        orderer_name: orderer.name, orderer_phone: orderer.phone, orderer_email: orderer.email,
        receiver_name: ship.receiver, receiver_phone: ship.phone, zipcode: ship.zipcode,
        address: ship.address, memo: ship.memo,
      });
      if (!error) break;
      if (error.code !== "23505" || tries === 2) throw error; // 23505 = 주문번호 중복 → 다시 생성
    }

    return json({ orderId: orderNo, amount: total, orderName, subtotal, shippingFee: shipping_fee });
  } catch (e) {
    console.error(e);
    return json({ error: "주문 생성 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요." }, 500);
  }
});
