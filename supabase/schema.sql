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
