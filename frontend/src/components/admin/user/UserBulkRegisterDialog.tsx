'use client';

import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { downloadCsv } from '@/app/components/ui/data-export-excel';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { createTemporaryPassword } from '@/lib/auth/temporary-password';
import { userAdminService } from '@/services/foundation/system/UserAdminService';
import { BulkFileStep } from './BulkFileStep';
import { extraValues, isOutcomeUnknown, REGISTER_CHUNK, rejectedRow, type BulkUserRow } from './user-bulk-registration-model';

const PASSWORD_HEADERS = [
  { label: '아이디', key: 'userId' }, { label: '이름', key: 'userNm' }, { label: '부서', key: 'deptPath' },
  { label: '첫 비밀번호', key: 'password' },
];

function RowResult({ row }: { row: BulkUserRow }) {
  if (row.status === 'done') return <Badge>등록됨</Badge>;
  if (row.status === 'unknown') return <Badge variant="outline">확인 필요</Badge>;
  if (row.status === 'waiting') return <span className="text-muted-foreground">등록 전</span>;
  return (
    <ul className="space-y-1 text-destructive-emphasis">
      {row.reason && <li>{row.reason}</li>}
      {row.problems.map((problem) => <li key={problem.column}>{problem.column}: {problem.message}</li>)}
    </ul>
  );
}

const COLUMNS: Column<BulkUserRow>[] = [
  { header: '행', accessor: 'rowNo', className: 'w-16 tabular-nums' },
  { header: '아이디', accessor: (row) => row.userId || '-' },
  { header: '이름', accessor: (row) => row.userNm || '-' },
  {
    header: '부서',
    accessor: (row) => (
      <span className="wrap-anywhere">
        {row.deptPath || '없음'}
        {row.ognzId && <span className="ml-1 text-xs text-muted-foreground">({row.ognzId})</span>}
      </span>
    ),
    className: 'min-w-[10rem]',
  },
  { header: '그 밖의 정보', accessor: (row) => <span className="wrap-anywhere">{extraValues(row).join(' · ') || '-'}</span>, className: 'min-w-[12rem]' },
  { header: '결과', accessor: (row) => <RowResult row={row} />, className: 'min-w-[14rem]' },
];

/**
 * 사용자를 엑셀 파일로 한꺼번에 등록하는 창(ADR-0082). 검사한 사람을 묶음으로 나눠 차례로 등록한다. 한 묶음이 실패하면 거기서 멈추고,
 * 등록됐는지 모르는 사람은 다시 보내지 않는다. 비밀번호는 보낼 때 만들고, 서버가 등록했다고 답한 사람의 것만 남긴다.
 */
export function UserBulkRegisterDialog({ isOpen, onClose, onRegistered }: {
  isOpen: boolean;
  onClose: () => void;
  onRegistered: () => void;
}) {
  const confirm = useConfirm();
  const checkFlight = useSingleFlight();
  const registerFlight = useSingleFlight();
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<BulkUserRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [deliveredCount, setDeliveredCount] = useState(0);
  const stopRef = useRef(false);
  const [stopping, setStopping] = useState(false);
  // 창이 사라진 뒤에는 다음 묶음을 보내지 않는다(화면 전환·로그아웃).
  useEffect(() => () => { stopRef.current = true; }, []);
  const busy = checkFlight.pending || registerFlight.pending;

  const done = rows.filter((row) => row.status === 'done');
  const waiting = rows.filter((row) => row.status === 'waiting');
  const problems = rows.filter((row) => row.status === 'problem');
  const unknown = rows.filter((row) => row.status === 'unknown');
  const started = done.length > 0 || unknown.length > 0 || problems.some((row) => row.reason !== undefined);
  const undelivered = done.length > deliveredCount;
  // 처음 검사에서 고칠 행이 있으면 아무도 등록하지 않는다. 등록을 시작한 뒤에 걸린 사람은 빼고 나머지를 이어서 등록할 수 있다.
  const canRegister = waiting.length > 0 && (started || problems.length === 0);
  useUnsavedChanges({ dirty: undelivered, pending: registerFlight.pending });

  const handleDownloadTemplate = () => checkFlight.run(async () => {
    setError(null);
    try {
      await userAdminService.downloadBulkTemplate();
    } catch (failure) {
      setError(extractErrorMessage(failure, '서식을 내려받지 못했습니다.'));
    }
  });

  const handleSelectFile = (selected: File) => checkFlight.run(async () => {
    if (registerFlight.isRunning()) return;
    setFile(null);
    setRows([]);
    setError(null);
    setDeliveredCount(0);
    try {
      const checked = await userAdminService.checkBulkFile(selected);
      setRows(checked.map((row) => ({ ...row, status: row.problems.length > 0 ? 'problem' : 'waiting' })));
      setFile(selected);
    } catch (failure) {
      setError(extractErrorMessage(failure, '파일을 검사하지 못했습니다. 잠시 후 다시 시도해 주세요.'));
    }
  });

  const handleRegister = () => registerFlight.run(async () => {
    const targets = rows.filter((row) => row.status === 'waiting');
    stopRef.current = false;
    setStopping(false);
    setError(null);
    let changed = false;
    for (let from = 0; from < targets.length && !stopRef.current; from += REGISTER_CHUNK) {
      const chunk = targets.slice(from, from + REGISTER_CHUNK).map((row) => ({ ...row, password: createTemporaryPassword() }));
      const passwords = new Map(chunk.map((row) => [row.rowNo, row.password]));
      try {
        const count = await userAdminService.registerInBulk(chunk.map((row) => ({
          userId: row.userId, userNm: row.userNm, ognzId: row.ognzId, emplNo: row.emplNo, ofcpsNm: row.ofcpsNm,
          emlAddr: row.emlAddr, mblTelno: row.mblTelno, officeTelno: row.officeTelno, pswd: row.password,
        })));
        // 보낸 수와 다르면 누가 등록됐는지 알 수 없다. 등록되지 않은 사람의 비밀번호를 목록에 싣지 않게 확인 필요로 둔다.
        if (count !== chunk.length) throw new Error('등록한 수가 보낸 수와 다릅니다.');
        changed = true;
        setRows((current) => current.map((row) => (passwords.has(row.rowNo) ? { ...row, status: 'done', password: passwords.get(row.rowNo) } : row)));
      } catch (failure) {
        if (isOutcomeUnknown(failure)) {
          changed = true;
          setRows((current) => current.map((row) => (passwords.has(row.rowNo) ? { ...row, status: 'unknown' } : row)));
          setError('서버의 답을 확인하지 못해 일부 사용자가 등록됐는지 알 수 없습니다. 사용자 목록에서 확인하고, 등록됐으면 비밀번호를 초기화해 주세요.');
        } else {
          const rejected = rejectedRow(failure, chunk);
          if (rejected) setRows((current) => current.map((row) => (row.rowNo === rejected.row.rowNo ? { ...row, status: 'problem', reason: rejected.reason } : row)));
          setError(rejected
            ? `${rejected.row.rowNo}행의 ${rejected.row.userId}을(를) 등록할 수 없어 멈췄습니다. 이 묶음은 아무도 등록하지 않았습니다.`
            : extractErrorMessage(failure, '사용자를 등록하지 못해 멈췄습니다. 이 묶음은 아무도 등록하지 않았습니다.'));
        }
        break;
      }
    }
    if (changed) onRegistered();
  });

  const handleDownloadPasswords = () => {
    downloadCsv(done, PASSWORD_HEADERS, '첫_비밀번호');
    setDeliveredCount(done.length);
  };

  /** 보내던 묶음은 끝까지 기다리고 다음 묶음부터 보내지 않는다. */
  const handleStop = () => {
    stopRef.current = true;
    setStopping(true);
  };

  const handleClose = async () => {
    if (registerFlight.isRunning()) {
      handleStop();
      return;
    }
    if (checkFlight.isRunning()) return;
    if (undelivered && !(await confirm({
      title: '비밀번호 목록을 받지 않았습니다',
      message: '창을 닫으면 등록한 사용자의 첫 비밀번호를 다시 볼 수 없습니다. 목록 없이 닫으면 한 사람씩 비밀번호를 초기화해야 합니다.',
      confirmText: '받지 않고 닫기', cancelText: '돌아가기', variant: 'destructive',
    }))) return;
    setFile(null);
    setRows([]);
    setError(null);
    setDeliveredCount(0);
    onClose();
  };

  return (
    <StandardModal
      isOpen={isOpen} onClose={() => void handleClose()} closeDisabled={checkFlight.pending} title="사용자 엑셀 등록" maxWidth="5xl"
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          {done.length > 0 && (
            <Button type="button" variant={undelivered ? 'default' : 'outline'} onClick={handleDownloadPasswords} disabled={busy} className="gap-1.5">
              <Download size={16} aria-hidden="true" /> 비밀번호 목록 받기
            </Button>
          )}
          {registerFlight.pending
            ? <Button type="button" variant="outline" onClick={handleStop} disabled={stopping}>{stopping ? '멈추는 중…' : '멈추기'}</Button>
            : <Button type="button" variant="outline" onClick={() => void handleClose()} disabled={busy}>닫기</Button>}
          {(waiting.length > 0 || !started) && (
            <Button type="button" onClick={() => void handleRegister()} disabled={registerFlight.pending || checkFlight.pending || !canRegister} aria-busy={registerFlight.pending || undefined}>
              {registerFlight.pending ? '등록 중…' : `${started ? '남은 ' : ''}${waiting.length.toLocaleString()}명 등록`}
            </Button>
          )}
        </div>
      )}
    >
      <div className="space-y-4">
        <BulkFileStep
          description="서식에 새 사용자를 적어 올리면 등록하기 전에 검사 결과를 보여 줍니다. 첫 비밀번호는 사람마다 다르게 만들고, 본인이 처음 로그인할 때 바꿉니다."
          fileName={file?.name ?? null} checking={checkFlight.pending} disabled={registerFlight.pending || undelivered} error={error}
          onDownloadTemplate={() => void handleDownloadTemplate()} onSelectFile={(selected) => void handleSelectFile(selected)}
        />
        {file && (
          <>
            <p role="status" className="text-sm">
              {!started && problems.length > 0
                ? `고칠 행이 ${problems.length.toLocaleString()}개 있습니다. 파일을 고쳐 다시 골라 주세요.`
                : `전체 ${rows.length.toLocaleString()}명 · 등록됨 ${done.length.toLocaleString()} · 등록 전 ${waiting.length.toLocaleString()}`
                  + `${problems.length > 0 ? ` · 등록 못 함 ${problems.length.toLocaleString()}` : ''}${unknown.length > 0 ? ` · 확인 필요 ${unknown.length.toLocaleString()}` : ''}`}
            </p>
            {done.length > 0 && (
              <p className="text-sm text-muted-foreground">
                비밀번호 목록에는 등록된 사람만 들어 있습니다. 본인에게 전한 뒤 파일을 지워 주세요.
              </p>
            )}
            <div className="max-h-[50dvh] overflow-auto">
              <StandardDataTable<BulkUserRow>
                accessibleLabel="사용자 파일 검사 결과" columns={COLUMNS} keyField="rowNo"
                data={!started && problems.length > 0 ? problems : rows} emptyMessage="파일에 등록할 사용자가 없습니다."
              />
            </div>
          </>
        )}
      </div>
    </StandardModal>
  );
}
