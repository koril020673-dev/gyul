// 토큰 갱신 크론 (vercel.json, 매일 한국시간 새벽 3시).
// Vercel 이 CRON_SECRET 환경 변수가 있으면 "Authorization: Bearer <CRON_SECRET>" 을 붙여 호출함
import { NextResponse } from 'next/server';
import { bearer } from '@/lib/supabaseAdmin';
import { getAccessToken } from '@/lib/kakao';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || bearer(request) !== secret) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  try {
    // 매일 갱신해 두면 refresh 토큰 만료 1개월 전부터 새 refresh 토큰으로 바뀌어 연결이 계속 유지됨
    await getAccessToken({ force: true });
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[kakao/refresh]', e.message);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
