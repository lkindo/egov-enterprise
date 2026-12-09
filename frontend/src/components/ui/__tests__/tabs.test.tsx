vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect } from 'vitest';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../tabs';

describe('Tabs Component', () => {
 it('renders tabs structure correctly', () => {
 render(
 <Tabs defaultValue="tab1">
 <TabsList>
 <TabsTrigger value="tab1">님1</TabsTrigger>
 </TabsList>
 <TabsContent value="tab1">콘텐츠1</TabsContent>
 </Tabs>
 );

 expect(screen.getByText(/님1/)).toBeInTheDocument();
 expect(screen.getByText(/콘텐츠1/)).toBeInTheDocument();
 });

 // [2026-10-26] 전역 children 통과 mock 을 걷은 뒤 실물을 본다 — 역할·선택 상태·비활성 패널 숨김이 탭의 계약이다.
 it('탭을 고르면 선택 상태가 옮겨 가고 비활성 패널은 보이지 않는다', async () => {
 render(
 <Tabs defaultValue="tab1">
 <TabsList aria-label="시험 탭">
 <TabsTrigger value="tab1">첫째</TabsTrigger>
 <TabsTrigger value="tab2">둘째</TabsTrigger>
 </TabsList>
 <TabsContent value="tab1">첫째 내용</TabsContent>
 <TabsContent value="tab2">둘째 내용</TabsContent>
 </Tabs>
 );

 const first = screen.getByRole('tab', { name: '첫째' });
 const second = screen.getByRole('tab', { name: '둘째' });
 expect(first).toHaveAttribute('aria-selected', 'true');
 expect(second).toHaveAttribute('aria-selected', 'false');
 expect(screen.getByRole('tabpanel')).toHaveTextContent('첫째 내용');
 expect(screen.queryByText('둘째 내용')).toBeNull();

 await userEvent.click(second);

 expect(second).toHaveAttribute('aria-selected', 'true');
 expect(screen.getByRole('tabpanel')).toHaveTextContent('둘째 내용');
 expect(screen.queryByText('첫째 내용')).toBeNull();
 });

 // 패널은 Tab 이 멈추는 자리라(tabIndex=0) 초점이 보여야 한다. 스크롤 상자로 쓰는 호출부에서 잘리지 않게 고리는 안쪽에 그리고,
 // 접두 없는 outline-none·outline-hidden 은 강제 색상 모드에서 초점을 지우거나 초점 없는 패널에도 윤곽선을 그린다.
 it('탭 패널은 키보드 초점을 받으면 안쪽 고리를 보인다', async () => {
 render(
 <Tabs defaultValue="tab1">
 <TabsList aria-label="시험 탭">
 <TabsTrigger value="tab1">첫째</TabsTrigger>
 </TabsList>
 <TabsContent value="tab1">첫째 내용</TabsContent>
 </Tabs>
 );

 const panel = screen.getByRole('tabpanel');
 await userEvent.tab();
 await userEvent.tab();
 expect(panel).toHaveFocus();

 const tokens = (panel.getAttribute('class') ?? '').split(/\s+/);
 expect(tokens).toEqual(expect.arrayContaining([
 'focus-visible:outline-hidden', 'focus-visible:ring-2', 'focus-visible:ring-ring', 'focus-visible:ring-inset',
 ]));
 expect(tokens).not.toContain('outline-none');
 expect(tokens).not.toContain('outline-hidden');
 });

 // 비활성 탭 글자를 전경색 알파로 흐리게 하면 krds 라이트에서 4.5:1 에 못 미친다. 다크 활성 면을 --input-fill 로 칠하면
 // 트랙(bg-muted)과 같은 값이라 활성 면이 사라진다.
 it('탭 단추는 비활성 글자를 보조 글자색으로, 활성 면을 모드와 관계없이 배경색으로 그린다', () => {
 render(
 <Tabs defaultValue="tab1">
 <TabsList aria-label="시험 탭">
 <TabsTrigger value="tab1">첫째</TabsTrigger>
 <TabsTrigger value="tab2">둘째</TabsTrigger>
 </TabsList>
 </Tabs>
 );

 const tokens = (screen.getByRole('tab', { name: '둘째' }).getAttribute('class') ?? '').split(/\s+/);
 expect(tokens).toContain('text-muted-foreground');
 expect(tokens.filter((token) => /^text-foreground\/\d+$/.test(token))).toEqual([]);
 expect(tokens).toContain('data-[state=active]:bg-background');
 expect(tokens.filter((token) => /^dark:data-\[state=active\]:(bg|border)-/.test(token))).toEqual([]);
 });
});
