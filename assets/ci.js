/* =========================================================
   브랜드 CI 공통 도구 — 서체 불러오기, 로고 SVG 안전 정리,
   서체를 넣은 SVG/PNG 파일 만들기 (스튜디오·가이드북·관리자 공용)
   ========================================================= */
window.CI = (function () {
  // supabase/functions/brand-ai 의 FONTS 와 같게 유지
  const FONTS = {
    "Noto Sans KR": [400, 700, 900], "Noto Serif KR": [400, 700, 900], "Gothic A1": [400, 700, 900],
    "IBM Plex Sans KR": [400, 700], "Nanum Gothic": [400, 700, 800], "Nanum Myeongjo": [400, 700, 800],
    "Gowun Dodum": [400], "Gowun Batang": [400, 700], "Hahmlet": [400, 700, 900], "Song Myung": [400],
    "Black Han Sans": [400], "Do Hyeon": [400], "Jua": [400], "Nanum Pen Script": [400],
    "Montserrat": [400, 700, 900], "Poppins": [400, 700, 900], "Playfair Display": [400, 700, 900], "DM Serif Display": [400],
  };
  const STATUS = { draft: "작성 중", submitted: "검토 요청", reviewing: "CK 검토 중", final: "확정" };
  const ROLE = { primary: "메인", secondary: "보조", accent: "포인트", dark: "글자", light: "배경" };

  /* ---------- 서체 ---------- */
  const loaded = new Set();
  function ensureFonts(families) {
    (families || []).forEach((f) => {
      if (!FONTS[f] || loaded.has(f)) return;
      loaded.add(f);
      const l = document.createElement("link");
      l.rel = "stylesheet";
      l.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(f).replace(/%20/g, "+")}:wght@${FONTS[f].join(";")}&display=swap`;
      document.head.appendChild(l);
    });
  }
  const firstFamily = (v) => String(v || "").split(",")[0].trim().replace(/^['"]|['"]$/g, "");

  /* ---------- SVG 안전 정리 (허용한 요소·속성만 남김) ---------- */
  const ELEMS = new Set(["svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "defs",
    "lineargradient", "radialgradient", "stop", "clippath", "title", "desc"]);
  const ATTRS = new Set(["xmlns", "viewbox", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "fx", "fy", "dx", "dy", "d", "points",
    "transform", "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-opacity",
    "stroke-dasharray", "stroke-miterlimit", "opacity", "font-family", "font-size", "font-weight", "font-style", "letter-spacing",
    "word-spacing", "text-anchor", "dominant-baseline", "alignment-baseline", "id", "offset", "stop-color", "stop-opacity", "gradientunits",
    "gradienttransform", "spreadmethod", "clip-path", "clip-rule", "preserveaspectratio", "textlength", "lengthadjust", "width", "height"]);
  const badValue = (v) => /javascript:|data:|expression|@import|<|>/i.test(v) || (/url\(/i.test(v) && !/^\s*url\(\s*#[\w-]+\s*\)\s*$/i.test(v));

  function sanitizeSvg(input) {
    if (!input || typeof input !== "string" || input.length > 60000) return "";
    const doc = new DOMParser().parseFromString(input, "image/svg+xml");
    const root = doc.documentElement;
    if (!root || root.nodeName.toLowerCase() !== "svg" || doc.querySelector("parsererror")) return "";
    const walk = (el) => {
      [...el.children].forEach((c) => {
        if (!ELEMS.has(c.nodeName.toLowerCase())) { c.remove(); return; }
        clean(c); walk(c);
      });
    };
    const clean = (el) => {
      const style = el.getAttribute("style");
      [...el.attributes].forEach((a) => {
        const n = a.name.toLowerCase();
        if (!ATTRS.has(n) || badValue(a.value)) el.removeAttribute(a.name);
      });
      if (style) style.split(";").forEach((d) => {           // style="fill:#fff" → fill="#fff"
        const [k, ...v] = d.split(":"); const key = (k || "").trim().toLowerCase(), val = v.join(":").trim();
        if (ATTRS.has(key) && val && !badValue(val) && !el.hasAttribute(key)) el.setAttribute(key, val);
      });
    };
    clean(root); walk(root);
    root.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    if (!root.getAttribute("viewBox")) root.setAttribute("viewBox", "0 0 400 240");
    root.removeAttribute("width"); root.removeAttribute("height");
    return new XMLSerializer().serializeToString(root);
  }

  function fontsInSvg(svg) {
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    const map = {};
    doc.querySelectorAll("text, tspan").forEach((t) => {
      let el = t, fam = "", w = "";
      while (el && el.getAttribute) { fam = fam || el.getAttribute("font-family"); w = w || el.getAttribute("font-weight"); el = el.parentNode; }
      const f = firstFamily(fam);
      if (!FONTS[f]) return;
      const wt = String(w || 400).replace("bold", "700").replace("normal", "400");
      const key = f + "|" + wt;
      map[key] = map[key] || { family: f, weight: wt, text: "" };
      map[key].text += t.textContent;
    });
    return Object.values(map);
  }

  /* ---------- 서체를 SVG 안에 넣기 (어디서 열어도 같은 모양) ---------- */
  async function toBase64(buf) {
    let bin = ""; const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  async function fontFace({ family, weight, text }) {
    const fam = encodeURIComponent(family).replace(/%20/g, "+");
    const chars = encodeURIComponent([...new Set(text + family)].join(""));
    for (const q of [`family=${fam}:wght@${weight}&text=${chars}`, `family=${fam}&text=${chars}`]) {
      try {
        const css = await (await fetch(`https://fonts.googleapis.com/css2?${q}`)).text();
        const m = css.match(/url\((https:[^)]+)\)/);
        if (!m) continue;
        const b64 = await toBase64(await (await fetch(m[1])).arrayBuffer());
        const fmt = /format\('(\w+)'\)/.exec(css)?.[1] || "woff2";
        return `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:font/${fmt};base64,${b64}) format('${fmt}');}`;
      } catch (e) { /* 다음 방식으로 */ }
    }
    return "";
  }
  async function embedFonts(svg) {
    const clean = sanitizeSvg(svg);
    if (!clean) throw new Error("로고 SVG가 올바르지 않습니다.");
    const faces = (await Promise.all(fontsInSvg(clean).map(fontFace))).join("");
    return faces ? clean.replace(/<svg([^>]*)>/, `<svg$1><style>${faces}</style>`) : clean;
  }

  async function svgToPng(svg, width = 1200) {
    const full = await embedFonts(svg);
    const vb = (/viewBox="([^"]+)"/.exec(full)?.[1] || "0 0 400 240").split(/[\s,]+/).map(Number);
    const height = Math.round(width * (vb[3] / vb[2] || 0.6));
    const url = URL.createObjectURL(new Blob([full], { type: "image/svg+xml" }));
    try {
      const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = url; });
      const c = document.createElement("canvas"); c.width = width; c.height = height;
      c.getContext("2d").drawImage(img, 0, 0, width, height);
      return await new Promise((ok) => c.toBlob(ok, "image/png"));
    } finally { URL.revokeObjectURL(url); }
  }

  function download(data, filename, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: type || "application/octet-stream" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const fileBase = (sel, ci) => (sel?.name_en || ci?.brand_name || "brand").toString().toLowerCase().replace(/[^a-z0-9가-힣]+/g, "-").replace(/^-|-$/g, "") || "brand";

  // 글자색이 배경 위에서 잘 보이는지 (WCAG 대비율)
  function contrast(a, b) {
    const lum = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  }
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(", ");
  const colorOf = (sel, role, fb) => (sel?.palette?.colors || []).find((c) => c.role === role)?.hex || fb;

  return { FONTS, STATUS, ROLE, ensureFonts, sanitizeSvg, fontsInSvg, embedFonts, svgToPng, download, fileBase, contrast, rgb, colorOf,
    KIPRIS: "https://www.kipris.or.kr/khome/main.do" };
})();
