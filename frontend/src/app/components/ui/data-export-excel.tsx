'use client';

import { Download } from 'lucide-react';
import { getTodayYmd } from '@/lib/date/today-ymd';

/**
 * 내보내는 범위. **필수다** — 호출부가 자기 데이터의 범위를 선언하게 해서
 * "현재 페이지만 내보내면서 전체처럼 라벨링"(카탈로그 A6 금지)을 구조적으로 막는다.
 *
 *   page    서버 페이징의 **현재 페이지 행만** 내보낸다. 라벨이 그 사실을 밝힌다.
 *   loaded  화면이 들고 있는 결과 전량을 내보낸다(클라이언트 페이징·단일 스냅샷).
 */
export type ExportScope = 'page' | 'loaded';

interface DataExportExcelProps<T extends object = object> {
  data: ReadonlyArray<T>;
  headers: { label: string; key: string }[];
  scope: ExportScope;
  filename?: string;
  className?: string;
  /**
   * 넘겨받은 행이 지금 조회 조건의 결과가 아닐 때 호출부가 잠근다(첫 조회 중·실패·이전 쪽 자리표시 데이터).
   * 그때 내보내면 실패가 0행 파일로, 이전 쪽 행이 지금 쪽으로 위장된다. 확인된 0건은 잠그지 않는다.
   */
  disabled?: boolean;
}

/**
 * 스프레드시트가 수식으로 해석하는 접두사. 첫 글자 또는 선행 공백·개행 뒤 첫 문자가
 * `=`·`+`·`-`·`@`이거나 탭·CR로 시작하면 엑셀이 수식으로 실행할 수 있다(CSV 수식 주입, OWASP).
 */
const FORMULA_TRIGGER = /^(?:[=+\-@\t\r]|\s+[=+\-@])/;

/**
 * CSV 셀 1개를 만든다. 사용자가 입력한 문자열이 수식 시작 패턴에 해당하면 앞에 `'` 를 붙여
 * 텍스트로 고정한다. 숫자 값은 수식을 담을 수 없으므로 그대로 둔다 —
 * 측정값의 음수를 글자로 바꾸지 않기 위해서다.
 */
export function toCsvCell(value: unknown): string {
  const raw = value ?? ''; // 측정값 0 을 빈 칸으로 바꾸지 않는다 — 값이 없을 때(null·undefined)만 비운다
  let text = String(raw);
  if (typeof raw !== 'number' && FORMULA_TRIGGER.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

/** 파일명에 붙이는 날짜. 서버·브라우저 시간대와 무관하게 한국 날짜(yyyy-MM-dd)를 쓴다. */
export function exportFileDate(now: Date = new Date()): string {
  const ymd = getTodayYmd(now, 'Asia/Seoul');
  return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
}

/** 행을 CSV(UTF-8 BOM) 파일로 내려받는다. 파일 이름에 한국 날짜를 붙인다. */
export function downloadCsv(data: ReadonlyArray<object>, headers: ReadonlyArray<{ label: string; key: string }>, filename: string): void {
  const lines = [
    headers.map((header) => toCsvCell(header.label)).join(','),
    ...data.map((row) => headers.map((header) => toCsvCell((row as Record<string, unknown>)[header.key])).join(',')),
  ];
  // BOM 이 없으면 Windows 엑셀이 한글을 깨진 글자로 연다.
  const url = URL.createObjectURL(new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' }));
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `${filename}_${exportFileDate()}.csv`);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // 클릭 처리 뒤에 놓도록 다음 차례로 미룬다. 놓지 않으면 파일 전체가 문서가 닫힐 때까지 메모리에 남는다.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * 표 데이터를 CSV(UTF-8 BOM)로 내려받는 버튼.
 *
 * 서버측 전량 반출이 아니라 **넘겨받은 배열 그대로**를 파일로 만든다. 그래서 범위를 아는 것은
 * 호출부뿐이고, 라벨은 그 선언을 따른다(2026-08-26: 종전에는 현재 페이지만 내보내면서
 * `엑셀 내보내기` 라고만 적어 사용자가 조회 결과 전체로 오해할 수 있었다).
 */
export function DataExportExcel<T extends object = object>({
  data,
  headers,
  scope,
  filename = "export_data",
  className,
  disabled = false,
}: DataExportExcelProps<T>) {
 return (
 <button
 type="button"
 onClick={() => downloadCsv(data, headers, filename)}
 disabled={disabled}
 className={className || "flex items-center gap-2 px-3 py-2 text-sm font-semibold border rounded-md hover:bg-accent transition-colors disabled:pointer-events-none disabled:opacity-50"}
 >
 <Download size={16} />
 {scope === 'page' ? '현재 페이지 엑셀 내보내기' : '엑셀 내보내기'}
 </button>
 );
}
