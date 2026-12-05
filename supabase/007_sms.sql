-- =========================================================
-- 감귤 주문 웹 - 문자 자동 발송 (솔라피) (마이그레이션)
-- 006_tracking_links.sql 을 실행한 DB에서 SQL Editor 에 통째로 붙여넣고 한 번 실행
-- (여러 번 실행해도 안전. 새로 설치하면 schema.sql 에 이미 들어 있음)
-- =========================================================

-- ---------- 1) 문자 보낸 시각 (중복 발송 방지용. 건너뛴 경우에도 채워서 다시 시도하지 않음) ----------
alter table orders    add column if not exists sms_order_sent_at timestamptz; -- 주문자 주문 안내
alter table orders    add column if not exists sms_ship_sent_at  timestamptz; -- 주문자 배송 안내
alter table shipments add column if not exists sms_order_sent_at timestamptz; -- 받는 분 주문 안내
alter table shipments add column if not exists sms_ship_sent_at  timestamptz; -- 받는 분 배송 안내

-- ---------- 2) 문자 기록. 관리자는 읽기만, 쓰기는 서버(서비스 롤 키)만 ----------
-- 전화번호는 가려서(010-****-5678)만 저장
create table if not exists sms_logs (
  id           bigint generated always as identity primary key,
  created_at   timestamptz not null default now(),
  order_id     bigint references orders(id) on delete set null,
  shipment_id  bigint references shipments(id) on delete set null,
  kind         text not null
               constraint sms_logs_kind_check check (kind in ('order_buyer','order_recipient','ship_buyer','ship_recipient','test')),
  to_masked    text,
  status       text not null
               constraint sms_logs_status_check check (status in ('sent','failed','skipped')),
  message_type text,   -- SMS / LMS
  error        text    -- 실패 이유 또는 건너뛴 이유
);
create index if not exists sms_logs_order_idx on sms_logs (order_id);
alter table sms_logs enable row level security;
drop policy if exists admin_read on sms_logs;
create policy admin_read on sms_logs for select to authenticated using (true);
revoke all on sms_logs from anon, authenticated;
grant select on sms_logs to authenticated;

-- ---------- 3) 문자 설정 기본값 (없을 때만) ----------
insert into settings (key, value) values
  ('sms_enabled', 'false'),
  ('sms_order_buyer', 'true'),
  ('sms_order_recipient', 'true'),
  ('sms_ship_buyer', 'true'),
  ('sms_ship_recipient', 'true'),
  ('sms_farm_phones', '01066769923')
on conflict (key) do nothing;

-- ---------- 4) 농장 번호인지 (settings.sms_farm_phones, 쉼표로 여러 개, 숫자만 비교) ----------
-- 농장 주문 = 주문자 전화번호가 농장 번호인 주문 (이름은 비교하지 않음)
create or replace function is_farm_phone(p text)
returns boolean
language sql stable security definer set search_path = public as $$
  select regexp_replace(coalesce(p, ''), '\D', '', 'g') <> ''
     and exists (
       select 1
       from settings s
       cross join lateral unnest(string_to_array(coalesce(s.value, ''), ',')) as f(v)
       where s.key = 'sms_farm_phones'
         and regexp_replace(f.v, '\D', '', 'g') = regexp_replace(p, '\D', '', 'g'));
$$;
revoke all on function is_farm_phone(text) from public, anon;
grant execute on function is_farm_phone(text) to authenticated;

-- ---------- 5) [고객] 주문 접수: farm_order, 상품 ship_name 추가 ----------
create or replace function place_order(payload jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_order_id bigint;
  v_ship_id  bigint;
  v_token    text;
  v_ships    jsonb := '[]'::jsonb;
  v_total    integer := 0;
  v_seq      integer := 0;
  v_ship     jsonb;
  v_item     jsonb;
  v_prod     products;
  v_phone    text := regexp_replace(coalesce(payload->>'buyer_phone',''), '\D', '', 'g');
begin
  if coalesce(trim(payload->>'buyer_name'),'') = '' or length(v_phone) < 9 then
    raise exception '주문자 이름과 연락처를 확인해 주세요';
  end if;
  if jsonb_array_length(coalesce(payload->'shipments','[]'::jsonb)) = 0 then
    raise exception '받는 분을 한 명 이상 입력해 주세요';
  end if;

  -- 1) 주문에 들어있는 상품이 모두 판매 중인지 확인 (재고 제한 없음)
  if exists (
    select 1
    from jsonb_array_elements(payload->'shipments') s
    cross join lateral jsonb_array_elements(s->'items') i
    left join products p on p.id = (i->>'product_id')::bigint
    where coalesce((i->>'qty')::int, 0) > 0
      and (p.id is null or not is_on_sale(p))
  ) then
    raise exception '판매하지 않는 상품이 포함되어 있어요';
  end if;

  -- 2) 주문 저장
  insert into orders (buyer_name, buyer_phone, payer_name, referrer_name)
  values (trim(payload->>'buyer_name'), v_phone,
          nullif(trim(coalesce(payload->>'payer_name','')), ''),
          nullif(trim(coalesce(payload->>'referrer_name','')), ''))
  returning id into v_order_id;

  for v_ship in select * from jsonb_array_elements(payload->'shipments') loop
    if coalesce(trim(v_ship->>'recipient_name'),'') = '' or coalesce(trim(v_ship->>'address1'),'') = '' then
      raise exception '받는 분 이름과 주소를 확인해 주세요';
    end if;
    v_seq := v_seq + 1;
    insert into shipments (order_id, seq, recipient_name, recipient_phone, zipcode, address1, address2, memo)
    values (v_order_id, v_seq, trim(v_ship->>'recipient_name'),
            regexp_replace(coalesce(v_ship->>'recipient_phone',''), '\D', '', 'g'),
            v_ship->>'zipcode', trim(v_ship->>'address1'),
            nullif(trim(coalesce(v_ship->>'address2','')), ''),
            nullif(trim(coalesce(v_ship->>'memo','')), ''))
    returning id, track_token into v_ship_id, v_token;

    for v_item in select * from jsonb_array_elements(v_ship->'items') loop
      if coalesce((v_item->>'qty')::int, 0) > 0 then
        select * into v_prod from products where id = (v_item->>'product_id')::bigint;
        insert into shipment_items (shipment_id, product_id, qty, unit_price)
        values (v_ship_id, v_prod.id, (v_item->>'qty')::int, v_prod.price);
        v_total := v_total + v_prod.price * (v_item->>'qty')::int;
      end if;
    end loop;

    if not exists (select 1 from shipment_items where shipment_id = v_ship_id) then
      raise exception '받는 분 %에게 보낼 상품을 선택해 주세요', v_seq;
    end if;

    v_ships := v_ships || jsonb_build_array(jsonb_build_object(
      'seq', v_seq,
      'recipient_name', trim(v_ship->>'recipient_name'),
      'track_token', v_token,
      'items', (select jsonb_agg(jsonb_build_object('name', p.name, 'weight_kg', p.weight_kg, 'ship_name', p.ship_name, 'qty', si.qty) order by si.id)
                from shipment_items si join products p on p.id = si.product_id
                where si.shipment_id = v_ship_id)));
  end loop;

  update orders set total_price = v_total where id = v_order_id;
  -- farm_order: 주문자가 농장 번호면 true (주문 완료 화면의 카톡 문구를 농장 버전으로)
  return jsonb_build_object('order_id', v_order_id, 'total_price', v_total, 'shipments', v_ships,
                            'farm_order', is_farm_phone(v_phone));
end;
$$;

-- ---------- 6) [고객] 주문 조회: farm_order, ship_name 추가 ----------
create or replace function lookup_orders(p_name text, p_phone text)
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(o_json order by created_at desc), '[]'::jsonb)
  from (
    select o.created_at,
           jsonb_build_object(
             'id', o.id, 'status', o.status, 'total_price', o.total_price,
             'created_at', o.created_at,
             'farm_order', is_farm_phone(o.buyer_phone),
             'shipments', (
               select jsonb_agg(jsonb_build_object(
                        'seq', s.seq, 'recipient_name', s.recipient_name,
                        'address1', s.address1, 'tracking_no', s.tracking_no,
                        'track_token', s.track_token,
                        'items', (select jsonb_agg(jsonb_build_object(
                                    'name', p.name, 'weight_kg', p.weight_kg, 'ship_name', p.ship_name, 'qty', si.qty))
                                  from shipment_items si join products p on p.id = si.product_id
                                  where si.shipment_id = s.id)
                      ) order by s.seq)
               from shipments s where s.order_id = o.id)
           ) as o_json
    from orders o
    where o.buyer_name = trim(p_name)
      and o.buyer_phone = regexp_replace(coalesce(p_phone,''), '\D', '', 'g')
      and length(regexp_replace(coalesce(p_phone,''), '\D', '', 'g')) >= 9
      and o.purged_at is null   -- 개인정보가 파기된 주문은 조회에서 제외
  ) t;
$$;

-- ---------- 7) [고객] 배송 조회: 농장 주문이면 farm_order = true, 보내신 분 이름은 빼고 화면에서 농장 이름으로 ----------
create or replace function get_tracking(p_token text)
returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when o.purged_at is not null then
      jsonb_build_object('purged', true, 'status', o.status, 'tracking_nos', t.nos)
    else
      jsonb_build_object(
        'purged', false,
        'status', o.status,
        'farm_order', f.farm,
        'recipient_name', mask_name(s.recipient_name),
        'sender_name', case when f.farm then null else mask_name(o.buyer_name) end,
        'items', coalesce((
          select jsonb_agg(jsonb_build_object('name', p.name, 'weight_kg', p.weight_kg, 'qty', si.qty) order by si.id)
          from shipment_items si join products p on p.id = si.product_id
          where si.shipment_id = s.id), '[]'::jsonb),
        'tracking_nos', t.nos,
        'ordered_at', o.created_at,
        'shipped_at', o.shipped_at,
        'delivered_at', o.delivered_at)
  end
  from shipments s
  join orders o on o.id = s.order_id
  cross join lateral (select is_farm_phone(o.buyer_phone) as farm) f
  -- 송장 칸("260177521111, 260177521122")을 숫자 묶음 배열로 (하이픈 무시, 중복 제거, 순서 유지)
  cross join lateral (
    select coalesce(jsonb_agg(x.n order by x.ord), '[]'::jsonb) as nos
    from (
      select n, min(ord) as ord
      from unnest(regexp_split_to_array(replace(coalesce(s.tracking_no, ''), '-', ''), '[^0-9]+'))
           with ordinality as u(n, ord)
      where n <> ''
      group by n
    ) x
  ) t
  where p_token is not null and p_token <> '' and s.track_token = p_token;
$$;

revoke all on function get_tracking(text) from public;
grant execute on function get_tracking(text)       to anon, authenticated;
grant execute on function place_order(jsonb)        to anon, authenticated;
grant execute on function lookup_orders(text, text) to anon, authenticated;
