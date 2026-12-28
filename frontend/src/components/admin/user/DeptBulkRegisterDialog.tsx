'use client';

import { useState } from 'react';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { deptAdminService, type DeptBulkCheckRow } from '@/services/foundation/system/DeptAdminService';
import { BulkFileStep } from './BulkFileStep';

const COLUMNS: Column<DeptBulkCheckRow>[] = [
  { header: '행', accessor: 'rowNo', className: 'w-16 tabular-nums' },
  {
    header: '부서 경로',
    accessor: (row) => (
      <span className="wrap-anywhere">
        {row.path || '-'}
        {row.ognzId && <span className="ml-1 text-xs text-muted-foreground">({row.ognzId})</span>}
      </span>
    ),
    className: 'min-w-[14rem]',
  },
  { header: '설명', accessor: (row) => <span className="line-clamp-3 whitespace-pre-line wrap-anywhere">{row.ognzExpln || '-'}</span>, className: 'min-w-[10rem]' },
  {
    header: '결과',
    accessor: (row) => {
      if (row.problems.length > 0) {
        return <ul className="space-y-1 text-destructive-emphasis">{row.problems.map((problem) => <li key={problem.column}>{problem.column}: {problem.message}</li>)}</ul>;
      }
      return row.ognzId ? <Badge variant="outline">이미 있음</Badge> : <Badge>새 부서</Badge>;
    },
    className: 'min-w-[14rem]',
  },
];

/** 부서를 엑셀 파일로 한꺼번에 등록하는 창. 이미 있는 부서는 건너뛴다. */
export function DeptBulkRegisterDialog({ isOpen, onClose, onRegistered }: {
  isOpen: boolean;
  onClose: () => void;
  onRegistered: () => void;
}) {
  const { toast } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<DeptBulkCheckRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const checkFlight = useSingleFlight();
  const registerFlight = useSingleFlight();
  const busy = checkFlight.pending || registerFlight.pending;

  const problemRows = rows.filter((row) => row.problems.length > 0);
  const newCount = rows.filter((row) => row.problems.length === 0 && !row.ognzId).length;

  const reset = () => {
    setFile(null);
    setRows([]);
    setError(null);
  };

  const handleClose = () => {
    if (checkFlight.isRunning() || registerFlight.isRunning()) return;
    reset();
    onClose();
  };

  const handleDownloadTemplate = () => checkFlight.run(async () => {
    setError(null);
    try {
      await deptAdminService.downloadBulkTemplate();
    } catch (failure) {
      setError(extractErrorMessage(failure, '서식을 내려받지 못했습니다.'));
    }
  });

  const handleSelectFile = (selected: File) => checkFlight.run(async () => {
    if (registerFlight.isRunning()) return;
    reset();
    try {
      setRows(await deptAdminService.checkBulkFile(selected));
      setFile(selected);
    } catch (failure) {
      setError(extractErrorMessage(failure, '파일을 검사하지 못했습니다. 잠시 후 다시 시도해 주세요.'));
    }
  });

  const handleRegister = () => registerFlight.run(async () => {
    setError(null);
    try {
      const count = await deptAdminService.registerInBulk(rows.map(({ path, ognzExpln, ognzId, upOgnzId }) => ({ path, ognzExpln, ognzId, upOgnzId })));
      toast(`부서 ${count.toLocaleString()}개를 등록했습니다.`, 'success');
      onRegistered();
      reset();
      onClose();
    } catch (failure) {
      setError(extractErrorMessage(failure, '부서를 등록하지 못했습니다. 파일을 다시 골라 검사해 주세요.'));
    }
  });

  return (
    <StandardModal
      isOpen={isOpen} onClose={handleClose} closeDisabled={busy} title="부서 엑셀 등록" maxWidth="4xl"
      footer={(
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={handleClose} disabled={busy}>닫기</Button>
          <Button type="button" onClick={() => void handleRegister()} disabled={registerFlight.pending || checkFlight.pending || problemRows.length > 0 || newCount === 0} aria-busy={registerFlight.pending || undefined}>
            {registerFlight.pending ? '등록 중…' : `새 부서 ${newCount.toLocaleString()}개 등록`}
          </Button>
        </div>
      )}
    >
      <div className="space-y-4">
        <BulkFileStep
          description="서식에 부서를 '경영본부 > 인사팀'처럼 경로로 적어 올립니다. 이미 있는 부서는 건너뛰고, 이름이나 설명을 고치지 않습니다."
          fileName={file?.name ?? null} checking={checkFlight.pending} disabled={registerFlight.pending} error={error}
          onDownloadTemplate={() => void handleDownloadTemplate()}
          onSelectFile={(selected) => void handleSelectFile(selected)}
        />
        {file && (
          <>
            <p role="status" className="text-sm">
              {problemRows.length > 0
                ? `고칠 행이 ${problemRows.length.toLocaleString()}개 있습니다. 파일을 고쳐 다시 골라 주세요.`
                : `새 부서 ${newCount.toLocaleString()}개, 이미 있는 부서 ${(rows.length - newCount).toLocaleString()}개입니다.`}
            </p>
            <div className="max-h-[50dvh] overflow-auto">
              <StandardDataTable<DeptBulkCheckRow>
                accessibleLabel="부서 파일 검사 결과" columns={COLUMNS} keyField="rowNo"
                data={problemRows.length > 0 ? problemRows : rows} emptyMessage="파일에 등록할 부서가 없습니다."
              />
            </div>
          </>
        )}
      </div>
    </StandardModal>
  );
}
