'use client';

import { useEffect, useId, useRef } from 'react';
import { focusManager, useMutation, useQueryClient } from '@tanstack/react-query';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import { useNotificationSettings } from '@/hooks/api/use-notification-settings';
import { notificationKeys } from '@/queries/notification-keys';
import { changeNotificationSettingOperation } from '@/types/generated-operations';

interface SettingItem {
  notiSeCd: string;
  notiSeNm: string;
  description: string;
  received: boolean;
}

/** 스위치 하나. 종류마다 바로 저장하므로 다른 화면에서 바꾼 다른 종류를 덮지 않는다. */
function SettingRow({ item }: { item: SettingItem }) {
  const id = useId();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const savingRef = useRef(false);
  const saving = useMutation({
    mutationFn: (received: boolean) =>
      executeGeneratedOperation(changeNotificationSettingOperation, { body: { notiSeCd: item.notiSeCd, received } }),
    onError: (error) => toast(`'${item.notiSeNm}' 수신 설정: ${extractErrorMessage(error, '저장했는지 확인하지 못했습니다.')}`, 'error'),
    // 저장은 됐는데 응답만 잃었을 수 있어 실패해도 서버의 값을 다시 읽는다. 다 읽을 때까지 저장 중으로 두어, 그사이 이전 값으로 되돌아
    // 보이지 않게 한다.
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: notificationKeys.settings });
      savingRef.current = false;
    },
  });

  const handleChange = (received: boolean) => {
    if (savingRef.current) return;
    savingRef.current = true;
    saving.mutate(received);
  };

  return (
    <li className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0 space-y-1">
        <Label htmlFor={id} className="text-sm font-medium">{item.notiSeNm}</Label>
        <p id={`${id}-note`} className="text-xs leading-relaxed text-muted-foreground">{item.description}</p>
      </div>
      {/* 저장하는 동안은 aria-disabled 로 알린다. disabled 로 두면 키보드로 바꾼 사람의 초점이 사라진다. 겹친 누름은 savingRef 가 막는다. */}
      <Switch
        id={id}
        checked={saving.isPending ? saving.variables : item.received}
        aria-busy={saving.isPending}
        aria-disabled={saving.isPending || undefined}
        aria-describedby={`${id}-note`}
        onCheckedChange={handleChange}
      />
    </li>
  );
}

function SettingsBody() {
  const settings = useNotificationSettings();
  const queryClient = useQueryClient();

  // 다른 탭에서 바꾸고 돌아왔을 수 있다. 떠나기 전에 시작한 조회는 그사이 바뀐 값을 모르므로 버리고 새로 읽는다. 조회 설정의 창 복귀
  // 다시 읽기는 진행 중인 조회를 그대로 쓴다.
  useEffect(() => focusManager.subscribe((focused) => {
    if (!focused) return;
    void queryClient.cancelQueries({ queryKey: notificationKeys.settings })
      .then(() => queryClient.invalidateQueries({ queryKey: notificationKeys.settings }));
  }), [queryClient]);

  // 연결이 끊긴 동안의 다시 읽기는 실패하지 않고 멈춘다. 멈춘 채로 앞서 읽은 값을 보이면 저장된 값과 반대일 수 있다.
  if (settings.fetchStatus === 'paused') {
    return <p role="alert" className="text-sm">연결이 끊겨 수신 설정을 확인하지 못했습니다. 연결되면 다시 불러옵니다.</p>;
  }
  // 바꾼 뒤 다시 읽지 못했을 때도 화면의 값이 저장된 값인지 알 수 없으므로 앞서 읽은 목록을 보이지 않는다.
  if (settings.isError) {
    return (
      <div role="alert" className="space-y-3 text-sm">
        <p>수신 설정을 불러오지 못했습니다.</p>
        <Button type="button" size="sm" variant="outline" onClick={() => { void settings.refetch(); }}>다시 시도</Button>
      </div>
    );
  }
  if (!settings.data) {
    return <p role="status" className="text-sm text-muted-foreground">수신 설정을 불러오는 중입니다.</p>;
  }
  const choices = settings.data
    .map((group) => ({ ...group, items: group.items.filter((item) => item.declinable) }))
    .filter((group) => group.items.length > 0);
  const always = settings.data
    .map((group) => ({ ...group, items: group.items.filter((item) => !item.declinable) }))
    .filter((group) => group.items.length > 0);

  return (
    <div className="space-y-6 text-left">
      <p className="text-sm leading-relaxed text-muted-foreground">
        끄면 그때부터 그 종류의 알림이 오지 않습니다. 이미 받은 알림은 그대로 남고, 다시 켜도 꺼 둔 동안의 알림은 오지 않습니다. 바꾸면 바로 저장됩니다.
      </p>
      {choices.length === 0 && <p className="text-sm">끌 수 있는 알림이 없습니다.</p>}
      {choices.map((group) => (
        <section key={group.category} aria-label={`${group.categoryNm} 알림`}>
          <h3 className="text-sm font-semibold">{group.categoryNm}</h3>
          <ul className="divide-y divide-border">
            {group.items.map((item) => <SettingRow key={item.notiSeCd} item={item} />)}
          </ul>
        </section>
      ))}
      {always.length > 0 && (
        <section aria-label="항상 받는 알림" className="space-y-2 border-t border-border pt-4">
          <h3 className="text-sm font-semibold">항상 받는 알림</h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            모르고 지나가면 다른 사람이 기다리거나 일이 잘못될 수 있어 끌 수 없습니다.
          </p>
          <dl className="space-y-2">
            {always.flatMap((group) => group.items.map((item) => (
              <div key={item.notiSeCd}>
                <dt className="text-xs font-medium">{group.categoryNm} · {item.notiSeNm}</dt>
                <dd className="text-xs leading-relaxed text-muted-foreground">{item.description}</dd>
              </div>
            )))}
          </dl>
        </section>
      )}
    </div>
  );
}

/** 알림 수신 설정. 열려 있는 동안만 읽는다. */
export function NotificationSettingsDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  return (
    <StandardModal
      isOpen={isOpen}
      onClose={onClose}
      title="알림 수신 설정"
      maxWidth="lg"
      footer={<Button type="button" variant="outline" className="w-full" onClick={onClose}>닫기</Button>}
    >
      <SettingsBody />
    </StandardModal>
  );
}
