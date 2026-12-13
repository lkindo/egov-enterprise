// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import page from './page';

vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));
vi.mock('./DeptJobDetailClient', () => ({ default: () => null }));

const call = (id: string) => page({ params: Promise.resolve({ id }) });

describe('부서 업무 상세 경로', () => {
  it.each(['insertDeptJob', 'selectDeptJobList', 'abc', '0x2A', '1e1', ' 42', '0', '-3', '1.5', '../admin', '9007199254740993', ''])(
    '양의 안전 정수가 아닌 id(%s)는 없는 화면이다',
    async (id) => {
      await expect(call(id)).rejects.toThrow('NEXT_NOT_FOUND');
    },
  );

  it('양의 정수 id 는 정규화해 상세 화면에 넘긴다', async () => {
    expect((await call('0042')).props.deptTaskSn).toBe(42);
  });
});
