// 고객 안내 문구 (카톡 공유 버튼·문구 복사에서 씀). 서버·브라우저 어디서나 쓸 수 있는 순수 함수만.
// 받는 분 문구에는 금액·계좌·주문자 전화번호를 절대 넣지 않음. 광고·홍보 문구 없음.
//
// order: { id, buyer_name, total_price, farm(농장 주문 여부),
//          shipments: [{ seq, recipient_name, track_token, tracking_nos?, items:[{name, weight_kg, ship_name?, qty}] }] }
// site:  사이트 주소 (끝 / 없이)
import { config, FARM_PHONE } from '@/lib/config';

const MAX_PLACES = 5; // 받는 분은 5곳까지 쓰고 "외 N곳"

const farm = () => config.farmName;
const tag = () => `[${farm()}]`;
const won = (n) => `${Number(n || 0).toLocaleString('ko-KR')}원`;
const len = (s) => Array.from(s).length;
export const trackLink = (site, token) => `${site}/t/${token}`;

const itemLabel = (it) => it.ship_name?.trim() || `${it.name}${Number(it.weight_kg)}k`;
const itemsText = (items) => (items || []).map((it) => `${itemLabel(it)} ${it.qty}`).join(', ');
const bySeq = (order) => [...(order.shipments || [])].sort((a, b) => (a.seq || 0) - (b.seq || 0));

// head + 받는 분 줄(최대 5곳, 넘으면 "외 N곳") + tail. limit(글자 수)을 넘으면 받는 분 줄을 줄임
function fit(head, lines, tail, limit) {
  for (let n = Math.min(MAX_PLACES, lines.length); n >= 0; n--) {
    const body = lines.slice(0, n);
    if (lines.length > n) body.push(`· 외 ${lines.length - n}곳`);
    const text = [...head, ...body, ...tail].join('\n');
    if (!limit || len(text) <= limit) return text;
  }
  const text = [...head, ...tail].join('\n');
  return !limit || len(text) <= limit ? text : Array.from(text).slice(0, limit - 1).join('') + '…';
}

// ---------- 주문자 주문 안내 ----------
// withUrl=false 는 카톡 공유용 (주소 대신 카톡 버튼 "주문 조회", 200자 제한)
export function buyerOrderText(order, site, { withUrl = true, limit } = {}) {
  const head = [`${tag()} 주문이 접수됐어요`, `주문번호 ${order.id}`];
  const lines = bySeq(order).map((s) => `· ${s.recipient_name}님 ${itemsText(s.items)}`);
  const tail = [`금액 ${won(order.total_price)}`, `입금 계좌: ${config.bankInfo}`];
  if (withUrl) tail.push(`주문 조회: ${site}/lookup`);
  return fit(head, lines, tail, limit);
}

// ---------- 받는 분 주문 안내 ----------
export function recipientOrderText(order, ship, site, { withUrl = true } = {}) {
  const first = order.farm
    ? `${tag()} ${farm()}에서 감귤을 보내드려요.`
    : `${tag()} ${order.buyer_name}님이 감귤을 보내셨어요.`;
  if (!withUrl) return `${first}\n발송되면 아래 '배송 조회'를 눌러 어디쯤인지 보실 수 있어요.`;
  return [first, '발송되면 다시 알려드릴게요.', `배송 조회: ${trackLink(site, ship.track_token)}`].join('\n');
}

// ---------- 받는 분 배송 안내 ----------
// 송장이 많으면 앞의 2개만 쓰고 "외 N개" (전체는 배송 조회 화면에 나옴)
export function recipientShipText(order, ship, site, { withUrl = true } = {}) {
  const nos = ship.tracking_nos || [];
  const list = nos.length > 3 ? `${nos.slice(0, 2).join(', ')} 외 ${nos.length - 2}개` : nos.join(', ');
  const first = order.farm
    ? `${tag()} ${farm()}에서 보낸 감귤이 출발했어요.`
    : `${tag()} ${order.buyer_name}님이 보내신 감귤이 출발했어요.`;
  const lines = [first, `송장번호 ${list} (롯데택배)`];
  if (withUrl) lines.push('아래 주소를 누르면 지금 어디쯤인지 볼 수 있어요.', trackLink(site, ship.track_token));
  else lines.push("아래 '배송 조회'를 누르면 지금 어디쯤인지 볼 수 있어요.");
  return lines.join('\n');
}

// ---------- 주문자 배송 안내 (받는 분별 조회 링크) ----------
export function buyerShipText(order, site, { limit } = {}) {
  const head = [`${tag()} 주문 ${order.id} 감귤이 출발했어요.`];
  const lines = bySeq(order).map((s) => `· ${s.recipient_name}님 ${trackLink(site, s.track_token)}`);
  return fit(head, lines, [], limit);
}

// 숫자만 남긴 전화번호
export const digits = (p) => String(p || '').replace(/\D/g, '');
// 농장 주문인지: 주문자 번호(숫자만)가 NEXT_PUBLIC_FARM_PHONE 과 같으면 (어머니가 카톡으로 받아 직접 입력한 주문)
export const isFarmPhone = (p) => !!digits(FARM_PHONE) && digits(p) === digits(FARM_PHONE);
