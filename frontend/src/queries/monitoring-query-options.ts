import { queryOptions } from '@tanstack/react-query';
import { monitoringAdminService } from '@/services/foundation/system/MonitoringAdminService';

// [2026-10-18] actuator 대시보드 지표(dashboard)는 걷었다 — 그것을 그리던 /admin/observability 는 next.config 가 먼저
//   감시 허브로 보내 실행될 수 없었고, 화면을 redirect 스텁으로 바꾸며 전용 코드를 지웠다.
export const monitoringKeys = {
  all: ['monitoring'] as const,
  health: () => [...monitoringKeys.all, 'health'] as const,
  metrics: () => [...monitoringKeys.all, 'metric'] as const,
  cpu: () => [...monitoringKeys.metrics(), 'cpu'] as const,
  memory: () => [...monitoringKeys.metrics(), 'memory'] as const,
  auditLogsRoot: ['admin-audit-logs'] as const,
  systemLogsRoot: ['admin-system-logs'] as const,
  loginLogsRoot: ['admin-login-logs'] as const,
  attachmentIntegrity: ['admin-attachment-integrity'] as const,
};

export const monitoringQueryOptions = {
  health: () => queryOptions({
    queryKey: monitoringKeys.health(),
    queryFn: () => monitoringAdminService.getHealth(),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    // 실패는 관측 패널이 '상태 미확인'과 배너로 알린다 — 첫 조회의 5xx 가 감시 허브 전체를 오류 경계로 바꾸지 않게 한다.
    throwOnError: false,
  }),
  cpu: () => queryOptions({
    queryKey: monitoringKeys.cpu(),
    queryFn: () => monitoringAdminService.getCpuUsage(),
    refetchInterval: 5_000,
    refetchIntervalInBackground: false,
  }),
  memory: () => queryOptions({
    queryKey: monitoringKeys.memory(),
    queryFn: () => monitoringAdminService.getMemoryUsage(),
    refetchInterval: 5_000,
    refetchIntervalInBackground: false,
  }),
};
