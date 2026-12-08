import { expect } from 'vitest';

/**
 * 조회 옵션 factory 가 페이지 크기를 queryKey 에 담는지 실제 반환값으로 판정한다.
 *
 * 크기가 키에 없으면 크기를 바꿔도 React Query 가 앞 크기의 캐시를 그대로 돌려줘 표의 페이지당 건수 컨트롤이 조용히 죽는다. 그래서 크기만
 * 다른 두 호출의 키는 달라야 하고, 같은 크기의 두 호출은 같아야 한다(키가 호출마다 달라지면 캐시가 아예 쓰이지 않는다).
 * 페이지 크기 결속 census(src/__tests__/page-size-adoption-census.test.ts)는 화면이 쓰는 factory 함수마다 단위 시험이 이 판정을
 * 부르는지 본다 — census 는 선택 기능의 factory 를 import 할 수 없어 판정은 factory 옆 단위 시험이 돌린다.
 */
export function expectPageSizeInQueryKey(optionsOfSize: (size: number) => { readonly queryKey: readonly unknown[] }): void {
  expect(optionsOfSize(50).queryKey, '크기만 다른 두 호출의 queryKey 가 같다 — 크기가 키에 없다').not.toEqual(optionsOfSize(20).queryKey);
  expect(optionsOfSize(20).queryKey, '같은 크기의 두 호출의 queryKey 가 다르다').toEqual(optionsOfSize(20).queryKey);
}
