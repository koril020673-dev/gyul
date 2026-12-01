-- =========================================================
-- 감귤 주문 웹 - 카톡 새 주문 알림 + 주문 합치기 (마이그레이션)
-- 이미 schema.sql 을 실행한 DB에서 SQL Editor 에 통째로 붙여넣고 한 번 실행
-- (여러 번 실행해도 안전. 새로 설치하면 schema.sql 에 이미 들어 있음)
-- =========================================================

-- ---------- 1) 카카오 토큰 (한 줄만). 서버(서비스 롤 키)만 접근 ----------
-- RLS를 켜고 정책을 만들지 않음 → 관리자·고객 모두 못 읽고, 서비스 롤 키(서버)만 읽기·쓰기
create table if not exists kakao_tokens (
  id                 int primary key default 1 check (id = 1),
  access_token       text,
  refresh_token      text,
  access_expires_at  timestamptz,
  refresh_expires_at timestamptz,
  updated_at         timestamptz
);
alter table kakao_tokens enable row level security;
revoke all on kakao_tokens from anon, authenticated;

-- ---------- 2) 새 주문 알림 보낸 시각 (중복 알림 방지) ----------
alter table orders add column if not exists notified_at timestamptz;

-- ---------- 3) 주문 합치기 ----------
-- 가장 작은 주문번호에 나머지 주문의 배송지를 옮기고 나머지 주문은 삭제. 대상 주문번호를 돌려줌
-- 거부: 2건 미만 / 없는 주문 / 취소 / 개인정보 파기 / 배송 상태가 서로 다름
create or replace function merge_orders(p_ids bigint[])
returns bigint
language plpgsql set search_path = public as $$
declare
  v_ids    bigint[];
  v_target bigint;
  v_found  int;
  v_max    int;
begin
  select coalesce(array_agg(distinct x order by x), '{}') into v_ids
  from unnest(coalesce(p_ids, '{}'::bigint[])) as x
  where x is not null;

  if cardinality(v_ids) < 2 then
    raise exception '합칠 주문을 2건 이상 골라 주세요';
  end if;

  -- 합치는 동안 다른 변경이 끼어들지 않게 잠금
  perform 1 from orders where id = any(v_ids) order by id for update;

  select count(*) into v_found from orders where id = any(v_ids);
  if v_found <> cardinality(v_ids) then
    raise exception '이미 지워진 주문이 섞여 있어요. 새로고침 후 다시 해 주세요';
  end if;
  if exists (select 1 from orders where id = any(v_ids) and status = '취소') then
    raise exception '취소된 주문은 합칠 수 없어요';
  end if;
  if exists (select 1 from orders where id = any(v_ids) and purged_at is not null) then
    raise exception '개인정보가 파기된 주문은 합칠 수 없어요';
  end if;
  if (select count(distinct status) from orders where id = any(v_ids)) > 1 then
    raise exception '배송 상태(접수·발송중·발송완료)가 서로 다른 주문은 합칠 수 없어요';
  end if;

  v_target := v_ids[1]; -- 가장 작은 주문번호

  -- 배송지 옮기기: seq 는 대상의 기존 최대 seq 다음부터 (원래 주문번호 → seq 순서)
  select coalesce(max(seq), 0) into v_max from shipments where order_id = v_target;
  with moved as (
    select id, row_number() over (order by order_id, seq) as rn
    from shipments
    where order_id = any(v_ids) and order_id <> v_target
  )
  update shipments s
     set order_id = v_target, seq = v_max + m.rn
    from moved m
   where s.id = m.id;

  update orders t set
    -- 금액: 합친 모든 상품의 수량 × 주문 시점 단가
    total_price = coalesce((
      select sum(si.qty * si.unit_price)
      from shipments s join shipment_items si on si.shipment_id = s.id
      where s.order_id = v_target), 0)::int,
    -- 입금: 모두 입금확인이면 가장 이른 시각, 하나라도 미입금이면 미입금
    paid_at = (select case when bool_and(o.paid_at is not null) then min(o.paid_at) end
               from orders o where o.id = any(v_ids)),
    -- 추천인: 대상에 없으면 다른 주문(주문번호 순)의 첫 값
    referrer_name = coalesce(nullif(trim(t.referrer_name), ''), (
      select o.referrer_name from orders o
      where o.id = any(v_ids) and o.id <> v_target and nullif(trim(o.referrer_name), '') is not null
      order by o.id limit 1)),
    -- 발송·발송완료 시각: 가장 이른 값 (상태가 같으므로 같은 단계)
    shipped_at   = (select min(o.shipped_at)   from orders o where o.id = any(v_ids)),
    delivered_at = (select min(o.delivered_at) from orders o where o.id = any(v_ids))
    -- buyer_name, buyer_phone, payer_name, notified_at, created_at 은 대상 것 그대로
  where t.id = v_target;

  delete from orders where id = any(v_ids) and id <> v_target;
  return v_target;
end;
$$;

revoke all on function merge_orders(bigint[]) from public, anon;
grant execute on function merge_orders(bigint[]) to authenticated;
