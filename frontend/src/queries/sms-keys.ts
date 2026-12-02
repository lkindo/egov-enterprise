/**
 * SMS 발송 이력·상태·수신자 조회 키. 기능을 뺀 생성물에서 연쇄 제거에 걸리지 않게 어떤 모듈도 import 하지 않는다.
 */
export const smsKeys = {
  all: ['admin-sms'] as const,
  list: (searchCondition: string, searchKeyword: string, page: number, pageSize: number) =>
    [...smsKeys.all, searchCondition, searchKeyword, page, pageSize] as const,
  deliveryStatus: ['admin-sms-delivery-status'] as const,
  recipients: (smsTrsmSn: number | undefined) => ['sms-recipients', smsTrsmSn] as const,
};
