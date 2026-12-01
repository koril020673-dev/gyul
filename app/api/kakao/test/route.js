// 테스트 알림 보내기 (관리자만)
import { NextResponse } from 'next/server';
import { bearer, getAdminUser } from '@/lib/supabaseAdmin';
import { sendMemo, siteUrl } from '@/lib/kakao';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  if (!(await getAdminUser(bearer(request)))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  try {
    await sendMemo('[시원농장] 알림 테스트', `${siteUrl(request)}/admin`);
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[kakao/test]', e.message);
    return NextResponse.json({ error: '보내지 못했어요. 다시 연결해 보세요.' }, { status: 500 });
  }
}
