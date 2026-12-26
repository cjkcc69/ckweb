/* =========================================================
   공통 기능: 상단 메뉴, 하단 정보, 로그인 상태, 상품 불러오기, 장바구니, 서버 함수 호출
   메뉴를 바꾸려면 아래 MENU 배열만 수정하세요.
   ========================================================= */
(function () {
  const MENU = [
    { key: "apps",     label: "앱",          href: "apps.html" },
    { key: "shop",     label: "CK쇼핑몰",    href: "shop.html", cls: "mall" },
    { key: "launch",   label: "브랜드 런칭",  href: "brand-launch.html" },
    { key: "contact",  label: "문의",        href: "contact.html" },
    { key: "about",    label: "소개",        href: "about.html" },
  ];
  const SHOP_PAGES = ["shop", "product", "cart", "checkout", "payment", "lookup"];

  const S = window.SITE || {};
  const page = document.body.dataset.page || "";

  /* ---------- 유틸 ---------- */
  const won = (n) => (Number(n) || 0).toLocaleString("ko-KR") + "원";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const digits = (s) => String(s ?? "").replace(/\D/g, "");
  const phoneFmt = (s) => digits(s).replace(/^(\d{2,3})(\d{3,4})(\d{4})$/, "$1-$2-$3");
  const priceOf = (p) => (p.salePrice != null ? p.salePrice : p.price);
  const findProduct = (id) => (window.PRODUCTS || []).find((p) => p.id === id);
  // 옵션(컬러 등) 표시용: "025 힙플딸기"
  const optionText = (p, code) => {
    if (!code || !p || !p.options) return "";
    const o = p.options.find((x) => x.code === code);
    return o ? `${o.code} ${o.name}` : code;
  };
  const displayName = (p) => (p.brand ? `[${p.brand}] ` : "") + p.name;
  const STATUS = {
    pending: "결제 대기", paid: "결제 완료", waiting_deposit: "입금 대기", failed: "결제 실패",
    cancelled: "주문 취소", shipped: "배송 중", delivered: "배송 완료",
  };
  const dateFmt = (s) => (s ? new Date(s).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" }) : "");

  /* ---------- Supabase ---------- */
  const configured = !!(S.supabaseUrl && S.supabaseAnonKey && window.supabase);
  const sb = configured ? window.supabase.createClient(S.supabaseUrl, S.supabaseAnonKey) : null;

  async function getUser() {
    if (!sb) return null;
    const { data } = await sb.auth.getSession();
    return data?.session?.user ?? null;
  }

  // 서버 함수(Edge Function) 호출
  async function fn(name, body) {
    if (!sb) throw new Error("쇼핑몰 서버(Supabase)가 아직 설정되지 않았습니다.");
    const { data } = await sb.auth.getSession();
    const token = data?.session?.access_token || S.supabaseAnonKey;
    const res = await fetch(`${S.supabaseUrl}/functions/v1/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: S.supabaseAnonKey, Authorization: `Bearer ${token}` },
      body: JSON.stringify(body || {}),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || out.error) throw new Error(out.error || "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    return out;
  }

  /* ---------- 상품 (Supabase products 테이블 → 없으면 products.js 예시) ---------- */
  let productsLoaded = null;
  function loadProducts() {
    if (productsLoaded) return productsLoaded;
    productsLoaded = (async () => {
      if (sb) {
        const { data, error } = await sb.from("products").select("*").order("sort_order").order("name");
        if (!error && data) {
          window.PRODUCTS = data.map((p) => ({
            id: p.id, brand: p.brand || "", name: p.name, category: p.category, volume: p.volume, price: p.price,
            salePrice: p.sale_price, badge: p.badge, image: p.image, summary: p.summary,
            description: p.description || [], points: p.points || [], usage: p.usage,
            ingredients: p.ingredients, stock: p.stock,
            optionLabel: p.option_label || "옵션", options: p.options || [],
            ingredientsByOption: p.ingredients_by_option || {}, info: p.info || {},
            notice: p.notice || [],
            sellerId: p.seller_id || null, brandSlug: p.brand_slug || null, sellerInfo: p.seller_info || {},
          }));
        } else {
          console.warn("상품을 DB에서 불러오지 못해 예시 상품을 표시합니다.", error);
        }
      }
      // 판매가 끝난(목록에 없는) 상품은 장바구니에서 정리
      const list = window.PRODUCTS || [];
      const cart = getCart();
      const kept = cart.filter((i) => list.some((p) => p.id === i.id));
      if (kept.length !== cart.length) saveCart(kept);
      return list;
    })();
    return productsLoaded;
  }

  /* ---------- 장바구니 (브라우저에 저장) ---------- */
  const CART_KEY = "ck_cart_v1";
  let memoryCart = [];
  function getCart() {
    try {
      const raw = localStorage.getItem(CART_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) { return memoryCart; }
  }
  function saveCart(items) {
    memoryCart = items;
    try { localStorage.setItem(CART_KEY, JSON.stringify(items)); } catch (e) {}
    updateCartCount();
  }
  // 장바구니 한 줄 = 상품 + 옵션 (같은 상품이라도 컬러가 다르면 따로 담김)
  const keyOf = (i) => i.id + (i.option ? "|" + i.option : "");
  function addToCart(id, qty, option) {
    const items = getCart();
    const p = findProduct(id);
    if (!p) return;
    const key = keyOf({ id, option });
    const found = items.find((i) => keyOf(i) === key);
    const max = p.stock ?? 99;
    if (found) found.qty = Math.min(found.qty + qty, max);
    else items.push(option ? { id, option, qty: Math.min(qty, max) } : { id, qty: Math.min(qty, max) });
    saveCart(items);
  }
  function setQty(key, qty) {
    saveCart(getCart().map((i) => {
      if (keyOf(i) !== key) return i;
      const p = findProduct(i.id);
      const max = p ? (p.stock ?? 99) : 99;
      return { ...i, qty: Math.max(1, Math.min(qty, max)) };
    }));
  }
  function removeFromCart(key) { saveCart(getCart().filter((i) => keyOf(i) !== key)); }
  // 추적 링크(go/?코드)로 들어온 방문 기록 — 30일 동안 주문에 연결
  function getRef() {
    try { const r = JSON.parse(localStorage.getItem("ck_ref") || "null"); return r && Date.now() - r.at < 30 * 864e5 ? r.code : null; } catch (e) { return null; }
  }
  function clearCart() { saveCart([]); }
  function cartDetail() {
    const lines = getCart()
      .map((i) => { const product = findProduct(i.id); return { ...i, key: keyOf(i), product, optionName: optionText(product, i.option) }; })
      .filter((i) => i.product);
    const subtotal = lines.reduce((s, l) => s + priceOf(l.product) * l.qty, 0);
    const shipping = subtotal === 0 || subtotal >= S.freeShippingOver ? 0 : S.shippingFee;
    return { lines, subtotal, shipping, total: subtotal + shipping };
  }
  function updateCartCount() {
    const n = getCart().reduce((s, i) => s + i.qty, 0);
    document.querySelectorAll(".cart-count").forEach((el) => (el.textContent = n));
  }

  /* ---------- 메일 전송 (Web3Forms: 문의, 새 주문 알림) ---------- */
  async function sendForm(subject, fields) {
    if (!S.web3formsKey) {
      throw new Error("메일 전송 키가 설정되지 않았습니다. assets/config.js 의 web3formsKey 를 입력해 주세요.");
    }
    const res = await fetch("https://api.web3forms.com/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ access_key: S.web3formsKey, subject, from_name: S.name, ...fields }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.message || "전송에 실패했습니다. 잠시 후 다시 시도해 주세요.");
    return data;
  }

  /* ---------- 헤더 ---------- */
  function renderHeader() {
    const el = document.getElementById("site-header");
    if (!el) return;
    el.className = "site-header";
    el.innerHTML = `
      <div class="container nav">
        <a href="index.html" class="logo"><img src="favicon.svg" width="30" height="30" alt="" />CK <span>Application</span></a>
        <nav class="menu" id="menu">
          ${MENU.map((m) => `<a href="${m.href}" class="${[m.cls || "", m.key === page || (m.key === "shop" && SHOP_PAGES.includes(page)) ? "active" : ""].join(" ").trim()}">${m.label}</a>`).join("")}
        </nav>
        <div class="nav-right">
          <a href="login.html" class="auth-link" id="auth-link">로그인</a>
          <a href="cart.html" class="cart-link" aria-label="장바구니">🛒 <span class="cart-count">0</span></a>
          <button class="menu-btn" aria-label="메뉴 열기" id="menu-btn">☰</button>
        </div>
      </div>`;
    document.getElementById("menu-btn").addEventListener("click", () => {
      document.getElementById("menu").classList.toggle("open");
    });
  }
  async function updateAuthLink() {
    const a = document.getElementById("auth-link");
    if (!a) return;
    const user = await getUser();
    if (user) { a.textContent = "마이페이지"; a.href = "mypage.html"; }
    else { a.textContent = "로그인"; a.href = "login.html"; }
  }

  /* ---------- 푸터 ---------- */
  function renderFooter() {
    const el = document.getElementById("site-footer");
    if (!el) return;
    const b = S.business || {};
    el.className = "site-footer";
    el.innerHTML = `
      <div class="container">
        <div class="f-top">
          <strong>${esc(S.name)}</strong>
          <div class="f-links">
            <a href="terms.html">이용약관</a>
            <a href="privacy.html"><b>개인정보처리방침</b></a>
            <a href="order-lookup.html">비회원 주문조회</a>
            <a href="contact.html">고객문의</a>
            <a href="seller-signup.html"><b>판매자 입점 신청</b></a>
            <a href="seller.html">판매자 센터</a>
          </div>
        </div>
        <div style="margin-bottom:10px">
          앱 개인정보처리방침: <a href="sunnycompass/privacy/"><u>써니 나침반</u></a> · <a href="talktominute/privacy/"><u>톡투미닛</u></a>
        </div>
        <div class="biz">
          상호: ${esc(b.company)} · 대표: ${esc(b.ceo)} · 사업자등록번호: ${esc(b.regNo)} · 통신판매업신고: ${esc(b.mailOrderNo)}<br />
          주소: ${esc(b.address)} · 전화: ${esc(b.phone)} · 이메일: ${esc(S.email)}<br />
          <span style="display:block;margin-top:6px">CK쇼핑몰의 입점 판매자 상품에 대해 ${esc(b.company)}는 통신판매중개자로서 거래 당사자가 아니며, 해당 상품의 정보와 거래에 관한 의무와 책임은 각 판매자에게 있습니다.</span>
          © ${new Date().getFullYear()} ${esc(S.name)}. All rights reserved.
        </div>
      </div>`;
  }

  /* ---------- 주문 내역 표 (마이페이지, 주문조회, 결제완료에서 사용) ---------- */
  function orderHtml(o) {
    return `
      <div class="order-card">
        <div class="order-head">
          <div><strong>${esc(o.orderNo)}</strong> <span class="muted" style="font-size:.85rem">${esc(dateFmt(o.paidAt || o.createdAt))}</span></div>
          <span class="status s-${esc(o.status)}">${esc(STATUS[o.status] || o.status)}</span>
        </div>
        <ul class="order-items">
          ${(o.items || []).map((it) => `<li><span>${esc(it.name)} ${esc(it.volume || "")}${it.option ? ` <b>[${esc(it.option)}]</b>` : ""} × ${it.qty}</span><span>${won(it.price * it.qty)}</span></li>`).join("")}
        </ul>
        <div class="order-foot">
          <span class="muted">배송비 ${o.shippingFee ? won(o.shippingFee) : "무료"}${o.paymentMethod ? ` · ${esc(o.paymentMethod)}` : ""}${o.trackingNo ? ` · 송장 ${esc(o.trackingNo)}` : ""}</span>
          <strong>${won(o.total)}</strong>
        </div>
        ${o.receiptUrl ? `<a class="muted" style="font-size:.85rem" href="${esc(o.receiptUrl)}" target="_blank" rel="noopener"><u>영수증 보기</u></a>` : ""}
      </div>`;
  }
  const fromRow = (r) => ({
    orderNo: r.order_no, status: r.status, items: r.items, subtotal: r.subtotal, shippingFee: r.shipping_fee,
    total: r.total, paymentMethod: r.payment_method, receiptUrl: r.receipt_url, paidAt: r.paid_at,
    createdAt: r.created_at, trackingNo: r.tracking_no,
  });

  /* ---------- 판매자 · 관리자 ---------- */
  const SELLER_STATUS = { pending: "승인 대기", approved: "승인 완료", rejected: "반려", suspended: "활동 정지" };
  const SUB_STATUS = { submitted: "접수", reviewing: "검토 중", in_production: "브랜드 페이지 제작 중", published: "공개", rejected: "반려" };
  async function isAdmin() {
    const u = await getUser();
    if (!u) return false;
    const { data } = await sb.from("admins").select("user_id").eq("user_id", u.id).maybeSingle();
    return !!data;
  }
  async function getSeller() {
    const u = await getUser();
    if (!u) return null;
    const { data } = await sb.from("sellers").select("*").eq("user_id", u.id).maybeSingle();
    return data;
  }
  // 사진 업로드: 긴 변 1600px 로 줄여 JPEG 로 저장 → 공개 URL 반환
  async function resizeImage(file, max = 1600) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file; // gif 등은 그대로
    const bmp = await createImageBitmap(file).catch(() => null);
    if (!bmp) return file;
    const r = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * r); c.height = Math.round(bmp.height * r);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.86));
    return blob ? new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" }) : file;
  }
  async function uploadImage(file) {
    if (!sb) throw new Error("저장소(Supabase)가 아직 설정되지 않았습니다.");
    const u = await getUser();
    if (!u) throw new Error("로그인이 필요합니다.");
    const f = await resizeImage(file);
    if (f.size > 5 * 1024 * 1024) throw new Error(`'${file.name}' 파일이 5MB를 넘습니다.`);
    const ext = (f.type.split("/")[1] || "jpg").replace("jpeg", "jpg");
    const path = `${u.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const { error } = await sb.storage.from("brand-media").upload(path, f, { contentType: f.type, upsert: false });
    if (error) throw new Error("사진을 올리지 못했습니다: " + error.message);
    return sb.storage.from("brand-media").getPublicUrl(path).data.publicUrl;
  }

  function setupNotice(what) {
    return `<div class="notice" style="margin:32px 0">⚠ ${esc(what)} 기능은 아직 준비 중입니다. (사이트 관리자: SHOP-SETUP.md 의 설정을 완료해 주세요)</div>`;
  }

  window.CK = {
    won, esc, digits, phoneFmt, priceOf, findProduct, optionText, displayName, keyOf, STATUS, dateFmt,
    sb, configured, getUser, fn, loadProducts,
    getCart, addToCart, setQty, removeFromCart, clearCart, cartDetail, updateCartCount, getRef,
    sendForm, orderHtml, fromRow, setupNotice, updateAuthLink,
    SELLER_STATUS, SUB_STATUS, isAdmin, getSeller, uploadImage,
  };

  renderHeader();
  renderFooter();
  updateCartCount();
  updateAuthLink();
  loadProducts();
  if (sb) sb.auth.onAuthStateChange(() => updateAuthLink());
})();
