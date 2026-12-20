import type { ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../theme-provider';
import { applyThemeTokens, readSavedThemeConfig, resetThemeTokens, writeSavedThemeConfig } from '@/lib/theme/layout-theme';

const mode = vi.hoisted(() => ({ resolvedTheme: 'light' as string | undefined }));
vi.mock('next-themes', () => ({
  ThemeProvider: ({ children }: { children: ReactNode }) => children,
  useTheme: () => ({ resolvedTheme: mode.resolvedTheme }),
}));

const savedTheme = { primaryColor: '#f00', borderRadius: '1' };

describe('브라우저 테마 저장과 전역 복원', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
    mode.resolvedTheme = 'light';
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.removeAttribute('style');
  });

  it('서버 출력은 바꾸지 않고 저장된 토큰을 일반 화면의 새 로드에서 복원한다', () => {
    writeSavedThemeConfig(savedTheme);
    const page = <ThemeProvider><main>업무 화면</main></ThemeProvider>;
    expect(renderToString(page)).toContain('<main>업무 화면</main>');
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
    const first = render(page);
    expect(screen.getByRole('main')).toHaveTextContent('업무 화면');
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('0 100% 50%');
    expect(document.documentElement.style.getPropertyValue('--color-primary')).toBe('hsl(0 100% 50%)');
    expect(document.documentElement.style.getPropertyValue('--radius-hub-section')).toBe('2rem');
    first.unmount();
    document.documentElement.removeAttribute('style');
    render(page);
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('0 100% 50%');
  });

  it.each(['{broken', 'null', '[]', '5'])('잘못 저장된 값 %s 때문에 기본 프로필이나 화면이 깨지지 않는다', (saved) => {
    localStorage.setItem('hub-theme-config', saved);
    render(<ThemeProvider><main>업무 화면</main></ThemeProvider>);
    expect(screen.getByRole('main')).toBeVisible();
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
  });

  it('저장소가 차단되어도 화면을 표시하고 기본 CSS 토큰을 유지한다', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage denied'); });
    render(<ThemeProvider><main>업무 화면</main></ThemeProvider>);
    expect(screen.getByRole('main')).toBeVisible();
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
  });

  it('저장값의 임의 CSS는 주입하지 않고 색상과 반경을 정규화한다', () => {
    localStorage.setItem('hub-theme-config', JSON.stringify({ primaryColor: 'url(https://invalid.example)', borderRadius: '999' }));
    render(<ThemeProvider><main>업무 화면</main></ThemeProvider>);
    // 잘못된 색은 기본색으로 정규화되고, 기본색은 고른 색이 아니므로 브랜드 프로필 색을 덮지 않는다.
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--radius-hub-section')).toBe('3rem');
    expect(document.documentElement.style.cssText).not.toContain('url(');
  });

  it('다크 화면에서는 저장한 라이트 색으로 다크 블록의 색을 덮지 않고 반경만 복원한다', () => {
    writeSavedThemeConfig(savedTheme);
    mode.resolvedTheme = 'dark';
    const view = render(<ThemeProvider><main>업무 화면</main></ThemeProvider>);
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--color-ring')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--radius-hub-section')).toBe('2rem');
    mode.resolvedTheme = 'light';
    view.rerender(<ThemeProvider><main>업무 화면</main></ThemeProvider>);
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('0 100% 50%');
    mode.resolvedTheme = 'dark';
    view.rerender(<ThemeProvider><main>업무 화면</main></ThemeProvider>);
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
  });

  it('모드가 정해지기 전에는 아무 토큰도 덮지 않는다', () => {
    writeSavedThemeConfig(savedTheme);
    mode.resolvedTheme = undefined;
    render(<ThemeProvider><main>업무 화면</main></ThemeProvider>);
    expect(document.documentElement.style.cssText).toBe('');
  });

  it('기본색 그대로 저장한 값은 브랜드 프로필 색을 따르고 반경만 복원한다', () => {
    writeSavedThemeConfig({ ...savedTheme, primaryColor: '#0050FF' });
    render(<ThemeProvider><main>업무 화면</main></ThemeProvider>);
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--radius-hub-section')).toBe('2rem');
  });

  it('초기화는 저장값과 적용 토큰을 지우고 다음 로드에서 되살리지 않는다', () => {
    writeSavedThemeConfig(savedTheme);
    applyThemeTokens(readSavedThemeConfig()!);
    document.documentElement.style.setProperty('--unrelated-token', 'keep');
    resetThemeTokens();
    expect(readSavedThemeConfig()).toBeNull();
    render(<ThemeProvider><main>업무 화면</main></ThemeProvider>);
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--unrelated-token')).toBe('keep');
  });

  it('이전 형식의 미사용 속성(layoutMode·sidebarWidth)이 저장돼 있어도 안전하게 정규화한다', () => {
    localStorage.setItem('hub-theme-config', JSON.stringify({
      primaryColor: '#0f0',
      borderRadius: '0.8',
      layoutMode: 'MODERN',
      sidebarWidth: 260,
    }));
    expect(readSavedThemeConfig()).toEqual({ primaryColor: '#00ff00', borderRadius: '0.8' });
  });
});
