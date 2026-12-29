import { toSeoulDisplayDateTime } from '@/lib/format-date';
import type { DocumentBoxTarget, DocumentFolder } from '@/services/business/docbox/documentService';
import { fileService } from '@/services/foundation/file/FileService';

const UNITS = ['B', 'KB', 'MB', 'GB'];

export function fileSize(bytes?: number | null): string {
  let value = bytes ?? 0;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString('ko-KR', { maximumFractionDigits: unit === 0 ? 0 : 1 })} ${UNITS[unit]}`;
}

export const documentMoment = (value?: string | null) => (value ? toSeoulDisplayDateTime(value).slice(0, 16) : '-');

/** 계정이 지워진 사람은 이름이 오지 않는다. */
export const uploaderName = (name?: string | null) => name || '삭제된 사용자';

/** 맨 위 폴더는 이름 대신 자리로 부른다. */
export const ROOT_FOLDER = '맨 위 폴더';

/** 맨 위부터 그 폴더까지의 자리. */
export function folderPath(folders: readonly DocumentFolder[], folder: DocumentFolder): DocumentFolder[] {
  const path = [folder];
  for (let parent = folder.upDocFldrSn; parent != null;) {
    const found = folders.find((candidate) => candidate.docFldrSn === parent);
    if (!found || path.includes(found)) break;
    path.unshift(found);
    parent = found.upDocFldrSn;
  }
  return path;
}

/** 한 문서에 올릴 수 있는 버전 수. */
export const MAX_VERSIONS = 50;
export const VERSION_LIMIT = `버전은 ${MAX_VERSIONS}개까지 올릴 수 있습니다. 새 문서로 올려 주세요.`;

export const folderName = (folder: DocumentFolder) => (folder.upDocFldrSn == null ? ROOT_FOLDER : folder.fldrNm);

export const folderPathName = (folders: readonly DocumentFolder[], folder: DocumentFolder) => folderPath(folders, folder).map(folderName).join(' › ');

/** 고르는 칸의 폴더 목록. 같은 이름의 폴더가 다른 자리에 있을 수 있어 자리를 모두 적는다. */
export function folderOptions(folders: readonly DocumentFolder[]): { value: number; label: string }[] {
  return folders.map((folder) => ({ value: folder.docFldrSn, label: folderPathName(folders, folder) })).sort((a, b) => a.label.localeCompare(b.label, 'ko'));
}

/** 문서함을 볼 대상의 이름. 같은 이름의 사람이 있을 수 있어 부서를 함께 적는다. */
export function targetName(target: Pick<DocumentBoxTarget, 'trgtSeCd' | 'userNm' | 'ognzNm'>): string {
  if (target.trgtSeCd === 'ALL') return '전 직원';
  if (target.trgtSeCd === 'DEPT') return target.ognzNm || '이름 없는 부서';
  return `${target.userNm || '이름 없는 사용자'}${target.ognzNm ? ` (${target.ognzNm})` : ''}`;
}

/** 부서나 사람의 번호. 전 직원이면 비어 있다. */
export const targetIdOf = (target: Pick<DocumentBoxTarget, 'esntlId' | 'ognzId'>) => target.esntlId ?? target.ognzId ?? '';

/** 화면에 보일 대상의 이름들. 이름과 부서가 같은 사람이나 이름이 같은 부서가 둘이면 번호를 붙여 가른다. */
export function targetLabels(targets: readonly { name: string; targetId: string }[]): string[] {
  return targets.map((target) => (targets.filter((other) => other.name === target.name).length > 1 ? `${target.name} [${target.targetId}]` : target.name));
}

/** 쓰는 양과 한도. 휴지통의 문서도 함께 센다. */
export function BoxUsage({ used, limit }: { used: number; limit: number }) {
  return <span className="tabular-nums">{`${fileSize(used)} / ${fileSize(limit)}`}</span>;
}

/** 버전 하나의 첨부 묶음에는 파일이 하나뿐이다. 파일 번호는 누를 때 읽는다. */
export async function downloadDocument(atchFileSn: number, fileName: string): Promise<void> {
  const [file] = await fileService.getFileList(atchFileSn, { suppressErrorToast: true });
  if (!file) throw new Error('파일을 찾을 수 없습니다.');
  await fileService.downloadFile(atchFileSn, file.fileSn, fileName);
}
