'use client';

import { useMemo } from 'react';
import { clearFeatureHandoff, handOffFeature, useFeatureHandoff } from '@/lib/navigation/target-handoff';

/**
 * 게시된 페이지에서 관리 화면의 그 페이지 편집으로 넘긴다(ADR-0042). 열람 화면의 '이 페이지 편집' 이 주소(/pages/ 뒤)를 두고, 콘텐츠
 * 페이지 관리 화면이 그 주소로 페이지를 한 번 고른다.
 *
 * 저장·둔 계정 대조·유효 시간·계정 전환 때의 정리는 핵심 인계(lib/navigation/target-handoff 의 기능 인계)에 맡긴다 — URL 에 싣지 않고
 * 이 탭의 sessionStorage 에 한 건만 두며, 1분 안에, 둔 계정이 지금 계정일 때만 받는다(계정이 바뀐 뒤 연 관리 화면은 이전 계정이 고른
 * 페이지를 고르지 않는다). 콘텐츠 페이지 기능이 소유하므로 이 기능이 빠진 구성에서는 함께 사라진다. 고르기만 한다 — 편집·게시 권한은
 * 서버가 그대로 집행한다.
 */

const NAME = 'cms-editor';
const PAGE_PATH = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** 관리 화면에 넘길 페이지 주소를 둔다. 저장했으면 true(저장소를 쓸 수 없으면 false 이고 관리 화면은 고르지 않은 채 열린다). */
export function handOffContentPage(contsPathNm: string): boolean {
  return handOffFeature(NAME, { contsPathNm });
}

/** 받은 관리 화면이 인계를 적용했으면 지운다. */
export function clearContentPageHandoff() {
  clearFeatureHandoff(NAME);
}

/** 이 화면으로 넘어온 페이지 주소. 없거나 형식이 틀리면, 서버 렌더·하이드레이션 중이거나 계정을 확정하기 전에는 null 이다. */
export function useContentPageHandoff(): string | null {
  const raw = useFeatureHandoff(NAME);
  return useMemo(() => {
    if (!raw) return null;
    try {
      const { contsPathNm } = JSON.parse(raw) as { contsPathNm?: unknown };
      return typeof contsPathNm === 'string' && PAGE_PATH.test(contsPathNm) ? contsPathNm : null;
    } catch {
      return null;
    }
  }, [raw]);
}
