/** `git cat-file --batch` 출력을 요청 순서대로 나눈다(파일마다 프로세스를 띄우면 Windows 에서 호출 하나가 약 80ms 다).
 *  `<요청> missing` 줄이나 형식이 어긋난 출력은 fail() 이 만든 오류로 멈춘다. */
export function parseCatFileBatch(bytes, count, fail) {
  const entries = [];
  let offset = 0;
  for (let index = 0; index < count; index += 1) {
    const end = bytes.indexOf(10, offset);
    const header = end < offset ? null : /^([a-f0-9]{40}|[a-f0-9]{64}) (blob|tree|commit|tag) (\d+)$/u.exec(bytes.subarray(offset, end).toString('ascii'));
    const size = Number(header?.[3]);
    if (!header || !Number.isSafeInteger(size) || end + 1 + size >= bytes.length || bytes[end + 1 + size] !== 10) throw fail();
    entries.push({ object: header[1], type: header[2], content: bytes.subarray(end + 1, end + 1 + size) });
    offset = end + size + 2;
  }
  if (offset !== bytes.length) throw fail();
  return entries;
}
