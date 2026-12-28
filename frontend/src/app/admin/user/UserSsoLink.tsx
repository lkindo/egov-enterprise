'use client';

import { useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { canPermission } from '@/lib/auth/permissions';
import { documentSsoLabel } from '@/lib/auth/sso-setting';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { failureMessage } from '@/lib/safe-error-log';
import { ssoService } from '@/services/foundation/auth/ssoService';

const subscribeNever = () => () => {};

/** 사용자 상세의 통합로그인 상태와 끊기. 통합로그인을 쓰지 않는 배포에서는 그리지 않는다. */
export function UserSsoLink({ userId, userName }: { userId: string; userName: string }) {
  const enabled = useSyncExternalStore(subscribeNever, documentSsoLabel, () => null) !== null;
  const { user } = useAuth();
  const { toast } = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const removing = useSingleFlight();
  const queryKey = ['user-sso-link', userId] as const;
  const link = useQuery({ queryKey, queryFn: () => ssoService.linkOfUser(userId), enabled, retry: false, throwOnError: false });
  if (!enabled) return null;

  const handleUnlink = () => removing.run(async () => {
    if (!await confirm({
      title: '통합로그인 끊기', message: `${userName}(${userId}) 님은 비밀번호로 다시 로그인해야 하고, 통합로그인을 쓰려면 본인이 다시 이어야 합니다.`,
      confirmText: '끊기', variant: 'destructive',
    })) return;
    try {
      await ssoService.unlinkUser(userId);
      toast('통합로그인을 끊었습니다.', 'success');
    } catch (error) {
      toast(failureMessage(error, '통합로그인을 끊지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    }
    await queryClient.invalidateQueries({ queryKey });
  });

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2 text-[length:var(--font-size-body)]">
      <p>
        <span className="text-xs text-muted-foreground">통합로그인 </span>
        {link.isError ? '상태를 불러오지 못했습니다.' : !link.data ? '불러오는 중…'
          : link.data.linked ? <>이음{link.data.linkedAt && <span className="tabular-nums"> · {toSeoulDisplayDateTime(link.data.linkedAt).slice(0, 16)}</span>}</> : '잇지 않음'}
      </p>
      {link.isError && <Button type="button" variant="outline" size="sm" disabled={link.isFetching} onClick={() => { void link.refetch(); }}>다시 불러오기</Button>}
      {link.data?.linked && canPermission(user, 'USER_UPDATE') && (
        <Button type="button" variant="outline" size="sm" disabled={removing.pending} aria-busy={removing.pending || undefined} onClick={() => { void handleUnlink(); }}>통합로그인 끊기</Button>
      )}
    </div>
  );
}
