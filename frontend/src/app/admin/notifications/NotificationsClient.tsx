'use client';

import { useState } from 'react';
import { Send, Settings2 } from 'lucide-react';
import { PageHeader } from '@/app/components/layout/page-header';
import { SmartNotificationHub } from '@/app/components/ui/smart-notification-hub';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { NotificationDispatchDialog } from './NotificationDispatchDialog';
import { NotificationSettingsDialog } from './NotificationSettingsDialog';

/**
 * 알림 센터 — 현재 계정의 알림 API 응답을 보여 주는 화면.
 *
 * 화면의 권한은 알림 조회(NOTI_READ)이고 '알림 보내기' 만 NOTI_DISPATCH 로 판정한다. 수신자는 공용 피커로 고르고
 * 서버(`/admin/notifications/dispatch`)가 존재를 확인한 뒤 사람마다 알림을 만든다. 두 창은 열릴 때만 마운트한다.
 */
export default function NotificationsClient() {
  const { user } = useAuth();
  const canDispatch = canPermission(user, 'NOTI_DISPATCH');
  const [isDispatchOpen, setDispatchOpen] = useState(false);
  const [isSettingsOpen, setSettingsOpen] = useState(false);

  return (
    <div className="space-y-10 pb-20">
      <PageHeader
        title="알림 센터"
        breadcrumbs={[{ label: '나의 업무' }, { label: '알림 센터' }]}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" className="gap-2" onClick={() => setSettingsOpen(true)}>
              <Settings2 size={16} aria-hidden="true" /> 수신 설정
            </Button>
            {canDispatch && (
              <Button size="sm" className="gap-2" onClick={() => setDispatchOpen(true)}>
                <Send size={16} aria-hidden="true" /> 알림 보내기
              </Button>
            )}
          </div>
        )}
      />
      <SmartNotificationHub />
      {isSettingsOpen && <NotificationSettingsDialog isOpen onClose={() => setSettingsOpen(false)} />}
      {canDispatch && isDispatchOpen && (
        <NotificationDispatchDialog isOpen onClose={() => setDispatchOpen(false)} />
      )}
    </div>
  );
}
