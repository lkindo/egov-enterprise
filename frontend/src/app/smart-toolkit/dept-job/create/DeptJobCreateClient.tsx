'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useQueryClient } from '@tanstack/react-query';
import { deptJobKeys } from '@/queries/dept-job-keys';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Briefcase, ArrowLeft } from 'lucide-react';
import { useToast } from '@/app/components/ui/toast';
import { failureMessage } from '@/lib/safe-error-log';
import { deptJobUserService } from '@/services/business/user/deptJob/DeptJobUserService';
import { DeptJobForm, DeptJobFormValues } from '@/components/business/deptJob/DeptJobForm';
import { extractFieldErrors } from '@/app/actions/actionUtils';

/** 목록을 거치지 않고 등록 주소로 직접 들어올 수 있다. */
export default function DeptJobCreateClient() {
  const { user, loading } = useAuth();
  const canCreateJob = canPermission(user, 'DEPT_JOB_CREATE');
  const toast = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const completedRef = useRef(false);
  const pendingRef = useRef(false);
  const [editState, setEditState] = useState({ dirty: false, pending: false });
  useUnsavedChanges(() => ({
    dirty: canCreateJob && editState.dirty && !completedRef.current,
    pending: (pendingRef.current || (canCreateJob && editState.pending)) && !completedRef.current,
  }));

  const handleSubmit = async (values: DeptJobFormValues) => {
    pendingRef.current = true;
    try {
      const newSn = await deptJobUserService.createDeptJob(values);
      completedRef.current = true;
      toast.success('업무가 등록되었습니다.');
      await queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
      // 응답에 식별자가 없으면(구버전 서버 등) 목록으로 되돌린다.
      router.push(newSn ? `/smart-toolkit/dept-job/${newSn}` : '/smart-toolkit/dept-job');
    } catch (error) {
      if (extractFieldErrors(error)) throw error;
      toast.error(failureMessage(error, '업무 등록에 실패했습니다.'));
    } finally { pendingRef.current = false; }
  };

  return (
    <div className="pb-6">
      <Card className="border-border shadow-sm">
        <CardHeader className="flex flex-row items-center justify-between gap-3 border-b border-border pb-6">
          <h1 className="text-xl font-bold tracking-tight flex items-center gap-2">
            <Briefcase size={20} aria-hidden="true" />
            부서 업무 등록
          </h1>
          <Button variant="outline" size="sm" onClick={() => router.push('/smart-toolkit/dept-job')} className="shrink-0">
            <ArrowLeft aria-hidden="true" /> 목록으로
          </Button>
        </CardHeader>
        <CardContent className="pt-6">
          {canCreateJob ? (
            <DeptJobForm
              mode="create"
              onSubmit={handleSubmit}
              onEditStateChange={setEditState}
              onCancel={() => router.push('/smart-toolkit/dept-job')}
            />
          ) : (
            <p role="status">{loading ? '권한을 확인하고 있습니다.' : '부서 업무를 등록할 권한이 없습니다.'}</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
