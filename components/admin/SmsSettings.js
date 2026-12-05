'use client';

// 관리자 상단 "문자" 영역: 자동 문자 켜기/끄기, 항목별 설정, 농장 번호, 잔액, 테스트 문자
// 설정은 settings 표에 저장 (로그인한 관리자만 쓰기 가능). 솔라피 키는 서버에만 있고 여기서는 "설정됐는지"만 받음
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { parseFarmPhones } from '@/lib/messages';
import { phone } from '@/lib/format';

const ITEMS = [
  ['sms_order_buyer', '주문자 주문 안내'],
  ['sms_order_recipient', '받는 분 주문 안내'],
  ['sms_ship_recipient', '받는 분 배송 안내'],
  ['sms_ship_buyer', '주문자 배송 안내'],
];
const DEFAULTS = {
  sms_enabled: 'false', sms_order_buyer: 'true', sms_order_recipient: 'true',
  sms_ship_buyer: 'true', sms_ship_recipient: 'true', sms_farm_phones: '01066769923',
};

export default function SmsSettings({ token, settings, onSaved, notify }) {
  const v = { ...DEFAULTS, ...settings };
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState(null); // null = 확인 중, { configured, balance } 또는 { failed: true }
  const [farm, setFarm] = useState('');
  const [testTo, setTestTo] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => { setFarm(parseFarmPhones(v.sms_farm_phones).map(phone).join(', ')); }, [v.sms_farm_phones]);

  useEffect(() => {
    if (!token) return;
    let alive = true;
    fetch('/api/sms/status', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => alive && setStatus(d))
      .catch(() => alive && setStatus({ failed: true }));
    return () => { alive = false; };
  }, [token]);

  async function save(key, value) {
    const { error } = await supabase.from('settings').upsert({ key, value }, { onConflict: 'key' });
    if (error) return notify('문자 설정 저장 실패: ' + error.message);
    onSaved();
  }

  async function toggleEnabled(on) {
    if (on && !confirm('자동 문자를 켤까요?\n새 주문과 송장 등록 때 주문자·받는 분에게 문자가 가고, 솔라피 잔액이 차감돼요.')) return;
    await save('sms_enabled', on ? 'true' : 'false');
    notify(on ? '자동 문자를 켰어요' : '자동 문자를 껐어요');
  }

  async function saveFarm() {
    const list = parseFarmPhones(farm); // 숫자만
    await save('sms_farm_phones', list.join(','));
    notify(`농장 번호 ${list.length}개 저장`);
  }

  async function test() {
    setSending(true);
    try {
      const r = await fetch('/api/sms/test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: testTo }),
      });
      const d = await r.json().catch(() => ({}));
      notify(r.ok ? '테스트 문자를 보냈어요. 휴대폰을 확인해 보세요.' : d.error || '보내지 못했어요');
    } catch {
      notify('보내지 못했어요');
    }
    setSending(false);
  }

  const configured = !!status?.configured;
  const enabled = v.sms_enabled === 'true';
  const small = { height: 32, fontSize: 13, padding: '0 10px' };

  return (
    <section className="panel" style={{ padding: '10px 18px', display: 'flex', flexDirection: 'column', gap: 10, fontSize: 14 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
        <b>문자</b>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', opacity: configured ? 1 : 0.5 }}>
          <input
            type="checkbox" role="switch" checked={enabled && configured} disabled={!configured}
            onChange={(e) => toggleEnabled(e.target.checked)} style={{ width: 20, height: 20 }}
          />
          자동 문자 {enabled && configured ? '켜짐' : '꺼짐'}
        </label>
        {!status && <span className="muted">확인 중…</span>}
        {status?.failed && <span className="muted">문자 상태를 못 읽었어요</span>}
        {status && !status.failed && !configured && (
          <span style={{ color: '#B42318', fontWeight: 700 }}>문자 설정이 안 돼 있어요 (Vercel 환경 변수 SOLAPI_*)</span>
        )}
        {configured && status.balance && (
          <span className="muted">잔액 {status.balance.balance.toLocaleString('ko-KR')}원{status.balance.point ? ` · 포인트 ${status.balance.point.toLocaleString('ko-KR')}` : ''}</span>
        )}
        {!enabled && <span className="muted">꺼져 있으면 카톡 공유 버튼만 써요 (무료)</span>}
        <button type="button" className="btn-text" onClick={() => setOpen(!open)}>{open ? '설정 닫기' : '설정 열기'}</button>
      </div>

      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14 }}>
            {ITEMS.map(([k, label]) => (
              <label key={k} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={v[k] === 'true'} onChange={(e) => save(k, e.target.checked ? 'true' : 'false')} />
                {label}
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <label htmlFor="farm-phones">농장 번호(주문자 문자 안 보냄)</label>
            <input
              id="farm-phones" className="small-input" style={{ width: 280 }} value={farm}
              onChange={(e) => setFarm(e.target.value)} placeholder="010-0000-0000, 쉼표로 여러 개"
            />
            <button type="button" className="btn" style={small} onClick={saveFarm}>저장</button>
            <span className="muted">이 번호로 들어온 주문은 농장 주문: 주문자 문자는 안 보내고, 받는 분 문자는 농장 이름으로 보내요.</span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <label htmlFor="sms-test">테스트 문자</label>
            <input
              id="sms-test" className="small-input" inputMode="tel" style={{ width: 160 }} value={testTo}
              onChange={(e) => setTestTo(e.target.value)} placeholder="010-0000-0000"
            />
            <button type="button" className="btn" style={small} onClick={test} disabled={!configured || sending || !testTo.trim()}>
              {sending ? '보내는 중…' : '테스트 문자 보내기'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
