/**
 * 알림 조회 키. 알림 센터의 목록·미확인 수(`center`)와 종류별 수신 설정(`settings`)은 서로 무효화하지 않게 갈라 둔다 —
 * 새 알림이 올 때마다 `center` 를 다시 읽는데, 그때 열려 있는 설정 창까지 다시 읽을 까닭이 없다.
 *
 * 기능을 뺀 생성물에서 연쇄 제거에 걸리지 않게 어떤 모듈도 import 하지 않는다.
 */
export const notificationKeys = {
  center: ['notifications', 'center'] as const,
  settings: ['notifications', 'settings'] as const,
};
