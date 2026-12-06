import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { I18nProvider } from '@/i18n/I18nProvider';
import { messagesFor } from '@/i18n/messages';
import type { AppLocale } from '@/i18n/locales';
import { catalogKey } from '@/i18n/catalog';
import { useAppForm } from '../useAppForm';

vi.unmock('use-intl');

afterEach(() => {
  z.setErrorMap(undefined as never);
});

const schema = z.object({
  userId: z.string().min(1, catalogKey('login.userIdRequired')),
  nickname: z.string().min(3, '닉네임은 3자 이상이어야 합니다.'),
  serverField: z.string(),
});

function TestForm({
  onFormReady,
}: {
  onFormReady?: (form: { applyServerErrors: (error: unknown) => boolean }) => void;
}) {
  const form = useAppForm(
    schema,
    { defaultValues: { userId: '', nickname: 'ab', serverField: '' } },
    { labels: { userId: 'User ID', nickname: 'Nickname', serverField: 'Server Field' } },
  );
  onFormReady?.(form);

  return (
    <form aria-label="i18n test form" onSubmit={form.handleSubmit(() => undefined)}>
      <input aria-label="userId" {...form.register('userId')} />
      {form.formState.errors.userId && (
        <span data-testid="err-userId">{form.formState.errors.userId.message}</span>
      )}
      <input aria-label="nickname" {...form.register('nickname')} />
      {form.formState.errors.nickname && (
        <span data-testid="err-nickname">{form.formState.errors.nickname.message}</span>
      )}
      <input aria-label="serverField" {...form.register('serverField')} />
      {form.formState.errors.serverField && (
        <span data-testid="err-serverField">{form.formState.errors.serverField.message}</span>
      )}
      <button type="submit">Submit</button>
    </form>
  );
}

function renderWithLocale(
  locale: AppLocale,
  onFormReady?: (form: { applyServerErrors: (error: unknown) => boolean }) => void,
) {
  return render(
    <I18nProvider locale={locale} messages={messagesFor(locale)}>
      <TestForm onFormReady={onFormReady} />
    </I18nProvider>,
  );
}

describe('useAppForm i18n 통합 계약 (ADR-0063)', () => {
  it('$t: 카탈로그 키는 현재 로케일(ko/en)로 해석되고, 한국어 원문 이슈는 ko에서만 유지되며 en에서는 validation.* + labels로 바뀐다', async () => {
    const view = renderWithLocale('ko');
    fireEvent.submit(screen.getByRole('form', { name: 'i18n test form' }));

    expect(await screen.findByTestId('err-userId')).toHaveTextContent('아이디를 입력해 주세요.');
    expect(screen.getByTestId('err-nickname')).toHaveTextContent('닉네임은 3자 이상이어야 합니다.');

    view.rerender(
      <I18nProvider locale="en" messages={messagesFor('en')}>
        <TestForm />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('err-userId')).toHaveTextContent('Enter your user ID.');
    });
    expect(screen.getByTestId('err-nickname')).toHaveTextContent('Nickname: enter at least 3 characters.');
  });

  it('실시간 로케일 전환 시 클라이언트 오류만 새 언어로 재번역하고 type:"server" 서버 오류는 덮어쓰지 않는다', async () => {
    let latestForm: { applyServerErrors: (error: unknown) => boolean } | null = null;
    const view = renderWithLocale('en', (f) => {
      latestForm = f;
    });

    fireEvent.submit(screen.getByRole('form', { name: 'i18n test form' }));
    expect(await screen.findByTestId('err-userId')).toHaveTextContent('Enter your user ID.');
    expect(screen.getByTestId('err-nickname')).toHaveTextContent('Nickname: enter at least 3 characters.');

    act(() => {
      latestForm?.applyServerErrors({ fieldErrors: { serverField: '서버가 검증한 고유 사유' } });
    });
    expect(await screen.findByTestId('err-serverField')).toHaveTextContent('서버가 검증한 고유 사유');

    view.rerender(
      <I18nProvider locale="ko" messages={messagesFor('ko')}>
        <TestForm onFormReady={(f) => { latestForm = f; }} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('err-userId')).toHaveTextContent('아이디를 입력해 주세요.');
      expect(screen.getByTestId('err-nickname')).toHaveTextContent('닉네임은 3자 이상이어야 합니다.');
    });
    expect(screen.getByTestId('err-serverField')).toHaveTextContent('서버가 검증한 고유 사유');
  });

  it('스크린 리더 라이브 안내 영역이 로케일에 맞는 form.announcerSummary 형식으로 발화한다', async () => {
    renderWithLocale('en');
    fireEvent.submit(screen.getByRole('form', { name: 'i18n test form' }));

    await waitFor(() => {
      const announcer = document.querySelector('[data-form-error-announcer="true"]');
      expect(announcer?.textContent).toContain('2 input errors.');
      expect(announcer?.textContent).toContain('User ID: Enter your user ID.');
      expect(announcer?.textContent).toContain('Nickname: Nickname: enter at least 3 characters.');
    });
  });
});
