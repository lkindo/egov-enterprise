/**
 * 운영 관리(포상·행사·외부인력) 조회 키. 기능을 뺀 생성물에서 연쇄 제거에 걸리지 않게 어떤 모듈도 import 하지 않는다.
 */
export const operationKeys = {
  rewardsRoot: ['admin-rewards'] as const,
  eventsRoot: ['events-list'] as const,
  openEvents: ['events', 'open'] as const,
  eventApplications: (evntSn: number) => ['admin', 'events', evntSn, 'applications'] as const,
  externalHrEventOptions: ['external-hr-event-options'] as const,
  externalHrRoot: ['admin-external-hr'] as const,
};
