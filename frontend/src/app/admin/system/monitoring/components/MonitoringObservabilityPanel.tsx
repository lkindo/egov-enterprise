'use client';

import dynamic from 'next/dynamic';
import { AlertCircle, CheckCircle2, Database, Network } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { toDisplayDateTime } from '@/lib/format-date';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { useChartColors } from '@/lib/hooks/useChartColors';
import type { AttachmentIntegrityReport } from '@/services/foundation/system/AttachmentIntegrityService';
import type { HealthResponse } from '@/services/foundation/system/MonitoringAdminService';
import { StatusIndicator } from './MonitoringPanels';

// dynamic fallback 은 실제 차트와 동일 높이를 잡아 청크 도착 시 레이아웃 시프트(CLS)를 없앤다.
const GaugeChart = dynamic(
  () => import('@/app/components/ui/observability-charts').then((mod) => mod.GaugeChart),
  {
    ssr: false,
    loading: () => <Skeleton className="h-[240px] w-full rounded-lg" />,
  },
);

interface MonitoringObservabilityPanelProps {
  /** 상태 지표(health·CPU·메모리)를 읽을 수 있는가(OPS_READ). 거짓이면 지표 대신 권한 안내를 보인다 — 허브는 그때 지표를 조회하지 않는다. */
  canViewStatus: boolean;
  /** 첨부 정합성 점검을 실행할 수 있는가(FILE_AUDIT). 거짓이면 점검 실행 단추 대신 권한 안내를 보인다. */
  canAuditFiles: boolean;
  isActuatorUnavailable: boolean;
  isHealthKnown: boolean;
  healthStatus: string | null;
  healthUpdatedAt: number;
  healthData: HealthResponse | undefined;
  cpuUsage: number | null;
  memUsage: number | null;
  integrityReport: AttachmentIntegrityReport | undefined;
  integrityError: unknown;
  isIntegrityRunning: boolean;
  onRetryHealth: () => void;
  onRunIntegrityScan: () => void;
}

export function MonitoringObservabilityPanel({
  canViewStatus,
  canAuditFiles,
  isActuatorUnavailable,
  isHealthKnown,
  healthStatus,
  healthUpdatedAt,
  healthData,
  cpuUsage,
  memUsage,
  integrityReport,
  integrityError,
  isIntegrityRunning,
  onRetryHealth,
  onRunIntegrityScan,
}: MonitoringObservabilityPanelProps) {
  const chartColors = useChartColors();
  // 지시등은 지금 확인된 응답만 그린다 — 갱신이 실패한 뒤 남은 이전 응답(UP)을 그리면 '상태 미확인' 제목과 어긋난다.
  const knownHealth = isHealthKnown ? healthData : undefined;
  const redisHealth = healthData?.components?.redis;

  return (
    <div className="space-y-4">
      {!canViewStatus && (
        <p role="status" className="text-[length:var(--font-size-body)] text-muted-foreground">
          가동 상태 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.
        </p>
      )}

      {isActuatorUnavailable && (
        <div role="alert" className="flex items-start gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3">
          <AlertCircle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-destructive-emphasis" />
          <div className="space-y-2">
            <p className="text-[length:var(--font-size-body)] font-semibold text-foreground">서버 상태 정보를 가져오지 못했습니다</p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              다시 시도하거나 운영 담당자에게 알려 주세요.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRetryHealth}
              className="rounded-lg text-xs font-bold h-[var(--control-h)]"
            >
              다시 시도
            </Button>
          </div>
        </div>
      )}

      {/* DB↔저장소 정합성 점검 — 전량을 훑으므로 누를 때만 실행한다. */}
      <div className="space-y-3 rounded-md border border-border p-4">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="space-y-1">
            <h2 className="text-[length:var(--font-size-body)] font-semibold text-foreground">
              첨부 정합성 (DB ↔ 저장소)
            </h2>
            <p className="text-xs text-muted-foreground leading-relaxed">
              첨부 레코드와 저장소 실물을 대조합니다. 전량을 훑으므로 누를 때만 실행됩니다.
            </p>
          </div>
          {canAuditFiles ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRunIntegrityScan}
              disabled={isIntegrityRunning}
              aria-busy={isIntegrityRunning || undefined}
              className="rounded-lg text-xs font-bold shrink-0 h-[var(--control-h)]"
            >
              {isIntegrityRunning ? '점검 중…' : '점검 실행'}
            </Button>
          ) : (
            <p role="status" className="text-xs text-muted-foreground">
              첨부 정합성 점검 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.
            </p>
          )}
        </div>

        {Boolean(integrityError) && (
          <div role="alert" className="text-xs font-medium text-destructive-emphasis">
            {getHttpStatus(integrityError) === 403
              ? '첨부 정합성 점검 권한이 없습니다. 시스템 관리자에게 문의해 주세요.'
              : '점검을 실행하지 못했습니다. 잠시 후 다시 시도해 주세요.'}
          </div>
        )}

        {integrityReport && !integrityError && (
          integrityReport.missing === 0 ? (
            <p role="status" className="text-xs font-bold text-success-emphasis">
              첨부 {integrityReport.checked.toLocaleString()}건 모두 저장소에 실물이 있습니다.
            </p>
          ) : (
            <div role="alert" className="space-y-3">
              <p className="text-xs font-bold text-destructive-emphasis">
                첨부 {integrityReport.checked.toLocaleString()}건 중{' '}
                <strong>{integrityReport.missing.toLocaleString()}건</strong>이 저장소에 없습니다.
                저장소 설정이 바뀌었거나 파일이 유실됐습니다.
              </p>
              {integrityReport.samples.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">
                    조치 대상 예시 (최대 {integrityReport.samples.length}건)
                  </p>
                  <ul className="max-h-48 overflow-y-auto rounded border border-border bg-muted/40 p-3 space-y-1">
                    {integrityReport.samples.map((sample) => (
                      <li key={sample} className="text-[11px] font-mono text-muted-foreground break-all">
                        {sample}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )
        )}

        {integrityReport && !integrityError && (
          <div className="space-y-2 border-t border-border pt-3">
            <p className="text-xs text-muted-foreground">저장소 → DB 역방향</p>
            <p className="text-xs font-medium text-muted-foreground break-all">
              훑은 범위: <span className="font-mono">{integrityReport.storageRoot}</span>
            </p>
            {integrityReport.orphanCandidates === 0 && integrityReport.undecidable === 0 ? (
              <p role="status" className="text-xs font-bold text-success-emphasis">
                저장소 실물 {integrityReport.storedFilesChecked.toLocaleString()}건 모두 DB 레코드가 있습니다.
              </p>
            ) : (
              <div className="space-y-2">
                <p className="text-xs font-bold text-foreground">
                  저장소 실물 {integrityReport.storedFilesChecked.toLocaleString()}건 중{' '}
                  <strong>{integrityReport.orphanCandidates.toLocaleString()}건</strong>이 DB 레코드를 찾지 못했고,{' '}
                  <strong>{integrityReport.undecidable.toLocaleString()}건</strong>은 판정하지 않았습니다.
                </p>
                <p className="text-[11px] text-muted-foreground">
                  후보는 <strong>업로드가 아직 커밋되지 않은 파일일 수 있습니다.</strong> 지우기 전에
                  시간을 두고 다시 점검해 같은 항목이 남는지 확인해 주세요. 판정하지 않은 항목은
                  옛 저장 규약이라 이 점검이 대응 레코드를 찾을 수 없는 것이며, 고아라는 뜻이 아닙니다.
                </p>
                {integrityReport.orphanSamples.length > 0 && (
                  <ul className="max-h-48 overflow-y-auto rounded border border-border bg-muted/40 p-3 space-y-1">
                    {integrityReport.orphanSamples.map((sample) => (
                      <li key={sample} className="text-[11px] font-mono text-muted-foreground break-all">
                        {sample}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {canViewStatus && (
        <>
          {/* 실측(액추에이터) 기반 지표 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <GaugeChart value={cpuUsage === null ? null : Number(cpuUsage.toFixed(1))} title="CPU 사용률" unit="%" color={chartColors.series[1]} />
            <GaugeChart value={memUsage === null ? null : Number(memUsage.toFixed(1))} title="메모리 사용률" unit="%" color={chartColors.series[0]} />
          </div>

          <div className="rounded-md border border-surface-inverse-border bg-surface-inverse p-4 text-surface-inverse-foreground">
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <div className={cn(
                  'size-2.5 shrink-0 rounded-full',
                  !isHealthKnown ? 'bg-warning' : healthStatus === 'UP' ? 'bg-success' : 'bg-destructive',
                )} />
                <h2 className="text-lg font-semibold tracking-tight">
                  {!isHealthKnown
                    ? '시스템 상태 미확인'
                    : healthStatus === 'UP'
                      ? `시스템 상태: 정상 (health 응답 UP, ${toDisplayDateTime(healthUpdatedAt)} 기준)`
                      : `시스템 상태: 점검 필요 (health 응답: ${healthStatus})`}
                </h2>
              </div>
              {/* 기본 백엔드에는 Redis 가 없다 — health 응답에 redis 구성요소가 있을 때(도입처가 붙인 경우)만 그 카드를 그린다. */}
              <div className={cn('grid grid-cols-1 gap-3', redisHealth ? 'md:grid-cols-3' : 'md:grid-cols-2')}>
                <StatusIndicator label="API 서버" status={knownHealth?.status || 'UNKNOWN'} icon={Network} />
                <StatusIndicator label="데이터베이스" status={knownHealth?.components?.db?.status || 'UNKNOWN'} icon={Database} />
                {redisHealth && (
                  <StatusIndicator label="Redis 캐시" status={knownHealth?.components?.redis?.status || 'UNKNOWN'} icon={CheckCircle2} />
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
