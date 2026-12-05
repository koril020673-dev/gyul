// 새 주문 카톡 알림. 고객 주문서가 place_order 성공 뒤 호출 (응답은 고객 화면에 영향 없음)
// 누구나 부를 수 있으므로: 30분 안에 들어온, 아직 알림 안 보낸 주문만 한 번 보냄
import { NextResponse } from 'next/server';
import { getAdmin } from '@/lib/supabaseAdmin';
import { buildOrderMessage, sendMemo, siteUrl } from '@/lib/kakao';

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

  // 1) 먼저 notified_at 을 채움 (아직 비어 있고 30분 안에 들어온 주문만 → 중복 호출해도 한 번만 성공)
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const claimedAt = new Date().toISOString();
  const { data: claimed, error: claimErr } = await db.from('orders')
    .update({ notified_at: claimedAt })
    .eq('id', id).is('notified_at', null).gte('created_at', since).neq('status', '취소')
    .select('id');
  if (claimErr) {
    console.error('[notify-order] claim', claimErr.message);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
  if (!claimed?.length) return NextResponse.json({ ok: true }); // 없음·이미 보냄·오래됨

  // 2) 메시지 보내기. 실패하면 notified_at 을 되돌림
  try {
    const { data: order, error } = await db.from('orders').select(SELECT).eq('id', id).single();
    if (error) throw new Error('주문 읽기 실패: ' + error.message);
    await sendMemo(buildOrderMessage(order), `${siteUrl(request)}/admin`);
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[notify-order]', id, e.message);
    await db.from('orders').update({ notified_at: null }).eq('id', id).eq('notified_at', claimedAt);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
