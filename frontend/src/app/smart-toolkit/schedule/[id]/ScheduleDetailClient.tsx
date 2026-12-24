'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { ScheduleDetail, useScheduleDetail } from '@/components/business/schedule/ScheduleDetail';
import { ScheduleDeleteDialog, ScheduleEditDialog, useScheduleEditor } from '@/components/business/schedule/ScheduleEditor';
import { useReturnToList } from '@/lib/navigation/use-return-to-list';
import { invalidateDeletedSchedule, invalidateSchedules } from '../schedule-query-keys';

const CALENDAR = '/smart-toolkit/schedule';

/** 일정 상세 화면. 알림이 이 주소를 연다. 내용은 달력의 상세 창과 같은 부품이 그린다. */
export default function ScheduleDetailClient({ schdlSn }: { schdlSn: number }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const returnToList = useReturnToList({ fallback: CALENDAR, origins: [CALENDAR, `${CALENDAR}/dept`] });
  const { schedule } = useScheduleDetail(schdlSn);
  const editor = useScheduleEditor({
    onChanged: () => invalidateSchedules(queryClient),
    onDeleted: () => {
      router.push(CALENDAR);
      return invalidateDeletedSchedule(queryClient);
    },
  });
  const isBusy = editor.pendingAction !== null || editor.editing !== null || editor.removing !== null;
  const deleting = editor.pendingAction?.type === 'delete';

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <nav aria-label="현재 위치" className="flex items-center gap-2 text-xs text-muted-foreground">
        <Link href={CALENDAR} className="hover:underline">일정</Link>
        <span aria-hidden="true">/</span>
        <span className="font-medium text-foreground">일정 상세</span>
      </nav>
      <Card className="border-border shadow-sm">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4 border-b border-border pb-6">
          <h1 className="min-w-0 break-words text-xl font-bold tracking-tight">{schedule ? schedule.schdlNm || '(제목 없음)' : '일정 상세'}</h1>
          {schedule && (editor.canEdit(schedule) || editor.canRemove(schedule)) && (
            <div className="flex shrink-0 gap-2">
              {editor.canEdit(schedule) && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isBusy}
                  aria-busy={editor.pendingAction?.type === 'open' || undefined}
                  onClick={() => { void editor.openEdit(schedule); }}
                >
                  <Pencil size={14} aria-hidden="true" /> 수정
                </Button>
              )}
              {editor.canRemove(schedule) && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isBusy}
                  aria-busy={deleting || undefined}
                  aria-label={deleting ? '일정 삭제 중' : '일정 삭제'}
                  className="text-destructive-emphasis hover:bg-destructive/10 hover:text-destructive-emphasis"
                  onClick={() => { void editor.handleRemove(schedule); }}
                >
                  <Trash2 size={14} aria-hidden="true" /> 삭제
                </Button>
              )}
            </div>
          )}
        </CardHeader>
        <CardContent className="pt-6">
          <ScheduleDetail schdlSn={schdlSn} />
        </CardContent>
      </Card>
      <Button variant="ghost" onClick={returnToList}>
        <ArrowLeft size={16} aria-hidden="true" /> 목록으로
      </Button>
      <ScheduleEditDialog editor={editor} />
      <ScheduleDeleteDialog editor={editor} />
    </div>
  );
}
