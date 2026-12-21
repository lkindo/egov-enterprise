import type { ReactNode } from 'react';
import { LogIn, MonitorCheck, ShieldAlert, Terminal } from 'lucide-react';
import { cn } from '@/lib/utils';
import { loginMethodLabel } from '@/lib/login-method-label';
import { toDisplayYmd, toSeoulDisplayDateTime } from '@/lib/format-date';
import type { SysLog, LoginLog } from '@/types/foundation/system';
import type { AuditLog } from '@/services/foundation/system/AuditAdminService';
import type { MonitoringTab } from '../monitoring-tabs';

export interface MonitoringColumn<T> {
  header: string;
  accessor: (item: T) => ReactNode;
  className?: string;
}

/** CSV 반출 컬럼 매핑 — 백엔드 DTO(SysLogDto / LoginLog)의 실제 필드명을 따른다. */
export const SYS_LOG_EXPORT_HEADERS = [
  { label: '시스템 로그 일련번호', key: 'sysLogSn' },
  { label: '요청ID', key: 'dmndId' },
  { label: '서비스명', key: 'srvcNm' },
  { label: '메서드', key: 'methodNm' },
  { label: '처리구분', key: 'prcsSeCd' },
  { label: '요청자', key: 'dmndUserId' },
  { label: '요청IP', key: 'rqesterIp' },
  { label: '발생일자', key: 'ocrnYmd' },
  { label: '처리시간(ms)', key: 'prcsTm' },
  { label: '응답코드', key: 'rspnsCd' },
  { label: '오류구분코드', key: 'errSeCd' },
  { label: '오류코드', key: 'errCd' },
];

export const TAB_DESCRIPTION: Record<MonitoringTab, string> = {
  SECURITY: '시스템 로그 탭과 같은 전체 데이터이며 보안 전용 분류를 제공하지 않습니다.',
  SYSTEM: '시스템 로그를 조회합니다. 한 건을 선택하면 아래에 상세가 표시됩니다.',
  LOGIN: '성공·실패·결과 미상 로그인 시도를 조회합니다. 성공 로그인 통계와 집계 범위가 다릅니다.',
  OBSERVABILITY: '애플리케이션 가동 상태와 자원 사용량을 조회합니다.',
};

export const MONITORING_NAV_ITEMS: Array<{ tab: MonitoringTab; icon: ReactNode; label: string }> = [
  { tab: 'SECURITY', icon: <ShieldAlert size={14} />, label: '시스템 로그(감사 보기)' },
  { tab: 'SYSTEM', icon: <Terminal size={14} />, label: '시스템 로그' },
  { tab: 'LOGIN', icon: <LogIn size={14} />, label: '로그인 시도 이력' },
  { tab: 'OBSERVABILITY', icon: <MonitorCheck size={14} />, label: '가동 상태' },
];

export interface BaseListTabConfig<T> {
  columns: MonitoringColumn<T>[];
  data: T[];
  loading: boolean;
  /** 보이는 행이 직전 쪽·조건의 자리표시인가 — 그동안은 지금 조회 조건의 결과가 아니라 반출을 잠근다. */
  isPlaceholderData: boolean;
  refreshing: boolean;
  error: Error | null;
  refetch: () => void;
  keyField: keyof T & string;
  rowId: (item: T) => string | number;
  totalPage: number;
  totalCount?: number;
  searchable: boolean;
  emptyMessage: string;
  exportName: string;
  exportHeaders: { label: string; key: string }[];
  label: string;
}

export type ListTabConfig =
  | (BaseListTabConfig<SysLog> & { kind: 'SYSTEM' })
  | (BaseListTabConfig<LoginLog> & { kind: 'LOGIN' })
  | (BaseListTabConfig<AuditLog> & { kind: 'SECURITY' });

export function buildAuditColumns(selectedItemId: string | number | null): MonitoringColumn<AuditLog>[] {
  return [
    {
      header: '시스템 로그(감사 보기)',
      accessor: (log) => (
        <div className="flex items-center gap-3 py-1">
          <div className={cn(
            'flex size-9 shrink-0 items-center justify-center rounded-md transition-colors',
            selectedItemId === log.sysLogSn ? 'bg-primary text-primary-foreground' : 'bg-primary/10 text-primary',
          )}>
            <ShieldAlert size={16} aria-hidden="true" />
          </div>
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">{log.srvcNm}</span>
              <span className="text-xs tabular-nums text-muted-foreground">{toDisplayYmd(log.ocrnYmd)}</span>
            </div>
            <h4 className="max-w-[280px] truncate text-[length:var(--font-size-body)] font-medium text-foreground">{log.methodNm}</h4>
          </div>
        </div>
      ),
    },
  ];
}

export function buildSystemLogColumns(selectedItemId: string | number | null): MonitoringColumn<SysLog>[] {
  return [
    {
      header: '시스템 로그',
      accessor: (log) => (
        <div className="flex items-center gap-3 py-1">
          <div className={cn(
            'flex size-9 shrink-0 items-center justify-center rounded-md transition-colors',
            selectedItemId === log.sysLogSn ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
          )}>
            <Terminal size={16} aria-hidden="true" />
          </div>
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">{log.srvcNm}</span>
              <span className="text-xs tabular-nums text-muted-foreground">{toDisplayYmd(log.ocrnYmd)}</span>
            </div>
            <h4 className="max-w-[280px] truncate text-[length:var(--font-size-body)] font-medium text-foreground">{log.methodNm}</h4>
          </div>
        </div>
      ),
    },
  ];
}

export function buildLoginLogColumns(selectedItemId: string | number | null): MonitoringColumn<LoginLog>[] {
  return [
    {
      header: '로그인 시도 이력',
      accessor: (log) => (
        <div className="flex items-center gap-3 py-1">
          <div className={cn(
            'flex size-9 shrink-0 items-center justify-center rounded-md transition-colors',
            selectedItemId === log.lgnSn ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
          )}>
            <LogIn size={16} aria-hidden="true" />
          </div>
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">{log.loginId}</span>
              <span className="text-xs tabular-nums text-muted-foreground">{toSeoulDisplayDateTime(log.creatDt)}</span>
            </div>
            <h4 className="max-w-[280px] truncate text-[length:var(--font-size-body)] font-medium text-foreground">{log.loginMthd && loginMethodLabel(log.loginMthd)}</h4>
          </div>
        </div>
      ),
    },
    {
      header: '로그인 결과',
      accessor: (log) => (log.errOccrrAt === 'N' ? '성공' : log.errOccrrAt === 'Y' ? '실패' : '결과 미상'),
    },
  ];
}
