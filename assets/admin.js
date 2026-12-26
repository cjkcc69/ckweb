/* =========================================================
   관리자 페이지 — 판매자 승인, 브랜드 런칭 신청, 브랜드 페이지 편집,
   입점 상품 등록, 주문 처리, 정산
   (권한은 Supabase 의 admins 테이블 + RLS 로 서버에서 막습니다)
   ========================================================= */
(function () {
  const { esc, won } = CK;
  const sb = CK.sb;
  const root = document.getElementById("root");
  const CATS = ["뷰티", "식품", "생활용품", "반려동물용품", "기타"];
  const THEMES = {
    뷰티: { primary: "#c2417a", accent: "#ff9a8b" },
    식품: { primary: "#2f8f5b", accent: "#f2a93b" },
    생활용품: { primary: "#2a7ab8", accent: "#5fd0c4" },
    반려동물용품: { primary: "#b9652d", accent: "#f4c26b" },
    기타: { primary: "#2f5bea", accent: "#e4577e" },
  };
  const S = { sellers: [], subs: [], brands: [], products: [], orders: [], cis: [] };
  const pill = (map, s) => `<span class="pill p-${esc(s)}">${esc(map[s] || s)}</span>`;
  const msg = (el, text, ok = true) => { el.className = "form-msg " + (ok ? "ok" : "err"); el.textContent = text; };
  const sellerName = (id) => S.sellers.find((s) => s.user_id === id)?.company || "-";
  const slugify = (s) => (s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

  async function boot() {
    if (!CK.configured) { root.innerHTML = CK.setupNotice("관리자"); return; }
    const user = await CK.getUser();
    if (!user) { location.replace("login.html?next=admin.html"); return; }
    if (!(await CK.isAdmin())) {
      root.innerHTML = `<div class="notice" style="margin:24px 0">관리자 권한이 없는 계정입니다. (SHOP-SETUP.md 의 ‘관리자 지정’ 참고)</div>`;
      return;
    }
    await loadAll();
    show(new URLSearchParams(location.search).get("tab") || "home");
  }

  async function loadAll() {
    const [a, b, c, d, e, f] = await Promise.all([
      sb.from("sellers").select("*").order("created_at", { ascending: false }),
      sb.from("brand_submissions").select("*").order("created_at", { ascending: false }),
      sb.from("brands").select("*").order("sort_order").order("created_at", { ascending: false }),
      sb.from("products").select("*").order("sort_order"),
      sb.from("orders").select("*").neq("status", "pending").order("created_at", { ascending: false }).limit(200),
      sb.from("brand_ci").select("id,seller_id,brand_name,selected,status,ai_uses,ai_limit,brand_slug,updated_at").order("updated_at", { ascending: false }),
    ]);
    S.cis = f.data || [];
    S.sellers = a.data || []; S.subs = b.data || []; S.brands = c.data || []; S.products = d.data || []; S.orders = e.data || [];
  }

  const TABS = [
    ["home", "요약"], ["sellers", "판매자"], ["subs", "브랜드 신청"], ["ci", "브랜드 CI"], ["brands", "브랜드 페이지"],
    ["products", "상품"], ["orders", "주문"], ["settle", "정산"],
  ];
  function show(tab, arg) {
    history.replaceState(null, "", "admin.html?tab=" + tab);
    const badge = { sellers: S.sellers.filter((s) => s.status === "pending").length, subs: S.subs.filter((s) => s.status === "submitted").length, orders: S.orders.filter((o) => o.status === "paid").length, ci: S.cis.filter((c) => c.status === "submitted").length };
    root.innerHTML = `
      <nav class="ptabs">${TABS.map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? "on" : ""}">${l}${badge[k] ? ` <span class="cnt">${badge[k]}</span>` : ""}</button>`).join("")}</nav>
      <div id="tab"></div>`;
    root.querySelector(".ptabs").onclick = (e) => { const b = e.target.closest("button[data-tab]"); if (b) show(b.dataset.tab); };
    ({ home: tHome, sellers: tSellers, subs: tSubs, ci: tCi, brands: tBrands, products: tProducts, orders: tOrders, settle: tSettle })[tab](document.getElementById("tab"), arg);
  }
  async function refresh(tab, arg) { await loadAll(); show(tab, arg); }

  /* ---------- 요약 ---------- */
  function tHome(el) {
    const c = (arr, f) => arr.filter(f).length;
    el.innerHTML = `
      <div class="grid">
        <div class="card"><h3>입점 심사 대기</h3><p style="font-size:2rem;font-weight:800;color:var(--accent)">${c(S.sellers, (s) => s.status === "pending")}</p><button class="btn btn-ghost btn-sm" data-go="sellers">판매자 보기</button></div>
        <div class="card"><h3>새 브랜드 신청</h3><p style="font-size:2rem;font-weight:800;color:var(--primary)">${c(S.subs, (s) => s.status === "submitted")}</p><button class="btn btn-ghost btn-sm" data-go="subs">신청 보기</button></div>
        <div class="card"><h3>배송 대기 주문</h3><p style="font-size:2rem;font-weight:800">${c(S.orders, (o) => o.status === "paid")}</p><button class="btn btn-ghost btn-sm" data-go="orders">주문 보기</button></div>
      </div>
      <p class="muted" style="margin-top:18px">승인 판매자 ${c(S.sellers, (s) => s.status === "approved")}곳 · 공개 브랜드 ${c(S.brands, (b) => b.is_published)}개 · 판매 상품 ${c(S.products, (p) => p.is_active)}개</p>`;
    el.querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => show(b.dataset.go)));
  }

  /* ---------- 판매자 ---------- */
  function tSellers(el) {
    el.innerHTML = S.sellers.length ? S.sellers.map((s) => `
      <details class="adm-row" ${s.status === "pending" ? "open" : ""}>
        <summary><span><b>${esc(s.company)}</b> <span class="muted">· ${esc(s.manager_name)} · ${esc(s.category)}</span></span>${pill(CK.SELLER_STATUS, s.status)}</summary>
        <div class="admin-grid">
          <dl class="kv">
            <dt>대표자</dt><dd>${esc(s.ceo)}</dd><dt>사업자번호</dt><dd>${esc(s.biz_no)}</dd>
            <dt>통신판매업</dt><dd>${esc(s.mail_order_no || "-")}</dd><dt>연락처</dt><dd>${esc(CK.phoneFmt(s.phone))} · ${esc(s.email)}</dd>
            <dt>주소</dt><dd>${esc(s.address || "-")}</dd><dt>홈페이지</dt><dd>${s.homepage ? `<a href="${esc(s.homepage)}" target="_blank" rel="noopener"><u>${esc(s.homepage)}</u></a>` : "-"}</dd>
            <dt>정산 계좌</dt><dd>${esc([s.bank_name, s.bank_account, s.bank_holder].filter(Boolean).join(" ") || "-")}</dd>
            <dt>신청일</dt><dd>${CK.dateFmt(s.created_at)}</dd>
          </dl>
          <div>
            <p class="muted" style="font-size:.9rem;white-space:pre-line;margin-bottom:10px">${esc(s.intro || "")}</p>
            <form class="form" data-seller="${s.user_id}">
              <div class="row-2">
                <label>상태<select name="status">${Object.entries(CK.SELLER_STATUS).map(([k, v]) => `<option value="${k}" ${k === s.status ? "selected" : ""}>${v}</option>`).join("")}</select></label>
                <label>수수료(%)<input name="commission_rate" type="number" step="0.5" min="0" max="100" value="${Number(s.commission_rate)}" /></label>
              </div>
              <label>반려·정지 사유 (판매자에게 보임)<input name="reject_reason" value="${esc(s.reject_reason)}" /></label>
              <label>관리자 메모<input name="admin_memo" value="${esc(s.admin_memo)}" /></label>
              <button class="btn btn-primary btn-sm" style="justify-self:start">저장</button>
              <p class="form-msg"></p>
            </form>
          </div>
        </div>
      </details>`).join("") : `<div class="panel empty">아직 입점 신청이 없습니다.</div>`;
    el.querySelectorAll("form[data-seller]").forEach((f) => f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(f));
      const { error } = await sb.from("sellers").update({ status: v.status, commission_rate: Number(v.commission_rate), reject_reason: v.reject_reason, admin_memo: v.admin_memo }).eq("user_id", f.dataset.seller);
      if (error) return msg(f.querySelector(".form-msg"), error.message, false);
      await refresh("sellers");
    }));
  }

  /* ---------- 브랜드 신청 ---------- */
  function tSubs(el) {
    el.innerHTML = S.subs.length ? S.subs.map((s) => {
      const brand = S.brands.find((b) => b.submission_id === s.id);
      return `
      <details class="adm-row" ${s.status === "submitted" ? "open" : ""}>
        <summary><span><b>${esc(s.brand_name)}</b> · ${esc(s.product_name)} <span class="muted">· ${esc(sellerName(s.seller_id))} · ${CK.dateFmt(s.created_at)}</span></span>${pill(CK.SUB_STATUS, s.status)}</summary>
        <div class="admin-grid">
          <div>
            <div class="photo-grid">${(s.photos || []).map((u) => `<a class="ph" href="${esc(u)}" target="_blank"><img src="${esc(u)}" alt="" /></a>`).join("")}</div>
            <dl class="kv" style="margin-top:12px">
              <dt>카테고리</dt><dd>${esc(s.category)}</dd><dt>희망가</dt><dd>${s.price ? won(s.price) : "-"}</dd>
              <dt>입점 판매</dt><dd>${s.want_sale ? "희망" : "소개만"}</dd>
              <dt>링크</dt><dd>${(s.links || []).map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener"><u>${esc(l.label || l.url)}</u></a>`).join("<br />") || "-"}</dd>
            </dl>
          </div>
          <div>
            <p><b>${esc(s.summary)}</b></p>
            <p class="muted" style="white-space:pre-line;font-size:.92rem;max-height:220px;overflow:auto;margin:8px 0 12px">${esc(s.description)}</p>
            <form class="form" data-sub="${s.id}">
              <label>상태<select name="status">${Object.entries(CK.SUB_STATUS).map(([k, v]) => `<option value="${k}" ${k === s.status ? "selected" : ""}>${v}</option>`).join("")}</select></label>
              <label>판매자에게 보낼 안내<input name="feedback" value="${esc(s.feedback)}" placeholder="예: 제품 사진을 2장 더 올려 주세요" /></label>
              <label>관리자 메모<input name="admin_memo" value="${esc(s.admin_memo)}" /></label>
              <div class="btns">
                <button class="btn btn-primary btn-sm">저장</button>
                <button type="button" class="btn btn-accent btn-sm" data-make="${s.id}">${brand ? "브랜드 페이지 편집" : "✨ 브랜드 페이지 자동 생성"}</button>
                ${s.want_sale ? `<button type="button" class="btn btn-ghost btn-sm" data-prod="${s.id}">입점 상품 등록</button>` : ""}
              </div>
              <p class="form-msg"></p>
            </form>
          </div>
        </div>
      </details>`;
    }).join("") : `<div class="panel empty">아직 브랜드 런칭 신청이 없습니다.</div>`;
    el.querySelectorAll("form[data-sub]").forEach((f) => f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(f));
      const { error } = await sb.from("brand_submissions").update(v).eq("id", f.dataset.sub);
      if (error) return msg(f.querySelector(".form-msg"), error.message, false);
      await refresh("subs");
    }));
    el.querySelectorAll("[data-make]").forEach((b) => (b.onclick = () => makeBrand(b.dataset.make)));
    el.querySelectorAll("[data-prod]").forEach((b) => (b.onclick = () => show("products", { fromSub: b.dataset.prod })));
  }

  // 신청 내용으로 브랜드 페이지 초안 자동 생성
  async function makeBrand(subId) {
    const s = S.subs.find((x) => x.id === subId);
    const exist = S.brands.find((b) => b.submission_id === subId);
    if (exist) return show("brands", { edit: exist.slug });
    const isBullet = (l) => /^[-•·*]/.test(l.trim());
    // 문단 나누기 (글머리표 목록은 문단에서 빼고 ‘핵심 포인트’로 사용)
    const paras = (s.description || "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
      .map((p) => p.split("\n").filter((l) => !isBullet(l)).join("\n").trim()).filter(Boolean);
    const bullets = (s.description || "").split("\n").map((l) => l.trim()).filter((l) => /^[-•·*]/.test(l)).map((l) => l.replace(/^[-•·*]\s*/, ""));
    const photos = s.photos || [];
    const icons = ["✨", "🌿", "💎", "🎁"];
    let slug = slugify(s.brand_name) || "brand-" + Math.random().toString(36).slice(2, 7);
    if (S.brands.some((b) => b.slug === slug)) slug = (slug + "-" + Math.random().toString(36).slice(2, 5)).slice(0, 40);
    const row = {
      slug, submission_id: s.id, seller_id: s.seller_id, name: s.brand_name, category: s.category,
      tagline: s.summary, intro: paras[0] || s.summary,
      theme: THEMES[s.category] || THEMES["기타"],
      hero_image: photos[0] || "", logo_image: "",
      highlights: (bullets.length ? bullets : [s.summary]).slice(0, 4).map((t, i) => ({ icon: icons[i], title: t.length > 18 ? t.slice(0, 18) + "…" : t, text: t.length > 18 ? t : "" })),
      sections: paras.slice(1, 4).map((p, i) => {
        const m = p.match(/^(.{4,40}?[.!?。])\s+([\s\S]+)$/); // 첫 문장을 제목으로
        return m ? { title: m[1].replace(/[.。]$/, ""), body: m[2], image: photos[i + 1] || "" }
                 : { title: `${s.product_name} POINT ${i + 1}`, body: p, image: photos[i + 1] || "" };
      }),
      gallery: photos,
      links: s.links || [],
      is_published: false,
    };
    if (!row.sections.length) row.sections = [{ title: s.product_name, body: s.description, image: photos[1] || "" }];
    const { error } = await sb.from("brands").insert(row);
    if (error) return alert("브랜드 페이지를 만들지 못했습니다: " + error.message);
    if (s.status === "submitted" || s.status === "reviewing") await sb.from("brand_submissions").update({ status: "in_production" }).eq("id", s.id);
    await refresh("brands", { edit: slug });
  }

  /* ---------- 브랜드 CI ---------- */
  function tCi(el) {
    el.innerHTML = `
      <p class="muted" style="margin-bottom:14px">판매자가 AI로 만든 브랜드 CI입니다. ‘검토 요청’ 건을 열어 다듬고, 확정한 뒤 ‘브랜드 페이지에 적용’을 누르세요.
        AI 생성에는 Supabase Secrets 의 <code>GEMINI_API_KEY</code> 가 필요합니다.</p>
      ${S.cis.length ? S.cis.map((c) => {
        const s = c.selected || {}, logo = s.logo ? CI.sanitizeSvg(s.logo.svg) : "";
        return `<div class="adm-row" style="display:grid;grid-template-columns:120px 1fr auto;gap:14px;align-items:center">
          <div class="logo-prev" style="aspect-ratio:5/3;padding:4px">${logo || `<span class="muted" style="font-size:.8rem">로고 없음</span>`}</div>
          <span><b>${esc(s.name || c.brand_name || "이름 미정")}</b> <span class="muted">· ${esc(sellerName(c.seller_id))}</span><br />
            <span class="muted" style="font-size:.85rem">${esc(s.story?.slogan || "")} · AI ${c.ai_uses}/${c.ai_limit}회 · ${CK.dateFmt(c.updated_at)}${c.brand_slug ? ` · 브랜드 페이지: ${esc(c.brand_slug)}` : ""}</span></span>
          <span class="btns"><span class="pill p-${esc(c.status)}">${esc(CI.STATUS[c.status])}</span>
            <a class="btn btn-ghost btn-sm" href="brand-guide.html?id=${c.id}" target="_blank">가이드북</a>
            <a class="btn btn-primary btn-sm" href="brand-studio.html?id=${c.id}">열기</a></span>
        </div>`;
      }).join("") : `<div class="panel empty">아직 브랜드 CI가 없습니다.</div>`}`;
    CI.ensureFonts(S.cis.flatMap((c) => (c.selected?.logo ? CI.fontsInSvg(CI.sanitizeSvg(c.selected.logo.svg)).map((f) => f.family) : [])));
  }

  /* ---------- 브랜드 페이지 ---------- */
  function tBrands(el, arg) {
    if (arg?.edit) return brandEditor(el, S.brands.find((b) => b.slug === arg.edit));
    el.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;gap:10px;flex-wrap:wrap">
        <p class="muted">브랜드 신청에서 ‘자동 생성’을 누르거나 직접 새로 만들 수 있습니다.</p>
        <button class="btn btn-accent btn-sm" id="nb">+ 새 브랜드 페이지</button>
      </div>
      ${S.brands.map((b) => `
        <div class="adm-row" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <span style="display:flex;gap:12px;align-items:center">
            ${b.hero_image ? `<img src="${esc(b.hero_image)}" alt="" style="width:56px;height:56px;object-fit:cover;border-radius:10px" />` : ""}
            <span><b>${esc(b.name)}</b> <span class="muted">· ${esc(b.category)} · ${esc(sellerName(b.seller_id))}</span><br /><span class="muted" style="font-size:.85rem">brand.html?b=${esc(b.slug)}</span></span>
          </span>
          <span class="btns">${b.is_published ? `<span class="pill p-published">공개</span>` : `<span class="pill">비공개</span>`}
            <a class="btn btn-ghost btn-sm" href="brand.html?b=${encodeURIComponent(b.slug)}" target="_blank">보기</a>
            <button class="btn btn-primary btn-sm" data-edit="${esc(b.slug)}">편집</button></span>
        </div>`).join("") || `<div class="panel empty">아직 브랜드 페이지가 없습니다.</div>`}`;
    el.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => show("brands", { edit: b.dataset.edit })));
    document.getElementById("nb").onclick = () => brandEditor(el, null);
  }

  function brandEditor(el, b) {
    const isNew = !b;
    b = b || { slug: "", name: "", category: "뷰티", tagline: "", intro: "", theme: THEMES["뷰티"], hero_image: "", logo_image: "", highlights: [], sections: [], gallery: [], links: [], is_published: false, sort_order: 0, seller_id: null, submission_id: null };
    const sub = S.subs.find((s) => s.id === b.submission_id);
    let pool = [...new Set([...(sub?.photos || []), ...(b.gallery || []), b.hero_image, b.logo_image, ...(b.sections || []).map((s) => s.image)].filter(Boolean))];
    let st = JSON.parse(JSON.stringify(b));

    el.innerHTML = `
      <button class="btn btn-ghost btn-sm" id="back">← 목록</button>
      <form class="form panel" id="bf" style="margin-top:12px">
        <h2 style="font-size:1.2rem">${isNew ? "새 브랜드 페이지" : `${esc(b.name)} 편집`}</h2>
        ${sub ? `<p class="muted" style="font-size:.88rem">신청 원문: ${esc(sub.brand_name)} · ${esc(sub.product_name)} (${esc(sellerName(sub.seller_id))})</p>` : ""}
        <div class="row-2">
          <label>브랜드명 *<input name="name" required value="${esc(st.name)}" /></label>
          <label>주소 (영문·숫자·하이픈) *<input name="slug" required pattern="[a-z0-9][a-z0-9-]{1,39}" value="${esc(st.slug)}" ${isNew ? "" : "readonly"} placeholder="예: glowy-lab" /></label>
        </div>
        <div class="row-2">
          <label>카테고리<select name="category">${CATS.map((c) => `<option ${c === st.category ? "selected" : ""}>${c}</option>`).join("")}</select></label>
          <label>연결 판매자<select name="seller_id"><option value="">(없음)</option>${S.sellers.filter((s) => s.status === "approved").map((s) => `<option value="${s.user_id}" ${s.user_id === st.seller_id ? "selected" : ""}>${esc(s.company)}</option>`).join("")}</select></label>
        </div>
        <label>한 줄 카피 (큰 제목 아래)<input name="tagline" value="${esc(st.tagline)}" /></label>
        <label>브랜드 이야기 (인용문으로 크게 표시)<textarea name="intro">${esc(st.intro)}</textarea></label>
        <div class="row-2">
          <label>메인 색<input type="color" name="primary" value="${esc(st.theme?.primary || "#2f5bea")}" /></label>
          <label>포인트 색<input type="color" name="accent" value="${esc(st.theme?.accent || "#e4577e")}" /></label>
        </div>

        <div><b>사진 모음</b> <span class="muted" style="font-size:.85rem">(신청 사진 + 직접 업로드)</span>
          <div class="photo-grid" id="pool" style="margin-top:8px"></div>
          <label class="btn btn-ghost btn-sm" style="margin-top:8px;display:inline-flex;cursor:pointer">📷 사진 업로드<input type="file" id="up" accept="image/*" multiple hidden /></label>
          <span class="muted" id="upm" style="font-size:.85rem;margin-left:6px"></span>
        </div>
        <div class="row-2">
          <div><b>대표 이미지</b><div class="photo-grid" id="hero" style="margin-top:6px"></div></div>
          <div><b>로고</b><div class="photo-grid" id="logo" style="margin-top:6px"></div></div>
        </div>
        <div><b>갤러리</b> <span class="muted" style="font-size:.85rem">(눌러서 넣고 빼기)</span><div class="photo-grid" id="gal" style="margin-top:6px"></div></div>

        <div><b>핵심 포인트</b> <span class="muted" style="font-size:.85rem">(대표 이미지 아래 카드, 2~4개 권장)</span><div id="hls" style="margin-top:6px"></div><button type="button" class="btn btn-ghost btn-sm" id="add-hl">+ 포인트</button></div>
        <div><b>상세 섹션</b> <span class="muted" style="font-size:.85rem">(사진과 글이 번갈아 나오는 부분)</span><div id="secs" style="margin-top:6px"></div><button type="button" class="btn btn-ghost btn-sm" id="add-sec">+ 섹션</button></div>
        <div><b>링크 버튼</b><div id="lks" style="margin-top:6px"></div><button type="button" class="btn btn-ghost btn-sm" id="add-lk">+ 링크</button></div>

        <div class="row-2">
          <label class="check"><input type="checkbox" name="is_published" ${st.is_published ? "checked" : ""} /> <b>공개</b> (브랜드 런칭 페이지와 브랜드 주소에 노출)</label>
          <label>정렬 순서 (작을수록 앞)<input type="number" name="sort_order" value="${Number(st.sort_order) || 0}" /></label>
        </div>
        <div class="btns">
          <button class="btn btn-primary">저장</button>
          ${isNew ? "" : `<a class="btn btn-ghost" href="brand.html?b=${encodeURIComponent(st.slug)}" target="_blank">미리보기 ↗</a><button type="button" class="btn btn-ghost" id="del" style="color:#c62828">삭제</button>`}
        </div>
        <p class="form-msg" id="bm"></p>
      </form>`;
    document.getElementById("back").onclick = () => show("brands");

    const ph = (u, extra = "") => `<div class="ph pick ${extra}" data-u="${esc(u)}"><img src="${esc(u)}" alt="" /></div>`;
    const drawPhotos = () => {
      document.getElementById("pool").innerHTML = pool.map((u) => ph(u)).join("") || `<span class="muted">사진이 없습니다.</span>`;
      document.getElementById("hero").innerHTML = pool.map((u) => ph(u, u === st.hero_image ? "on" : "")).join("");
      document.getElementById("logo").innerHTML = `<div class="ph pick ${st.logo_image ? "" : "on"}" data-u="" style="display:grid;place-items:center;font-size:.8rem">없음</div>` + pool.map((u) => ph(u, u === st.logo_image ? "on" : "")).join("");
      document.getElementById("gal").innerHTML = pool.map((u) => ph(u, (st.gallery || []).includes(u) ? "on" : "")).join("");
    };
    const imgSelect = (name, val) => `<select name="${name}"><option value="">(사진 없음)</option>${pool.map((u, i) => `<option value="${esc(u)}" ${u === val ? "selected" : ""}>사진 ${i + 1}</option>`).join("")}</select>`;
    const drawHl = () => (document.getElementById("hls").innerHTML = (st.highlights || []).map((h, i) => `
      <div class="sec-row" data-i="${i}"><div class="row-2"><input name="icon" value="${esc(h.icon || "")}" placeholder="이모지 (예: ✨)" /><input name="title" value="${esc(h.title || "")}" placeholder="제목" /></div>
      <input name="text" value="${esc(h.text || "")}" placeholder="설명" /><button type="button" class="btn btn-ghost btn-sm" data-rm-hl="${i}" style="justify-self:start">삭제</button></div>`).join(""));
    const drawSecs = () => (document.getElementById("secs").innerHTML = (st.sections || []).map((s, i) => `
      <div class="sec-row" data-i="${i}"><input name="title" value="${esc(s.title || "")}" placeholder="섹션 제목" /><textarea name="body" placeholder="내용">${esc(s.body || "")}</textarea>
      <div class="row-2">${imgSelect("image", s.image)}<button type="button" class="btn btn-ghost btn-sm" data-rm-sec="${i}">삭제</button></div></div>`).join(""));
    const drawLks = () => (document.getElementById("lks").innerHTML = (st.links || []).map((l, i) => `
      <div class="row-2" data-i="${i}" style="margin-bottom:6px"><input name="label" value="${esc(l.label || "")}" placeholder="버튼 이름" /><input name="url" value="${esc(l.url || "")}" placeholder="https://" /></div>`).join(""));
    // 화면 입력값을 상태(st)로 모으기
    const collect = () => {
      st.highlights = [...document.querySelectorAll("#hls .sec-row")].map((r) => ({ icon: r.querySelector("[name=icon]").value.trim(), title: r.querySelector("[name=title]").value.trim(), text: r.querySelector("[name=text]").value.trim() })).filter((h) => h.title);
      st.sections = [...document.querySelectorAll("#secs .sec-row")].map((r) => ({ title: r.querySelector("[name=title]").value.trim(), body: r.querySelector("[name=body]").value.trim(), image: r.querySelector("[name=image]").value })).filter((s) => s.title || s.body);
      st.links = [...document.querySelectorAll("#lks [data-i]")].map((r) => ({ label: r.querySelector("[name=label]").value.trim(), url: r.querySelector("[name=url]").value.trim() })).filter((l) => /^https?:\/\//.test(l.url));
    };
    const redrawAll = () => { drawPhotos(); drawHl(); drawSecs(); drawLks(); };
    redrawAll();

    el.querySelector("#hero").onclick = (e) => { const p = e.target.closest(".ph"); if (p) { st.hero_image = p.dataset.u; drawPhotos(); } };
    el.querySelector("#logo").onclick = (e) => { const p = e.target.closest(".ph"); if (p) { st.logo_image = p.dataset.u; drawPhotos(); } };
    el.querySelector("#gal").onclick = (e) => {
      const p = e.target.closest(".ph"); if (!p) return;
      const g = new Set(st.gallery || []); g.has(p.dataset.u) ? g.delete(p.dataset.u) : g.add(p.dataset.u);
      st.gallery = pool.filter((u) => g.has(u)); drawPhotos();
    };
    document.getElementById("up").onchange = async (e) => {
      const m = document.getElementById("upm");
      collect();
      for (const f of e.target.files) {
        m.textContent = "업로드 중…";
        try { pool.push(await CK.uploadImage(f)); } catch (err) { m.textContent = err.message; return; }
      }
      m.textContent = "업로드 완료"; e.target.value = ""; redrawAll();
    };
    document.getElementById("add-hl").onclick = () => { collect(); st.highlights.push({ icon: "✨", title: "", text: "" }); drawHl(); };
    document.getElementById("add-sec").onclick = () => { collect(); st.sections.push({ title: "", body: "", image: "" }); drawSecs(); };
    document.getElementById("add-lk").onclick = () => { collect(); st.links.push({ label: "", url: "" }); drawLks(); };
    el.querySelector("#hls").onclick = (e) => { const b = e.target.closest("[data-rm-hl]"); if (b) { collect(); st.highlights.splice(+b.dataset.rmHl, 1); drawHl(); } };
    el.querySelector("#secs").onclick = (e) => { const b = e.target.closest("[data-rm-sec]"); if (b) { collect(); st.sections.splice(+b.dataset.rmSec, 1); drawSecs(); } };
    document.getElementById("del")?.addEventListener("click", async () => {
      if (!confirm(`'${b.name}' 브랜드 페이지를 삭제할까요? 되돌릴 수 없습니다.`)) return;
      const { error } = await sb.from("brands").delete().eq("slug", b.slug);
      if (error) return alert(error.message);
      await refresh("brands");
    });

    document.getElementById("bf").addEventListener("submit", async (e) => {
      e.preventDefault();
      collect();
      const f = e.target, m = document.getElementById("bm");
      const row = {
        slug: f.slug.value.trim(), name: f.name.value.trim(), category: f.category.value, seller_id: f.seller_id.value || null,
        tagline: f.tagline.value.trim(), intro: f.intro.value.trim(),
        theme: { primary: f.primary.value, accent: f.accent.value },
        hero_image: st.hero_image || "", logo_image: st.logo_image || "",
        highlights: st.highlights, sections: st.sections, gallery: st.gallery || [], links: st.links,
        is_published: f.is_published.checked, sort_order: parseInt(f.sort_order.value) || 0,
        updated_at: new Date().toISOString(),
      };
      if (row.is_published && !b.is_published) row.published_at = new Date().toISOString();
      if (b.submission_id) row.submission_id = b.submission_id;
      const { error } = isNew ? await sb.from("brands").insert(row) : await sb.from("brands").update(row).eq("slug", b.slug);
      if (error) return msg(m, "저장하지 못했습니다: " + error.message, false);
      // 공개하면 신청 상태도 '공개'로
      if (row.is_published && b.submission_id) await sb.from("brand_submissions").update({ status: "published" }).eq("id", b.submission_id);
      msg(m, "저장되었습니다.");
      await loadAll();
      setTimeout(() => show("brands", { edit: row.slug }), 500);
    });
  }

  /* ---------- 상품 (CK 자체 상품 + 입점 상품) ---------- */
  function tProducts(el, arg) {
    if (arg?.fromSub || arg?.edit || arg?.new) return productEditor(el, arg);
    el.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;gap:10px;flex-wrap:wrap">
        <p class="muted">입점 상품은 판매자를 연결하면 상품 화면에 판매자 정보와 중개 고지가 표시되고, 정산에 반영됩니다.</p>
        <button class="btn btn-accent btn-sm" id="np">+ 새 상품</button>
      </div>
      <div class="table-wrap"><table class="info-table">
        <tr><th>상품</th><th>카테고리</th><th>판매자</th><th>가격</th><th>재고</th><th>판매</th><th></th></tr>
        ${S.products.map((p) => `<tr>
          <td>${p.brand ? `[${esc(p.brand)}] ` : ""}${esc(p.name)}<br /><span class="muted">${esc(p.id)}</span></td>
          <td>${esc(p.category)}</td><td>${p.seller_id ? esc(sellerName(p.seller_id)) : "CK 직접"}</td>
          <td>${won(p.sale_price ?? p.price)}</td><td>${p.stock}</td><td>${p.is_active ? "판매 중" : "숨김"}</td>
          <td><button class="btn btn-ghost btn-sm" data-edit="${esc(p.id)}">편집</button></td></tr>`).join("")}
      </table></div>`;
    document.getElementById("np").onclick = () => show("products", { new: true });
    el.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => show("products", { edit: b.dataset.edit })));
  }

  // 상품 코드 중복 방지 (한글 이름은 영문 변환이 안 되므로 뒤에 짧은 코드를 붙임)
  function uniqueId(base) {
    let id = base.slice(0, 50);
    while (S.products.some((p) => p.id === id)) id = base.slice(0, 50) + "-" + Math.random().toString(36).slice(2, 6);
    return id;
  }
  function productEditor(el, arg) {
    const ex = arg.edit ? S.products.find((p) => p.id === arg.edit) : null;
    const sub = arg.fromSub ? S.subs.find((s) => s.id === arg.fromSub) : null;
    const brandOf = sub ? S.brands.find((b) => b.submission_id === sub.id) : null;
    const p = ex || {
      id: sub ? uniqueId(slugify(sub.brand_name + "-" + sub.product_name) || "item") : "",
      brand: sub?.brand_name || "", name: sub?.product_name || "", category: sub?.category || "뷰티", volume: "",
      price: sub?.price || 0, sale_price: null, stock: 0, badge: "NEW", image: sub?.photos?.[0] || "",
      summary: sub?.summary || "", description: (sub?.description || "").split(/\n\s*\n/).filter(Boolean), points: [], usage: "",
      ingredients: "", notice: [], seller_id: sub?.seller_id || null, brand_slug: brandOf?.slug || null, is_active: false, sort_order: 100,
    };
    const photos = [...new Set([p.image, ...(sub?.photos || [])].filter(Boolean))];
    el.innerHTML = `
      <button class="btn btn-ghost btn-sm" id="back">← 상품 목록</button>
      <form class="form panel" id="pf" style="margin-top:12px">
        <h2 style="font-size:1.2rem">${ex ? "상품 편집" : "새 상품 등록"}${sub ? ` <span class="muted" style="font-size:.9rem">(신청: ${esc(sub.brand_name)})</span>` : ""}</h2>
        <div class="row-2">
          <label>상품 코드 (영문·숫자·하이픈) *<input name="id" required pattern="[a-z0-9-]{2,64}" value="${esc(p.id)}" ${ex ? "readonly" : ""} /></label>
          <label>카테고리<select name="category">${CATS.filter((c) => c !== "기타").map((c) => `<option ${c === p.category ? "selected" : ""}>${c}</option>`).join("")}</select></label>
        </div>
        <div class="row-2"><label>브랜드명<input name="brand" value="${esc(p.brand || "")}" /></label><label>상품명 *<input name="name" required value="${esc(p.name)}" /></label></div>
        <div class="row-2"><label>용량·규격<input name="volume" value="${esc(p.volume || "")}" placeholder="예: 50ml, 100g × 2개" /></label><label>뱃지<input name="badge" value="${esc(p.badge || "")}" placeholder="NEW, BEST, SALE" /></label></div>
        <div class="row-2"><label>판매가 *<input name="price" type="number" min="0" required value="${p.price}" /></label><label>할인가<input name="sale_price" type="number" min="0" value="${p.sale_price ?? ""}" /></label></div>
        <div class="row-2"><label>재고 *<input name="stock" type="number" min="0" required value="${p.stock}" /></label><label>정렬 순서<input name="sort_order" type="number" value="${p.sort_order ?? 100}" /></label></div>
        <div><b>대표 이미지</b><div class="photo-grid" id="pimg" style="margin-top:6px">${photos.map((u) => `<div class="ph pick ${u === p.image ? "on" : ""}" data-u="${esc(u)}"><img src="${esc(u)}" alt="" /></div>`).join("")}</div>
          <label class="btn btn-ghost btn-sm" style="margin-top:6px;display:inline-flex;cursor:pointer">📷 업로드<input type="file" id="pup" accept="image/*" hidden /></label></div>
        <label>한 줄 소개<input name="summary" value="${esc(p.summary || "")}" /></label>
        <label>상품 설명 (빈 줄로 문단 구분)<textarea name="description" style="min-height:140px">${esc((p.description || []).join("\n\n"))}</textarea></label>
        <label>특징 (한 줄에 하나)<textarea name="points">${esc((p.points || []).join("\n"))}</textarea></label>
        <label>사용 방법<input name="usage" value="${esc(p.usage || "")}" /></label>
        <label>전성분 (뷰티)<textarea name="ingredients">${esc(p.ingredients || "")}</textarea></label>
        <label>상품정보제공고시 (뷰티 외 · 한 줄에 "항목 | 내용")<textarea name="notice" placeholder="식품의 유형 | 과자&#10;제조연월일, 소비기한 | 제품 별도 표기">${esc((p.notice || []).map((r) => r.join(" | ")).join("\n"))}</textarea></label>
        <div class="row-2">
          <label>입점 판매자<select name="seller_id"><option value="">CK 직접 판매</option>${S.sellers.filter((s) => s.status === "approved").map((s) => `<option value="${s.user_id}" ${s.user_id === p.seller_id ? "selected" : ""}>${esc(s.company)}</option>`).join("")}</select></label>
          <label>브랜드 페이지 연결<select name="brand_slug"><option value="">(없음)</option>${S.brands.map((b) => `<option value="${esc(b.slug)}" ${b.slug === p.brand_slug ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select></label>
        </div>
        <label class="check"><input type="checkbox" name="is_active" ${p.is_active ? "checked" : ""} /> <b>판매 중</b> (CK쇼핑몰에 노출)</label>
        <div class="btns"><button class="btn btn-primary">저장</button></div>
        <p class="form-msg" id="pm"></p>
        <p class="muted" style="font-size:.85rem">컬러 등 옵션이 있는 상품은 Supabase 표에서 options 칸을 편집하세요. (예: [{"code":"01","name":"로즈"}])</p>
      </form>`;
    document.getElementById("back").onclick = () => show("products");
    let image = p.image;
    const grid = document.getElementById("pimg");
    grid.onclick = (e) => { const d = e.target.closest(".ph"); if (!d) return; image = d.dataset.u; grid.querySelectorAll(".ph").forEach((x) => x.classList.toggle("on", x === d)); };
    document.getElementById("pup").onchange = async (e) => {
      try {
        const u = await CK.uploadImage(e.target.files[0]);
        grid.insertAdjacentHTML("beforeend", `<div class="ph pick" data-u="${esc(u)}"><img src="${esc(u)}" alt="" /></div>`);
        grid.lastElementChild.click();
      } catch (err) { alert(err.message); }
    };
    document.getElementById("pf").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target, m = document.getElementById("pm");
      const seller = S.sellers.find((s) => s.user_id === f.seller_id.value);
      const row = {
        id: f.id.value.trim(), brand: f.brand.value.trim(), name: f.name.value.trim(), category: f.category.value,
        volume: f.volume.value.trim(), badge: f.badge.value.trim(), price: parseInt(f.price.value) || 0,
        sale_price: f.sale_price.value === "" ? null : parseInt(f.sale_price.value), stock: parseInt(f.stock.value) || 0,
        sort_order: parseInt(f.sort_order.value) || 0, image: image || "", summary: f.summary.value.trim(),
        description: f.description.value.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean),
        points: f.points.value.split("\n").map((x) => x.trim()).filter(Boolean), usage: f.usage.value.trim(),
        ingredients: f.ingredients.value.trim(),
        notice: f.notice.value.split("\n").map((l) => l.split("|").map((x) => x.trim())).filter((r) => r.length >= 2 && r[0]).map((r) => [r[0], r.slice(1).join(" | ")]),
        seller_id: seller ? seller.user_id : null, brand_slug: f.brand_slug.value || null, is_active: f.is_active.checked,
        // 상품 화면에 보이는 판매자 정보 (저장 시점 기준)
        seller_info: seller ? { company: seller.company, ceo: seller.ceo, biz_no: seller.biz_no, mail_order_no: seller.mail_order_no, address: seller.address, phone: CK.phoneFmt(seller.phone), email: seller.email } : {},
      };
      if (row.seller_id && !row.seller_info.mail_order_no) return msg(m, "입점 판매 상품은 판매자의 통신판매업 신고번호가 필요합니다. (판매자 정보에서 입력)", false);
      const { error } = ex ? await sb.from("products").update(row).eq("id", ex.id) : await sb.from("products").insert(row);
      if (error) return msg(m, "저장하지 못했습니다: " + error.message, false);
      msg(m, "저장되었습니다.");
      await loadAll();
      setTimeout(() => show("products"), 500);
    });
  }

  /* ---------- 주문 ---------- */
  function tOrders(el) {
    el.innerHTML = S.orders.length ? S.orders.map((o) => `
      <details class="adm-row" ${o.status === "paid" ? "open" : ""}>
        <summary><span><b>${esc(o.order_no)}</b> <span class="muted">· ${esc(o.orderer_name)} · ${CK.dateFmt(o.paid_at || o.created_at)}</span></span><span>${won(o.total)} ${pill(CK.STATUS, o.status)}</span></summary>
        <ul class="order-items">${(o.items || []).map((it) => `<li><span>${esc(it.name)}${it.option ? ` [${esc(it.option)}]` : ""} × ${it.qty} <span class="muted">· ${it.seller_id ? esc(sellerName(it.seller_id)) : "CK"}</span></span><span>${won(it.price * it.qty)}</span></li>`).join("")}</ul>
        <p class="muted" style="font-size:.88rem;margin:8px 0">받는 분 ${esc(o.receiver_name)} · ${esc(CK.phoneFmt(o.receiver_phone))} · ${esc(o.zipcode || "")} ${esc(o.address)}${o.memo ? ` · ${esc(o.memo)}` : ""} / ${esc(o.payment_method || "")}</p>
        <form class="inline-form" data-order="${o.id}">
          <label>상태<select name="status">${["paid", "shipped", "delivered", "cancelled"].map((s) => `<option value="${s}" ${s === o.status ? "selected" : ""}>${CK.STATUS[s]}</option>`).join("")}</select></label>
          <label>송장번호<input name="tracking_no" value="${esc(o.tracking_no || "")}" placeholder="택배사 송장번호" /></label>
          <button class="btn btn-primary btn-sm">저장</button><span class="form-msg"></span>
        </form>
        ${o.status === "cancelled" ? "" : `<p class="muted" style="font-size:.8rem;margin-top:6px">취소 시: 토스페이먼츠 상점관리자에서 결제를 먼저 취소한 뒤 상태를 ‘주문 취소’로 바꾸세요.</p>`}
      </details>`).join("") : `<div class="panel empty">아직 결제된 주문이 없습니다.</div>`;
    el.querySelectorAll("form[data-order]").forEach((f) => f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(f));
      const { error } = await sb.from("orders").update({ status: v.status, tracking_no: v.tracking_no || null }).eq("id", f.dataset.order);
      msg(f.querySelector(".form-msg"), error ? error.message : "저장됨", !error);
    }));
  }

  /* ---------- 정산 ---------- */
  function tSettle(el) {
    const now = new Date(), y = now.getFullYear(), mo = now.getMonth();
    const first = new Date(y, mo - 1, 1), last = new Date(y, mo, 0);
    const d = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
    el.innerHTML = `
      <form class="inline-form" id="sf">
        <label>시작일<input type="date" name="from" value="${d(first)}" /></label>
        <label>종료일<input type="date" name="to" value="${d(last)}" /></label>
        <button class="btn btn-primary btn-sm">조회</button>
      </form>
      <div id="sr" style="margin-top:16px"></div>
      <p class="muted" style="font-size:.85rem;margin-top:12px">결제 완료·배송 중·배송 완료 주문의 입점 상품 기준입니다. 취소·환불 건은 제외됩니다.
      실제 정산 송금은 토스페이먼츠 지급대행 등 정산 서비스 계약 후 진행하세요.</p>`;
    const run = async (e) => {
      e?.preventDefault();
      const f = document.getElementById("sf"), out = document.getElementById("sr");
      const { data, error } = await sb.rpc("admin_settlement", { p_from: f.from.value, p_to: f.to.value });
      if (error) { out.innerHTML = `<p class="form-msg err">${esc(error.message)}</p>`; return; }
      if (!data.length) { out.innerHTML = `<div class="panel empty">해당 기간의 입점 판매가 없습니다.</div>`; return; }
      const sum = (k) => data.reduce((a, r) => a + Number(r[k]), 0);
      out.innerHTML = `<div class="table-wrap"><table class="info-table">
        <tr><th>판매자</th><th>수수료율</th><th>판매 건</th><th>판매액</th><th>수수료</th><th>지급액</th><th>정산 계좌</th></tr>
        ${data.map((r) => { const s = S.sellers.find((x) => x.user_id === r.seller_id) || {}; return `<tr><td>${esc(r.company)}</td><td>${Number(r.commission_rate)}%</td><td>${r.item_count}</td><td>${won(r.gross)}</td><td>${won(r.commission)}</td><td><b>${won(r.payout)}</b></td><td>${esc([s.bank_name, s.bank_account, s.bank_holder].filter(Boolean).join(" ") || "-")}</td></tr>`; }).join("")}
        <tr><th>합계</th><td></td><td></td><td>${won(sum("gross"))}</td><td>${won(sum("commission"))}</td><td><b>${won(sum("payout"))}</b></td><td></td></tr>
      </table></div>`;
    };
    document.getElementById("sf").addEventListener("submit", run);
    run();
  }

  boot();
})();
