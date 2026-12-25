/* =========================================================
   CK Application 사이트 설정
   이 파일만 고치면 사이트 전체에 반영됩니다.
   자세한 설정 방법은 SHOP-SETUP.md 를 보세요.
   ========================================================= */
window.SITE = {
  name: "CK Application",
  email: "info@ckapplication.com",

  // ---- Supabase (회원·주문 DB) ----
  // Supabase 대시보드 → Project Settings → API 에서 복사하세요.
  // (anon / publishable 키는 공개되어도 되는 키입니다. service_role 키는 절대 넣지 마세요!)
  supabaseUrl: "https://qsmnnwvfjrmfejknymae.supabase.co",
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFzbW5ud3ZmanJtZmVqa255bWFlIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgwNzY1NzUsImV4cCI6MjExMzY1MjU3NX0.smQTL9rKO6Adt4eZdYsDzYjYKBjmfvxKUg6WWeZms4Y",   // 예: "eyJhbGciOi..." 또는 "sb_publishable_..."

  // ---- 토스페이먼츠 결제위젯 ----
  // 지금 값은 토스페이먼츠 공식 문서용 '테스트' 키입니다 (실제 돈이 나가지 않음).
  // 계약 후 상점관리자 → 개발자센터 → API 키 → '결제위젯 연동 키'의 클라이언트 키로 바꾸세요.
  tossClientKey: "test_gck_docs_Ovk5rk1EwkEbP0W43n07xlzm",

  // ---- 네이버 로그인 ----
  // 네이버 개발자센터(developers.naver.com) 애플리케이션의 Client ID
  naverClientId: "5Lf3m0IFtoSB7aXtyahw",

  // ---- 문의 메일 (Web3Forms) ----
  // https://web3forms.com 에서 info@ckapplication.com 으로 발급받은 Access Key
  // (문의 메일 + 새 주문 알림 메일에 사용)
  web3formsKey: "0a77ee55-f645-4baa-ac91-3b8bacd7c72d",

  // 배송비 정책 (supabase/functions/create-order 의 값과 같게 맞추세요)
  shippingFee: 3000,
  freeShippingOver: 30000,

  // 사업자 정보 (모든 페이지 하단에 표시)
  business: {
    company: "씨케이어플리케이션",
    ceo: "최장권",
    regNo: "740-05-01645",          // 사업자등록번호
    mailOrderNo: "2023-경기평택-0295", // 통신판매업 신고번호
    address: "경기도 평택시 비전2로 79 511호",
    phone: "070-7543-1241",
  },
};
