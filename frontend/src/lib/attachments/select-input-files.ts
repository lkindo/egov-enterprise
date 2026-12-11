/**
 * 파일 입력의 선택(`input.files`)을 주어진 파일 목록과 같게(파일·순서) 다시 쓴다. 프로그램으로 쓴 선택은 이벤트를 내지 않는다.
 *
 * `DataTransfer` 가 없는 실행 환경(jsdom)은 FileList 를 만들 수 없어, 목록이 비면 선택을 비우고 아니면 그대로 둔다 —
 * 상태에 따른 조건이 아니라 실행 환경 판정이다.
 */
export function selectInputFiles(input: HTMLInputElement | null, files: readonly File[]): void {
  if (!input) return;
  if (typeof DataTransfer !== 'function') {
    if (files.length === 0) input.value = '';
    return;
  }
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  input.files = transfer.files;
}
