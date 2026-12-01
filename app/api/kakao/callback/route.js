// 카카오 로그인에서 돌아오는 곳: state 확인 → 코드로 토큰 받기 → 저장 → 관리자 화면
import { NextResponse } from 'next/server';
import { saveTokensFromCode } from '@/lib/kakao';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const saved = request.cookies.get('kakao_oauth_state')?.value;

  const back = (result) => {
    const res = NextResponse.redirect(new URL(`/admin?kakao=${result}`, url.origin));
    res.cookies.set('kakao_oauth_state', '', { path: '/api/kakao', maxAge: 0 });
    return res;
  };

  if (!state || !saved || state !== saved) return back('error');
  if (!code) return back('error'); // 사용자가 동의하지 않음 등 (error 파라미터)

  try {
    await saveTokensFromCode(code);
  } catch (e) {
    console.error('[kakao/callback]', e.message);
    return back('error');
  }
  return back('connected');
}
