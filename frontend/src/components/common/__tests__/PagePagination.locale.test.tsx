import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.unmock('use-intl');

const fileMocks = vi.hoisted(() => ({
  getMyAttachmentUsage: vi.fn(),
  reclaimUnusedFile: vi.fn(),
}));

vi.mock('@/services/foundation/file/FileService', () => ({
  fileService: fileMocks,
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'fixture', authorizationVersion: '1', permissions: ['FILE_READ'] } }),
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { I18nProvider } from '@/i18n/I18nProvider';
import { messagesFor } from '@/i18n/messages';
import { MyAttachments } from '@/components/account/MyAttachments';
import { PagePagination } from '../PagePagination';

const HANGUL = /\p{Script=Hangul}/u;

describe('PagePagination and MyAttachments English locale', () => {
  it('renders pagination navigation, buttons, and ellipsis labels in English without Hangul', () => {
    const { container } = render(
      <I18nProvider locale="en" messages={messagesFor('en')}>
        <PagePagination total={200} page={1} size={10} onPageChange={vi.fn()} />
      </I18nProvider>,
    );

    const nav = screen.getByRole('navigation', { name: 'Pagination' });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to previous page' })).toHaveTextContent('Previous');
    expect(screen.getByRole('button', { name: 'Go to next page' })).toHaveTextContent('Next');
    expect(screen.getByText('More pages')).toBeInTheDocument();
    expect(HANGUL.test(container.textContent ?? '')).toBe(false);
    expect(HANGUL.test(nav.getAttribute('aria-label') ?? '')).toBe(false);
  });

  it('renders MyAttachments pagination in English when total exceeds one page', async () => {
    fileMocks.getMyAttachmentUsage.mockResolvedValue({
      usedBytes: 2048,
      limitBytes: 1024 * 1024,
      page: 1,
      size: 10,
      total: 12,
      totalPage: 2,
      list: [{ detailId: 'unused', originalName: 'draft.txt', sizeBytes: 1024 }],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <I18nProvider locale="en" messages={messagesFor('en')}>
        <QueryClientProvider client={client}>
          <MyAttachments />
        </QueryClientProvider>
      </I18nProvider>,
    );

    const nav = await screen.findByRole('navigation', { name: 'Pagination' });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to next page' })).toHaveTextContent('Next');
    expect(HANGUL.test(nav.textContent ?? '')).toBe(false);
  });
});
