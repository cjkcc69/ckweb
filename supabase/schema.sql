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

-- 5) 예시 상품 등록 (이미 같은 id 가 있으면 건너뜀) ------------
insert into public.products
  (id, name, category, volume, price, sale_price, badge, image, summary, description, points, usage, ingredients, stock, sort_order)
values
  ('hydra-toner', 'CK 하이드라 수분 토너', '스킨케어', '200ml', 18000, null, 'BEST', 'images/products/hydra-toner.svg', '세안 후 첫 단계에서 피부결을 정돈하고 촉촉함을 채워 주는 데일리 토너.', '["가볍고 산뜻한 워터 타입 텍스처로 끈적임 없이 흡수됩니다.","화장솜에 덜어 피부결을 따라 닦아 내거나, 손바닥으로 가볍게 두드려 흡수시켜 주세요."]'::jsonb, '["워터 타입 산뜻한 사용감","모든 피부 타입 데일리용","무향료"]'::jsonb, '세안 후 적당량을 화장솜이나 손에 덜어 얼굴 전체에 펴 바릅니다.', '정제수, 글리세린, 부틸렌글라이콜, 소듐하이알루로네이트, 판테놀, … (예시)', 50, 10),
  ('vita-serum', 'CK 비타 글로우 세럼', '스킨케어', '30ml', 32000, 27000, 'SALE', 'images/products/vita-serum.svg', '비타민 유래 성분을 담아 생기 있는 피부 표현을 도와주는 세럼.', '["토너 다음 단계에 사용하는 고농축 세럼입니다.","스포이드로 2~3방울 덜어 얼굴 전체에 부드럽게 펴 발라 주세요."]'::jsonb, '["가벼운 에센스 텍스처","아침/저녁 사용 가능","스포이드 용기"]'::jsonb, '토너 후 2~3방울을 덜어 얼굴 전체에 펴 바르고 가볍게 두드려 흡수시킵니다.', '정제수, 나이아신아마이드, 아스코빌글루코사이드, 글리세린, … (예시)', 30, 20),
  ('cica-cream', 'CK 시카 밸런스 크림', '스킨케어', '50ml', 28000, null, 'NEW', 'images/products/cica-cream.svg', '병풀 추출물을 담아 건조한 피부에 보습막을 채워 주는 크림.', '["부드럽게 펴 발리는 크림 제형으로 마무리 단계에 사용합니다.","건조한 부위에는 한 번 더 덧발라 주세요."]'::jsonb, '["병풀 추출물 함유","보습 마무리 크림","튜브형 위생 용기"]'::jsonb, '스킨케어 마지막 단계에서 적당량을 덜어 얼굴 전체에 부드럽게 펴 바릅니다.', '정제수, 병풀추출물, 세테아릴알코올, 스쿠알란, 판테놀, … (예시)', 40, 30),
  ('mild-foam', 'CK 마일드 클렌징 폼', '클렌징', '150ml', 14000, null, '', 'images/products/mild-foam.svg', '풍성한 거품으로 메이크업 잔여물과 노폐물을 부드럽게 씻어 내는 폼.', '["약산성 타입으로 세안 후에도 당김이 적습니다.","물을 조금 섞어 충분히 거품을 낸 뒤 사용해 주세요."]'::jsonb, '["쫀쫀한 미세 거품","약산성 타입","아침/저녁 데일리 세안"]'::jsonb, '적당량을 덜어 물과 함께 거품을 낸 뒤 얼굴을 마사지하듯 세안하고 미온수로 헹굽니다.', '정제수, 글리세린, 소듐코코일글리시네이트, 코카미도프로필베타인, … (예시)', 60, 40),
  ('hand-cream', 'CK 퍼퓸 핸드크림', '바디/핸드', '50ml', 12000, 9900, 'SALE', 'images/products/hand-cream.svg', '은은한 플로럴 향과 함께 건조한 손을 촉촉하게 가꿔 주는 핸드크림.', '["빠르게 흡수되어 바른 직후에도 휴대폰, 키보드 사용이 편합니다.","가방에 쏙 들어가는 휴대용 사이즈입니다."]'::jsonb, '["빠른 흡수","플로럴 향","휴대용 사이즈"]'::jsonb, '적당량을 덜어 손 전체에 골고루 펴 바르고 마사지하듯 흡수시킵니다.', '정제수, 글리세린, 시어버터, 디메치콘, 향료, … (예시)', 80, 50),
  ('lip-balm', 'CK 멜팅 립 밤', '메이크업', '4g', 11000, null, '', 'images/products/lip-balm.svg', '입술에 닿는 순간 부드럽게 녹아드는 컬러 립 밤.', '["자연스러운 컬러감과 촉촉한 광택을 함께 연출합니다.","단독으로 또는 립스틱 전 베이스로 사용하세요."]'::jsonb, '["은은한 컬러","촉촉한 광택","스틱형"]'::jsonb, '입술 중앙에서 바깥쪽으로 부드럽게 펴 바릅니다.', '폴리부텐, 마이크로크리스탈린왁스, 호호바씨오일, 색소, … (예시)', 0, 60)
on conflict (id) do nothing;
