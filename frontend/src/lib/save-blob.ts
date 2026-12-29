/** 받은 바이트를 파일로 저장한다. 인증은 이미 거친 요청이 맡고 여기서는 브라우저의 저장만 시작한다. */
export function saveBlob(blob: Blob, fileName: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 클릭 직후 놓으면 브라우저가 저장을 시작하기 전에 주소가 사라질 수 있다.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}
