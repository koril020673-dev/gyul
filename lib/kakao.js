// 카카오톡 "나에게 보내기" (서버 전용). app/api/** 라우트에서만 import 할 것.
// 토큰·Client Secret 은 응답이나 로그에 절대 남기지 않음.
import { getAdmin } from '@/lib/supabaseAdmin';

if (typeof window !== 'undefined') {
  throw new Error('lib/kakao.js 는 서버에서만 쓸 수 있어요');
}

const TOKEN_URL = 'https://kauth.kakao.com/oauth/token';
const MEMO_URL = 'https://kapi.kakao.com/v2/api/talk/memo/default/send';
const EARLY_MS = 5 * 60 * 1000; // access 토큰이 5분 안에 만료되면 미리 갱신
export const TEXT_LIMIT = 200;  // 카카오 텍스트 템플릿 글자 수 제한

export const kakaoEnv = () => ({
  clientId: process.env.KAKAO_REST_API_KEY || '',
  clientSecret: process.env.KAKAO_CLIENT_SECRET || '',
  redirectUri: process.env.KAKAO_REDIRECT_URI || '',
});

const later = (sec) => (sec ? new Date(Date.now() + Number(sec) * 1000).toISOString() : null);

// 카카오 토큰 API 호출. 실패하면 오류 코드만 담은 Error (토큰 값은 담지 않음)
async function tokenRequest(params) {
  const { clientId, clientSecret } = kakaoEnv();
  if (!clientId) throw new Error('KAKAO_REST_API_KEY 환경 변수가 없어요');
  const body = new URLSearchParams({ ...params, client_id: clientId });
  if (clientSecret) body.set('client_secret', clientSecret);
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body,
    cache: 'no-store',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    throw new Error(`카카오 토큰 요청 실패 (${res.status} ${json.error || ''} ${json.error_code || ''})`.trim());
  }
  return json;
}

// 인가 코드 → 토큰 받아서 저장 (콜백에서 사용)
export async function saveTokensFromCode(code) {
  const { redirectUri } = kakaoEnv();
  const t = await tokenRequest({ grant_type: 'authorization_code', redirect_uri: redirectUri, code });
  const { error } = await getAdmin().from('kakao_tokens').upsert({
    id: 1,
    access_token: t.access_token,
    refresh_token: t.refresh_token,
    access_expires_at: later(t.expires_in),
    refresh_expires_at: later(t.refresh_token_expires_in),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'id' });
  if (error) throw new Error('카카오 토큰 저장 실패: ' + error.message);
}

async function readTokens() {
  const { data, error } = await getAdmin().from('kakao_tokens').select('*').eq('id', 1).maybeSingle();
  if (error) throw new Error('카카오 토큰 읽기 실패: ' + error.message);
  return data;
}

// 연결 상태 (토큰 값은 돌려주지 않음)
export async function getStatus() {
  const row = await readTokens();
  const exp = row?.refresh_expires_at ? new Date(row.refresh_expires_at) : null;
  const connected = !!(row?.refresh_token && (!exp || exp.getTime() > Date.now()));
  return { connected, refresh_expires_at: connected ? row.refresh_expires_at : null };
}

// 쓸 수 있는 access 토큰. 5분 안에 만료되면(또는 force) refresh 토큰으로 갱신.
// 카카오는 refresh 토큰 만료 1개월 전부터 갱신 시 새 refresh 토큰을 주고 예전 것은 만료시키므로 반드시 교체 저장.
export async function getAccessToken({ force = false } = {}) {
  const row = await readTokens();
  if (!row?.refresh_token) throw new Error('카카오 알림이 연결되지 않았어요');
  const exp = row.access_expires_at ? new Date(row.access_expires_at).getTime() : 0;
  if (!force && row.access_token && exp - Date.now() > EARLY_MS) return row.access_token;

  const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: row.refresh_token });
  const patch = {
    access_token: t.access_token,
    access_expires_at: later(t.expires_in),
    updated_at: new Date().toISOString(),
  };
  if (t.refresh_token) {
    patch.refresh_token = t.refresh_token;
    patch.refresh_expires_at = later(t.refresh_token_expires_in);
  }
  const { error } = await getAdmin().from('kakao_tokens').update(patch).eq('id', 1);
  if (error) throw new Error('카카오 토큰 저장 실패: ' + error.message);
  return t.access_token;
}

// 나에게 보내기 (텍스트). link 는 버튼·메시지를 눌렀을 때 열 주소
export async function sendMemo(text, link) {
  const token = await getAccessToken();
  const template = {
    object_type: 'text',
    text: String(text).slice(0, TEXT_LIMIT),
    link: { web_url: link, mobile_web_url: link },
    button_title: '관리자 화면 열기',
  };
  const res = await fetch(MEMO_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
    },
    body: new URLSearchParams({ template_object: JSON.stringify(template) }),
    cache: 'no-store',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.result_code !== 0) {
    throw new Error(`카카오 메시지 전송 실패 (${res.status} ${json.code ?? ''} ${json.msg || ''})`.trim());
  }
}

// 메시지 링크용 사이트 주소: NEXT_PUBLIC_SITE_URL, 없으면 요청 origin
export const siteUrl = (request) =>
  (process.env.NEXT_PUBLIC_SITE_URL || new URL(request.url).origin).replace(/\/+$/, '');

// ---------- 새 주문 메시지 ----------
const won = (n) => `${Number(n || 0).toLocaleString('ko-KR')}원`;
const tel = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return d;
};
const itemName = (p) => p?.ship_name?.trim() || `${p?.name || ''}${Number(p?.weight_kg || 0)}k`;

// 배송지 한 곳: "이민수 - 밀감10k 2, 밀감5k 1" (같은 상품은 합침, 상품 순서대로)
function shipLine(s) {
  const merged = {};
  for (const it of s.shipment_items || []) {
    const k = it.product_id;
    if (merged[k]) merged[k].qty += it.qty;
    else merged[k] = { qty: it.qty, p: it.products };
  }
  const items = Object.values(merged)
    .sort((a, b) => (a.p?.sort_order ?? 0) - (b.p?.sort_order ?? 0))
    .map((x) => `${itemName(x.p)} ${x.qty}`)
    .join(', ');
  return `· ${s.recipient_name} - ${items}`;
}

export function buildOrderMessage(o) {
  const ships = [...(o.shipments || [])].sort((a, b) => a.seq - b.seq);
  // 금액: 박스 수 × 상품의 현재 가격 (관리자 화면과 같은 방식)
  const total = ships.reduce((n, s) =>
    n + (s.shipment_items || []).reduce((m, it) => m + it.qty * (it.products?.price || 0), 0), 0);

  const head = [`[시원농장] 새 주문 ${o.id}번`, `주문자: ${o.buyer_name} (${tel(o.buyer_phone)})`, `받는 분 ${ships.length}곳`];
  const tail = [`금액: ${won(total)} (현재 가격 기준)`];
  if (o.referrer_name?.trim()) tail.push(`추천인: ${o.referrer_name.trim()}`);

  // 5곳까지 쓰고 나머지는 "외 N곳". 200자를 넘으면 보여주는 곳 수를 줄임
  const lines = ships.map(shipLine);
  for (let n = Math.min(5, lines.length); n >= 0; n--) {
    const body = lines.slice(0, n);
    if (lines.length > n) body.push(`외 ${lines.length - n}곳`);
    const text = [...head, ...body, ...tail].join('\n');
    if (text.length <= TEXT_LIMIT) return text;
  }
  const text = [...head, `외 ${lines.length}곳`, ...tail].join('\n');
  return text.length <= TEXT_LIMIT ? text : `${text.slice(0, TEXT_LIMIT - 1)}…`;
}
