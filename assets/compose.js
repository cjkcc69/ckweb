/* =========================================================
   영상 합치기 — AI 장면들 또는 휴대폰 촬영본에 자막·브랜드 로고·마지막 화면을
   얹고, 원래 소리까지 살려서 MP4 하나로 만듭니다. (WebCodecs + mp4-muxer)
   필요: assets/vendor/mp4-muxer.js, assets/ci.js, assets/video.js(브랜드 준비)
   ========================================================= */
window.CKCompose = (function () {
  const FPS = 30, SR = 48000;
  const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, 3));
  const hexA = (hex, a) => { const n = parseInt((hex || "#000000").slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

  function supported() { return !!(window.VideoEncoder && window.Mp4Muxer); }

  function loadVideo(src) {
    return new Promise((ok, bad) => {
      const v = document.createElement("video");
      v.crossOrigin = "anonymous"; v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = src;
      v.onloadeddata = () => ok(v);
      v.onerror = () => bad(new Error("영상을 불러오지 못했습니다: " + src.slice(0, 60)));
    });
  }
  function seek(v, t) {
    return new Promise((ok) => {
      const target = Math.max(0, Math.min(v.duration - 0.001, t));
      if (Math.abs(v.currentTime - target) < 0.0005 && v.readyState >= 2) return ok();
      const done = () => { v.removeEventListener("seeked", done); ok(); };
      v.addEventListener("seeked", done); v.currentTime = target;
    });
  }
  async function decodeAudio(src) {
    try {
      const buf = await (await fetch(src)).arrayBuffer();
      const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR });
      const ab = await ctx.decodeAudioData(buf);
      ctx.close();
      return ab;
    } catch (e) { return null; }                       // 소리 없는 영상
  }

  function cover(g, v, W, H) {
    const vw = v.videoWidth || W, vh = v.videoHeight || H, r = Math.max(W / vw, H / vh);
    g.drawImage(v, (W - vw * r) / 2, (H - vh * r) / 2, vw * r, vh * r);
  }
  function wrap(g, text, maxW) {
    const out = []; let line = "";
    for (const ch of String(text)) {
      if (ch === "\n") { out.push(line); line = ""; continue; }
      if (g.measureText(line + ch).width > maxW && line) {
        const sp = line.lastIndexOf(" ");
        if (sp > line.length * 0.5) { out.push(line.slice(0, sp)); line = line.slice(sp + 1) + ch; } else { out.push(line); line = ch; }
      } else line += ch;
    }
    if (line) out.push(line);
    return out.map((l) => l.trim()).filter(Boolean);
  }
  // 자막: 화면 아래쪽(플랫폼 버튼에 가리지 않게 약간 위), 반투명 상자 + 굵은 글씨
  function caption(g, text, W, H, b, style, alpha) {
    const M = Math.min(W, H), size = M * (style === "big" ? 0.072 : 0.056);
    g.save(); g.globalAlpha = alpha;
    g.font = `800 ${size}px "${b.bf}", "Noto Sans KR", sans-serif`; g.textAlign = "center"; g.textBaseline = "middle";
    const lines = wrap(g, text, W * 0.82).slice(0, 3), lh = size * 1.32, h = lines.length * lh + size * 0.7;
    const y0 = H * (H > W ? 0.74 : 0.82) - h / 2;
    const w = Math.max(...lines.map((l) => g.measureText(l).width)) + size * 1.1;
    if (style !== "outline") { g.fillStyle = "rgba(0,0,0,0.55)"; g.beginPath(); g.roundRect(W / 2 - w / 2, y0, w, h, size * 0.35); g.fill(); }
    lines.forEach((l, i) => {
      const y = y0 + size * 0.35 + lh * (i + 0.5);
      if (style === "outline") { g.lineWidth = size * 0.16; g.strokeStyle = "rgba(0,0,0,0.85)"; g.lineJoin = "round"; g.strokeText(l, W / 2, y); }
      g.fillStyle = style === "brand" ? b.pal.light : "#fff"; g.fillText(l, W / 2, y);
    });
    g.restore();
  }
  function endcard(g, t, len, W, H, b, opt) {
    const P = t / len, M = Math.min(W, H), port = H > W;
    const grd = g.createLinearGradient(0, 0, W, H); grd.addColorStop(0, b.pal.primary); grd.addColorStop(1, b.pal.accent);
    g.fillStyle = grd; g.fillRect(0, 0, W, H);
    const a = ease(P * 3);
    if (b.logoW) {
      const r = Math.min((W * 0.6) / b.logoW.width, (H * (port ? 0.2 : 0.28)) / b.logoW.height) * (0.9 + 0.1 * a);
      g.save(); g.globalAlpha = a; g.drawImage(b.logoW, W / 2 - (b.logoW.width * r) / 2, H * (port ? 0.36 : 0.32) - (b.logoW.height * r) / 2, b.logoW.width * r, b.logoW.height * r); g.restore();
    } else {
      g.save(); g.globalAlpha = a; g.fillStyle = "#fff"; g.textAlign = "center"; g.textBaseline = "middle"; g.font = `800 ${M * 0.12}px "${b.hf}", sans-serif`; g.fillText(b.name, W / 2, H * 0.36); g.restore();
    }
    const line = opt.endCaption || b.slogan;
    g.save(); g.globalAlpha = ease((P - 0.12) * 3); g.fillStyle = "#fff"; g.textAlign = "center"; g.textBaseline = "middle";
    g.font = `700 ${M * 0.05}px "${b.bf}", sans-serif`;
    wrap(g, line || "", W * 0.84).slice(0, 2).forEach((l, i) => g.fillText(l, W / 2, H * (port ? 0.53 : 0.58) + i * M * 0.065));
    const bb = ease((P - 0.25) * 3); g.globalAlpha = bb;
    g.font = `800 ${M * 0.042}px "${b.bf}", sans-serif`;
    const cta = b.cta, bw = g.measureText(cta).width + M * 0.12, bh = M * 0.1, by = H * (port ? 0.68 : 0.76);
    g.fillStyle = "#fff"; g.beginPath(); g.roundRect(W / 2 - bw / 2, by - bh / 2, bw, bh, bh / 2); g.fill();
    g.fillStyle = b.pal.primary; g.fillText(cta, W / 2, by);
    g.fillStyle = "rgba(255,255,255,0.9)"; g.font = `600 ${M * 0.036}px "${b.bf}", sans-serif`; g.fillText(b.url, W / 2, H * (port ? 0.77 : 0.88));
    g.restore();
  }

  async function pickCodec(W, H) {
    for (const codec of ["avc1.640028", "avc1.4d0028", "avc1.42002a"]) {
      const cfg = { codec, width: W, height: H, bitrate: 9_000_000, framerate: FPS, avc: { format: "avc" } };
      try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch (e) { /* 다음 */ }
    }
    throw new Error("이 브라우저는 MP4 저장을 지원하지 않습니다. 최신 크롬이나 엣지에서 열어 주세요.");
  }
  async function pickAudio() {
    if (!window.AudioEncoder) return null;
    for (const [codec, mux] of [["mp4a.40.2", "aac"], ["opus", "opus"]]) {
      const cfg = { codec, sampleRate: SR, numberOfChannels: 2, bitrate: 160_000 };
      try { if ((await AudioEncoder.isConfigSupported(cfg)).supported) return { cfg, mux }; } catch (e) { /* 다음 */ }
    }
    return null;
  }

  /**
   * segments: [{ kind:"video", src, trim:[start,end]?, captions:[{t0,t1,text}] }, { kind:"endcard", seconds }]
   * brand: CKVideo.prepare() 결과 (pal, hf, bf, logoW, name, slogan, cta, url)
   * opt: { format:"9:16"|"16:9", captionStyle:"box"|"outline"|"brand"|"big", cornerLogo, endCaption, fade, onProgress }
   */
  async function render(segments, brand, opt = {}) {
    if (!supported()) throw new Error("이 브라우저는 영상 저장을 지원하지 않습니다. 최신 크롬이나 엣지에서 열어 주세요.");
    const [W, H] = opt.format === "16:9" ? [1920, 1080] : [1080, 1920];
    const prog = (p, msg) => opt.onProgress?.(p, msg);
    prog(0, "영상 불러오는 중…");
    // 1) 구간 준비
    const segs = [];
    let t = 0;
    for (const s of segments) {
      if (s.kind === "video") {
        const v = await loadVideo(s.src);
        const a = Math.max(0, s.trim?.[0] || 0), e = Math.min(v.duration, s.trim?.[1] || v.duration);
        if (e - a < 0.3) continue;
        segs.push({ ...s, v, a, len: e - a, start: t, audio: await decodeAudio(s.src) }); t += e - a;
      } else if (s.kind === "endcard") { const len = Math.max(1.5, Math.min(6, s.seconds || 3)); segs.push({ ...s, len, start: t }); t += len; }
    }
    if (!segs.length) throw new Error("합칠 영상이 없습니다.");
    const total = t;
    // 2) 소리 합치기
    prog(0.03, "소리 합치는 중…");
    let mixed = null;
    if (segs.some((s) => s.audio)) {
      const off = new OfflineAudioContext(2, Math.ceil(total * SR), SR);
      for (const s of segs) {
        if (!s.audio) continue;
        const src = off.createBufferSource(); src.buffer = s.audio;
        const gain = off.createGain(); src.connect(gain); gain.connect(off.destination);
        const fade = Math.min(0.15, s.len / 4);                          // 이음새 딸깍 소리 방지
        gain.gain.setValueAtTime(0, s.start); gain.gain.linearRampToValueAtTime(1, s.start + fade);
        gain.gain.setValueAtTime(1, s.start + s.len - fade); gain.gain.linearRampToValueAtTime(0, s.start + s.len);
        src.start(s.start, s.a, s.len);
      }
      mixed = await off.startRendering();
    }
    // 3) 인코더
    const vcfg = await pickCodec(W, H);
    const acfg = mixed ? await pickAudio() : null;
    const muxer = new Mp4Muxer.Muxer({
      target: new Mp4Muxer.ArrayBufferTarget(), fastStart: "in-memory",
      video: { codec: "avc", width: W, height: H, frameRate: FPS },
      ...(acfg ? { audio: { codec: acfg.mux, numberOfChannels: 2, sampleRate: SR } } : {}),
    });
    let err = null;
    const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => (err = e) });
    venc.configure(vcfg);
    // 4) 화면 그리기
    const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
    const g = canvas.getContext("2d");
    const frames = Math.round(total * FPS), X = opt.fade === false ? 0 : 0.25;
    let last = null;
    for (let i = 0; i < frames; i++) {
      if (err) throw err;
      const tt = i / FPS, s = segs.find((x) => tt < x.start + x.len) || segs[segs.length - 1], lt = tt - s.start;
      if (s.kind === "video") {
        await seek(s.v, s.a + lt);
        g.fillStyle = "#000"; g.fillRect(0, 0, W, H); cover(g, s.v, W, H);
        if (X && lt < X && last && s !== segs[0]) { g.save(); g.globalAlpha = 1 - lt / X; g.drawImage(last, 0, 0); g.restore(); }
        const cap = (s.captions || []).find((c) => lt >= c.t0 && lt < c.t1);
        if (cap?.text) caption(g, cap.text, W, H, brand, opt.captionStyle || "box", Math.min(1, (lt - cap.t0) / 0.15, (cap.t1 - lt) / 0.15));
        if (opt.cornerLogo && brand.logoW) { const r = (Math.min(W, H) * 0.18) / brand.logoW.width; g.save(); g.globalAlpha = 0.85; g.drawImage(brand.logoW, W - brand.logoW.width * r - W * 0.05, H * 0.05, brand.logoW.width * r, brand.logoW.height * r); g.restore(); }
      } else {
        endcard(g, lt, s.len, W, H, brand, opt);
        if (lt < 0.4 && last) { g.save(); g.globalAlpha = 1 - lt / 0.4; g.drawImage(last, 0, 0); g.restore(); }
      }
      // 다음 구간 전환용으로 각 구간 마지막 화면 보관
      if (tt + 1 / FPS >= s.start + s.len) { last = last || document.createElement("canvas"); last.width = W; last.height = H; last.getContext("2d").drawImage(canvas, 0, 0); }
      const fr = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
      venc.encode(fr, { keyFrame: i % (FPS * 2) === 0 }); fr.close();
      while (venc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 4));
      if (i % 6 === 0) { prog(0.05 + 0.85 * (i / frames), "영상 만드는 중…"); await new Promise((r) => setTimeout(r, 0)); }
    }
    await venc.flush();
    // 5) 소리 넣기
    if (acfg && mixed) {
      prog(0.92, "소리 넣는 중…");
      const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: (e) => (err = e) });
      aenc.configure(acfg.cfg);
      const L = mixed.getChannelData(0), R = mixed.numberOfChannels > 1 ? mixed.getChannelData(1) : L, N = 1024;
      for (let o = 0; o < L.length; o += N) {
        const n = Math.min(N, L.length - o), data = new Float32Array(n * 2);
        data.set(L.subarray(o, o + n), 0); data.set(R.subarray(o, o + n), n);
        const ad = new AudioData({ format: "f32-planar", sampleRate: SR, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((o / SR) * 1e6), data });
        aenc.encode(ad); ad.close();
        if (aenc.encodeQueueSize > 32) await new Promise((r) => setTimeout(r, 2));
      }
      await aenc.flush();
    }
    if (err) throw err;
    muxer.finalize();
    segs.forEach((s) => s.v && (s.v.removeAttribute("src"), s.v.load()));
    prog(1, "완성");
    // 썸네일: 첫 구간 1초 지점
    const thumbCanvas = document.createElement("canvas"); thumbCanvas.width = W; thumbCanvas.height = H;
    return {
      blob: new Blob([muxer.target.buffer], { type: "video/mp4" }), duration: total, width: W, height: H, hasAudio: !!acfg,
      audioWarning: mixed && !acfg ? "이 브라우저는 소리 저장을 지원하지 않아 소리 없이 저장했습니다." : "",
      thumbnail: async () => { const v = segs.find((x) => x.v); if (!v) return null; const vv = await loadVideo(v.src); await seek(vv, Math.min(1, vv.duration / 3)); const gg = thumbCanvas.getContext("2d"); cover(gg, vv, W, H); return await new Promise((ok) => thumbCanvas.toBlob(ok, "image/jpeg", 0.88)); },
    };
  }

  // 대본 대사를 영상 길이에 맞춰 자막 시간으로 나누기 (나중에 직접 고칠 수 있음)
  function spreadCaptions(lines, duration) {
    const L = lines.map((x) => String(x || "").trim()).filter(Boolean);
    if (!L.length) return [];
    const weights = L.map((l) => Math.max(4, l.length)), sum = weights.reduce((a, b) => a + b, 0);
    let t = 0;
    return L.map((text, i) => { const len = (weights[i] / sum) * duration; const c = { t0: +t.toFixed(2), t1: +(t + len).toFixed(2), text }; t += len; return c; });
  }

  return { supported, render, spreadCaptions };
})();
