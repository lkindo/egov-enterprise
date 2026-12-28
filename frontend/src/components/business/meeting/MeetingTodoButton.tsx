'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { failureMessage } from '@/lib/safe-error-log';
import { meetingService, refreshMeetings, type MeetingTodo } from '@/services/business/meeting/meetingService';

/** 맡은 사람이 할 일을 끝냈다고 적거나 되돌린다. 업무로 만든 할 일은 그 업무에서 끝내므로 그리지 않는다. */
export function MeetingTodoButton({ todo, mtgSn, cfmtnCycl }: { todo: Pick<MeetingTodo, 'mtgTodoSn' | 'todoNm' | 'cmptnDt' | 'job'>; mtgSn: number; cfmtnCycl: number }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const marking = useSingleFlight();
  if (todo.job?.present) return null;
  const done = Boolean(todo.cmptnDt);
  const handleMark = () => marking.run(async () => {
    try {
      await meetingService.completeTodo(mtgSn, todo.mtgTodoSn, cfmtnCycl, !done);
      toast(done ? '끝냄 표시를 지웠습니다.' : '할 일을 끝냈습니다.', 'success');
    } catch (error) {
      toast(failureMessage(error, '표시를 바꾸지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshMeetings(queryClient);
    }
  });
  return (
    <Button type="button" variant="outline" size="sm" disabled={marking.pending} aria-busy={marking.pending || undefined} onClick={() => { void handleMark(); }}>
      <span className="sr-only">{todo.todoNm}</span> {done ? '되돌리기' : '끝냄'}
    </Button>
  );
}
