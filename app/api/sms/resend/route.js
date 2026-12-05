// 문자 다시 보내기 (관리자만). body: { order_id, shipment_id?, kind }
import { NextResponse } from 'next/server';
import { bearer, getAdminUser } from '@/lib/supabaseAdmin';
import { siteUrl } from '@/lib/kakao';
import { resendSms } from '@/lib/smsNotify';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  if (!(await getAdminUser(bearer(request)))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  try {
    return NextResponse.json(await resendSms(body || {}, siteUrl(request)));
  } catch (e) {
    console.error('[sms/resend]', e.message);
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
}
