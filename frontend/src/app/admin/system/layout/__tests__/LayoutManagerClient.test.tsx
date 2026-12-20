import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_THEME_CONFIG, buildTokenVars, readSavedThemeConfig, resetThemeTokens } from '@/lib/theme/layout-theme';
import LayoutManagerClient from '../LayoutManagerClient';

const toastHarness = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: toastHarness.toast }) }));

const mode = vi.hoisted(() => ({ resolvedTheme: 'light' as string | undefined }));
vi.mock('next-themes', () => ({
  useTheme: () => ({ resolvedTheme: mode.resolvedTheme }),
}));

beforeEach(() => {
  mode.resolvedTheme = 'light';
  toastHarness.toast.mockReset();
});

afterEach(() => {
  resetThemeTokens();
  document.documentElement.style.removeProperty('--test-unrelated-token');
});

it('미리보기만 바꾸다가 적용한 설정을 이 브라우저에 저장하고 기본값 복원 시 지운다', () => {
  resetThemeTokens();
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--test-unrelated-token', 'keep');
  render(<LayoutManagerClient />);

  fireEvent.change(screen.getByRole('slider', { name: '기준 곡률 (rem)' }), { target: { value: '1.2' } });
  const preview = screen.getByText('실시간 시뮬레이터').closest<HTMLElement>('[style*="--radius-hub-section"]');
  expect(preview?.style.getPropertyValue('--radius-hub-section')).toBe('2.4rem');
  expect(rootStyle.getPropertyValue('--radius-hub-section')).toBe('');
  expect(readSavedThemeConfig()).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '이 브라우저에 적용' }));
  expect(rootStyle.getPropertyValue('--radius-hub-section')).toBe('2.4rem');
  expect(readSavedThemeConfig()?.borderRadius).toBe('1.2');

  fireEvent.click(screen.getByRole('button', { name: '기본값 복원' }));
  expect(rootStyle.getPropertyValue('--radius-hub-section')).toBe('');
  expect(readSavedThemeConfig()).toBeNull();
  expect(rootStyle.getPropertyValue('--test-unrelated-token')).toBe('keep');
  // 사용자에게 내부 파일 이름을 보이지 않는다 — 기본 토큰은 브랜드 프로필에서 온다.
  expect(toastHarness.toast).toHaveBeenLastCalledWith('디자인 토큰을 기본값으로 되돌렸습니다.', 'success');
});

// 다크에서 저장은 새 로드 복원과 같은 가드를 쓴다 — 라이트에서 고른 색을 다크 화면의 :root 에 덮으면 대비가 무너진다.
it('다크 모드에서 적용하면 색 토큰은 :root 에 덮지 않고 반경만 적용하며, 고른 색은 저장한다', () => {
  mode.resolvedTheme = 'dark';
  resetThemeTokens();
  const rootStyle = document.documentElement.style;
  render(<LayoutManagerClient />);

  fireEvent.click(screen.getByRole('button', { name: '브랜드 색상 #f43f5e 선택' }));
  fireEvent.change(screen.getByRole('slider', { name: '기준 곡률 (rem)' }), { target: { value: '1.2' } });
  fireEvent.click(screen.getByRole('button', { name: '이 브라우저에 적용' }));

  expect(rootStyle.getPropertyValue('--primary')).toBe('');
  expect(rootStyle.getPropertyValue('--color-primary')).toBe('');
  expect(rootStyle.getPropertyValue('--radius-hub-section')).toBe('2.4rem');
  expect(readSavedThemeConfig()?.primaryColor).toBe('#f43f5e');
});

// 라이트에서는 화면에 보이는 색과 :root 에 적용한 색이 같아야 한다.
const appliedPrimaryOf = (color: string) => buildTokenVars({ ...DEFAULT_THEME_CONFIG, primaryColor: color })['--primary'];

it('라이트 모드에서 다른 색을 적용한 뒤 기본색과 같은 프리셋을 직접 고르면 그 색을 적용한다', () => {
  resetThemeTokens();
  const rootStyle = document.documentElement.style;
  render(<LayoutManagerClient />);

  fireEvent.click(screen.getByRole('button', { name: '브랜드 색상 #f43f5e 선택' }));
  fireEvent.click(screen.getByRole('button', { name: '이 브라우저에 적용' }));
  expect(rootStyle.getPropertyValue('--primary')).toBe(appliedPrimaryOf('#f43f5e'));

  fireEvent.click(screen.getByRole('button', { name: '브랜드 색상 #0050ff 선택' }));
  expect(screen.getByText('#0050FF')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '이 브라우저에 적용' }));
  // 표시한 색(#0050FF)과 실제 적용한 주 색이 같다 — 앞서 적용한 색이 남거나 브랜드 프로필 색으로 바뀌지 않는다.
  expect(rootStyle.getPropertyValue('--primary')).toBe(appliedPrimaryOf('#0050ff'));
  expect(readSavedThemeConfig()?.primaryColor).toBe('#0050ff');
});

it('헤딩 계층(h1→h2), 2자리 소수 곡률 표기, 시뮬레이터 테두리 폭 클래스를 유지한다', () => {
  const { container } = render(<LayoutManagerClient />);
  expect(container.querySelectorAll('h1')).toHaveLength(1);
  expect(container.querySelectorAll('h3')).toHaveLength(0);
  expect(screen.getByRole('heading', { level: 2, name: '모서리 둥글기' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: '브랜드 색상' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 2, name: 'UX 토큰 미리보기' })).toBeInTheDocument();
  expect(screen.getByText('기준 곡률').parentElement).toHaveTextContent('0.50rem');
  expect(screen.getByText('섹션 곡률').parentElement).toHaveTextContent('1.00rem');
  expect(screen.getByText('아이템 곡률').parentElement).toHaveTextContent('0.50rem');
  const previewCard = screen.getByRole('heading', { level: 2, name: 'UX 토큰 미리보기' }).closest('div[style*="border-radius"]');
  expect(previewCard).toHaveClass('border-2');
});
