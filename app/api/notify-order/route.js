// 새 주문 알림. 고객 주문서가 place_order 성공 뒤 호출 (응답은 고객 화면에 영향 없음)
// 1) 카톡 "나에게 보내기" (농장 알림)  2) 주문자·받는 분 문자 (솔라피)
// 둘은 서로 독립: 하나가 실패해도 다른 하나는 진행
// 누구나 부를 수 있으므로: 30분 안에 들어온 주문만, 종류마다 한 번만 보냄
import { NextResponse } from 'next/server';
import { getAdmin } from '@/lib/supabaseAdmin';
import { buildOrderMessage, sendMemo, siteUrl } from '@/lib/kakao';
import { notifyOrderSms } from '@/lib/smsNotify';

export const dynamic = 'force-dynamic';

const WINDOW_MS = 30 * 60 * 1000;
const SELECT = 'id, buyer_name, buyer_phone, referrer_name, created_at, notified_at, ' +
  'shipments(seq, recipient_name, shipment_items(qty, product_id, products(name, weight_kg, ship_name, price, sort_order)))';

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const id = Number(body?.order_id);
  if (!Number.isSafeInteger(id) || id <= 0) return NextResponse.json({ ok: true });

  let db;
  try { db = getAdmin(); } catch (e) {
    console.error('[notify-order]', e.message);
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const site = siteUrl(request);
  const [kakao, sms] = await Promise.allSettled([
    notifyKakao(db, id, since, site),
    notifyOrderSms(id, site, { since }),
  ]);
  if (kakao.status === 'rejected') console.error('[notify-order] kakao', id, kakao.reason?.message);
  if (sms.status === 'rejected') console.error('[notify-order] sms', id, sms.reason?.message);
  return NextResponse.json({ ok: kakao.status === 'fulfilled' && sms.status === 'fulfilled' });
}

// 카톡 나에게 알림: notified_at 을 먼저 채움 (아직 비어 있고 30분 안에 들어온 주문만 → 중복 호출해도 한 번만 성공)
async function notifyKakao(db, id, since, site) {
  const claimedAt = new Date().toISOString();
  const { data: claimed, error: claimErr } = await db.from('orders')
    .update({ notified_at: claimedAt })
    .eq('id', id).is('notified_at', null).gte('created_at', since).neq('status', '취소')
    .select('id');
  if (claimErr) throw new Error('claim ' + claimErr.message);
  if (!claimed?.length) return; // 없음·이미 보냄·오래됨

  // 메시지 보내기. 실패하면 notified_at 을 되돌림
  try {
    const { data: order, error } = await db.from('orders').select(SELECT).eq('id', id).single();
    if (error) throw new Error('주문 읽기 실패: ' + error.message);
    await sendMemo(buildOrderMessage(order), `${site}/admin`);
  } catch (e) {
    await db.from('orders').update({ notified_at: null }).eq('id', id).eq('notified_at', claimedAt);
    throw e;
  }
}
