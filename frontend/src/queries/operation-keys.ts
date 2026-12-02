/**
 * 운영 관리(포상·행사·외부인력) 조회 키. 기능을 뺀 생성물에서 연쇄 제거에 걸리지 않게 어떤 모듈도 import 하지 않는다.
 */
export const operationKeys = {
  rewardsRoot: ['admin-rewards'] as const,
  rewardsList: (searchKeyword: string, page: number, size: number) =>
    [...operationKeys.rewardsRoot, searchKeyword, page, size] as const,
  eventsRoot: ['events-list'] as const,
  eventsList: (searchWrd: string, page: number, pageSize: number) =>
    [...operationKeys.eventsRoot, searchWrd, page, pageSize] as const,
  externalHrEventOptions: ['external-hr-event-options'] as const,
  externalHrRoot: ['admin-external-hr'] as const,
  externalHrList: (selectedEvntSn: number | null | undefined, searchKeyword: string, page: number, pageSize: number) =>
    [...operationKeys.externalHrRoot, selectedEvntSn ?? null, searchKeyword, page, pageSize] as const,
};
