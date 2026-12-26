-- =========================================================
-- CK 코스메틱 몰 데이터베이스 설정
-- Supabase 대시보드 → SQL Editor → New query 에 전체를 붙여 넣고 Run 하세요.
-- (여러 번 실행해도 안전하도록 작성되어 있습니다)
-- =========================================================

-- 1) 상품 -------------------------------------------------
create table if not exists public.products (
  id           text primary key,                 -- 영문/숫자/하이픈 (예: hydra-toner)
  name         text not null,
  category     text not null default '',
  volume       text not null default '',
  price        integer not null check (price >= 0),        -- 정가
  sale_price   integer check (sale_price is null or sale_price >= 0), -- 할인가 (없으면 비워 둠)
  badge        text not null default '',
  image        text not null default '',
  summary      text not null default '',
  description  jsonb not null default '[]'::jsonb,  -- ["문단1", "문단2"]
  points       jsonb not null default '[]'::jsonb,  -- ["특징1", "특징2"]
  usage        text not null default '',
  ingredients  text not null default '',
  stock        integer not null default 0 check (stock >= 0),
  is_active    boolean not null default true,       -- false 로 바꾸면 몰에서 숨김
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now()
);
-- 브랜드 · 옵션(컬러 등) · 옵션별 전성분 · 상품별 고시정보 (이전 버전 DB에도 안전하게 추가)
alter table public.products add column if not exists brand text not null default '';
alter table public.products add column if not exists option_label text not null default '옵션';
alter table public.products add column if not exists options jsonb not null default '[]'::jsonb;              -- [{"code":"025","name":"힙플딸기"}]
alter table public.products add column if not exists ingredients_by_option jsonb not null default '{}'::jsonb; -- {"025":"정제수,..."}
alter table public.products add column if not exists info jsonb not null default '{}'::jsonb;                 -- {"expiry":..,"maker":..}
-- 뷰티 외 상품(식품·생활용품·반려동물용품)의 상품정보제공고시: [["제품명","..."],["유통기한","..."], ...]
alter table public.products add column if not exists notice jsonb not null default '[]'::jsonb;
alter table public.products enable row level security;
drop policy if exists "누구나 판매중 상품 조회" on public.products;
create policy "누구나 판매중 상품 조회" on public.products
  for select using (is_active);

-- 2) 회원 프로필 -------------------------------------------
create table if not exists public.profiles (
  id               uuid primary key references auth.users (id) on delete cascade,
  name             text not null default '',
  phone            text not null default '',
  zipcode          text not null default '',
  address          text not null default '',
  marketing_agree  boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
alter table public.profiles enable row level security;
drop policy if exists "본인 프로필 조회" on public.profiles;
drop policy if exists "본인 프로필 수정" on public.profiles;
drop policy if exists "본인 프로필 생성" on public.profiles;
create policy "본인 프로필 조회" on public.profiles for select using (auth.uid() = id);
create policy "본인 프로필 수정" on public.profiles for update using (auth.uid() = id) with check (auth.uid() = id);
create policy "본인 프로필 생성" on public.profiles for insert with check (auth.uid() = id);

-- 가입하면 프로필 자동 생성 (이메일 가입 시 입력한 이름/전화, 소셜 로그인 이름)
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, name, phone, marketing_agree)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'name', new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'nickname', ''),
    coalesce(new.raw_user_meta_data->>'phone', ''),
    coalesce((new.raw_user_meta_data->>'marketing_agree')::boolean, false)
  )
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- 3) 주문 -------------------------------------------------
create table if not exists public.orders (
  id              uuid primary key default gen_random_uuid(),
  order_no        text not null unique,             -- 토스페이먼츠 orderId 로 사용
  user_id         uuid references auth.users (id) on delete set null, -- 비회원 주문은 비어 있음
  status          text not null default 'pending'
                  check (status in ('pending','paid','waiting_deposit','failed','cancelled','shipped','delivered')),
  items           jsonb not null,                   -- [{id,name,volume,price,qty}]
  subtotal        integer not null,
  shipping_fee    integer not null,
  total           integer not null,
  orderer_name    text not null,
  orderer_phone   text not null,
  orderer_email   text not null,
  receiver_name   text not null,
  receiver_phone  text not null,
  zipcode         text not null default '',
  address         text not null,
  memo            text not null default '',
  payment_key     text,
  payment_method  text,
  receipt_url     text,
  paid_at         timestamptz,
  tracking_no     text,                             -- 송장번호 (배송 시 직접 입력)
  created_at      timestamptz not null default now()
);
create index if not exists orders_user_id_idx on public.orders (user_id, created_at desc);
alter table public.orders enable row level security;
drop policy if exists "회원 본인 주문 조회" on public.orders;
create policy "회원 본인 주문 조회" on public.orders for select using (auth.uid() = user_id);
-- 주문 생성/결제 확정은 서버 함수(Edge Function)만 할 수 있습니다. (클라이언트 insert/update 정책 없음)

-- 4) 결제 완료 시 재고 차감 (서버 함수에서만 호출) ----------
create or replace function public.decrement_stock(p_id text, p_qty integer)
returns void language sql security definer set search_path = public as $$
  update public.products set stock = greatest(stock - p_qty, 0) where id = p_id;
$$;
revoke execute on function public.decrement_stock(text, integer) from public, anon, authenticated;

-- 5) 상품 등록 (이미 같은 id 가 있으면 건너뜀 → 내용 수정은 Table Editor 에서)
insert into public.products
  (id, brand, name, category, volume, price, sale_price, badge, image, summary, description, points, usage, ingredients, stock, sort_order, option_label, options, ingredients_by_option, info)
values
  ('peripera-ink-mood-glowy-tint', '페리페라', '잉크 무드 글로이 틴트', '뷰티', '4g', 11000, null, 'NEW', 'images/products/glowy-tint.svg', '입술에 맑은 광택을 남기는 글로이 립 틴트. 쿨톤·웜톤 16가지 컬러 중에서 골라 보세요.', '["가볍게 발리는 틴트 제형에 촉촉한 광택이 더해져, 입술을 생기 있고 도톰해 보이게 연출해 주는 글로이 립 틴트입니다.","한 번 바르면 맑은 물빛 컬러로, 여러 번 덧바르면 또렷한 컬러로 표현할 수 있어 데일리 메이크업부터 포인트 메이크업까지 두루 쓰기 좋아요.","쿨톤 핑크, 웜톤 코랄, 딸기 컬러까지 다양한 컬러가 준비되어 있어 퍼스널 컬러나 그날의 메이크업에 맞춰 고를 수 있습니다."]'::jsonb, '["글로이(광택) 마무리 립 틴트","덧바를수록 선명해지는 컬러 조절","쿨톤·웜톤 16가지 컬러","4g 휴대하기 좋은 사이즈","버지니아풍년화잎추출물·참나리추출물 함유"]'::jsonb, '입술 안쪽부터 바른 뒤 바깥쪽으로 자연스럽게 펴 발라 주세요. 더 선명한 컬러를 원하면 한 번 더 덧바릅니다.', '컬러별 전성분은 아래 표를 확인해 주세요.', 50, 10, '컬러', '[{"code":"004","name":"갓기천사"},{"code":"021","name":"쿨소평가"},{"code":"025","name":"힙플딸기"},{"code":"028","name":"웜탠다드"},{"code":"029","name":"쿨레벌떡"},{"code":"030","name":"행집베리"},{"code":"031","name":"명예딸기광"},{"code":"032","name":"딸기야가자"},{"code":"033","name":"로지위시"},{"code":"034","name":"웜행평가"},{"code":"035","name":"코랄특강"},{"code":"036","name":"쿨타강사"},{"code":"037","name":"실사판공주"},{"code":"038","name":"쿨세자빈"},{"code":"041","name":"갓기구마"},{"code":"042","name":"제철핑구마"}]'::jsonb, '{"025":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,하이드로제네이티드폴리데센,폴리솔베이트60,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,펜틸렌글라이콜,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,에틸렌/프로필렌코폴리머,페녹시에탄올,적색227호,향료,에틸헥실글리세린,황색4호,적색104호의(1),황색5호,부틸렌글라이콜,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,참나리추출물","028":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,하이드로제네이티드폴리데센,폴리솔베이트60,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,펜틸렌글라이콜,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,에틸렌/프로필렌코폴리머,티타늄디옥사이드,페녹시에탄올,황색5호,적색227호,향료,에틸헥실글리세린,황색4호,알루미늄하이드록사이드,암모늄폴리아크릴레이트,부틸렌글라이콜,청색1호,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,참나리추출물","029":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,하이드로제네이티드폴리데센,폴리솔베이트60,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,펜틸렌글라이콜,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,티타늄디옥사이드,에틸렌/프로필렌코폴리머,페녹시에탄올,향료,황색5호,적색227호,에틸헥실글리세린,적색104호의(1),알루미늄하이드록사이드,암모늄폴리아크릴레이트,황색4호,청색1호,부틸렌글라이콜,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,참나리추출물","030":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,하이드로제네이티드폴리데센,폴리솔베이트60,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,펜틸렌글라이콜,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,카프릴릭/카프릭트라이글리세라이드,스쿠알란,티타늄디옥사이드,세테아레스-20,에틸렌/프로필렌코폴리머,페녹시에탄올,향료,황색5호,에틸헥실글리세린,적색227호,황색4호,적색104호의(1),알루미늄하이드록사이드,암모늄폴리아크릴레이트,부틸렌글라이콜,청색1호,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,참나리추출물","031":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,하이드로제네이티드폴리데센,폴리솔베이트60,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,펜틸렌글라이콜,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,에틸렌/프로필렌코폴리머,페녹시에탄올,황색5호,적색227호,향료,에틸헥실글리세린,적색104호의(1),황색4호,부틸렌글라이콜,청색1호,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,티타늄디옥사이드,참나리추출물,알루미늄하이드록사이드,암모늄폴리아크릴레이트","032":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,하이드로제네이티드폴리데센,폴리솔베이트60,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,펜틸렌글라이콜,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,에틸렌/프로필렌코폴리머,페녹시에탄올,티타늄디옥사이드,적색227호,향료,에틸헥실글리세린,황색4호,황색5호,적색104호의(1),알루미늄하이드록사이드,암모늄폴리아크릴레이트,부틸렌글라이콜,청색1호,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,참나리추출물","033":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,하이드로제네이티드폴리데센,폴리솔베이트60,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,펜틸렌글라이콜,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,티타늄디옥사이드,에틸렌/프로필렌코폴리머,페녹시에탄올,향료,황색4호,에틸헥실글리세린,적색227호,적색104호의(1),황색5호,알루미늄하이드록사이드,암모늄폴리아크릴레이트,청색1호,부틸렌글라이콜,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,참나리추출물","034":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,폴리솔베이트60,하이드로제네이티드폴리데센,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,펜틸렌글라이콜,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,에틸렌/프로필렌코폴리머,티타늄디옥사이드,페녹시에탄올,향료,황색4호,에틸헥실글리세린,적색227호,황색5호,적색104호의(1),알루미늄하이드록사이드,암모늄폴리아크릴레이트,부틸렌글라이콜,청색1호,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,참나리추출물","035":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,폴리솔베이트60,하이드로제네이티드폴리데센,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,펜틸렌글라이콜,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,에틸렌/프로필렌코폴리머,티타늄디옥사이드,페녹시에탄올,향료,황색4호,에틸헥실글리세린,적색227호,적색104호의(1),황색5호,알루미늄하이드록사이드,암모늄폴리아크릴레이트,부틸렌글라이콜,청색1호,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,참나리추출물","036":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,폴리솔베이트60,하이드로제네이티드폴리데센,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,펜틸렌글라이콜,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,에틸렌/프로필렌코폴리머,티타늄디옥사이드,페녹시에탄올,향료,황색5호,에틸헥실글리세린,적색227호,적색104호의(1),알루미늄하이드록사이드,암모늄폴리아크릴레이트,부틸렌글라이콜,청색1호,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,황색4호,버지니아풍년화잎추출물,참나리추출물","037":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,폴리솔베이트60,하이드로제네이티드폴리데센,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,펜틸렌글라이콜,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,에틸렌/프로필렌코폴리머,페녹시에탄올,칼슘알루미늄보로실리케이트,티타늄디옥사이드,향료,황색5호,에틸헥실글리세린,적색104호의(1),적색227호,황색4호,알루미늄하이드록사이드,암모늄폴리아크릴레이트,틴옥사이드,청색1호,부틸렌글라이콜,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,참나리추출물","038":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,폴리솔베이트60,하이드로제네이티드폴리데센,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,펜틸렌글라이콜,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,칼슘알루미늄보로실리케이트,에틸렌/프로필렌코폴리머,페녹시에탄올,티타늄디옥사이드,적색227호,황색5호,향료,적색104호의(1),에틸헥실글리세린,황색4호,틴옥사이드,알루미늄하이드록사이드,암모늄폴리아크릴레이트,청색1호,부틸렌글라이콜,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,참나리추출물","041":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,폴리솔베이트60,하이드로제네이티드폴리데센,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,펜틸렌글라이콜,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,에틸렌/프로필렌코폴리머,페녹시에탄올,티타늄디옥사이드,향료,에틸헥실글리세린,적색227호,황색5호,적색104호의(1),황색4호,알루미늄하이드록사이드,암모늄폴리아크릴레이트,청색1호,부틸렌글라이콜,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,참나리추출물","042":"정제수,다이페닐다이메티콘,다이아이소스테아릴말레이트,비스-베헤닐/아이소스테아릴/피토스테릴다이머다이리놀레일다이머다이리놀리에이트,비스-다이글리세릴폴리아실아디페이트-2,하이드로제네이티드폴리아이소부텐,다이글리세린,다이프로필렌글라이콜,세틸피이지/피피지-10/1다이메티콘,폴리솔베이트60,하이드로제네이티드폴리데센,솔비탄아이소스테아레이트,다이아이소스테아로일폴리글리세릴-3다이머다이리놀리에이트,하이드록시에틸아크릴레이트/소듐아크릴로일다이메틸타우레이트코폴리머,펜틸렌글라이콜,카프릴릭/카프릭트라이글리세라이드,스쿠알란,세테아레스-20,에틸렌/프로필렌코폴리머,페녹시에탄올,티타늄디옥사이드,향료,에틸헥실글리세린,적색104호의(1),적색227호,황색4호,황색5호,알루미늄하이드록사이드,암모늄폴리아크릴레이트,청색1호,부틸렌글라이콜,펜타에리스리틸테트라-다이-t-부틸하이드록시하이드로신나메이트,버지니아풍년화잎추출물,참나리추출물"}'::jsonb, '{"spec":"모든 피부용 / 립 틴트 / 컬러: 옵션 참조","expiry":"개봉 전 24개월(024호 이후 컬러는 30개월) / 개봉 후 12개월. 제조일은 제품 패키지 표기를 확인해 주세요.","maker":"화장품제조업자: (주)씨앤씨인터네셔널 / 화장품책임판매업자: ㈜클리오","origin":"대한민국","functional":"해당 없음"}'::jsonb)
on conflict (id) do nothing;
-- 카테고리 개편(메이크업 → 뷰티) 반영
update public.products set category = '뷰티' where category in ('메이크업', '스킨케어', '클렌징', '바디/핸드');

-- =========================================================
-- 6) 관리자 · 판매자(브랜드 파트너) · 브랜드 런칭
--    관리자 지정: insert into public.admins (user_id)
--                select id from auth.users where email = '관리자이메일';
-- =========================================================
create table if not exists public.admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admins enable row level security;
drop policy if exists "본인 관리자 여부 확인" on public.admins;
create policy "본인 관리자 여부 확인" on public.admins for select using (auth.uid() = user_id);

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

-- 판매자 -------------------------------------------------
create table if not exists public.sellers (
  user_id          uuid primary key references auth.users (id) on delete cascade,
  company          text not null,                 -- 상호
  ceo              text not null,                 -- 대표자
  biz_no           text not null,                 -- 사업자등록번호
  mail_order_no    text not null default '',      -- 통신판매업 신고번호
  manager_name     text not null,                 -- 담당자
  phone            text not null,
  email            text not null,
  address          text not null default '',
  homepage         text not null default '',      -- 홈페이지/스마트스토어 등
  category         text not null default '',      -- 주력 카테고리
  intro            text not null default '',      -- 회사·브랜드 소개
  bank_name        text not null default '',      -- 정산 계좌
  bank_account     text not null default '',
  bank_holder      text not null default '',
  commission_rate  numeric(5,2) not null default 15.00,   -- 판매 수수료(%) — 관리자만 변경
  status           text not null default 'pending'
                   check (status in ('pending','approved','rejected','suspended')),
  reject_reason    text not null default '',      -- 판매자에게 보이는 사유
  admin_memo       text not null default '',      -- 관리자 전용 메모
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  approved_at      timestamptz
);
alter table public.sellers enable row level security;
drop policy if exists "판매자 본인 조회" on public.sellers;
drop policy if exists "판매자 본인 신청" on public.sellers;
drop policy if exists "판매자 본인 수정" on public.sellers;
drop policy if exists "관리자 판매자 관리" on public.sellers;
create policy "판매자 본인 조회" on public.sellers for select using (auth.uid() = user_id);
create policy "판매자 본인 신청" on public.sellers for insert with check (auth.uid() = user_id);
create policy "판매자 본인 수정" on public.sellers for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "관리자 판매자 관리" on public.sellers for all using (public.is_admin()) with check (public.is_admin());

-- 판매자는 승인 상태·수수료·메모를 바꿀 수 없음 (반려 후 정보 수정 시 자동 재심사)
create or replace function public.protect_seller_fields()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  if public.is_admin() then
    if new.status = 'approved' and (tg_op = 'INSERT' or old.status <> 'approved') then new.approved_at := now(); end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.status := 'pending'; new.commission_rate := 15.00; new.reject_reason := ''; new.admin_memo := ''; new.approved_at := null;
  else
    new.commission_rate := old.commission_rate; new.admin_memo := old.admin_memo; new.approved_at := old.approved_at;
    new.status := case when old.status = 'rejected' then 'pending' else old.status end;
    new.reject_reason := case when old.status = 'rejected' then '' else old.reject_reason end;
  end if;
  return new;
end $$;
drop trigger if exists sellers_protect on public.sellers;
create trigger sellers_protect before insert or update on public.sellers
  for each row execute function public.protect_seller_fields();

create or replace function public.is_approved_seller()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.sellers where user_id = auth.uid() and status = 'approved');
$$;

-- 브랜드 런칭 신청 -----------------------------------------
create table if not exists public.brand_submissions (
  id            uuid primary key default gen_random_uuid(),
  seller_id     uuid not null references public.sellers (user_id) on delete cascade,
  brand_name    text not null,
  product_name  text not null,
  category      text not null default '',
  price         integer check (price is null or price >= 0),
  summary       text not null default '',          -- 한 줄 소개
  description   text not null default '',          -- 제품 설명
  photos        jsonb not null default '[]'::jsonb, -- 업로드한 사진 URL 목록
  links         jsonb not null default '[]'::jsonb, -- [{"label":"스마트스토어","url":"https://..."}]
  want_sale     boolean not null default true,      -- CK쇼핑몰 입점 판매 희망
  status        text not null default 'submitted'
                check (status in ('submitted','reviewing','in_production','published','rejected')),
  feedback      text not null default '',          -- 판매자에게 보이는 안내
  admin_memo    text not null default '',          -- 관리자 전용 메모
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists brand_submissions_seller_idx on public.brand_submissions (seller_id, created_at desc);
alter table public.brand_submissions enable row level security;
drop policy if exists "판매자 본인 신청 조회" on public.brand_submissions;
drop policy if exists "승인 판매자 신청 등록" on public.brand_submissions;
drop policy if exists "접수 상태에서만 수정" on public.brand_submissions;
drop policy if exists "접수 상태에서만 삭제" on public.brand_submissions;
drop policy if exists "관리자 신청 관리" on public.brand_submissions;
create policy "판매자 본인 신청 조회" on public.brand_submissions for select using (auth.uid() = seller_id);
create policy "승인 판매자 신청 등록" on public.brand_submissions for insert
  with check (auth.uid() = seller_id and public.is_approved_seller());
create policy "접수 상태에서만 수정" on public.brand_submissions for update
  using (auth.uid() = seller_id and status = 'submitted') with check (auth.uid() = seller_id);
create policy "접수 상태에서만 삭제" on public.brand_submissions for delete
  using (auth.uid() = seller_id and status = 'submitted');
create policy "관리자 신청 관리" on public.brand_submissions for all using (public.is_admin()) with check (public.is_admin());

create or replace function public.protect_submission_fields()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  if public.is_admin() then return new; end if;
  if tg_op = 'INSERT' then
    new.status := 'submitted'; new.feedback := ''; new.admin_memo := '';
  else
    new.status := old.status; new.feedback := old.feedback; new.admin_memo := old.admin_memo; new.seller_id := old.seller_id;
  end if;
  return new;
end $$;
drop trigger if exists submissions_protect on public.brand_submissions;
create trigger submissions_protect before insert or update on public.brand_submissions
  for each row execute function public.protect_submission_fields();

-- 브랜드 소개 페이지 (관리자가 꾸며서 공개) ------------------
create table if not exists public.brands (
  slug           text primary key check (slug ~ '^[a-z0-9][a-z0-9-]{1,39}$'),  -- 주소: brand.html?b=slug
  submission_id  uuid references public.brand_submissions (id) on delete set null,
  seller_id      uuid references public.sellers (user_id) on delete set null,
  name           text not null,
  category       text not null default '',
  tagline        text not null default '',          -- 큰 제목 아래 한 줄
  intro          text not null default '',          -- 브랜드 이야기
  theme          jsonb not null default '{"primary":"#2f5bea","accent":"#e4577e"}'::jsonb,
  hero_image     text not null default '',
  logo_image     text not null default '',
  highlights     jsonb not null default '[]'::jsonb, -- [{"icon":"✨","title":"..","text":".."}]
  sections       jsonb not null default '[]'::jsonb, -- [{"title":"..","body":"..","image":"url"}]
  gallery        jsonb not null default '[]'::jsonb, -- ["url", ...]
  links          jsonb not null default '[]'::jsonb, -- [{"label":"..","url":".."}]
  is_published   boolean not null default false,
  published_at   timestamptz,
  sort_order     integer not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
alter table public.brands enable row level security;
drop policy if exists "공개 브랜드 조회" on public.brands;
drop policy if exists "판매자 본인 브랜드 미리보기" on public.brands;
drop policy if exists "관리자 브랜드 관리" on public.brands;
create policy "공개 브랜드 조회" on public.brands for select using (is_published);
create policy "판매자 본인 브랜드 미리보기" on public.brands for select using (auth.uid() = seller_id);
create policy "관리자 브랜드 관리" on public.brands for all using (public.is_admin()) with check (public.is_admin());

-- 상품: 입점 판매자 연결 ------------------------------------
alter table public.products add column if not exists seller_id uuid references public.sellers (user_id) on delete set null;
alter table public.products add column if not exists brand_slug text references public.brands (slug) on delete set null;
alter table public.products add column if not exists seller_info jsonb not null default '{}'::jsonb; -- 상품 화면에 표시할 판매자 정보
drop policy if exists "관리자 상품 관리" on public.products;
create policy "관리자 상품 관리" on public.products for all using (public.is_admin()) with check (public.is_admin());

-- 주문: 관리자 조회·처리 ------------------------------------
drop policy if exists "관리자 주문 관리" on public.orders;
create policy "관리자 주문 관리" on public.orders for all using (public.is_admin()) with check (public.is_admin());

-- 판매자: 내 상품이 포함된 결제 완료 주문 (배송에 필요한 정보만)
create or replace function public.seller_sales()
returns table (order_no text, status text, paid_at timestamptz, item jsonb,
               receiver_name text, receiver_phone text, zipcode text, address text, memo text, tracking_no text)
language sql stable security definer set search_path = public as $$
  select o.order_no, o.status, o.paid_at, it, o.receiver_name, o.receiver_phone, o.zipcode, o.address, o.memo, o.tracking_no
  from public.orders o, jsonb_array_elements(o.items) it
  where it->>'seller_id' = auth.uid()::text and o.status in ('paid','shipped','delivered')
  order by o.paid_at desc nulls last;
$$;
revoke execute on function public.seller_sales() from public, anon;
grant execute on function public.seller_sales() to authenticated;

-- 관리자: 기간별 판매자 정산 내역
create or replace function public.admin_settlement(p_from date, p_to date)
returns table (seller_id uuid, company text, commission_rate numeric, item_count bigint,
               gross bigint, commission bigint, payout bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not allowed'; end if;
  return query
  select s.user_id, s.company, s.commission_rate, count(*)::bigint,
         sum((it->>'price')::bigint * (it->>'qty')::bigint)::bigint as gross,
         round(sum((it->>'price')::bigint * (it->>'qty')::bigint) * s.commission_rate / 100)::bigint as commission,
         (sum((it->>'price')::bigint * (it->>'qty')::bigint) - round(sum((it->>'price')::bigint * (it->>'qty')::bigint) * s.commission_rate / 100))::bigint as payout
  from public.orders o
  cross join lateral jsonb_array_elements(o.items) it
  join public.sellers s on s.user_id = (it->>'seller_id')::uuid
  where o.status in ('paid','shipped','delivered')
    and o.paid_at >= p_from and o.paid_at < (p_to + 1)
  group by s.user_id, s.company, s.commission_rate
  order by gross desc;
end $$;
revoke execute on function public.admin_settlement(date, date) from public, anon;
grant execute on function public.admin_settlement(date, date) to authenticated;

-- 사진·영상 저장소 (공개 버킷, 파일당 50MB 이하 — 사진은 사이트에서 줄여서 올림) ------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('brand-media', 'brand-media', true, 52428800, array['image/jpeg','image/png','image/webp','image/gif','image/svg+xml','video/mp4','video/webm'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "brand-media 업로드" on storage.objects;
drop policy if exists "brand-media 삭제" on storage.objects;
drop policy if exists "brand-media 본인 조회" on storage.objects;
create policy "brand-media 본인 조회" on storage.objects for select to authenticated
  using (bucket_id = 'brand-media' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
create policy "brand-media 업로드" on storage.objects for insert to authenticated
  with check (bucket_id = 'brand-media' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
create policy "brand-media 삭제" on storage.objects for delete to authenticated
  using (bucket_id = 'brand-media' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

-- 7) 보안: 트리거 전용 함수는 API로 호출할 수 없게
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.protect_seller_fields() from public, anon, authenticated;
revoke execute on function public.protect_submission_fields() from public, anon, authenticated;
revoke execute on function public.is_approved_seller() from public, anon;
grant execute on function public.is_approved_seller() to authenticated;

-- 8) API 접근 권한 (새 Supabase 프로젝트는 테이블을 자동으로 열어 주지 않음)
--    실제로 어떤 행을 보고 바꿀 수 있는지는 위의 RLS 정책이 결정합니다.
grant usage on schema public to anon, authenticated, service_role;
-- 서버 함수(Edge Functions)가 쓰는 service_role 도 명시적으로 권한이 필요합니다
grant select, insert, update, delete on all tables in schema public to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
grant select on public.products, public.brands to anon;
grant select, insert, update, delete on public.products, public.brands, public.orders, public.admins,
  public.sellers, public.brand_submissions, public.profiles to authenticated;
grant execute on function public.is_admin() to anon, authenticated;
grant execute on function public.is_approved_seller(), public.seller_sales(), public.admin_settlement(date, date) to authenticated;
revoke execute on function public.decrement_stock(text, int) from public, anon, authenticated;
grant execute on function public.decrement_stock(text, int) to service_role;

-- =========================================================
-- 9) 브랜드 CI 스튜디오 (AI로 브랜드 정체성·스토리·톤·컬러·로고 만들기)
--    판매자가 초안을 만들고 → 검토 요청 → 관리자가 다듬어 확정
--    drafts(AI 생성 결과)와 사용 횟수는 서버(brand-ai 함수)만 바꿀 수 있습니다.
-- =========================================================
create table if not exists public.brand_ci (
  id             uuid primary key default gen_random_uuid(),
  seller_id      uuid not null references public.sellers (user_id) on delete cascade,
  submission_id  uuid references public.brand_submissions (id) on delete set null,
  brand_slug     text references public.brands (slug) on delete set null,
  brand_name     text not null default '',
  interview      jsonb not null default '{}'::jsonb,  -- 브랜드 인터뷰 답변
  drafts         jsonb not null default '{}'::jsonb,  -- AI가 만든 후보들 (섹션별)
  selected       jsonb not null default '{}'::jsonb,  -- 고르고 다듬은 최종안
  status         text not null default 'draft' check (status in ('draft','submitted','reviewing','final')),
  feedback       text not null default '',             -- 판매자에게 보이는 안내
  ai_uses        integer not null default 0,
  ai_limit       integer not null default 30,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists brand_ci_seller_idx on public.brand_ci (seller_id, created_at desc);
alter table public.brand_ci enable row level security;
drop policy if exists "판매자 본인 CI 조회" on public.brand_ci;
drop policy if exists "승인 판매자 CI 생성" on public.brand_ci;
drop policy if exists "작성 중 CI 수정" on public.brand_ci;
drop policy if exists "작성 중 CI 삭제" on public.brand_ci;
drop policy if exists "관리자 CI 관리" on public.brand_ci;
create policy "판매자 본인 CI 조회" on public.brand_ci for select using (auth.uid() = seller_id);
create policy "승인 판매자 CI 생성" on public.brand_ci for insert
  with check (auth.uid() = seller_id and public.is_approved_seller());
create policy "작성 중 CI 수정" on public.brand_ci for update
  using (auth.uid() = seller_id and status = 'draft') with check (auth.uid() = seller_id);
create policy "작성 중 CI 삭제" on public.brand_ci for delete using (auth.uid() = seller_id and status = 'draft');
create policy "관리자 CI 관리" on public.brand_ci for all using (public.is_admin()) with check (public.is_admin());

create or replace function public.protect_ci_fields()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  new.updated_at := now();
  -- 서버 함수(service_role)와 관리자는 모든 항목 변경 가능
  if current_user not in ('authenticated', 'anon') or public.is_admin() then return new; end if;
  if new.submission_id is not null and not exists (
       select 1 from public.brand_submissions s where s.id = new.submission_id and s.seller_id = new.seller_id) then
    raise exception '본인의 브랜드 신청만 연결할 수 있습니다.';
  end if;
  if tg_op = 'INSERT' then
    if (select count(*) from public.brand_ci where seller_id = new.seller_id) >= 5 then
      raise exception '브랜드 CI는 판매자당 5개까지 만들 수 있습니다. CK에 문의해 주세요.';
    end if;
    new.status := 'draft'; new.drafts := '{}'::jsonb; new.feedback := '';
    new.ai_uses := 0; new.ai_limit := 30; new.brand_slug := null;
  else
    new.seller_id := old.seller_id; new.drafts := old.drafts; new.feedback := old.feedback;
    new.ai_uses := old.ai_uses; new.ai_limit := old.ai_limit; new.brand_slug := old.brand_slug;
    if not (old.status = 'draft' and new.status in ('draft', 'submitted')) then new.status := old.status; end if;
  end if;
  return new;
end $$;
drop trigger if exists brand_ci_protect on public.brand_ci;
create trigger brand_ci_protect before insert or update on public.brand_ci
  for each row execute function public.protect_ci_fields();
revoke execute on function public.protect_ci_fields() from public, anon, authenticated;

-- AI 사용 횟수 차감/환불 (서버 함수 전용). 한도를 넘으면 null
create or replace function public.ci_add_use(p_id uuid, p_delta int)
returns integer language sql security definer set search_path = public as $$
  update public.brand_ci set ai_uses = greatest(0, ai_uses + p_delta)
  where id = p_id and (p_delta < 0 or ai_uses + p_delta <= ai_limit)
  returning ai_uses;
$$;
revoke execute on function public.ci_add_use(uuid, int) from public, anon, authenticated;
grant execute on function public.ci_add_use(uuid, int) to service_role;

grant select, insert, update, delete on public.brand_ci to authenticated;

-- 확정한 로고(SVG)를 브랜드 페이지에 쓰기 위해 SVG 업로드 허용
update storage.buckets set allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif','image/svg+xml']
where id = 'brand-media';

-- =========================================================
-- 10) 브랜드 홍보 영상 (관리자 제작 → 유튜브·틱톡 링크 → 브랜드 런칭 페이지 영상 모음)
-- =========================================================
create table if not exists public.brand_videos (
  id              uuid primary key default gen_random_uuid(),
  brand_slug      text references public.brands (slug) on delete set null,
  ci_id           uuid references public.brand_ci (id) on delete set null,
  title           text not null default '',
  description     text not null default '',
  hashtags        text not null default '',
  format          text not null default '9:16',
  duration_sec    numeric not null default 0,
  video_url       text not null default '',   -- 사이트 저장소의 MP4
  thumbnail_url   text not null default '',
  youtube_id      text not null default '',
  youtube_status  text not null default '',
  tiktok_id       text not null default '',
  tiktok_url      text not null default '',
  tiktok_status   text not null default '',
  tiktok_publish_id text not null default '',
  is_published    boolean not null default false,
  sort_order      integer not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists brand_videos_pub_idx on public.brand_videos (is_published, sort_order, created_at desc);
alter table public.brand_videos enable row level security;
drop policy if exists "공개 영상 조회" on public.brand_videos;
drop policy if exists "관리자 영상 관리" on public.brand_videos;
create policy "공개 영상 조회" on public.brand_videos for select using (is_published);
create policy "관리자 영상 관리" on public.brand_videos for all using (public.is_admin()) with check (public.is_admin());
grant select on public.brand_videos to anon;
grant select, insert, update, delete on public.brand_videos to authenticated;

-- 유튜브·틱톡 계정 연결 정보 (토큰) — 서버 함수(service_role)만 읽고 쓸 수 있음. 정책 없음 = 사이트에서 접근 불가
create table if not exists public.social_accounts (
  provider           text primary key check (provider in ('youtube', 'tiktok')),
  access_token       text not null default '',
  refresh_token      text not null default '',
  expires_at         timestamptz,
  refresh_expires_at timestamptz,
  account_id         text not null default '',
  account_name       text not null default '',
  scope              text not null default '',
  connected_by       uuid,
  updated_at         timestamptz not null default now()
);
create table if not exists public.oauth_states (
  state      text primary key,
  provider   text not null,
  user_id    uuid not null,
  created_at timestamptz not null default now()
);
alter table public.social_accounts enable row level security;
alter table public.oauth_states enable row level security;
revoke all on public.social_accounts, public.oauth_states from anon, authenticated;
grant select, insert, update, delete on public.social_accounts, public.oauth_states, public.brand_videos to service_role;

-- 영상 파일(MP4) 업로드 허용, 파일당 50MB
update storage.buckets set file_size_limit = 52428800,
  allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif','image/svg+xml','video/mp4','video/webm']
where id = 'brand-media';

-- =========================================================
-- 11) 투 트랙 콘텐츠 (AI 생성 필름 + 실사 숏폼), AI 영상 예산, 추적 링크
-- =========================================================
alter table public.brand_videos add column if not exists is_ai boolean not null default false;
alter table public.orders add column if not exists ref text;   -- 어떤 추적 링크로 들어와서 산 주문인지

-- 관리자 설정 (AI 영상 월 예산 상한 등)
create table if not exists public.app_settings (
  key        text primary key,
  value      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.app_settings enable row level security;
drop policy if exists "관리자 설정 관리" on public.app_settings;
create policy "관리자 설정 관리" on public.app_settings for all using (public.is_admin()) with check (public.is_admin());
insert into public.app_settings (key, value) values
  ('ai_video', '{"monthly_cap_usd": 30, "est_seconds": 10, "rates": {"360p": 0.10, "720p": 0.10, "1080p": 0.20, "4k": 0.40}}')
on conflict (key) do nothing;

-- 콘텐츠 기획 (AI 필름 / 실사)
create table if not exists public.content_items (
  id           uuid primary key default gen_random_uuid(),
  kind         text not null check (kind in ('ai_film', 'real')),
  brand_slug   text references public.brands (slug) on delete set null,
  ci_id        uuid references public.brand_ci (id) on delete set null,
  title        text not null default '',
  plan         jsonb not null default '{}'::jsonb,   -- AI가 만든 콘셉트·대본 (고쳐 쓸 수 있음)
  aspect       text not null default '9:16' check (aspect in ('9:16', '16:9')),
  status       text not null default 'idea' check (status in ('idea', 'producing', 'edited', 'scheduled', 'posted')),
  planned_date date,
  ref_images   jsonb not null default '[]'::jsonb,   -- AI 필름에 참고할 제품 사진 주소
  video_id     uuid references public.brand_videos (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists content_items_date_idx on public.content_items (planned_date, created_at desc);
alter table public.content_items enable row level security;
drop policy if exists "관리자 콘텐츠 관리" on public.content_items;
create policy "관리자 콘텐츠 관리" on public.content_items for all using (public.is_admin()) with check (public.is_admin());

-- AI로 만든 장면 영상 (생성·비용 기록은 서버 함수만)
create table if not exists public.ai_clips (
  id                    uuid primary key default gen_random_uuid(),
  item_id               uuid not null references public.content_items (id) on delete cascade,
  scene                 integer not null default 0,
  prompt                text not null default '',
  resolution            text not null default '720p',
  status                text not null default 'running' check (status in ('running', 'done', 'failed')),
  interaction_id        text not null default '',
  parent_interaction_id text not null default '',
  error                 text not null default '',
  video_url             text not null default '',
  cost_usd              numeric not null default 0,
  chosen                boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index if not exists ai_clips_item_idx on public.ai_clips (item_id, scene, created_at);
create index if not exists ai_clips_month_idx on public.ai_clips (created_at);
alter table public.ai_clips enable row level security;
drop policy if exists "관리자 장면 조회" on public.ai_clips;
drop policy if exists "관리자 장면 선택" on public.ai_clips;
drop policy if exists "관리자 장면 삭제" on public.ai_clips;
create policy "관리자 장면 조회" on public.ai_clips for select using (public.is_admin());
create policy "관리자 장면 선택" on public.ai_clips for update using (public.is_admin()) with check (public.is_admin());
create policy "관리자 장면 삭제" on public.ai_clips for delete using (public.is_admin());
-- 관리자도 사이트에서는 '선택' 표시만 바꿀 수 있음 (비용·상태는 서버만)
create or replace function public.protect_clip_fields()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.item_id := old.item_id; new.scene := old.scene; new.prompt := old.prompt; new.resolution := old.resolution;
    new.status := old.status; new.interaction_id := old.interaction_id; new.parent_interaction_id := old.parent_interaction_id;
    new.error := old.error; new.video_url := old.video_url; new.cost_usd := old.cost_usd; new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists ai_clips_protect on public.ai_clips;
create trigger ai_clips_protect before update on public.ai_clips for each row execute function public.protect_clip_fields();
revoke execute on function public.protect_clip_fields() from public, anon, authenticated;

-- 추적 링크 (ckapplication.com/go/?코드)
create table if not exists public.short_links (
  code       text primary key check (code ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  target     text not null default '/brand-launch.html',
  label      text not null default '',
  item_id    uuid references public.content_items (id) on delete set null,
  video_id   uuid references public.brand_videos (id) on delete set null,
  clicks     integer not null default 0,
  created_at timestamptz not null default now()
);
alter table public.short_links enable row level security;
drop policy if exists "관리자 링크 관리" on public.short_links;
create policy "관리자 링크 관리" on public.short_links for all using (public.is_admin()) with check (public.is_admin());

-- 방문자가 링크를 열면: 클릭 수 +1, 이동할 주소 돌려줌 (사이트 안 주소만)
create or replace function public.go_link(p_code text)
returns text language sql security definer set search_path = public as $$
  update public.short_links set clicks = clicks + 1 where code = lower(p_code)
  returning case when target ~ '^/[^/]' then target else '/brand-launch.html' end;
$$;
revoke execute on function public.go_link(text) from public;
grant execute on function public.go_link(text) to anon, authenticated;

-- 링크별 성과 (관리자 전용): 클릭, 주문 수, 결제 매출
create or replace function public.link_stats()
returns table (code text, label text, target text, clicks integer, orders bigint, revenue bigint, created_at timestamptz)
language sql security definer set search_path = public as $$
  select l.code, l.label, l.target, l.clicks,
         count(o.id) filter (where o.status in ('paid','shipped','delivered')),
         coalesce(sum(o.total) filter (where o.status in ('paid','shipped','delivered')), 0)::bigint,
         l.created_at
  from public.short_links l left join public.orders o on o.ref = l.code
  where public.is_admin()
  group by l.code order by l.created_at desc;
$$;
revoke execute on function public.link_stats() from public, anon;
grant execute on function public.link_stats() to authenticated;

grant select, insert, update, delete on public.app_settings, public.content_items, public.ai_clips, public.short_links to authenticated;
grant select, insert, update, delete on public.app_settings, public.content_items, public.ai_clips, public.short_links to service_role;

-- =========================================================
-- 12. 영상 모델 골라 쓰기 (Gemini Omni / fal: Kling, Wan …)
-- =========================================================
alter table public.ai_clips add column if not exists model_id text not null default '';
alter table public.ai_clips add column if not exists provider text not null default 'gemini';
alter table public.ai_clips add column if not exists seconds  numeric not null default 0;
alter table public.ai_clips add column if not exists job      jsonb not null default '{}'::jsonb;

create or replace function public.protect_clip_fields()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.item_id := old.item_id; new.scene := old.scene; new.prompt := old.prompt; new.resolution := old.resolution;
    new.status := old.status; new.interaction_id := old.interaction_id; new.parent_interaction_id := old.parent_interaction_id;
    new.error := old.error; new.video_url := old.video_url; new.cost_usd := old.cost_usd; new.created_at := old.created_at;
    new.model_id := old.model_id; new.provider := old.provider; new.seconds := old.seconds; new.job := old.job;
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke execute on function public.protect_clip_fields() from public, anon, authenticated;

-- 모델 목록(2026년 12월 정가)이 없으면 넣고, 예전 단일 단가 설정은 지움
update public.app_settings
   set value = (value - 'rates' - 'est_seconds')
               || jsonb_build_object('default_model', 'omni-1.2', 'models', '[{"id":"omni-1.2","label":"Gemini Omni 1.2 Flash","provider":"gemini","model":"gemini-omni-1.2-flash","rates":{"360p":0.024,"720p":0.0745,"1080p":0.1093,"4k":0.2136},"seconds":10,"refs":"multi","edit":true,"enabled":true,"note":"기본 · 제품 사진 3장까지 참고 · 대화로 수정"},{"id":"omni-1.1","label":"Gemini Omni 1.1 Flash","provider":"gemini","model":"gemini-omni-1.1-flash","rates":{"360p":0.03,"720p":0.1,"1080p":0.15,"4k":0.3},"seconds":10,"refs":"multi","edit":true,"enabled":false,"note":"이전 버전 (2026-12-03부터 1.2로 연결됨)"},{"id":"wan-2.5","label":"Wan 2.5","provider":"fal","t2v":"fal-ai/wan-25-preview/text-to-video","i2v":"fal-ai/wan-25-preview/image-to-video","rates":{"480p":0.05,"720p":0.1,"1080p":0.15},"durations":[5,10],"res_field":true,"refs":"first","edit":false,"enabled":true,"note":"저렴한 시안용 · 제품 사진을 첫 장면으로"},{"id":"kling-2.5","label":"Kling 2.5 Turbo Pro","provider":"fal","t2v":"fal-ai/kling-video/v2.5-turbo/pro/text-to-video","i2v":"fal-ai/kling-video/v2.5-turbo/pro/image-to-video","rates":{"1080p":0.07},"durations":[5,10],"res_field":false,"refs":"first","edit":false,"enabled":true,"note":"자연스러운 움직임 · 제품 사진을 첫 장면으로"}]'::jsonb),
       updated_at = now()
 where key = 'ai_video' and not (value ? 'models');

-- =========================================================
-- 13. AI 연출팀: 캐릭터 시트 · 장소 · 장면 키프레임 이미지
-- =========================================================
create table if not exists public.ai_images (
  id         uuid primary key default gen_random_uuid(),
  item_id    uuid not null references public.content_items (id) on delete cascade,
  kind       text not null check (kind in ('character', 'location', 'keyframe')),
  ref        text not null default '',          -- 캐릭터 id / 'loc' / 장면 번호
  prompt     text not null default '',
  url        text not null default '',
  status     text not null default 'done' check (status in ('running', 'done', 'failed')),
  error      text not null default '',
  cost_usd   numeric not null default 0,
  approved   boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists ai_images_item_idx on public.ai_images (item_id, kind, ref, created_at);
create index if not exists ai_images_month_idx on public.ai_images (created_at);
alter table public.ai_images enable row level security;
drop policy if exists "관리자 이미지 조회" on public.ai_images;
drop policy if exists "관리자 이미지 승인" on public.ai_images;
drop policy if exists "관리자 이미지 삭제" on public.ai_images;
create policy "관리자 이미지 조회" on public.ai_images for select using (public.is_admin());
create policy "관리자 이미지 승인" on public.ai_images for update using (public.is_admin()) with check (public.is_admin());
create policy "관리자 이미지 삭제" on public.ai_images for delete using (public.is_admin());
-- 사이트에서는 '승인' 표시만 바꿀 수 있음 (비용·주소는 서버만)
create or replace function public.protect_image_fields()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.item_id := old.item_id; new.kind := old.kind; new.ref := old.ref; new.prompt := old.prompt; new.url := old.url;
    new.status := old.status; new.error := old.error; new.cost_usd := old.cost_usd; new.created_at := old.created_at;
  end if;
  return new;
end $$;
drop trigger if exists ai_images_protect on public.ai_images;
create trigger ai_images_protect before update on public.ai_images for each row execute function public.protect_image_fields();
revoke execute on function public.protect_image_fields() from public, anon, authenticated;
grant select, update, delete on public.ai_images to authenticated;
grant select, insert, update, delete on public.ai_images to service_role;

-- 이미지 모델 설정 (없으면 추가)
update public.app_settings
   set value = value || jsonb_build_object('image', '{"model":"gemini-nano-banana-2.1","size":"1K","rates":{"1K":0.0336,"2K":0.0504}}'::jsonb),
       updated_at = now()
 where key = 'ai_video' and not (value ? 'image');
-- 기본 fal 모델 메모 갱신 (키프레임 우선)
update public.app_settings
   set value = jsonb_set(value, '{models}', (
         select jsonb_agg(case
           when m->>'id' = 'wan-2.5' and m->>'note' = '저렴한 시안용 · 제품 사진을 첫 장면으로' then m || '{"note":"저렴한 시안용 · 키프레임(없으면 제품 사진)을 첫 화면으로"}'::jsonb
           when m->>'id' = 'kling-2.5' and m->>'note' = '자연스러운 움직임 · 제품 사진을 첫 장면으로' then m || '{"note":"자연스러운 움직임 · 키프레임(없으면 제품 사진)을 첫 화면으로"}'::jsonb
           else m end) from jsonb_array_elements(value->'models') m)),
       updated_at = now()
 where key = 'ai_video' and jsonb_typeof(value->'models') = 'array';
