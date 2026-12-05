'use client';

// 카카오톡 공유하기 (무료). 카카오를 못 쓰면 휴대폰 공유 창 → 그것도 안 되면 클립보드 복사
import Script from 'next/script';
import { config } from '@/lib/config';
import { won } from '@/lib/format';

// 카카오 공식 다운로드 문서의 최신 Full SDK (2.8.5)
const SDK_SRC = 'https://t1.kakaocdn.net/kakao_js_sdk/2.8.5/kakao.min.js';
const SDK_INTEGRITY = 'sha384-v6JKY3z4FUkWq21oZDHZe74YvuPk/WUrVLrDHTBojHXClOSa3iXy7sCXPY1jkFbj';
const JS_KEY = process.env.NEXT_PUBLIC_KAKAO_JS_KEY || '';
const TEXT_LIMIT = 200; // 카카오 텍스트 템플릿 글자 수 제한

function getKakao() {
  if (typeof window === 'undefined' || !JS_KEY) return null;
  const K = window.Kakao;
  if (!K?.Share) return null;
  try {
    if (!K.isInitialized()) K.init(JS_KEY);
    return K;
  } catch {
    return null;
  }
}

// 페이지에 한 번 넣어 두면 SDK를 한 번만 불러옴 (같은 id 는 next/script 가 다시 불러오지 않음)
export function KakaoSdk() {
  if (!JS_KEY) return null;
  return (
    <Script
      id="kakao-js-sdk"
      src={SDK_SRC}
      integrity={SDK_INTEGRITY}
      crossOrigin="anonymous"
      strategy="afterInteractive"
      onLoad={getKakao}
    />
  );
}

// 사이트 주소: NEXT_PUBLIC_SITE_URL, 없으면 지금 주소
export function siteOrigin() {
  const env = (process.env.NEXT_PUBLIC_SITE_URL || '').trim().replace(/\/+$/, '');
  if (env) return env;
  return typeof window !== 'undefined' ? window.location.origin : '';
}
export const trackUrl = (token) => `${siteOrigin()}/t/${token}`;

// 글자 수 제한 넘지 않게 자르기 (이모지·한글도 한 글자로 셈)
export function clip(text, limit = TEXT_LIMIT) {
  const chars = Array.from(String(text || ''));
  return chars.length <= limit ? chars.join('') : chars.slice(0, limit - 1).join('') + '…';
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 오래된 휴대폰 브라우저용
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

const COPIED_MSG = '복사했어요. 카톡이나 문자에 붙여넣어 주세요';

// 반환: 'kakao' | 'native' | 'cancel' | 'copy' | 'fail'
// onMessage: 복사로 대신했을 때 보여줄 방법 (없으면 alert)
export async function shareText({ text, url, buttonTitle, onMessage }) {
  const say = onMessage || ((m) => window.alert(m));
  const body = clip(text);

  const K = getKakao();
  if (K) {
    try {
      K.Share.sendDefault({
        objectType: 'text',
        text: body,
        link: { webUrl: url, mobileWebUrl: url },
        buttonTitle,
      });
      return 'kakao';
    } catch {
      // 아래 다른 방법으로
    }
  }

  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      await navigator.share({ text, url });
      return 'native';
    } catch (e) {
      if (e?.name === 'AbortError') return 'cancel'; // 사용자가 공유 창을 닫음
    }
  }

  if (await copyText(`${text}\n${url}`)) {
    say(COPIED_MSG);
    return 'copy';
  }
  say('보내지 못했어요. 잠시 후 다시 눌러 주세요.');
  return 'fail';
}

// ---------- 공유 문구 ----------
const farm = () => `[${config.farmName}]`;
const itemsLine = (items) => (items || []).map((it) => `${it.name} ${Number(it.weight_kg)}kg×${it.qty}`).join(', ');

// 주문 안내 (주문자용): 주문번호, 받는 분별 상품, 금액, 계좌. 200자를 넘으면 받는 분 줄을 줄임
// shipments: [{ recipient_name, items:[{name, weight_kg, qty}] }]
export function orderMessage({ orderId, shipments, total }) {
  const head = `${farm()} 주문번호 ${orderId}`;
  const tail = [`금액: ${won(total)}`, `입금 계좌: ${config.bankInfo}`];
  const lines = (shipments || []).map((s) => `· ${s.recipient_name}님: ${itemsLine(s.items)}`);
  for (let n = lines.length; n >= 0; n--) {
    const shown = lines.slice(0, n);
    if (n < lines.length) shown.push(`· 외 ${lines.length - n}곳`);
    const text = [head, ...shown, ...tail].join('\n');
    if (Array.from(text).length <= TEXT_LIMIT) return text;
  }
  return clip([head, ...tail].join('\n'));
}

// 받는 분께 미리 보내는 조회 링크 안내 (주문 완료·주문 조회 화면)
export const recipientMessage = (name) =>
  `${farm()} ${name}님께 감귤을 보냈어요. 발송되면 아래 '배송 조회'를 눌러 어디쯤인지 보실 수 있어요.`;

// 송장 등록 후 배송 안내 (관리자)
// 송장이 많으면 글자 수 제한 때문에 앞의 2개만 쓰고 "외 N개" (전체는 배송 조회 화면에 나옴)
export function shippedMessage(name, nos = []) {
  const list = nos.length > 3 ? `${nos.slice(0, 2).join(', ')} 외 ${nos.length - 2}개` : nos.join(', ');
  return `${farm()} ${name}님께 보낸 감귤이 출발했어요.\n송장번호: ${list}\n아래 '배송 조회'를 누르면 지금 어디쯤인지 볼 수 있어요.`;
}

// 계좌 안내에서 계좌번호만 (숫자와 하이픈). 못 찾으면 전체
export function accountNumber(bankInfo = config.bankInfo) {
  const m = String(bankInfo).match(/\d[\d-]{5,}\d/);
  return m ? m[0] : bankInfo;
}
