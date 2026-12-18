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
    company: "상호명",
    ceo: "대표자명",
    regNo: "000-00-00000",          // 사업자등록번호
    mailOrderNo: "제0000-서울OO-0000호", // 통신판매업 신고번호
    address: "사업장 주소",
    phone: "000-0000-0000",
  },
};
