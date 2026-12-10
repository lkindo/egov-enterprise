import { Button } from '@/components/ui/button';
import { DataExportExcel } from '@/app/components/ui/data-export-excel';
import { StandardModal } from '@/app/components/ui/standard-modal';
import type { ListTabConfig } from './monitoring-list-columns';

interface MonitoringSelectedItemDetailProps {
  selectedItem: object | null | undefined;
  selectedItemId: string | number | null;
  onClose: () => void;
}

export function MonitoringSelectedItemDetail({
  selectedItem,
  selectedItemId,
  onClose,
}: MonitoringSelectedItemDetailProps) {
  if (!selectedItem) return null;

  return (
    <section
      aria-label="선택 항목 상세"
      className="rounded-md border border-border bg-card"
    >
      <header className="flex items-start justify-between gap-2 border-b border-border p-[var(--filter-pad)]">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">
            선택 항목 상세
          </h2>
          <p className="mt-1 text-[length:var(--font-size-body)] text-muted-foreground">
            식별자 {selectedItemId}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={onClose}>닫기</Button>
      </header>
      <div className="p-[var(--filter-pad)]">
        <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded border border-border bg-muted p-3 text-xs text-foreground">
          {JSON.stringify(selectedItem, null, 2)}
        </pre>
      </div>
    </section>
  );
}

interface MonitoringReportModalProps {
  isOpen: boolean;
  listConfig: ListTabConfig | null;
  listTabLabels: string;
  onClose: () => void;
}

export function MonitoringReportModal({
  isOpen,
  listConfig,
  listTabLabels,
  onClose,
}: MonitoringReportModalProps) {
  return (
    <StandardModal
      isOpen={isOpen}
      onClose={onClose}
      title="현재 조회 결과 반출"
      maxWidth="xl"
    >
      <div className="p-10 space-y-8 font-sans">
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground leading-relaxed">
            {listConfig
              ? `‘${listConfig.label}’ 탭에서 현재 조회된 ${listConfig.data.length}건을 엑셀(CSV · UTF-8 BOM)로 내려받습니다. 이 모달은 현재 페이지만 반출하며, 페이지를 이동한 뒤 다시 실행하면 해당 페이지가 반출됩니다.`
              : `현재 탭은 목록 데이터가 없어 반출할 수 없습니다. ${listTabLabels} 탭에서 실행해 주세요.`}
          </p>
        </div>

        {listConfig && listConfig.data.length > 0 ? (
          <DataExportExcel<object>
            scope="page"
            data={listConfig.data}
            headers={listConfig.exportHeaders}
            filename={listConfig.exportName}
            disabled={listConfig.isPlaceholderData || listConfig.error !== null}
            className="w-full h-11 flex items-center justify-center gap-2 rounded-lg bg-surface-inverse text-surface-inverse-foreground font-bold text-xs tracking-tight hover:bg-primary hover:text-primary-foreground dark:bg-primary dark:text-primary-foreground transition-all disabled:pointer-events-none disabled:opacity-50"
          />
        ) : (
          <div className="p-6 rounded-lg border-2 border-dashed border-border bg-muted/40 text-xs font-bold text-muted-foreground text-center">
            반출할 데이터가 없습니다.
          </div>
        )}

        <div className="flex gap-4">
          <Button variant="outline" onClick={onClose} className="flex-1 rounded-lg font-bold text-xs tracking-tight">
            닫기
          </Button>
        </div>
      </div>
    </StandardModal>
  );
}
