'use client';

import { useEffect, useState } from 'react';
import { nextKoreanMidnight } from '@/lib/date/today-ymd';
import { todayStorageYmd } from '@/lib/format-date';

/** 첫 렌더에는 서버 기준일을 유지하고, 한국 자정과 탭 복귀 때 참여 가능 여부를 갱신한다. */
export function useSurveyToday(initialTodayYmd?: string) {
  const [today, setToday] = useState(() => initialTodayYmd ?? todayStorageYmd());

  useEffect(() => {
    let timer = window.setTimeout(refresh, 0);
    function refresh() {
      const now = new Date();
      const day = todayStorageYmd(now);
      setToday(initialTodayYmd && day < initialTodayYmd ? initialTodayYmd : day);
      // 시계 보정으로 자정 직전에 깨어나도 다음 확인을 예약한다.
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, nextKoreanMidnight(now) - now.getTime());
    }
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [initialTodayYmd]);

  return today;
}
