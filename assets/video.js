/* =========================================================
   브랜드 홍보 영상 만들기 — 브랜드 CI(로고·컬러·서체·슬로건·가치)와
   제품 사진으로 모션 영상을 그려 MP4로 저장합니다. (음악 없음: 업로드 후
   유튜브·틱톡 앱의 저작권 걱정 없는 음원을 붙이세요)
   ========================================================= */
window.CKVideo = (function () {
  const FPS = 30;
  const SIZES = { "9:16": [1080, 1920], "16:9": [1920, 1080], "1:1": [1080, 1080] };
  const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, 3));
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const hexA = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

  /* ---------- 준비: 서체·로고·사진 불러오기 ---------- */
  function loadImg(src) {
    return new Promise((ok) => {
      const i = new Image(); i.crossOrigin = "anonymous";
      i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src;
    });
  }
  async function prepare(opt) {
    const s = opt.selected || {};
    const C = (r, fb) => CI.colorOf(s, r, fb);
    const pal = { primary: C("primary", "#2f5bea"), secondary: C("secondary", "#9db2ff"), accent: C("accent", "#e4577e"), dark: C("dark", "#1d2433"), light: C("light", "#ffffff") };
    const hf = s.fonts?.heading || "Noto Sans KR", bf = s.fonts?.body || "Noto Sans KR";
    CI.ensureFonts([hf, bf]);
    await Promise.all([`700 64px "${hf}"`, `400 40px "${bf}"`, `700 40px "${bf}"`].map((f) => document.fonts.load(f).catch(() => {})));
    let logo = null, logoW = null;
    if (s.logo?.svg) {
      try {
        const svg = await CI.embedFonts(s.logo.svg);
        logo = await loadImg(URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" })));
        if (logo) {                                    // 흰색(반전) 로고 만들기
          const c = document.createElement("canvas"); c.width = 1200; c.height = Math.round(1200 * logo.height / logo.width) || 720;
          const g = c.getContext("2d"); g.drawImage(logo, 0, 0, c.width, c.height);
          g.globalCompositeOperation = "source-in"; g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
          logoW = c;
        }
      } catch (e) { console.warn("logo", e); }
    }
    const photos = (await Promise.all((opt.photos || []).slice(0, 6).map(loadImg))).filter(Boolean);
    const idt = s.identity || {};
    const values = (idt.values || []).slice(0, 3);
    const captions = (opt.captions && opt.captions.length ? opt.captions : [
      ...values.map((v) => v.title + (v.desc ? " — " + v.desc : "")),
      ...(idt.keywords || []).map((k) => "#" + k),
    ]).filter(Boolean);
    return {
      pal, hf, bf, logo, logoW, photos, values, captions,
      name: s.name || opt.brandName || "Brand", slogan: s.story?.slogan || "", keywords: (idt.keywords || []).slice(0, 4),
      cta: opt.cta || "CK쇼핑몰에서 만나요", url: opt.url || "ckapplication.com",
    };
  }

  /* ---------- 글자 줄바꿈 (한글은 글자 단위로도 나눔) ---------- */
  function wrap(g, text, maxW) {
    const out = []; let line = "";
    for (const word of String(text).split(/(\s+)/)) {
      const tryLine = line + word;
      if (g.measureText(tryLine).width <= maxW) { line = tryLine; continue; }
      if (line.trim()) out.push(line.trim());
      if (g.measureText(word).width > maxW) {           // 긴 단어는 글자 단위로
        line = "";
        for (const ch of word) { if (g.measureText(line + ch).width > maxW) { out.push(line); line = ch; } else line += ch; }
      } else line = word.trimStart();
    }
    if (line.trim()) out.push(line.trim());
    return out;
  }
  function text(g, str, x, y, { size, font, weight = 700, color, align = "center", maxW, lh = 1.3, alpha = 1, maxLines = 4 }) {
    g.save(); g.globalAlpha *= alpha; g.fillStyle = color; g.textAlign = align; g.textBaseline = "middle";
    g.font = `${weight} ${size}px "${font}", "Noto Sans KR", sans-serif`;
    const lines = wrap(g, str, maxW).slice(0, maxLines);
    const h = size * lh, top = y - ((lines.length - 1) * h) / 2;
    lines.forEach((l, i) => g.fillText(l, x, top + i * h));
    g.restore();
    return lines.length * h;
  }
  function drawLogo(g, img, cx, cy, maxW, maxH, alpha = 1, scale = 1) {
    if (!img) return false;
    const r = Math.min(maxW / img.width, maxH / img.height) * scale;
    g.save(); g.globalAlpha *= alpha; g.drawImage(img, cx - (img.width * r) / 2, cy - (img.height * r) / 2, img.width * r, img.height * r); g.restore();
    return true;
  }
  function cover(g, img, W, H, zoom, panX, panY) {
    const r = Math.max(W / img.width, H / img.height) * zoom;
    const w = img.width * r, h = img.height * r;
    g.drawImage(img, (W - w) / 2 + panX * (w - W) / 2, (H - h) / 2 + panY * (h - H) / 2, w, h);
  }

  /* ---------- 장면 ---------- */
  function scenes(d, D) {
    const hasPhotos = d.photos.length > 0;
    const plan = [["intro", 0.16], ["slogan", 0.2], ["photos", hasPhotos ? 0.36 : 0.22], ["values", d.values.length ? 0.14 : 0], ["end", 0.14]].filter((x) => x[1] > 0);
    const sum = plan.reduce((a, b) => a + b[1], 0);
    let t = 0;
    return plan.map(([k, w]) => { const len = (w / sum) * D; const sc = { k, start: t, len }; t += len; return sc; });
  }

  function drawScene(g, sc, lt, d, W, H) {
    const p = d.pal, P = lt / sc.len, port = H > W, M = Math.min(W, H);
    const pad = M * 0.09, maxW = W - pad * 2;
    if (sc.k === "intro") {
      const grd = g.createLinearGradient(0, 0, W, H); grd.addColorStop(0, p.primary); grd.addColorStop(1, p.accent);
      g.fillStyle = grd; g.fillRect(0, 0, W, H);
      for (let i = 0; i < 3; i++) {                     // 퍼지는 원
        const r = M * (0.25 + 0.35 * ease(clamp01(P * 1.4 - i * 0.18)));
        g.beginPath(); g.arc(W / 2, H / 2, r, 0, Math.PI * 2); g.strokeStyle = hexA("#ffffff", 0.18 - i * 0.05); g.lineWidth = M * 0.012; g.stroke();
      }
      const a = ease(clamp01(P * 2.2)), s = 0.86 + 0.14 * ease(clamp01(P * 1.6));
      if (!drawLogo(g, d.logoW, W / 2, H / 2, W * 0.72, H * 0.32, a, s))
        text(g, d.name, W / 2, H / 2, { size: M * 0.14, font: d.hf, color: "#fff", maxW, alpha: a });
    } else if (sc.k === "slogan") {
      g.fillStyle = p.light; g.fillRect(0, 0, W, H);
      const barW = maxW * 0.28 * ease(clamp01(P * 2));
      g.fillStyle = p.accent; g.fillRect(W / 2 - barW / 2, H * (port ? 0.36 : 0.3), barW, M * 0.012);
      text(g, d.name, W / 2, H * (port ? 0.31 : 0.22), { size: M * 0.05, font: d.hf, color: p.primary, maxW, alpha: ease(clamp01(P * 3)) });
      const words = (d.slogan || d.name).split(/\s+/), shown = Math.ceil(words.length * ease(clamp01((P - 0.1) * 2)));
      text(g, words.slice(0, Math.max(1, shown)).join(" "), W / 2, H * (port ? 0.47 : 0.5), { size: M * (port ? 0.095 : 0.085), font: d.hf, color: p.dark, maxW, lh: 1.25 });
      d.keywords.forEach((k, i) => {                    // 키워드 칩
        const a = ease(clamp01((P - 0.45 - i * 0.08) * 4)); if (a <= 0) return;
        g.save(); g.font = `700 ${M * 0.038}px "${d.bf}", sans-serif`;
        const label = "#" + k, w = g.measureText(label).width + M * 0.06, h = M * 0.075;
        const per = port ? 2 : 4, row = Math.floor(i / per), col = i % per, n = Math.min(per, d.keywords.length - row * per);
        const x = W / 2 + (col - (n - 1) / 2) * (M * 0.3) - w / 2, y = H * (port ? 0.64 : 0.72) + row * h * 1.3 + (1 - a) * 20;
        g.globalAlpha = a; g.fillStyle = hexA(p.primary, 0.12); g.beginPath(); g.roundRect(x, y - h / 2, w, h, h / 2); g.fill();
        g.fillStyle = p.primary; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(label, x + w / 2, y); g.restore();
      });
    } else if (sc.k === "photos") {
      const n = d.photos.length || 1, each = sc.len / Math.max(n, 1), i = Math.min(n - 1, Math.floor(lt / each)), pt = (lt - i * each) / each;
      if (d.photos.length) {
        g.fillStyle = p.dark; g.fillRect(0, 0, W, H);
        const img = d.photos[i], dir = i % 2 ? 1 : -1;
        cover(g, img, W, H, 1.05 + 0.1 * pt, dir * (0.5 - pt) * 0.6, 0);
        if (pt < 0.12 && i > 0) { g.fillStyle = hexA(p.dark, 1 - pt / 0.12); g.fillRect(0, 0, W, H); }
        const grd = g.createLinearGradient(0, H * 0.55, 0, H); grd.addColorStop(0, hexA(p.dark, 0)); grd.addColorStop(1, hexA(p.dark, 0.85));
        g.fillStyle = grd; g.fillRect(0, H * 0.55, W, H * 0.45);
      } else {
        const grd = g.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, p.secondary); grd.addColorStop(1, p.primary);
        g.fillStyle = grd; g.fillRect(0, 0, W, H);
      }
      const cap = d.captions.length ? d.captions[i % d.captions.length] : d.slogan;
      const a = ease(clamp01((pt - 0.12) * 4)) * (1 - ease(clamp01((pt - 0.88) * 8)));
      if (cap) text(g, cap, W / 2, H * (port ? 0.8 : 0.78) + (1 - a) * M * 0.03, { size: M * 0.058, font: d.bf, weight: 700, color: "#fff", maxW, alpha: a, maxLines: 3 });
      drawLogo(g, d.logoW, W - pad * 0.6 - M * 0.11, pad * 0.6 + M * 0.05, M * 0.22, M * 0.1, 0.9);
    } else if (sc.k === "values") {
      g.fillStyle = p.light; g.fillRect(0, 0, W, H);
      text(g, "Our Values", W / 2, H * (port ? 0.22 : 0.16), { size: M * 0.045, font: d.hf, color: p.accent, maxW });
      const n = d.values.length, gap = port ? H * 0.17 : H * 0.22, y0 = H * (port ? 0.36 : 0.35);
      d.values.forEach((v, i) => {
        const a = ease(clamp01((P - i * 0.18) * 3)), y = y0 + i * gap + (1 - a) * M * 0.04;
        g.save(); g.globalAlpha = a; g.fillStyle = p.primary; g.beginPath(); g.arc(pad + M * 0.03, y - M * 0.015, M * 0.018, 0, Math.PI * 2); g.fill(); g.restore();
        text(g, v.title, pad + M * 0.08, y - M * 0.015, { size: M * 0.065, font: d.hf, color: p.dark, align: "left", maxW: maxW - M * 0.08, alpha: a, maxLines: 1 });
        if (v.desc) text(g, v.desc, pad + M * 0.08, y + M * 0.06, { size: M * 0.036, font: d.bf, weight: 400, color: hexA(p.dark, 0.7), align: "left", maxW: maxW - M * 0.08, alpha: a, maxLines: 2 });
      });
      void n;
    } else if (sc.k === "end") {
      g.fillStyle = p.primary; g.fillRect(0, 0, W, H);
      const a = ease(clamp01(P * 2.5));
      if (!drawLogo(g, d.logoW, W / 2, H * (port ? 0.38 : 0.34), W * 0.62, H * (port ? 0.22 : 0.3), a))
        text(g, d.name, W / 2, H * 0.38, { size: M * 0.12, font: d.hf, color: "#fff", maxW, alpha: a });
      if (d.slogan) text(g, d.slogan, W / 2, H * (port ? 0.55 : 0.6), { size: M * 0.05, font: d.bf, color: "#fff", maxW, alpha: ease(clamp01((P - 0.15) * 3)) });
      const b = ease(clamp01((P - 0.3) * 3));
      g.save(); g.globalAlpha = b; g.font = `700 ${M * 0.042}px "${d.bf}", sans-serif`;
      const bw = g.measureText(d.cta).width + M * 0.12, bh = M * 0.1, by = H * (port ? 0.68 : 0.76);
      g.fillStyle = "#fff"; g.beginPath(); g.roundRect(W / 2 - bw / 2, by - bh / 2, bw, bh, bh / 2); g.fill();
      g.fillStyle = p.primary; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(d.cta, W / 2, by); g.restore();
      text(g, d.url, W / 2, H * (port ? 0.76 : 0.88), { size: M * 0.034, font: d.bf, weight: 400, color: hexA("#ffffff", 0.85), maxW, alpha: b });
    }
  }

  function makeRenderer(d, format, duration) {
    const [W, H] = SIZES[format] || SIZES["9:16"];
    const plan = scenes(d, duration), X = 0.45;          // 장면 전환 겹침(초)
    return {
      W, H, duration, plan,
      draw(g, t) {
        t = Math.max(0, Math.min(duration - 1e-3, t));
        const i = plan.findIndex((s) => t < s.start + s.len), sc = plan[i < 0 ? plan.length - 1 : i];
        drawScene(g, sc, t - sc.start, d, W, H);
        const next = plan[plan.indexOf(sc) + 1];
        if (next && t > next.start - X) {               // 다음 장면과 부드럽게 겹치기
          g.save(); g.globalAlpha = ease((t - (next.start - X)) / X); drawScene(g, next, 0, d, W, H); g.restore();
        }
      },
    };
  }

  /* ---------- MP4로 저장 (WebCodecs + mp4-muxer, 없으면 실시간 녹화) ---------- */
  async function pickCodec(W, H) {
    if (!window.VideoEncoder) return null;
    for (const codec of ["avc1.640028", "avc1.4d0028", "avc1.42002a"]) {
      const cfg = { codec, width: W, height: H, bitrate: 8_000_000, framerate: FPS, avc: { format: "avc" } };
      try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch (e) { /* 다음 */ }
    }
    return null;
  }
  async function encode(renderer, onProgress) {
    const { W, H, duration } = renderer;
    const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
    const g = canvas.getContext("2d");
    const cfg = window.Mp4Muxer ? await pickCodec(W, H) : null;
    const frames = Math.round(duration * FPS);
    if (cfg) {
      const muxer = new Mp4Muxer.Muxer({ target: new Mp4Muxer.ArrayBufferTarget(), video: { codec: "avc", width: W, height: H, frameRate: FPS }, fastStart: "in-memory" });
      let err = null;
      const enc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => (err = e) });
      enc.configure(cfg);
      for (let i = 0; i < frames; i++) {
        if (err) throw err;
        renderer.draw(g, i / FPS);
        const f = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
        enc.encode(f, { keyFrame: i % (FPS * 2) === 0 }); f.close();
        while (enc.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 5));
        if (i % 10 === 0) { onProgress?.(i / frames); await new Promise((r) => setTimeout(r, 0)); }
      }
      await enc.flush(); muxer.finalize();
      if (err) throw err;
      onProgress?.(1);
      return { blob: new Blob([muxer.target.buffer], { type: "video/mp4" }), ext: "mp4", canvas };
    }
    // 대체 방식: 브라우저 녹화 (영상 길이만큼 시간이 걸리고 WebM으로 저장될 수 있음)
    const mime = ["video/mp4;codecs=avc1", "video/webm;codecs=vp9", "video/webm"].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
    if (!mime) throw new Error("이 브라우저는 영상 저장을 지원하지 않습니다. 최신 크롬이나 엣지에서 열어 주세요.");
    const stream = canvas.captureStream(FPS), rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 }), parts = [];
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    const done = new Promise((r) => (rec.onstop = r));
    rec.start(250);
    const t0 = performance.now();
    await new Promise((resolve) => {
      const tick = () => { const t = (performance.now() - t0) / 1000; renderer.draw(g, t); onProgress?.(t / duration); if (t < duration) requestAnimationFrame(tick); else resolve(); };
      tick();
    });
    rec.stop(); await done;
    const type = mime.split(";")[0];
    return { blob: new Blob(parts, { type }), ext: type === "video/mp4" ? "mp4" : "webm", canvas };
  }

  async function thumbnail(renderer, t) {
    const c = document.createElement("canvas"); c.width = renderer.W; c.height = renderer.H;
    renderer.draw(c.getContext("2d"), t ?? renderer.duration * 0.93);
    return await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.88));
  }

  // 제목·설명·해시태그 기본안 (관리자가 고칠 수 있음)
  function copyText(s, brandName, url) {
    const name = s?.name || brandName || "브랜드", slogan = s?.story?.slogan || "";
    const kw = (s?.identity?.keywords || []).slice(0, 5).map((k) => "#" + String(k).replace(/\s+/g, ""));
    return {
      title: `${name}${slogan ? " | " + slogan : ""}`.slice(0, 95),
      description: [slogan, (s?.story?.story || "").split(/\n\s*\n/)[0], "", `👉 ${name} 더 알아보기: ${url}`, "CK Application과 함께 런칭한 브랜드입니다."].filter((x, i) => x || i === 2).join("\n").slice(0, 4500),
      hashtags: [`#${name.replace(/\s+/g, "")}`, ...kw, "#CK쇼핑몰", "#신규브랜드"].join(" "),
    };
  }

  return { FPS, SIZES, prepare, makeRenderer, encode, thumbnail, copyText };
})();
