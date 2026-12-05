// 농장 번호 판정·문자 설정 읽기 (서버 전용)
// 농장 주문 = 주문자 전화번호가 농장 번호(settings.sms_farm_phones)인 주문. 이름은 비교하지 않음(띄어쓰기·오타 때문에)
import { getAdmin } from '@/lib/supabaseAdmin';
import { digits, parseFarmPhones } from '@/lib/messages';

if (typeof window !== 'undefined') {
  throw new Error('lib/farmPhones.js 는 서버에서만 쓸 수 있어요');
}

export const SMS_KEYS = ['sms_enabled', 'sms_order_buyer', 'sms_order_recipient', 'sms_ship_buyer', 'sms_ship_recipient', 'sms_farm_phones'];

// 반환: { enabled, order_buyer, order_recipient, ship_buyer, ship_recipient, farmPhones: ['01066769923', ...] }
export async function loadSmsSettings() {
  const { data, error } = await getAdmin().from('settings').select('key, value').in('key', SMS_KEYS);
  if (error) throw new Error('문자 설정 읽기 실패: ' + error.message);
  const v = Object.fromEntries((data || []).map((r) => [r.key, r.value]));
  const on = (k, dflt) => (v[k] == null ? dflt : v[k] === 'true');
  return {
    enabled: on('sms_enabled', false),
    order_buyer: on('sms_order_buyer', true),
    order_recipient: on('sms_order_recipient', true),
    ship_buyer: on('sms_ship_buyer', true),
    ship_recipient: on('sms_ship_recipient', true),
    farmPhones: parseFarmPhones(v.sms_farm_phones ?? '01066769923'),
  };
}

export async function loadFarmPhones() {
  return (await loadSmsSettings()).farmPhones;
}

// list 를 주면 그 목록으로, 없으면 DB에서 읽어서 판정
export async function isFarmPhone(phone, list) {
  const d = digits(phone);
  if (!d) return false;
  return (list || (await loadFarmPhones())).includes(d);
}
