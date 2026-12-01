// 카톡 알림 연결 시작: 관리자 확인 → state 쿠키 → 카카오 로그인 화면으로
import { randomBytes } from 'crypto';
import { NextResponse } from 'next/server';
import { getAdminUser } from '@/lib/supabaseAdmin';
import { kakaoEnv } from '@/lib/kakao';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const token = new URL(request.url).searchParams.get('token');
  const user = await getAdminUser(token);
  if (!user) return new NextResponse('로그인한 관리자만 연결할 수 있어요.', { status: 401 });

  const { clientId, redirectUri } = kakaoEnv();
  if (!clientId || !redirectUri) {
    return new NextResponse('서버에 KAKAO_REST_API_KEY, KAKAO_REDIRECT_URI 환경 변수를 넣어 주세요.', { status: 500 });
  }

  const state = randomBytes(24).toString('hex');
  const url = new URL('https://kauth.kakao.com/oauth/authorize');
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'talk_message',
    state,
  }).toString();

  const res = NextResponse.redirect(url);
  res.cookies.set('kakao_oauth_state', state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax', // 카카오에서 돌아오는 GET 리다이렉트에 쿠키가 실려야 함
    path: '/api/kakao',
    maxAge: 600,
  });
  return res;
}
