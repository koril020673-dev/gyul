// 솔라피(SOLAPI) 문자 발송 (서버 전용). app/api/** 라우트와 lib/smsNotify.js 에서만 import 할 것.
// API 키·시크릿·전체 전화번호는 응답과 로그(console, sms_logs)에 절대 남기지 않음.
// 인증: Authorization: HMAC-SHA256 apiKey=<키>, date=<ISO 8601>, salt=<무작위>, signature=<hex(HMAC-SHA256(date + salt, 시크릿))>
// (솔라피 공식 문서·공식 Node SDK 와 같은 방식. Node 내장 crypto 와 fetch 만 씀)
import { createHmac, randomBytes } from 'crypto';
import { getAdmin } from '@/lib/supabaseAdmin';
import { config } from '@/lib/config';

if (typeof window !== 'undefined') {
  throw new Error('lib/solapi.js 는 서버에서만 쓸 수 있어요');
}

const API = 'https://api.solapi.com';
const SMS_BYTES = 90; // SMS 한 통 최대 90바이트 (한글 2바이트). 넘으면 LMS

const env = () => ({
  key: process.env.SOLAPI_API_KEY || '',
  secret: process.env.SOLAPI_API_SECRET || '',
  sender: String(process.env.SOLAPI_SENDER || '').replace(/\D/g, ''),
});

// 키·시크릿·발신번호가 모두 있는지 (값은 돌려주지 않음)
export const smsConfigured = () => {
  const { key, secret, sender } = env();
  return !!(key && secret && sender);
};

function authHeader() {
  const { key, secret } = env();
  const date = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const salt = randomBytes(16).toString('hex'); // 32자
  const signature = createHmac('sha256', secret).update(date + salt).digest('hex');
  return `HMAC-SHA256 apiKey=${key}, date=${date}, salt=${salt}, signature=${signature}`;
}

async function call(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: authHeader(), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    // 오류 코드·메시지만 (요청 헤더나 키는 담지 않음)
    throw new Error(`솔라피 오류 ${res.status} ${json.errorCode || ''} ${json.errorMessage || ''}`.trim());
  }
  return json;
}

// ---------- 전화번호 ----------
export const digits = (p) => String(p || '').replace(/\D/g, '');
export const isMobile = (p) => /^01[016789]\d{7,8}$/.test(digits(p));
// 010-****-5678
export function maskPhone(p) {
  const d = digits(p);
  if (d.length < 8) return d ? `${d.slice(0, 2)}**` : '';
  return `${d.slice(0, 3)}-****-${d.slice(-4)}`;
}

// SMS 바이트 (한글 등 2바이트, 영문·숫자 1바이트)
const bytes = (s) => Array.from(String(s)).reduce((n, ch) => n + (ch.charCodeAt(0) > 127 ? 2 : 1), 0);

// ---------- 기록 ----------
// entry: { order_id, shipment_id, kind, to, status, message_type, error }
export async function logSms(entry) {
  try {
    const { error } = await getAdmin().from('sms_logs').insert({
      order_id: entry.order_id ?? null,
      shipment_id: entry.shipment_id ?? null,
      kind: entry.kind,
      to_masked: maskPhone(entry.to),
      status: entry.status,
      message_type: entry.message_type ?? null,
      error: entry.error ? String(entry.error).slice(0, 500) : null,
    });
    if (error) console.error('[sms] 기록 실패', error.message);
  } catch (e) {
    console.error('[sms] 기록 실패', e.message);
  }
}

// ---------- 보내기 ----------
// 반환: { status: 'sent' | 'failed' | 'skipped', error?, message_type? }  (결과는 sms_logs 에도 기록)
// log: { order_id, shipment_id, kind }
export async function sendText({ to, text, subject, log = {} }) {
  const d = digits(to);
  const record = async (r) => {
    await logSms({ ...log, to: d, ...r });
    return r;
  };

  if (!isMobile(d)) return record({ status: 'skipped', error: '휴대폰 번호 아님' });
  if (!smsConfigured()) return record({ status: 'failed', error: '문자 설정(환경 변수)이 없어요' });

  const type = bytes(text) > SMS_BYTES ? 'LMS' : 'SMS';
  const message = { to: d, from: env().sender, text, type };
  if (type === 'LMS') message.subject = subject || `[${config.farmName}] 안내`;

  try {
    const json = await call('POST', '/messages/v4/send-many/fast', { messages: [message] });
    const failed = json.failedMessageList?.[0];
    if (failed) {
      return record({ status: 'failed', message_type: type, error: `${failed.statusCode || ''} ${failed.statusMessage || '접수 실패'}`.trim() });
    }
    return record({ status: 'sent', message_type: type });
  } catch (e) {
    return record({ status: 'failed', message_type: type, error: e.message });
  }
}

// ---------- 잔액 (관리자 화면 표시용) ----------
// 반환: { balance, point } (원). 실패하면 null
export async function getBalance() {
  if (!smsConfigured()) return null;
  try {
    const json = await call('GET', '/cash/v1/balance');
    return { balance: Number(json.balance || 0), point: Number(json.point || 0) };
  } catch (e) {
    console.error('[sms] 잔액 조회 실패', e.message);
    return null;
  }
}
