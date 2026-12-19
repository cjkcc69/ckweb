/* 상품 카드 목록을 그리는 공통 함수 (홈, 코스메틱 몰에서 사용) */
function renderProductGrid(container, list) {
  const { won, esc } = window.CK;
  if (!list.length) {
    container.innerHTML = '<p class="empty" style="grid-column:1/-1">해당 카테고리에 상품이 없습니다.</p>';
    return;
  }
  container.innerHTML = list.map((p) => `
    <a class="product-card" href="product.html?id=${encodeURIComponent(p.id)}">
      <div class="thumb"><img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy" /></div>
      <div class="body">
        <div><span class="cat">${esc(p.category)}</span> ${p.badge ? `<span class="badge">${esc(p.badge)}</span>` : ""}</div>
        ${p.brand ? `<div class="muted" style="font-size:.82rem;font-weight:600">${esc(p.brand)}</div>` : ""}
        <h3>${esc(p.name)} <span class="muted" style="font-weight:400;font-size:.85rem">${esc(p.volume)}</span></h3>
        ${p.options && p.options.length ? `<div class="muted" style="font-size:.8rem">${esc(p.optionLabel || "옵션")} ${p.options.length}종</div>` : ""}
        <p class="summary">${esc(p.summary)}</p>
        <div class="price">
          ${p.salePrice != null ? `<del>${won(p.price)}</del>${won(p.salePrice)}` : won(p.price)}
          ${p.stock === 0 ? '<span class="badge" style="background:#eee;color:#777;margin-left:6px">품절</span>' : ""}
        </div>
      </div>
    </a>`).join("");
}
