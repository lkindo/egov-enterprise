import type { ReactNode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/i18n/I18nProvider';
import { messagesFor } from '@/i18n/messages';

// 실제 번역 런타임으로 본다(ADR-0063) — 공통 설정의 한국어 고정 대역을 푼다.
vi.unmock('use-intl');

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['REWARD_READ', 'REWARD_CREATE'], authorizationVersion: 'v1' } }) }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/operation/rewards',
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/dynamic', () => ({
  default: () => function TestModal({ children, footer, isOpen, title }: { children: ReactNode; footer?: ReactNode; isOpen: boolean; title: string }) {
    return isOpen ? <section aria-label={title}>{children}{footer}</section> : null;
  },
}));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ actions, children, title }: { actions?: ReactNode; children: ReactNode; title: string }) => <main><h1>{title}</h1>{actions}{children}</main>,
}));
vi.mock('@/app/components/ui/standard-data-table', () => ({ StandardDataTable: () => <div data-testid="data-table" /> }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/services/foundation/operation/RewardAdminService', () => ({
  rewardAdminService: { createReward: vi.fn(), getRewardList: vi.fn(async () => EMPTY_PAGE) },
}));

import RewardManageClient from '../RewardManageClient';

const EMPTY_PAGE = { list: [], total: 0, page: 1, size: 10, totalPage: 1 };

/*
  포상 화면은 아직 번역 표면(i18n/surfaces.ts)이 아니라 실제 앱에서는 영어 로케일에서도 한국어 카탈로그로 그린다. 여기서는 공급자를 영어로
  직접 줘, 수상자 피커의 숨은 필수 설명이 고정 문자열이 아니라 공용 FormLabel 과 같은 카탈로그 키(form.required)를 따르는지만 본다 —
  화면을 번역할 때 같은 폼 안에서 필수 표시의 언어가 갈리지 않는다.
*/
describe('RewardManageClient 로케일 (ADR-0063)', () => {
  it('수상자 피커의 숨은 필수 설명은 공용 FormLabel 의 필수 표시와 같은 카탈로그 키를 따른다', () => {
    render(
      <I18nProvider locale="en" messages={messagesFor('en')}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <RewardManageClient initialPage={EMPTY_PAGE} />
        </QueryClientProvider>
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));

    // 같은 폼의 공용 필수 표시(FormLabel 의 화면 밖 글자)가 이 공급자에서 무엇으로 읽히는지와 나란히 본다.
    expect(screen.getByRole('textbox', { name: /^포상 명칭/ })).toHaveAccessibleName(/\(required\)$/);
    const picker = screen.getByRole('button', { name: '수상자 선택' });
    expect(picker).toHaveAccessibleDescription(/^\(required\) /);
    expect(picker).not.toHaveAccessibleDescription(/\(필수\)/);
  });
});
