'use client';

import { useEffect, useState } from 'react';
import { nextKoreanMidnight } from '@/lib/date/today-ymd';
import { todayStorageYmd } from '@/lib/format-date';

/** 첫 렌더에는 서버 기준일을 유지하고, 한국 자정과 탭 복귀 때 참여 가능 여부를 갱신한다. */
export function useSurveyToday(initialTodayYmd?: string) {
  const [today, setToday] = useState(() => initialTodayYmd ?? todayStorageYmd());

  useEffect(() => {
    const refresh = () => setToday(todayStorageYmd());
    const now = new Date();
    const delay = today === todayStorageYmd(now) ? nextKoreanMidnight(now) - now.getTime() : 0;
    const timer = window.setTimeout(refresh, delay);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [today]);

  return today;
}
