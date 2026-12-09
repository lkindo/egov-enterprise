// Mock PointerEvent which is missing in JSDOM
if (typeof window !== 'undefined' && !window.PointerEvent) {
  class PointerEvent extends MouseEvent {
    constructor(type: string, props: PointerEventInit = {}) {
      super(type, props);
    }
  }
  window.PointerEvent = PointerEvent as any;
}

vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import {
 Select,
 SelectContent,
 SelectItem,
 SelectTrigger,
 SelectValue,
} from '../select';

describe('Select Component', () => {
 it('renders and allows selection', async () => {
 const onValueChange = vi.fn();
 render(
 <Select onValueChange={onValueChange}>
 <SelectTrigger aria-label="선택 ">
 <SelectValue placeholder="선택 " />
 </SelectTrigger>
 <SelectContent>
 <SelectItem value="opt1">옵션 1</SelectItem>
 <SelectItem value="opt2">Option 2</SelectItem>
 </SelectContent>
 </Select>
 );

 const trigger = screen.getByLabelText(/선택/);
 expect(trigger).toBeInTheDocument();

 // In JSDOM/Radix, we often need to click to open and find items
 fireEvent.click(trigger);
 const item = await screen.findByText('옵션 1');
 fireEvent.click(item);

 expect(onValueChange).toHaveBeenCalledWith('opt1');
 });

 // 화살표 색은 트리거의 [&_svg:not([class*='text-'])]:text-muted-foreground 가 정한다 — 투명도로 더 흐리면 비텍스트 3:1 에 못 미친다.
 it('does not dim the chevron with opacity (non-text contrast)', () => {
 render(
 <Select>
 <SelectTrigger aria-label="선택">
 <SelectValue placeholder="선택" />
 </SelectTrigger>
 </Select>
 );

 // lucide-react 는 vitest.setup.ts 에서 data-testid 를 단 span 으로 대체된다.
 const chevron = screen.getByTestId('icon-chevrondownicon');
 expect(screen.getByLabelText('선택')).toContainElement(chevron);
 expect(chevron.getAttribute('class')?.split(/\s+/)).toContain('size-4');
 expect(chevron.getAttribute('class')?.split(/\s+/)).not.toContain('opacity-50');
 });
});
