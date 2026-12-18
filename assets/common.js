/* =========================================================
   공통 기능: 상단 메뉴, 하단 정보, 장바구니, 폼 전송
   메뉴를 바꾸려면 아래 MENU 배열만 수정하세요.
   ========================================================= */
(function () {
  const MENU = [
    { key: "home",     label: "홈",         href: "index.html" },
    { key: "apps",     label: "앱",         href: "apps.html" },
    { key: "features", label: "기능",       href: "features.html" },
    { key: "about",    label: "소개",       href: "about.html" },
    { key: "shop",     label: "코스메틱 몰", href: "shop.html", cls: "mall" },
    { key: "contact",  label: "문의",       href: "contact.html" },
  ];

  const S = window.SITE || {};
  const page = document.body.dataset.page || "";

  /* ---------- 유틸 ---------- */
  const won = (n) => (Number(n) || 0).toLocaleString("ko-KR") + "원";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const priceOf = (p) => (p.salePrice != null ? p.salePrice : p.price);
  const findProduct = (id) => (window.PRODUCTS || []).find((p) => p.id === id);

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
  function addToCart(id, qty) {
    const items = getCart();
    const p = findProduct(id);
    if (!p) return;
    const found = items.find((i) => i.id === id);
    const max = p.stock ?? 99;
    if (found) found.qty = Math.min(found.qty + qty, max);
    else items.push({ id, qty: Math.min(qty, max) });
    saveCart(items);
  }
  function setQty(id, qty) {
    let items = getCart();
    const p = findProduct(id);
    const max = p ? (p.stock ?? 99) : 99;
    items = items.map((i) => (i.id === id ? { ...i, qty: Math.max(1, Math.min(qty, max)) } : i));
    saveCart(items);
  }
  function removeFromCart(id) { saveCart(getCart().filter((i) => i.id !== id)); }
  function clearCart() { saveCart([]); }
  function cartDetail() {
    const lines = getCart()
      .map((i) => ({ ...i, product: findProduct(i.id) }))
      .filter((i) => i.product);
    const subtotal = lines.reduce((s, l) => s + priceOf(l.product) * l.qty, 0);
    const shipping = subtotal === 0 || subtotal >= S.freeShippingOver ? 0 : S.shippingFee;
    return { lines, subtotal, shipping, total: subtotal + shipping };
  }
  function updateCartCount() {
    const n = getCart().reduce((s, i) => s + i.qty, 0);
    document.querySelectorAll(".cart-count").forEach((el) => (el.textContent = n));
  }

  /* ---------- 폼 전송 (Web3Forms) ---------- */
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
        <a href="index.html" class="logo">CK <span>Application</span></a>
        <nav class="menu" id="menu">
          ${MENU.map((m) => `<a href="${m.href}" class="${[m.cls || "", m.key === page || (m.key === "shop" && ["product", "cart"].includes(page)) ? "active" : ""].join(" ").trim()}">${m.label}</a>`).join("")}
        </nav>
        <div class="nav-right">
          <a href="cart.html" class="cart-link" aria-label="장바구니">🛒 <span class="cart-count">0</span></a>
          <button class="menu-btn" aria-label="메뉴 열기" id="menu-btn">☰</button>
        </div>
      </div>`;
    document.getElementById("menu-btn").addEventListener("click", () => {
      document.getElementById("menu").classList.toggle("open");
    });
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
            <a href="contact.html">고객문의</a>
          </div>
        </div>
        <div style="margin-bottom:10px">
          앱 개인정보처리방침: <a href="sunnycompass/privacy/"><u>써니 나침반</u></a> · <a href="talktominute/privacy/"><u>톡투미닛</u></a>
        </div>
        <div class="biz">
          상호: ${esc(b.company)} · 대표: ${esc(b.ceo)} · 사업자등록번호: ${esc(b.regNo)} · 통신판매업신고: ${esc(b.mailOrderNo)}<br />
          주소: ${esc(b.address)} · 전화: ${esc(b.phone)} · 이메일: ${esc(S.email)}<br />
          © ${new Date().getFullYear()} ${esc(S.name)}. All rights reserved.
        </div>
      </div>`;
  }

  window.CK = { won, esc, priceOf, findProduct, getCart, addToCart, setQty, removeFromCart, clearCart, cartDetail, updateCartCount, sendForm };

  renderHeader();
  renderFooter();
  updateCartCount();
})();
