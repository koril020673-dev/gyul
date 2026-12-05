// 주문·배송 안내 문자 자동 발송 규칙 (서버 전용)
//
// 공통: 자동 발송은 sms_enabled 와 항목별 설정이 켜져 있을 때만. 관리자의 "문자 다시 보내기"(manual)는 설정과 상관없이 보냄.
//       파기·취소된 주문에는 보내지 않음. 건너뛴 경우는 sms_logs 에 'skipped' + 이유로 기록.
// 중복 방지: 보내기 전에 *_sent_at 이 비어 있을 때만 지금 시각으로 채움(조건부 update = 한 번만 성공).
//       채운 쪽만 보냄 → 새로고침·중복 업로드·동시 호출에도 한 번. 실패하면 되돌려서 다시 보낼 수 있게, 건너뛰면 그대로 둠.
// 받는 분 규칙:
//   - 받는 분 번호가 농장 번호 → 건너뜀(농장 번호)
//   - 일반 주문에서 받는 분 번호 = 주문자 번호 → 건너뜀(주문자 문자로 대신)
//   - 같은 주문 안에 같은 번호가 여러 배송지 → 받는 분 번호가 가장 앞(seq)인 배송지만 보내고 나머지는 건너뜀
//     (어느 배송지가 "대표"인지가 고정이라 동시에 호출돼도 두 번 가지 않음)
// 주문자 규칙: 농장 주문(주문자 = 농장 번호)이면 건너뜀(농장 주문)
import { getAdmin } from '@/lib/supabaseAdmin';
import { sendText, logSms, smsConfigured } from '@/lib/solapi';
import { loadSmsSettings } from '@/lib/farmPhones';
import { buyerOrderText, recipientOrderText, recipientShipText, buyerShipText, digits } from '@/lib/messages';
import { trackingList } from '@/lib/format';
import { config } from '@/lib/config';

if (typeof window !== 'undefined') {
  throw new Error('lib/smsNotify.js 는 서버에서만 쓸 수 있어요');
}

const SELECT =
  'id, status, purged_at, created_at, buyer_name, buyer_phone, total_price, sms_order_sent_at, sms_ship_sent_at, ' +
  'shipments(id, seq, recipient_name, recipient_phone, track_token, tracking_no, sms_order_sent_at, sms_ship_sent_at, ' +
  'shipment_items(id, qty, products(name, weight_kg, ship_name)))';

// 종류 → 설정 키, 저장 칸
export const KINDS = {
  order_buyer: { setting: 'order_buyer', table: 'orders', col: 'sms_order_sent_at' },
  order_recipient: { setting: 'order_recipient', table: 'shipments', col: 'sms_order_sent_at' },
  ship_buyer: { setting: 'ship_buyer', table: 'orders', col: 'sms_ship_sent_at' },
  ship_recipient: { setting: 'ship_recipient', table: 'shipments', col: 'sms_ship_sent_at' },
};

const SUBJECT = {
  order_buyer: '주문 안내',
  order_recipient: '감귤 안내',
  ship_buyer: '배송 안내',
  ship_recipient: '배송 안내',
};
const subject = (kind) => `[${config.farmName}] ${SUBJECT[kind]}`;

const newTally = () => ({ sent: 0, failed: 0, skipped: 0 });
const count = (tally, r) => { if (r?.status) tally[r.status] += 1; };

// DB 주문 → 문구용 모양
function shape(o, farmPhones) {
  return {
    id: o.id,
    status: o.status,
    purged: !!o.purged_at,
    created_at: o.created_at,
    buyer_name: o.buyer_name,
    buyer_phone: digits(o.buyer_phone),
    total_price: o.total_price,
    farm: farmPhones.includes(digits(o.buyer_phone)),
    shipments: [...(o.shipments || [])].sort((a, b) => a.seq - b.seq).map((s) => ({
      id: s.id,
      seq: s.seq,
      recipient_name: s.recipient_name,
      phone: digits(s.recipient_phone),
      track_token: s.track_token,
      tracking_nos: trackingList(s.tracking_no),
      items: (s.shipment_items || []).sort((a, b) => a.id - b.id).map((it) => ({
        name: it.products?.name, weight_kg: it.products?.weight_kg, ship_name: it.products?.ship_name, qty: it.qty,
      })),
    })),
  };
}

async function loadOrder(id, farmPhones) {
  const { data, error } = await getAdmin().from('orders').select(SELECT).eq('id', id).maybeSingle();
  if (error) throw new Error('주문 읽기 실패: ' + error.message);
  return data ? shape(data, farmPhones) : null;
}

// 비어 있을 때만 지금 시각으로 채움. 채웠으면 그 시각, 이미 차 있으면 null
async function claim(table, id, col) {
  const at = new Date().toISOString();
  const { data, error } = await getAdmin().from(table).update({ [col]: at }).eq('id', id).is(col, null).select('id');
  if (error) throw new Error('발송 표시 실패: ' + error.message);
  return data?.length ? at : null;
}
async function release(table, id, col, at) {
  await getAdmin().from(table).update({ [col]: null }).eq('id', id).eq(col, at);
}

// 받는 분을 건너뛸 이유 (없으면 null)
function recipientSkip(order, ship, farmPhones) {
  const d = ship.phone;
  if (d && farmPhones.includes(d)) return '농장 번호';
  if (!order.farm && d && d === order.buyer_phone) return '주문자와 같은 번호 (주문자 문자로 대신)';
  if (d) {
    const first = order.shipments.find((x) => x.phone === d);
    if (first && first.id !== ship.id) return `같은 번호는 한 번만 (받는 분 ${first.seq} 문자로 대신)`;
  }
  return null;
}

async function toRecipient(order, ship, kind, text, farmPhones) {
  const { table, col } = KINDS[kind];
  const at = await claim(table, ship.id, col);
  if (!at) return null; // 이미 보냄(또는 다른 호출이 보내는 중)
  const log = { order_id: order.id, shipment_id: ship.id, kind };
  const reason = recipientSkip(order, ship, farmPhones);
  if (reason) {
    await logSms({ ...log, to: ship.phone, status: 'skipped', error: reason });
    return { status: 'skipped' };
  }
  const r = await sendText({ to: ship.phone, text, subject: subject(kind), log });
  if (r.status === 'failed') await release(table, ship.id, col, at);
  return r;
}

async function toBuyer(order, kind, text) {
  const { table, col } = KINDS[kind];
  const at = await claim(table, order.id, col);
  if (!at) return null;
  const log = { order_id: order.id, shipment_id: null, kind };
  if (order.farm) {
    await logSms({ ...log, to: order.buyer_phone, status: 'skipped', error: '농장 주문' });
    return { status: 'skipped' };
  }
  const r = await sendText({ to: order.buyer_phone, text, subject: subject(kind), log });
  if (r.status === 'failed') await release(table, order.id, col, at);
  return r;
}

// 이 종류를 보낼지: manual 이면 설정 무시
const wanted = (kind, kinds, s, manual) => (!kinds || kinds.includes(kind)) && (manual || (s.enabled && s[KINDS[kind].setting]));

// ---------- 주문 접수 문자 ----------
// opts: { kinds, shipmentIds, manual, since(ISO, 자동 발송은 최근 주문만) }
export async function notifyOrderSms(orderId, site, { kinds, shipmentIds, manual = false, since } = {}) {
  const tally = newTally();
  if (!smsConfigured()) return { ...tally, off: '문자 설정이 없어요' };
  const s = await loadSmsSettings();
  if (!manual && !s.enabled) return { ...tally, off: '자동 문자 꺼짐' };

  const order = await loadOrder(orderId, s.farmPhones);
  if (!order || order.purged || order.status === '취소') return tally;
  if (since && new Date(order.created_at).getTime() < new Date(since).getTime()) return tally;

  if (wanted('order_buyer', kinds, s, manual)) {
    try { count(tally, await toBuyer(order, 'order_buyer', buyerOrderText(order, site))); }
    catch (e) { console.error('[sms] order_buyer', order.id, e.message); tally.failed += 1; }
  }
  if (wanted('order_recipient', kinds, s, manual)) {
    for (const ship of order.shipments) {
      if (shipmentIds && !shipmentIds.includes(ship.id)) continue;
      try { count(tally, await toRecipient(order, ship, 'order_recipient', recipientOrderText(order, ship, site), s.farmPhones)); }
      catch (e) { console.error('[sms] order_recipient', ship.id, e.message); tally.failed += 1; }
    }
  }
  return tally;
}

// ---------- 송장 등록(배송) 문자 ----------
// shipmentIds: 이번에 송장이 들어간 배송지. 같은 주문끼리 묶어서 처리
export async function notifyShipSms(shipmentIds, site, { kinds, manual = false } = {}) {
  const tally = newTally();
  if (!smsConfigured()) return { ...tally, off: '문자 설정이 없어요' };
  const s = await loadSmsSettings();
  if (!manual && !s.enabled) return { ...tally, off: '자동 문자 꺼짐' };

  const ids = [...new Set((shipmentIds || []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!ids.length) return tally;
  const { data, error } = await getAdmin().from('shipments').select('order_id').in('id', ids);
  if (error) throw new Error('배송지 읽기 실패: ' + error.message);
  const orderIds = [...new Set((data || []).map((r) => r.order_id))];

  for (const oid of orderIds) {
    const order = await loadOrder(oid, s.farmPhones);
    if (!order || order.purged || order.status === '취소') continue;
    const ships = order.shipments.filter((x) => ids.includes(x.id) && x.tracking_nos.length);

    if (wanted('ship_recipient', kinds, s, manual)) {
      for (const ship of ships) {
        try { count(tally, await toRecipient(order, ship, 'ship_recipient', recipientShipText(order, ship, site), s.farmPhones)); }
        catch (e) { console.error('[sms] ship_recipient', ship.id, e.message); tally.failed += 1; }
      }
    }
    // 주문자: 그 주문의 모든 받는 분 링크를 모아 한 번
    if (wanted('ship_buyer', kinds, s, manual) && ships.length) {
      try { count(tally, await toBuyer(order, 'ship_buyer', buyerShipText(order, site))); }
      catch (e) { console.error('[sms] ship_buyer', order.id, e.message); tally.failed += 1; }
    }
  }
  return tally;
}

// ---------- 관리자 "문자 다시 보내기" ----------
// 해당 종류의 sent_at 을 비우고 같은 규칙으로 다시 보냄. 마지막 기록이 '보냄'이면 거부(두 번 가지 않게)
export async function resendSms({ order_id, shipment_id, kind }, site) {
  const k = KINDS[kind];
  if (!k) throw new Error('문자 종류가 올바르지 않아요');
  const oid = Number(order_id);
  const sid = shipment_id ? Number(shipment_id) : null;
  if (!Number.isSafeInteger(oid)) throw new Error('주문번호가 올바르지 않아요');
  if (k.table === 'shipments' && !sid) throw new Error('받는 분을 골라 주세요');

  const db = getAdmin();
  if (sid) {
    const { data } = await db.from('shipments').select('id').eq('id', sid).eq('order_id', oid).maybeSingle();
    if (!data) throw new Error('이 주문의 받는 분이 아니에요');
  }

  let q = db.from('sms_logs').select('status').eq('order_id', oid).eq('kind', kind).order('id', { ascending: false }).limit(1);
  q = sid ? q.eq('shipment_id', sid) : q.is('shipment_id', null);
  const { data: last } = await q;
  if (last?.[0]?.status === 'sent') throw new Error('이미 보낸 문자예요');

  const targetId = k.table === 'orders' ? oid : sid;
  const { error } = await db.from(k.table).update({ [k.col]: null }).eq('id', targetId);
  if (error) throw new Error('다시 보내기 준비 실패: ' + error.message);

  if (kind === 'order_buyer' || kind === 'order_recipient') {
    return notifyOrderSms(oid, site, { kinds: [kind], shipmentIds: sid ? [sid] : undefined, manual: true });
  }
  // 배송 문자: 받는 분은 그 배송지, 주문자는 송장이 있는 아무 배송지로 주문을 찾음
  let ids = sid ? [sid] : [];
  if (!sid) {
    const { data } = await db.from('shipments').select('id, tracking_no').eq('order_id', oid);
    ids = (data || []).filter((x) => trackingList(x.tracking_no).length).map((x) => x.id);
    if (!ids.length) throw new Error('송장이 들어간 받는 분이 없어요');
  }
  return notifyShipSms(ids, site, { kinds: [kind], manual: true });
}
