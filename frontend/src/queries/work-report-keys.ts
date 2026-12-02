/**
 * 업무 보고 목록 조회·무효화 키. 기능을 뺀 생성물에서 연쇄 제거에 걸리지 않게 어떤 모듈도 import 하지 않는다.
 */
export const workReportKeys = {
  all: ['work-reports'] as const,
  list: (searchKeyword: string, page: number, pageUnit: number) =>
    [...workReportKeys.all, searchKeyword, page, pageUnit] as const,
};
