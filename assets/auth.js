/* =========================================================
   로그인 공통 (로그인·회원가입 페이지에서 사용)
   카카오·구글: Supabase 기본 소셜 로그인
   네이버: naver-callback.html + 서버 함수(naver-login)
   ========================================================= */
window.CKAuth = (function () {
  const params = new URLSearchParams(location.search);
  // 로그인 후 돌아갈 페이지 (같은 사이트 안의 .html 만 허용)
  const rawNext = params.get("next") || "mypage.html";
  const next = /^[a-z0-9\-]+\.html(\?[^#]*)?$/i.test(rawNext) ? rawNext : "mypage.html";

  async function social(provider) {
    if (!CK.sb) throw new Error("로그인 서버(Supabase)가 아직 설정되지 않았습니다.");
    if (provider === "naver") {
      if (!SITE.naverClientId) throw new Error("네이버 로그인이 아직 설정되지 않았습니다.");
      const state = crypto.getRandomValues(new Uint32Array(4)).join("");
      sessionStorage.setItem("ck_naver_state", state);
      sessionStorage.setItem("ck_login_next", next);
      const u = new URL("https://nid.naver.com/oauth2.0/authorize");
      u.search = new URLSearchParams({
        response_type: "code", client_id: SITE.naverClientId, state,
        redirect_uri: location.origin + "/naver-callback.html",
      }).toString();
      location.href = u.toString();
      return;
    }
    const { error } = await CK.sb.auth.signInWithOAuth({
      provider, // "kakao" | "google"
      options: { redirectTo: location.origin + "/" + next },
    });
    if (error) throw error;
  }

  function socialButtons(label) {
    return `
      <div class="social">
        <button type="button" class="kakao" data-provider="kakao"><span class="mark">K</span>카카오로 ${label}</button>
        <button type="button" class="naver" data-provider="naver"><span class="mark">N</span>네이버로 ${label}</button>
        <button type="button" class="google" data-provider="google">
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
          Google로 ${label}
        </button>
      </div>`;
  }

  function bindSocial(container, msgEl) {
    container.addEventListener("click", async (e) => {
      const b = e.target.closest("button[data-provider]");
      if (!b) return;
      msgEl.className = "form-msg";
      msgEl.textContent = "";
      try { await social(b.dataset.provider); }
      catch (err) { msgEl.className = "form-msg err"; msgEl.textContent = err.message; }
    });
  }

  // 자주 나오는 Supabase 오류 메시지를 한국어로
  function ko(err) {
    const m = String(err?.message || err || "");
    if (/Invalid login credentials/i.test(m)) return "이메일 또는 비밀번호가 올바르지 않습니다.";
    if (/Email not confirmed/i.test(m)) return "이메일 인증이 아직 완료되지 않았습니다. 받은편지함의 인증 메일을 확인해 주세요.";
    if (/already registered|already been registered/i.test(m)) return "이미 가입된 이메일입니다. 로그인하거나 비밀번호 찾기를 이용해 주세요.";
    if (/Password should be at least/i.test(m)) return "비밀번호는 8자 이상으로 입력해 주세요.";
    if (/rate limit|too many/i.test(m)) return "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.";
    return m || "처리 중 오류가 발생했습니다.";
  }

  return { next, social, socialButtons, bindSocial, ko };
})();
