'use client';

// 카카오톡 공유하기 (무료). 카카오를 못 쓰면 휴대폰 공유 창 → 그것도 안 되면 클립보드 복사
import Script from 'next/script';
import { config } from '@/lib/config';
import { buyerOrderText, recipientOrderText, recipientShipText } from '@/lib/messages';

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

// ---------- 공유 문구 (lib/messages.js 를 카톡용으로: 주소 대신 카톡 버튼, 200자 제한) ----------
// order: { id, buyer_name, total_price, farm, shipments:[{ seq, recipient_name, track_token, tracking_nos?, items }] }
export const orderMessage = (order) => buyerOrderText(order, siteOrigin(), { withUrl: false, limit: TEXT_LIMIT });
export const recipientMessage = (order, ship) => clip(recipientOrderText(order, ship, siteOrigin(), { withUrl: false }));
export const shippedMessage = (order, ship) => clip(recipientShipText(order, ship, siteOrigin(), { withUrl: false }));

// 계좌 안내에서 계좌번호만 (숫자와 하이픈). 못 찾으면 전체
export function accountNumber(bankInfo = config.bankInfo) {
  const m = String(bankInfo).match(/\d[\d-]{5,}\d/);
  return m ? m[0] : bankInfo;
}
