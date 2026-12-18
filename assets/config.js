/* =========================================================
   CK Application 사이트 설정
   이 파일만 고치면 사이트 전체에 반영됩니다.
   ========================================================= */
window.SITE = {
  name: "CK Application",
  email: "info@ckapplication.com",

  // 문의/주문 메일 받기: https://web3forms.com 에서 info@ckapplication.com 으로
  // Access Key를 발급받아 아래 따옴표 안에 붙여 넣으세요.
  web3formsKey: "",

  // 무통장입금 계좌 (실제 계좌로 바꾸세요)
  bank: {
    name: "OO은행",
    account: "000-000000-00-000",
    holder: "예금주명",
  },

  // 배송비 정책
  shippingFee: 3000,
  freeShippingOver: 30000,

  // 사업자 정보 (전자상거래법상 쇼핑몰 화면에 표시해야 하는 항목입니다. 실제 정보로 바꾸세요)
  business: {
    company: "씨케이어플리케이션",
    ceo: "최장권",
    regNo: "740-05-01645",          // 사업자등록번호
    mailOrderNo: "2023-경기평택-0295", // 통신판매업 신고번호
    address: "경기도 평택시 비전2로 79 511호",
    phone: "070-7543-1241",
  },
};
