'use client';

import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { UserPlus, X } from 'lucide-react';
import { flattenDepartments } from '@/app/components/ui/recipient-department-source';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { deptAdminService } from '@/services/foundation/system/DeptAdminService';
import type { DocumentBoxTarget } from '@/services/business/docbox/documentService';
import { targetName } from './document-text';

export interface TargetValue { trgtSeCd: DocumentBoxTarget['trgtSeCd']; targetId: string; name: string; writes: boolean }

/** 이미 있는 대상이거나 가득 찼으면 그대로다. */
export function withTarget(value: TargetValue[], target: TargetValue, limit: number): TargetValue[] {
  const present = value.some((other) => other.trgtSeCd === target.trgtSeCd && other.targetId === target.targetId);
  return present || value.length >= limit ? value : [...value, target];
}

/** 이름과 부서가 같은 사람이나 부서가 둘이면 번호를 붙여 가른다. */
const targetLabels = (value: TargetValue[]) => value.map((target) => (
  value.filter((other) => other.name === target.name).length > 1 ? `${target.name} [${target.targetId}]` : target.name
));

/** 문서함을 볼 부서와 사람. 전 직원에게는 읽기만 열 수 있다. 하위 부서는 저절로 들지 않으므로 따로 넣는다. */
export function DocumentBoxTargets({ value, disabled, limit, onChange, onPickPerson }: {
  value: TargetValue[]; disabled: boolean; limit: number; onChange: (next: TargetValue[]) => void;
  /** 사람 검색 창을 연다. 검색 창에도 폼이 있어 저장 폼 안에서 그리면 검색이 저장까지 부른다. */
  onPickPerson: () => void;
}) {
  const { user } = useAuth();
  const id = useId();
  const [department, setDepartment] = useState('');
  const canReadDepartments = canPermission(user, 'DEPT_READ');
  const departments = useQuery({
    queryKey: ['dept-tree', 'document-box'],
    queryFn: () => deptAdminService.getDeptTree(),
    enabled: canReadDepartments,
    staleTime: 5 * 60 * 1000,
    throwOnError: false,
  });
  const full = value.length >= limit;
  const has = (trgtSeCd: TargetValue['trgtSeCd'], targetId: string) => value.some((target) => target.trgtSeCd === trgtSeCd && target.targetId === targetId);
  const add = (target: TargetValue) => onChange(withTarget(value, target, limit));
  const labels = targetLabels(value);
  const options = flattenDepartments(departments.data ?? []).filter((option) => !has('DEPT', option.id));
  const chosen = options.find((option) => option.id === department);

  return (
    <fieldset className="space-y-3 rounded-md border border-border px-4 pb-4 pt-2" tabIndex={-1} data-error-focus="targets">
      <legend className="px-1 text-sm font-medium">{`볼 대상 (${value.length}곳)`}<span aria-hidden="true" className="ml-1 text-destructive-emphasis">*</span><span className="sr-only">필수</span></legend>
      {value.length > 0 && (
        <ul aria-label="볼 대상 목록" className="divide-y divide-border rounded-md border border-border">
          {value.map((target, index) => (
            <li key={`${target.trgtSeCd}-${target.targetId}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 wrap-anywhere">{labels[index]}</span>
              <span className="flex items-center gap-1">
                {target.trgtSeCd === 'ALL' ? <span className="px-2 text-muted-foreground">읽기</span> : (
                  <NativeSelect aria-label={`${labels[index]} 할 수 있는 일`} className="w-36" value={target.writes ? 'WRITE' : 'READ'} disabled={disabled}
                    onChange={(event) => onChange(value.map((other, at) => (at === index ? { ...other, writes: event.target.value === 'WRITE' } : other)))}>
                    <option value="READ">읽기</option>
                    <option value="WRITE">읽고 올리기</option>
                  </NativeSelect>
                )}
                <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`${labels[index]} 빼기`} disabled={disabled} onClick={() => onChange(value.filter((_, at) => at !== index))}><X size={14} aria-hidden="true" /></Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        {canReadDepartments && (
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <div className="min-w-0 space-y-1">
              <label htmlFor={`${id}-department`} className="text-xs text-muted-foreground">부서</label>
              <NativeSelect id={`${id}-department`} className="max-w-60" value={chosen ? department : ''} disabled={disabled || full || options.length === 0} onChange={(event) => setDepartment(event.target.value)}>
                <option value="">부서를 고르세요</option>
                {options.map((option) => <option key={option.id} value={option.id}>{`${'　'.repeat(option.depth)}${option.name}`}</option>)}
              </NativeSelect>
            </div>
            <Button type="button" variant="outline" size="sm" disabled={disabled || full || !chosen} onClick={() => { if (chosen) add({ trgtSeCd: 'DEPT', targetId: chosen.id, name: chosen.name, writes: true }); setDepartment(''); }}>부서 추가</Button>
          </div>
        )}
        <Button type="button" variant="outline" size="sm" disabled={disabled || full} onClick={onPickPerson}><UserPlus size={14} aria-hidden="true" /> 사람 추가</Button>
        {!has('ALL', '') && <Button type="button" variant="outline" size="sm" disabled={disabled || full} onClick={() => add({ trgtSeCd: 'ALL', targetId: '', name: targetName({ trgtSeCd: 'ALL' }), writes: false })}>전 직원에게 읽기 열기</Button>}
      </div>
      {!canReadDepartments && <p className="text-xs text-muted-foreground">부서를 넣으려면 부서 조회 권한이 필요합니다.</p>}
      {departments.isError && <p role="alert" className="text-xs text-destructive-emphasis">부서 목록을 불러오지 못했습니다. <button type="button" className="underline underline-offset-4" onClick={() => { void departments.refetch(); }}>다시 불러오기</button></p>}
    </fieldset>
  );
}
