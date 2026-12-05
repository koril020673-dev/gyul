// 문자 설정 상태와 잔액 (관리자만). 키·시크릿·발신번호 값은 절대 돌려주지 않음
import { NextResponse } from 'next/server';
import { bearer, getAdminUser } from '@/lib/supabaseAdmin';
import { smsConfigured, getBalance } from '@/lib/solapi';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (!(await getAdminUser(bearer(request)))) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const configured = smsConfigured();
  const balance = configured ? await getBalance() : null;
  return NextResponse.json({ configured, balance });
}
