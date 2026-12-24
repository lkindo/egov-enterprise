'use client';

import { useId, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/contexts/AuthContext';
import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import { canPermission } from '@/lib/auth/permissions';
import { notificationSettingsKey, useNotificationSettings } from '@/lib/hooks/use-notification-settings';
import { changeNotificationSettingOperation } from '@/types/generated-operations';

interface SettingItem {
  notiSeCd: string;
  notiSeNm: string;
  description: string;
  received: boolean;
}

/** 스위치 하나. 종류마다 바로 저장하므로 다른 화면에서 바꾼 다른 종류를 덮지 않는다. */
function SettingRow({ item, canChange }: { item: SettingItem; canChange: boolean }) {
  const id = useId();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const savingRef = useRef(false);
  const saving = useMutation({
    mutationFn: (received: boolean) =>
      executeGeneratedOperation(changeNotificationSettingOperation, { body: { notiSeCd: item.notiSeCd, received } }),
    // 다시 읽을 때까지 저장 중으로 두어, 그사이 이전 값으로 되돌아 보이지 않게 한다.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: notificationSettingsKey }),
    onError: (error) => toast(extractErrorMessage(error, `'${item.notiSeNm}' 수신 설정을 바꾸지 못했습니다.`), 'error'),
    onSettled: () => { savingRef.current = false; },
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
        disabled={!canChange}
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
  const { user } = useAuth();
  const canChange = canPermission(user, 'NOTI_ACK');

  // 바꾼 뒤 다시 읽지 못했으면 화면의 값이 저장된 값인지 알 수 없으므로 앞서 읽은 목록도 보이지 않는다.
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
      {!canChange && <p className="text-sm">이 계정은 수신 설정을 볼 수만 있습니다.</p>}
      {choices.length === 0 && <p className="text-sm">끌 수 있는 알림이 없습니다.</p>}
      {choices.map((group) => (
        <section key={group.category} aria-label={`${group.categoryNm} 알림`}>
          <h3 className="text-sm font-semibold">{group.categoryNm}</h3>
          <ul className="divide-y divide-border">
            {group.items.map((item) => <SettingRow key={item.notiSeCd} item={item} canChange={canChange} />)}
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
