import { defineContributions } from '@/extensions/slots';
import { HelpChatLauncher } from '@/app/help/chat/HelpChatLauncher';

/**
 * 도움말 → 머리글 위젯 슬롯 기여(화면 아래쪽 구석에 창을 여는 매뉴얼 도우미 런처).
 *
 * 도움말 기능이 빠진 구성에서는 이 파일과 도움말 화면이 함께 제거되고
 * 레지스트리가 빈 배열로 재생성되어 셸 파일을 고칠 필요가 없다.
 */
export default defineContributions('header-widgets', [
  {
    id: 'help-chat-launcher',
    order: 20,
    Component: HelpChatLauncher,
    visibleWhen: { page: '/help' },
  },
]);
