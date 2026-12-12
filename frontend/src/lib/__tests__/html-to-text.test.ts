import { describe, expect, it, vi } from 'vitest';
import { htmlToSemanticPlainText } from '../html-to-text';

describe('rich text extraction uses a parser without executing markup', () => {
  it('preserves readable boundaries and decoded text', () => {
    expect(htmlToSemanticPlainText('<p>A&nbsp;&amp; B</p><div>C<br>D</div>')).toBe('A & B\nC\nD');
  });

  it('drops non-readable content and event handlers from malformed markup', () => {
    expect(htmlToSemanticPlainText('<script>privateScript()</script><style>secretStyle</style><template>hidden</template><p>visible<img src=x onerror=alert(1)></p>')).toBe('visible');
    expect(htmlToSemanticPlainText('<p>&nbsp;</p>')).toBe('');
  });

  it('소독기가 입력을 파싱하지 못해 null 을 주면 원문 대신 빈 결과를 낸다', async () => {
    vi.resetModules();
    vi.doMock('isomorphic-dompurify', () => ({ default: { sanitize: () => null } }));
    try {
      const fresh = await import('../html-to-text');
      expect(fresh.htmlToSemanticPlainText('<p>visible</p>')).toBe('');
    } finally {
      vi.doUnmock('isomorphic-dompurify');
      vi.resetModules();
    }
  });
});
