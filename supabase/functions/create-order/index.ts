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
// 한국어 조사: 받침 있으면 "을", 없으면 "를"
const eulReul = (w: string) => {
  const c = w.charCodeAt(w.length - 1);
  return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? "을" : "를";
};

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
    const items: { id: string; qty: number; option?: string }[] = Array.isArray(body.items) ? body.items : [];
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

    // 같은 상품·같은 옵션이면 한 줄로 합치기
    const merged = new Map<string, { id: string; option: string; qty: number }>();
    for (const it of items) {
      const id = text(it.id, 64);
      const option = text(it.option, 20);
      const qty = Math.floor(Number(it.qty));
      if (!id || !Number.isFinite(qty) || qty < 1 || qty > 99) return json({ error: "수량이 올바르지 않습니다." }, 400);
      const key = id + "|" + option;
      const prev = merged.get(key);
      merged.set(key, { id, option, qty: (prev?.qty || 0) + qty });
    }
    const ids = [...new Set([...merged.values()].map((m) => m.id))];

    const { data: products, error: pErr } = await admin
      .from("products").select("id,brand,name,volume,price,sale_price,stock,is_active,options,option_label,seller_id")
      .in("id", ids);
    if (pErr) throw pErr;

    const lines = [];
    const qtyByProduct = new Map<string, number>();
    let subtotal = 0;
    for (const m of merged.values()) {
      const p = products?.find((x) => x.id === m.id);
      if (!p || !p.is_active) return json({ error: "판매가 종료된 상품이 있습니다. 장바구니를 확인해 주세요." }, 409);
      const opts: { code: string; name: string }[] = Array.isArray(p.options) ? p.options : [];
      let optionText = "";
      if (opts.length) {
        const o = opts.find((x) => x.code === m.option);
        const label = p.option_label || "옵션";
        if (!o) return json({ error: `'${p.name}'의 ${label}${eulReul(label)} 다시 선택해 주세요.` }, 400);
        optionText = `${o.code} ${o.name}`;
      } else if (m.option) {
        return json({ error: `'${p.name}'에는 선택할 옵션이 없습니다. 장바구니를 확인해 주세요.` }, 400);
      }
      const totalQty = (qtyByProduct.get(p.id) || 0) + m.qty;
      if (p.stock < totalQty) return json({ error: `'${p.name}' 재고가 부족합니다. (남은 수량 ${p.stock}개)` }, 409);
      qtyByProduct.set(p.id, totalQty);
      const price = p.sale_price ?? p.price;
      subtotal += price * m.qty;
      const name = p.brand ? `[${p.brand}] ${p.name}` : p.name;
      const line: Record<string, unknown> = { id: p.id, name, volume: p.volume, price, qty: m.qty };
      if (optionText) line.option = optionText;
      if (p.seller_id) line.seller_id = p.seller_id; // 입점 판매자 상품 → 정산·판매자 주문 조회에 사용
      lines.push(line);
    }
    const shipping_fee = subtotal >= FREE_SHIPPING_OVER ? 0 : SHIPPING_FEE;
    const total = subtotal + shipping_fee;
    const first = String(lines[0].name) + (lines[0].option ? ` ${lines[0].option}` : "");
    const orderName = (lines.length > 1 ? `${first} 외 ${lines.length - 1}건` : first).slice(0, 100);

    // 추적 링크(ckapplication.com/go/?코드)로 들어온 주문이면 코드 기록
    let ref: string | null = null;
    const refCode = String(body.ref ?? "").toLowerCase();
    if (/^[a-z0-9][a-z0-9-]{1,39}$/.test(refCode)) {
      const { data: link } = await admin.from("short_links").select("code").eq("code", refCode).maybeSingle();
      ref = link?.code ?? null;
    }

    let orderNo = "";
    for (let tries = 0; tries < 3; tries++) {
      orderNo = makeOrderNo();
      const { error } = await admin.from("orders").insert({
        order_no: orderNo, user_id: userId, status: "pending", items: lines,
        subtotal, shipping_fee, total,
        orderer_name: orderer.name, orderer_phone: orderer.phone, orderer_email: orderer.email,
        receiver_name: ship.receiver, receiver_phone: ship.phone, zipcode: ship.zipcode,
        address: ship.address, memo: ship.memo, ref,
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
