
import { useState } from 'react';
import {
  User,
  Clock,
  ArrowRight,
  FileEdit,
  AlertCircle,
  ShieldCheck,
  RotateCcw,
  Search,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { cn } from "@/lib/utils";

export interface AuditLog {
  id: string;
  // 동작과 중요도는 저장된 판정이 있을 때만 싣는다. 키워드 추측을 넣지 않는다.
  action?: 'CREATE' | 'UPDATE' | 'DELETE' | 'RESTORE';
  entityName: string;
  performedBy: string;
  timestamp: string;
  ipAddress: string;
  changes?: {
    field: string;
    before: string;
    after: string;
  }[];
  severity?: 'low' | 'medium' | 'high';
}

const ACTION_LABEL = { CREATE: '생성', UPDATE: '수정', DELETE: '삭제', RESTORE: '복구' } as const;
const SEVERITY_LABEL = { high: '높음', medium: '보통', low: '낮음' } as const;

interface VisualAuditTimelineProps {
  logs: AuditLog[];
  className?: string;
  title?: string;
}

// 제목은 검색 입력의 이름(`… 검색`)으로만 쓴다 — 보이는 제목과 건수는 목록을 둘러싼 상자(관리자 홈 '최근 실패 요청')가 말한다.
//   기본값은 원천 이름이다: 유일한 소비자는 시스템 로그(tb_sys_log, 4xx 이상 실패 요청)를 넘기며 그것은 보안 감사가 아니다.
export function VisualAuditTimeline({ logs, className, title = "시스템 로그" }: VisualAuditTimelineProps) {
  // 처음 펼쳐 두는 것은 펼칠 변경 내용이 있는 첫 기록이다 — 내용 없는 기록을 펼침 상태로 두지 않는다.
  const [expandedLog, setExpandedLog] = useState<string | null>(() => logs?.find((log) => log.changes?.length)?.id ?? null);
  const [filter, setFilter] = useState<string>('');

  const filteredLogs = (logs || []).filter(Boolean).filter(log =>
    String(log.entityName || '').toLowerCase().includes((filter || '').toLowerCase()) ||
    String(log.performedBy || '').toLowerCase().includes((filter || '').toLowerCase())
  );

  const getSeverityColor = (severity: string) => {
    switch (severity) {
      case 'high': return 'border-destructive bg-destructive text-destructive-foreground';
      case 'medium': return 'border-warning bg-warning text-warning-foreground';
      default: return 'border-success bg-success text-success-foreground';
    }
  };

  const getActionIcon = (action?: string) => {
    switch (action) {
      case 'CREATE': return <ShieldCheck size={16} aria-hidden="true" />;
      case 'DELETE': return <AlertCircle size={16} aria-hidden="true" />;
      case 'RESTORE': return <RotateCcw size={16} aria-hidden="true" />;
      case 'UPDATE': return <FileEdit size={16} aria-hidden="true" />;
      default: return <Clock size={16} aria-hidden="true" />;
    }
  };

  return (
    // p-1: 둘레 스크롤 상자(overflow)가 검색 칸·기록 카드의 초점 고리(2px)를 자르지 않게 두는 여유다.
    <div className={cn("flex flex-col gap-4 p-1", className)}>
      {/* Header */}
      <div className="flex flex-col md:flex-row items-center justify-end gap-3 pb-3 border-b border-border">
        <div className="flex items-center gap-3 w-full md:w-auto">
          <div className="relative flex-1 md:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" size={16} aria-hidden="true" />
            <input
              className="w-full h-[var(--control-h-sm)] bg-background border border-input rounded-md pl-9 pr-3 text-[length:var(--font-size-body)] font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden transition-colors"
              placeholder="검색"
              aria-label={`${title} 검색`}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          {/*
    [2026-08-29] '필터 설정' 아이콘 버튼을 걷었다. onClick 도, 감싸는 Popover/DropdownMenu
    트리거도 없어 눌러도 아무 일이 없었다. 이 컴포넌트가 가진 조건은 위 검색 입력이 쓰는
    filter 하나뿐이라 "더 좁힐 조건" 자체가 없다. 조건이 생기면 그때 되살린다.
  */}
        </div>
      </div>

      {/* Timeline Stream */}
      <div className="relative space-y-2 pl-10 before:absolute before:left-4 before:top-2 before:bottom-2 before:w-1 before:bg-border before:rounded-lg">
        {filteredLogs.map((log) => {
          // 펼칠 변경 내용이 있는 기록만 펼침 단추다. 내용 없는 기록에 단추·펼침 상태를 두면 눌러도 펼쳐지는 것이 없다.
          const expandable = Boolean(log.changes?.length);
          const expanded = expandable && expandedLog === log.id;
          const detailId = `audit-log-detail-${log.id}`;
          const toggle = () => setExpandedLog(expanded ? null : log.id);
          const cardClassName = cn(
            "group rounded-md border transition-colors overflow-hidden",
            expanded ? "bg-card border-primary" : "bg-card border-transparent"
          );
          const summary = (
              <div className="px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="w-8 h-8 rounded-md bg-muted flex items-center justify-center">
                    <User size={16} className="text-muted-foreground" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-3">
                      <span className="text-sm font-bold text-foreground">{log.performedBy}</span>
                      {log.severity ? (
                        <span className={cn("text-xs font-bold px-2 py-0.5 rounded-lg border", getSeverityColor(log.severity))}>
                          중요도 {SEVERITY_LABEL[log.severity]}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm font-bold text-foreground tracking-tight break-all">
                      {log.action ? <><span className="text-primary font-bold">{ACTION_LABEL[log.action]}</span>{' '}</> : null}{log.entityName}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-4">
                  <div className="md:text-right">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                      <Clock size={12} aria-hidden="true" /> {log.timestamp}
                    </div>
                    <p className="text-xs font-bold text-foreground font-mono mt-1 opacity-100">{log.ipAddress}</p>
                  </div>
                  {expandable ? (expanded ? <ChevronUp size={16} className="text-primary" aria-hidden="true" /> : <ChevronDown size={16} className="text-muted-foreground" aria-hidden="true" />) : null}
                </div>
              </div>
          );
          return (
          <div
            key={log.id}
            className="relative"
          >
            {/* Timeline Node Icon */}
            <div className={cn(
              "absolute -left-10 top-0 w-8 h-8 rounded-lg border-4 border-card flex items-center justify-center transition-colors",
              expanded ? "bg-primary text-primary-foreground ring-2 ring-primary/30" : "bg-muted text-muted-foreground"
            )}>
              {getActionIcon(log.action)}
            </div>

            {/* Log Card */}
            {expandable ? (
            <div className={cardClassName}>
              <button
                type="button"
                onClick={toggle}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    // Space 의 기본 동작(스크롤)이 둘레 스크롤 상자와 문서를 함께 움직이지 않게 막는다.
                    e.preventDefault();
                    toggle();
                  }
                }}
                aria-expanded={expanded}
                aria-controls={expanded ? detailId : undefined}
                className={cn(
                  "w-full text-left cursor-pointer focus-visible:outline-hidden focus:ring-2 focus:ring-primary",
                  !expanded && "hover:bg-muted/40"
                )}
              >
                {summary}
              </button>

              {/* Expanded Detail: Side-by-Side Diff (outside button so heading/diff text stay selectable and valid HTML) */}
              {expanded && (
                <div id={detailId} className="px-4 pb-3 pt-3 border-t border-border bg-muted space-y-3">
                  <h4 className="text-xs font-bold text-primary mb-2 flex items-center gap-2">
                    <FileEdit size={12} aria-hidden="true" /> 변경 내용
                  </h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {log.changes?.map((change, cIdx) => (
                      <div key={cIdx} className="space-y-2 p-3 rounded-md bg-card border border-border">
                        <p className="text-[length:var(--font-size-body)] font-bold text-foreground">{change.field}</p>
                        <div className="flex items-center gap-3">
                          <div className="flex-1 p-2 rounded-md bg-destructive/10 border border-destructive/20 text-[length:var(--font-size-body)] font-medium text-destructive-emphasis line-through">
                            {change.before}
                          </div>
                          <ArrowRight size={14} className="text-muted-foreground" aria-hidden="true" />
                          <div className="flex-1 p-2 rounded-md bg-success/10 border border-success/20 text-[length:var(--font-size-body)] font-bold text-success-emphasis">
                            {change.after}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/*
   [2026-08-29] 펼친 로그 아래의 액션 3개('분석 리포트 생성'·'시각화 검증'·'스냅샷 롤백')를
   걷었다. 셋 다 onClick 이 전혀 없어 눌러도 아무 일이 없었다.

   특히 '스냅샷 롤백' 은 빨간 강조로 파괴적 동작을 예고했다. 감사 이력을 되돌리는 API 는
   저장소에 없다 — 이 화면이 읽는 것은 tb_sys_log 조회 결과이고 롤백 개념 자체가 없다.
   관리자가 눌러 보고 "롤백이 됐나?" 를 판단할 수 없는 버튼이 가장 위험하다.
   되살리려면 대상 기능이 먼저 있어야 하고, 롤백은 파괴적이라 사용자 승인 경계다.
 */}
                </div>
              )}
            </div>
            ) : (
              <div className={cardClassName}>{summary}</div>
            )}
          </div>
          );
        })}
      </div>
    </div>
  );
}
