import type { ReportReference } from './reportBoxService';

export const reportKindLabel = (kind: string) => (kind === 'MEMO' ? '메모 보고' : '업무 보고');

/** 두 종류를 통틀어 유일한 값(예: `WORK-12`). 번호는 종류 안에서만 하나다. 보고함의 `?report=` 가 이 값을 받는다. */
export const reportKey = ({ kind, reportSn }: ReportReference) => `${kind}-${reportSn}`;

/** 보고함 주소의 `?report=`. 형식이 다르면 아무 보고도 열지 않는다. 볼 수 있는 보고인지는 서버가 정한다. */
export function linkedReport(value: string | null | undefined): ReportReference | null {
  const match = /^(WORK|MEMO)-([1-9]\d{0,15})$/.exec(value ?? '');
  return match ? { kind: match[1] as ReportReference['kind'], reportSn: Number(match[2]) } : null;
}
