// 테스트 문자 (관리자만). body: { to }
import { NextResponse } from 'next/server';
import { bearer, getAdminUser } from '@/lib/supabaseAdmin';
import { sendText, smsConfigured } from '@/lib/solapi';
import { config } from '@/lib/config';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  if (!(await getAdminUser(bearer(request)))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (!smsConfigured()) return NextResponse.json({ error: '문자 설정이 안 돼 있어요' }, { status: 400 });
  const body = await request.json().catch(() => ({}));
  const r = await sendText({
    to: body?.to,
    text: `[${config.farmName}] 문자 테스트입니다.`,
    log: { kind: 'test' },
  });
  if (r.status === 'sent') return NextResponse.json({ ok: true });
  return NextResponse.json({ error: r.status === 'skipped' ? '휴대폰 번호가 아니에요' : `보내지 못했어요 (${r.error || ''})` }, { status: 400 });
}
