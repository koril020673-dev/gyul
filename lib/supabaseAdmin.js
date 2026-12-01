// 서버 전용 Supabase 클라이언트 (서비스 롤 키 = RLS 무시).
// app/api/** 라우트와 lib/kakao.js 에서만 import 할 것. 화면 컴포넌트('use client')에서 절대 import 금지.
// 키는 NEXT_PUBLIC_ 이 아닌 SUPABASE_SERVICE_ROLE_KEY 라서 브라우저 번들에는 값이 들어가지 않음.
import { createClient } from '@supabase/supabase-js';

if (typeof window !== 'undefined') {
  throw new Error('lib/supabaseAdmin.js 는 서버에서만 쓸 수 있어요');
}

let client = null;

export function getAdmin() {
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_SERVICE_ROLE_KEY 또는 NEXT_PUBLIC_SUPABASE_URL 환경 변수가 없어요');
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

// 관리자 확인: 브라우저가 보낸 Supabase access_token 으로 로그인한 사용자인지.
// (회원가입을 꺼 두었으므로 로그인한 사용자 = 가족 관리자)
export async function getAdminUser(token) {
  if (!token) return null;
  try {
    const { data, error } = await getAdmin().auth.getUser(token);
    if (error || !data?.user) return null;
    return data.user;
  } catch {
    return null;
  }
}

// "Authorization: Bearer <토큰>" 헤더에서 토큰만 꺼냄
export const bearer = (request) => {
  const h = request.headers.get('authorization') || '';
  return h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : '';
};
