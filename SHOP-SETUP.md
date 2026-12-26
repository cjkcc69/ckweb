# CK쇼핑몰 설정 가이드 (회원가입 · 로그인 · 카드/간편결제)

사이트 코드는 모두 준비되어 있습니다. 아래 순서대로 **외부 서비스 계정을 만들고 키를 넣기만** 하면 동작합니다.
설정 전에는 상품 목록·장바구니는 보이고, 로그인·결제 화면에는 "준비 중" 안내가 나옵니다.

```
[방문자 브라우저] ──▶ ckapplication.com (Render, 정적 사이트)
        │                     │
        │                     ├─ 로그인/회원정보/주문조회 ──▶ Supabase (DB + 인증 + 서버 함수)
        │                     └─ 결제창 ──────────────────▶ 토스페이먼츠 (카드·네이버페이·카카오페이·삼성페이)
        └─ 결제 승인 확인: Supabase 서버 함수(confirm-payment) ──▶ 토스페이먼츠 승인 API
```

> ⚠ **절대 공개하면 안 되는 키**: Supabase `service_role` 키, 토스페이먼츠 **시크릿 키**, 네이버 **Client Secret**.
> 이 키들은 `assets/config.js`나 GitHub에 넣지 말고 **Supabase → Edge Functions → Secrets** 에만 넣으세요.

---

## 1단계. Supabase 프로젝트 만들기 (무료)

1. https://supabase.com 가입 → **New project**
   - Name: `ckweb` / Region: **Northeast Asia (Seoul)** 권장 / DB 비밀번호는 따로 보관
2. **Project Settings → API** (또는 API Keys)에서 두 값을 복사해 `assets/config.js`에 넣기
   - `Project URL` → `supabaseUrl`
   - `anon public` (또는 `publishable`) 키 → `supabaseAnonKey`
3. **SQL Editor → New query** 에 `supabase/schema.sql` 내용을 전부 붙여 넣고 **Run**
   - 상품·회원·주문 테이블과 보안 규칙(RLS), 판매 상품(잉크 무드 글로이 틴트)이 만들어집니다.
4. **Authentication → URL Configuration**
   - Site URL: `https://ckapplication.com`
   - Redirect URLs 에 추가: `https://ckapplication.com/**`, `https://www.ckapplication.com/**`
5. **Authentication → Sign In / Providers → Email**: 켜져 있는지 확인 (Confirm email 켜 두기 권장)
6. (권장) **Authentication → Emails → SMTP Settings**: Supabase 기본 메일은 시간당 발송 수가 아주 적습니다.
   실제 운영 전에는 Resend·네이버웍스 등 SMTP를 연결하고, 메일 템플릿 문구를 한국어로 바꿔 두세요.

## 2단계. 서버 함수(Edge Functions) 5개 올리기

`supabase/functions/` 폴더의 함수 5개를 올립니다. 이름이 **정확히 같아야** 합니다.

| 함수 이름 | 하는 일 |
|---|---|
| `create-order` | 주문 생성 (DB 가격으로 금액 재계산 → 금액 조작 방지) |
| `confirm-payment` | 토스페이먼츠 결제 승인, 결제 완료 처리, 재고 차감 |
| `lookup-order` | 비회원 주문 조회 (주문번호 + 휴대폰) |
| `naver-login` | 네이버 로그인 연결 |
| `delete-account` | 회원 탈퇴 |

**방법 A – 대시보드 (쉬움)**: **Edge Functions → Deploy a new function → Via Editor**
→ 함수 이름 입력 → 해당 `index.ts` 내용 붙여 넣기 → Deploy.
배포 후 각 함수의 **Details/Settings 에서 "Enforce JWT verification"(JWT 검증)을 끄세요.** (함수가 직접 로그인 확인을 합니다)

**방법 B – 명령어 (PC에 Node.js 필요)**
```powershell
cd D:\ckaWeb
npx supabase login
npx supabase link --project-ref <프로젝트ID>     # Project Settings 에 있는 ID
npx supabase functions deploy                    # supabase/config.toml 설정(JWT 검증 끔)이 자동 적용
```

**비밀값 넣기**: **Edge Functions → Secrets** (또는 `npx supabase secrets set 이름=값`)

| 이름 | 값 |
|---|---|
| `TOSS_SECRET_KEY` | 토스페이먼츠 **시크릿 키** (3단계) |
| `NAVER_CLIENT_ID` | 네이버 Client ID (6단계) |
| `NAVER_CLIENT_SECRET` | 네이버 Client Secret (6단계) |

## 3단계. 토스페이먼츠 (카드 · 네이버페이 · 카카오페이 · 삼성페이)

1. https://www.tosspayments.com 가입 → 상점관리자 로그인
   - **계약 전에도 테스트 키가 바로 나옵니다.** 개발자센터 → API 키 → **결제위젯 연동 키**
2. 테스트부터:
   - 클라이언트 키(`test_gck_...`) → `assets/config.js` 의 `tossClientKey`
   - 시크릿 키(`test_gsk_...`) → Supabase Secrets 의 `TOSS_SECRET_KEY`
   - ⚠ 클라이언트 키와 시크릿 키는 **같은 화면의 한 쌍**이어야 결제 승인이 됩니다.
   - 테스트 결제는 실제 돈이 나가지 않습니다. 개발자센터 → 테스트 결제내역에서 확인.
3. **전자결제 신청(계약)**: 사업자등록증, 서비스 URL(https://ckapplication.com), 통신판매업 신고번호 준비.
   - 이용약관·개인정보처리방침·환불 규정·사업자 정보가 사이트에 보여야 심사가 수월합니다 (이미 반영됨).
   - 네이버페이·카카오페이·삼성페이 등 간편결제는 **토스페이먼츠를 통해 추가 신청**합니다 (각 사와 따로 계약 불필요).
4. 상점관리자 → **결제위젯 → 결제 UI 설정**에서 카드, 네이버페이, 카카오페이, 삼성페이를 켜기.
   - **가상계좌는 꺼 두세요.** (입금 알림 웹훅이 아직 연결되어 있지 않습니다)
   - 테스트 환경에서는 일부 간편결제가 표시되지 않을 수 있습니다.
5. 계약 완료 후 **라이브 키(`live_gck_` / `live_gsk_`)**로 두 곳 모두 교체 → 실제 결제 시작.

## 4단계. 카카오 로그인

1. https://developers.kakao.com → 내 애플리케이션 → 애플리케이션 추가
2. **카카오 로그인** 활성화 → Redirect URI:
   `https://<프로젝트ID>.supabase.co/auth/v1/callback`
3. **동의항목**: 닉네임(필수), **카카오계정(이메일)** – 이메일은 **비즈 앱 전환**(사업자 정보 등록)이 필요할 수 있습니다.
4. **앱 키 → REST API 키**, **보안 → Client Secret** 생성
5. Supabase → **Authentication → Sign In / Providers → Kakao** 켜고 REST API 키(Client ID)와 Client Secret 입력

## 5단계. 구글 로그인

1. https://console.cloud.google.com → 프로젝트 생성 → **OAuth 동의 화면**(외부) 작성
2. **사용자 인증 정보 → OAuth 클라이언트 ID → 웹 애플리케이션**
   - 승인된 리디렉션 URI: `https://<프로젝트ID>.supabase.co/auth/v1/callback`
3. Supabase → **Providers → Google** 켜고 Client ID / Client Secret 입력

## 6단계. 네이버 로그인

1. https://developers.naver.com → Application → 애플리케이션 등록 → API: **네이버 로그인**
2. 제공 정보: **이메일 주소(필수)**, 이름, 휴대전화번호
3. 환경: PC 웹 / 서비스 URL `https://ckapplication.com` / Callback URL **`https://ckapplication.com/naver-callback.html`**
4. Client ID → `assets/config.js` 의 `naverClientId`, Client ID·Secret → Supabase Secrets (2단계 표)
5. 개발 중에는 등록한 **멤버 계정만** 로그인됩니다. 모두가 쓰려면 네이버 **검수 요청**이 필요합니다.

## 7단계. 반영 · 확인

```powershell
cd D:\ckaWeb
git pull
# assets/config.js 수정 후
git add assets/config.js
git commit -m "Supabase·토스페이먼츠 키 설정"
git push
```
배포 후 확인 순서: 회원가입(이메일 인증) → 로그인 → 상품 담기 → 결제(테스트 키) → 마이페이지 주문 내역 → 로그아웃 후 비회원 주문 → 비회원 주문조회.

---

## 운영 방법

| 하고 싶은 일 | 하는 곳 |
|---|---|
| 새 주문 확인 | Supabase → **Table Editor → orders** (status = `paid`). `web3formsKey`를 넣으면 새 주문 알림 메일도 옵니다. |
| 배송 처리 | orders 행에서 `status` 를 `shipped`, `tracking_no` 에 송장번호 입력 → 고객 마이페이지·주문조회에 표시 |
| 배송 완료 | `status` 를 `delivered` 로 |
| 주문 취소·환불 | 토스페이먼츠 상점관리자에서 **결제 취소** → orders `status` 를 `cancelled` 로 |
| 상품 가격·재고·숨김 | Supabase → **Table Editor → products** (`price`, `sale_price`, `stock`, `is_active`) |
| 상품 추가 | products 에 행 추가. 사진은 `images/products/` 폴더에 넣고 push → `image` 칸에 경로 입력 |
| 회원 목록 | Supabase → **Authentication → Users**, 상세 정보는 Table Editor → profiles |
| 배송비 변경 | `assets/config.js` 와 `supabase/functions/create-order/index.ts` **두 곳 모두** 수정 |

Supabase 연결 전에는 `assets/products-ink-mood.js` 같은 상품 파일의 내용이 몰에 표시됩니다. 연결 후에는 상품을 Supabase에서 관리합니다.
상품 상세의 "상품정보 제공 고시" 공통 항목(사용기한, 제조업자, 주의사항 등)은 `assets/products.js` 의 `PRODUCT_COMMON_INFO` 에서 고칩니다.

## 법적으로 확인할 것

- `privacy.html` 의 **국외 이전** 표에 실제 Supabase 서버 지역을 적고, 택배사 이름을 넣으세요.
- 화장품 상세 설명에 의약품처럼 보이는 효능(치료, 재생, 염증 완화 등)을 쓰지 마세요. 미백·주름·자외선차단 표현은 식약처 기능성 심사를 받은 제품만 가능합니다.
- 실제 판매 상품은 **화장품책임판매업 등록** 업체의 제품이어야 합니다.

---

# 판매자 입점 · 브랜드 런칭 운영

## 구조
```
판매자 가입(seller-signup.html) → 관리자 승인(admin.html › 판매자)
  → 판매자가 브랜드 런칭 신청: 제품명·사진·설명(seller.html)
  → 관리자: ‘브랜드 페이지 자동 생성’ → 문구·색·사진 다듬기 → 공개 (brand.html?b=주소)
  → (입점 판매 희망 시) 관리자: ‘입점 상품 등록’ → CK쇼핑몰에 판매자 상품으로 노출
  → 주문: 관리자 주문 탭에서 상태·송장 관리, 판매자는 판매자 센터 ‘판매 내역’에서 배송지 확인
  → 정산: 관리자 › 정산 탭에서 기간별 판매액·수수료·지급액 확인
```

## 1. 데이터베이스 반영
`supabase/schema.sql` 을 SQL Editor 에서 다시 **Run** 하세요. (기존 데이터는 유지되고 판매자·브랜드 테이블, 사진 저장소 `brand-media` 가 추가됩니다)

## 2. 관리자 지정 (필수)
관리자로 쓸 계정으로 사이트에 먼저 회원가입한 뒤, SQL Editor 에서:
```sql
insert into public.admins (user_id)
select id from auth.users where email = '관리자이메일@example.com';
```
그 계정으로 로그인하면 마이페이지에 **관리자 페이지** 버튼이 생깁니다. (주소: `/admin.html`)

## 3. 관리자 페이지 탭
| 탭 | 하는 일 |
|---|---|
| 판매자 | 입점 신청 확인 → 상태(승인/반려/정지), 수수료율, 반려 사유, 메모 |
| 브랜드 신청 | 사진·설명 확인, 상태 변경, 판매자에게 안내 메시지, **✨ 브랜드 페이지 자동 생성**, **입점 상품 등록** |
| 브랜드 페이지 | 브랜드명·한 줄 카피·이야기·메인/포인트 색·대표 이미지·로고·갤러리·핵심 포인트·상세 섹션·링크 편집, 공개 여부 |
| 상품 | CK 직접 상품과 입점 상품 등록·수정 (판매자 연결 시 상품 화면에 판매자 정보·중개 고지 자동 표시) |
| 주문 | 결제 완료 주문의 상태(배송 중/완료/취소)와 송장번호 |
| 정산 | 기간별 판매자 판매액 · 수수료 · 지급액 · 정산 계좌 |

## 4. 입점 판매 전에 꼭 확인할 것
- **결제·정산 계약**: 다른 판매자의 상품 대금을 CK 계정으로 받아 나눠 주는 구조는 일반 결제 계약만으로는 안 될 수 있습니다.
  토스페이먼츠에 **오픈마켓(입점형) 운영**임을 알리고 **지급대행(정산) 서비스** 등 맞는 계약을 상담받으세요.
- **통신판매중개자 고지**: 사이트 하단과 입점 상품 화면에 이미 표시됩니다. 입점 상품을 등록할 때 판매자의 통신판매업 신고번호가 있어야 저장됩니다.
- **약관**: `seller-terms.html`(판매자 입점 약관), `terms.html` 제16조의2, `privacy.html`(판매자 정보 수집·구매자 정보 제3자 제공)을 실제 조건(수수료, 정산 주기 등)에 맞게 고치세요.
- 판매자 신청·브랜드 신청이 들어오면 `web3formsKey` 로 설정한 메일로 알림이 옵니다.

---

# 브랜드 CI 스튜디오 (AI 브랜드 만들기)

입점 판매자가 **판매자 센터 → 브랜드 CI 스튜디오**에서 인터뷰에 답하면 AI(Google Gemini)가
브랜드 이름 · 정체성 · 스토리와 슬로건 · 톤 앤 보이스 · 컬러와 서체 · 로고 시안(SVG)을 제안합니다.
판매자가 고르고 다듬어 **검토 요청** → 관리자가 `brand-studio.html` 에서 다듬어 **확정** → **브랜드 페이지에 적용**.

## 1. Gemini API 키 발급 (무료 사용량 있음)
1. https://aistudio.google.com 에 구글 계정으로 로그인 → **Get API key → API 키 만들기**
2. Supabase → **Edge Functions → Secrets** 에 추가
   - `GEMINI_API_KEY` = 발급받은 키 (사이트 코드나 GitHub에 넣지 마세요)
   - (선택) `GEMINI_MODEL` — 비워 두면 `gemini-flash-latest`(최신 Flash 모델 자동 사용)
3. 무료 사용량을 넘기면 오류가 납니다. 판매자가 많아지면 AI Studio 에서 결제(유료 등급)를 켜세요.

## 2. 사용 한도 · 운영
| 항목 | 내용 |
|---|---|
| 판매자 사용 한도 | 브랜드 CI 1개당 AI 생성 30회 (실패하면 차감되지 않음), 판매자당 CI 5개 |
| 한도 늘리기 | 스튜디오 상단 관리자 패널 → ‘AI 생성 한도’ 수정 |
| 관리자 | AI 생성 횟수 차감 없음, 검토 요청 후에도 수정 가능 |
| 검토 요청 알림 | `web3formsKey` 메일로 옵니다. 관리자 페이지 **브랜드 CI** 탭에도 숫자로 표시 |
| 다시 열기 | 상태를 ‘작성 중’으로 바꾸고 안내 문구를 적으면 판매자가 다시 고칠 수 있음 |
| 가이드북 | `brand-guide.html?id=…` — 판매자·관리자만 보임, ‘PDF로 저장’으로 파일 저장 |
| 로고 파일 | SVG(서체 포함)·PNG 다운로드. 서체는 상업적 무료인 구글 폰트만 사용 |

## 3. 꼭 알아 둘 점
- AI가 만든 이름·로고도 **기존 상표와 겹칠 수 있습니다.** 검토 요청 전 키프리스(KIPRIS) 확인 체크가 필수이며, 확정 후 상표 출원을 안내하세요.
- AI 결과물은 저작권 보호가 제한될 수 있습니다. 중요한 브랜드는 디자이너가 최종 로고를 다듬는 것을 권장합니다.
- 브랜드 스토리에 사실이 아닌 효능·수상·인증이 들어가지 않았는지 확정 전에 꼭 확인하세요 (표시광고법).

---

# 브랜드 홍보 영상 (유튜브 · 틱톡)

관리자 **영상** 탭 → **새 영상 만들기**(`video-studio.html`)에서 브랜드 CI로 15~30초 영상(MP4, 세로 9:16 · 정사각 · 가로)을 만들고,
유튜브·틱톡에 올린 뒤 링크를 붙여 넣고 **사이트에 공개**를 켜면 **브랜드 런칭 페이지 → 브랜드 영상**에 썸네일과 함께 보입니다.
영상에는 음악이 없습니다. 각 앱에서 올릴 때 플랫폼이 제공하는 음원을 붙이세요. (최신 크롬·엣지에서 MP4로 저장됩니다)

## 반자동 (지금 바로)
1. 영상 탭에서 **영상 받기** → 유튜브(쇼츠)·틱톡 앱에서 직접 업로드
2. 올린 영상 주소를 **유튜브 링크 / 틱톡 링크** 칸에 붙여 넣고 저장 → **사이트에 공개** 체크

## 자동 업로드 (선택 — 각 회사 앱 심사 필요)
심사를 통과하기 전에는 유튜브는 업로드한 영상이 **비공개로 잠기고**, 틱톡은 **비공개 계정 · 나만 보기**로만 올라갑니다.

**유튜브**
1. 구글 클라우드(구글 로그인에 쓴 프로젝트) → **API 및 서비스 → 라이브러리 → YouTube Data API v3 사용**
2. 구글 로그인용 OAuth 클라이언트의 **승인된 리디렉션 URI**에 추가:
   `https://qsmnnwvfjrmfejknymae.supabase.co/functions/v1/social/callback/youtube`
3. Supabase Secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (구글 로그인에 넣은 값과 같음)
4. 동의 화면(데이터 액세스)에 `youtube.upload` 범위 추가 → 관리자 영상 탭 **계정 연결**
5. 공개 업로드가 필요하면 YouTube API Services 감사(Audit) 양식 제출

**틱톡**
1. developers.tiktok.com → 앱 만들기 → **Login Kit**, **Content Posting API(Direct Post 켜기)** 추가, 범위 `user.info.basic`, `video.publish`
2. Redirect URI: `https://qsmnnwvfjrmfejknymae.supabase.co/functions/v1/social/callback/tiktok`
3. Supabase Secrets: `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` → 관리자 영상 탭 **계정 연결**
4. 앱 심사 후 Content Posting API 감사 신청 (게시 화면은 틱톡 요구사항에 맞춰 만들어 두었습니다)

계정 토큰은 `social_accounts` 테이블에 저장되며, 사이트(관리자 포함)에서는 읽을 수 없고 서버 함수만 사용합니다.

---

# 투 트랙 콘텐츠 스튜디오 (AI 필름 + 실사 숏폼)

관리자 **영상** 탭 → **콘텐츠 스튜디오** (`content-studio.html`)

| 트랙 | 흐름 |
|---|---|
| **AI 필름** (고급·상상력) | 브랜드 선택 → AI가 콘셉트·장면 연출 작성(제미나이) → 제품 참고 사진 선택 → 장면별 생성(Gemini Omni Flash, 360p 시안 → 1080p 고화질) → 대화로 수정 → 장면 고르기 → 자막·마지막 화면 붙여 MP4 |
| **실사 숏폼** (재미) | AI가 재미있는 아이디어·대본 5개 제안 → 콘텐츠로 추가 → 휴대폰으로 촬영 → 촬영본 올리기 → 자막(대본으로 미리 채움)·로고·마지막 화면 → MP4 (원래 소리 유지) |
| 공통 | 달력(업로드 예정일), 추적 링크 `ckapplication.com/go/?코드`(클릭 → 30일 안 주문까지 집계), 금지 표현 경고 |

완성된 영상은 **영상 탭**으로 저장되어, 기존처럼 유튜브·틱톡에 올리고 브랜드 런칭 페이지에 공개합니다.

## 준비
1. **AI 필름**: Google AI Studio에서 **결제(유료 등급)** 를 켜야 합니다 (AI 영상은 무료 사용량 없음). 같은 `GEMINI_API_KEY`를 사용합니다.
2. **(선택) 다른 영상 모델 — fal.ai**: Kling, Wan 등을 한 키로 씁니다.
   - fal.ai 가입 → 결제 수단 등록(사용한 만큼만 청구) → Dashboard → **API Keys**에서 키 만들기
   - Supabase → Edge Functions → **Secrets**에 `FAL_KEY` = 그 키 (사이트 코드나 GitHub에 넣지 마세요)
   - 키가 없으면 fal 모델은 목록에 "(키 미설정)"으로 보이고 만들 수 없습니다. Gemini만 써도 됩니다.
3. **모델·단가·월 예산**: 콘텐츠 스튜디오 → 설정.
   - 월 예산 상한 기본 **$30** (모든 모델 합계). 넘으면 생성이 자동으로 멈춥니다.
   - 모델 표에서 켜기/끄기, 이름·메모, **해상도별 초당 단가**를 고칩니다. 2026년 12월 정가로 넣어 두었습니다.
     | 모델 | 연결 | 초당 단가 | 쓰임 |
     |---|---|---|---|
     | Gemini Omni 1.2 Flash (기본) | Gemini 키 | 360p $0.024 · 720p $0.0745 · 1080p $0.1093 · 4K $0.2136 | 제품 사진 3장 참고, 대화로 수정 |
     | Wan 2.5 | FAL_KEY | 480p $0.05 · 720p $0.10 · 1080p $0.15 (5/10초) | 저렴한 시안 |
     | Kling 2.5 Turbo Pro | FAL_KEY | $0.07 (5/10초) | 자연스러운 움직임 |
     | Gemini Omni 1.1 Flash (꺼짐) | Gemini 키 | 360p $0.03 · 720p $0.10 · 1080p $0.15 · 4K $0.30 | 이전 버전 |
   - 새 fal 모델 추가: 설정 → "고급: 모델 추가·삭제 (JSON)"에 fal 모델 페이지의 Endpoint ID를 넣습니다.
   - 요금은 자주 바뀝니다. 실제 청구액은 AI Studio / fal 대시보드에서 확인하세요.
   - 장면마다 **모델 · 해상도 · 길이**를 고르고, 버튼에 예상 비용이 표시됩니다. 추천 흐름: 싼 모델·저해상도로 시안 → 마음에 드는 장면만 고화질로.
   - fal 모델은 제품 사진을 **첫 화면**으로 써서 영상을 만듭니다 (화면 비율은 사진을 따름). 대화로 수정은 Gemini 모델만 됩니다.
4. **AI 연출팀 (장면이 바뀌어도 같은 인물·장소 유지)** — AI 필름 화면에서 순서대로:
   1. **작품 설정집 만들기 (AI)**: 등장인물 외모·옷차림, 장소, 화면 톤(스타일·조명·색감·렌즈)을 영어 고정 묘사로 정리하고, 장면별 등장인물·키프레임 구도·장면 전환(컷/이어짐)을 설계합니다. 직접 고칠 수 있습니다.
   2. **기준 이미지**: 캐릭터 시트(정면·측면·전신)와 장소 이미지를 만들고 마음에 드는 것을 **승인**합니다. "수정본 만들기"로 승인한 이미지를 조금씩 고칠 수 있습니다.
   3. **키프레임**: 장면마다 첫 화면 정지 이미지를 만들어 승인합니다. 영상에 돈을 쓰기 전에 구도를 확인하는 단계입니다.
   4. **영상 만들기**: 설정집 문장이 모든 장면에 그대로 들어가고, Gemini Omni는 캐릭터 시트·장소·제품·키프레임을 역할 태그로 참고합니다. Wan·Kling은 승인한 키프레임을 첫 화면으로 씁니다. "최종 지시문 미리보기"에서 실제로 보내는 내용을 확인할 수 있습니다.
   - 이미지 모델은 같은 `GEMINI_API_KEY`를 쓰며 기본 **Nano Banana 2.1** (1K 한 장 $0.0336). 설정에서 바꿀 수 있고, 이미지 비용도 월 예산 상한에 포함됩니다.
5. 영상 만들기·합치기는 **최신 크롬·엣지**에서 하세요 (MP4 + AAC 소리).

## 주의
- AI 영상에는 보이지 않는 SynthID 워터마크가 들어갑니다. 업로드할 때 **AI 생성 표시**를 켜 두세요(기본으로 체크됨).
- 실존 인물·유명인과 닮은 인물, 제품에 없는 효과는 만들지 않도록 지시문에 넣어 두었습니다. 그래도 결과물은 꼭 직접 확인하세요.
- 재미있는 실사 영상도 법적으로는 광고입니다. 경고(⚠)가 뜬 표현은 고쳐서 쓰세요.
