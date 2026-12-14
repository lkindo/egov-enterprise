// 공용 설정은 오류만 수집한다. 검증기와 생성 스키마는 고정물이 필요할 때 읽는다.
const violations: string[] = [];

export function recordContractViolation(message: string): void {
  violations.push(message);
}

export function takeContractViolations(): string[] {
  return violations.splice(0);
}
