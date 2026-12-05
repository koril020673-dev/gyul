// 송장 등록 후 배송 안내 문자 (관리자만). body: { shipment_ids: [...] }
// 받는 분: 송장이 있고 아직 배송 문자를 안 보낸 배송지만. 주문자: 주문마다 한 번 (농장 주문 제외)
import { NextResponse } from 'next/server';
import { bearer, getAdminUser } from '@/lib/supabaseAdmin';
import { siteUrl } from '@/lib/kakao';
import { notifyShipSms } from '@/lib/smsNotify';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  if (!(await getAdminUser(bearer(request)))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const ids = Array.isArray(body?.shipment_ids) ? body.shipment_ids.slice(0, 2000) : [];
  try {
    return NextResponse.json(await notifyShipSms(ids, siteUrl(request)));
  } catch (e) {
    console.error('[notify-shipping]', e.message);
    return NextResponse.json({ error: '배송 문자를 보내지 못했어요' }, { status: 500 });
  }
}
