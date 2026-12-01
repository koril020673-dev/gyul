// 카톡 알림 연결 상태 (관리자만). 토큰 값은 절대 돌려주지 않음
import { NextResponse } from 'next/server';
import { bearer, getAdminUser } from '@/lib/supabaseAdmin';
import { getStatus } from '@/lib/kakao';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (!(await getAdminUser(bearer(request)))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  try {
    const { connected, refresh_expires_at } = await getStatus();
    return NextResponse.json({ connected, refresh_expires_at });
  } catch (e) {
    console.error('[kakao/status]', e.message);
    return NextResponse.json({ error: '상태를 확인하지 못했어요' }, { status: 500 });
  }
}
