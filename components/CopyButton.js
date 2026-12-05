'use client';

import { useState } from 'react';
import { copyText } from '@/lib/kakaoShare';

// 누르면 글자를 복사하고 잠깐 "복사했어요"로 바뀌는 버튼
export default function CopyButton({ text, label = '복사', done = '복사했어요', className = 'btn', style }) {
  const [ok, setOk] = useState(false);
  async function onClick() {
    if (await copyText(text)) {
      setOk(true);
      setTimeout(() => setOk(false), 2000);
    } else {
      window.alert('복사하지 못했어요. 길게 눌러 직접 복사해 주세요.');
    }
  }
  return (
    <button type="button" className={className} style={style} onClick={onClick}>
      {ok ? done : label}
    </button>
  );
}
