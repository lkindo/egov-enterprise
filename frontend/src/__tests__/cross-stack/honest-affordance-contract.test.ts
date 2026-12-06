// @vitest-environment node
/**
 * 화면이 없는 것을 약속하지 않는다 — 어포던스 정직성 계약.
 *
 * ── 왜 필요한가 ──────────────────────────────────────────────────────────────
 * 이 저장소의 UI 결함 중 가장 비싼 부류는 "동작하지 않는다"가 아니라 **"동작하는 것처럼
 * 보인다"** 였다. 사용자는 없는 절차를 기다리고, 나오지 않을 값을 찾아 조건을 계속 바꾸고,
 * 해소되지 않을 오류를 새로고침한다. 그 시간은 전부 사용자가 지불한다.
 *
 * 문구 하나를 고치는 것으로는 재발을 막지 못한다 — 다음 사람이 되돌리면 그만이다. 그래서
 * "무엇이 사실인가"를 코드 옆에 고정한다. 아래 세 축은 전부 2026-08-28 저장소 실측이다.
 *
 * 이 계약이 red 가 되는 정상적인 경우가 하나 있다: **해당 기능을 실제로 구현했을 때.**
 * 그때는 이 파일의 해당 항목을 지우고 진짜 동작을 검증하는 테스트로 교체한다.
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { inProjection, keepInProjection, readInProjection } from '@/test-utils/projection';
import { codeWithoutComments } from '../../../../scripts/code-without-comments.mjs';

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const SRC = path.resolve(__dirname, '..', '..');

const readSrc = (relative: string) => fs.readFileSync(path.join(SRC, relative), 'utf8');
const readRepo = (relative: string) => fs.readFileSync(path.join(ROOT, relative), 'utf8');
// 선택하지 않은 기능의 파일은 생성물에서 투영으로 빠진다 — 원장에 있고 실제로 없는 파일만 뺀다(원본에서는 그대로다).
//   그 기능의 계약은 등록하지 않고, 기능과 무관한 단언은 그대로 본다.
const srcPresent = (...relatives: string[]) => inProjection(relatives.map(relative => path.join(SRC, relative)));
const repoPresent = (...relatives: string[]) => inProjection(relatives.map(relative => path.join(ROOT, relative)));
// 여러 기능의 파일을 함께 읽는 시험은 시험 전체가 아니라 그 파일의 단언만 뺀다 — 한 파일이 빠졌다고 다른 파일의 단언을 버리지 않는다.
const readRepoInProjection = (relative: string) => {
  const source = readInProjection(path.join(ROOT, relative));
  return source === undefined ? undefined : codeWithoutComments(source, relative);
};

/** 디렉터리 아래 .java 소스를 전부 읽는다(파일 경로가 아니라 내용으로 판정하기 위해). */
function collectJavaSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectJavaSources(full));
    else if (entry.name.endsWith('.java')) out.push(fs.readFileSync(full, 'utf8'));
  }
  return out;
}

/**
 * 주석 안의 문자열을 세면 "주석만 남기면 통과"가 되어 계약이 무력해진다. 그래서 단언은 주석을 뺀 코드에 건다.
 *
 * WARNING [2026-08-29] 정규식 주석 제거는 실제 코드를 지운다 — 줄 주석 안의 블록 주석 여는 기호가 저 아래 닫는 기호까지
 * 이어져 실제 코드 40여 줄이 통째로 사라졌고, 그 구간의 단언은 조용히 vacuous 해졌다. 순서를 바꿔(줄 주석 먼저) 그 경우는
 * 막았지만 문자열 속 주석 기호('image/*' 등)에서는 같은 일이 남았다(FE-CONTRACT-01). 지금은 공용 판정
 * (scripts/code-without-comments.mjs)이 문자열·JSX·Java 텍스트 블록을 알고 주석만 같은 길이 공백으로 바꾼다.
 */
const codeOfSrc = (relative: string) => codeWithoutComments(readSrc(relative), relative);
const codeOfRepo = (relative: string) => codeWithoutComments(readRepo(relative), relative);

if (repoPresent(
  'frontend/src/app/admin/operation/rewards/RewardManageClient.tsx',
  'business-app/src/main/java/nuri/business/domain/reward/RewardManage.java',
)) describe('포상: 없는 승인 절차를 약속하지 않는다', () => {
  const client = codeOfSrc('app/admin/operation/rewards/RewardManageClient.tsx');

  it('승인 상태·일시 열을 표에 두지 않는다 — 그 값을 바꿀 경로가 제품에 없다', () => {
    /*
     * RewardManageApiController 에는 GET 목록과 POST 등록 두 개뿐이고 PUT/PATCH 가 없다.
     * RewardManageService 에도 confmYn 을 갱신하는 메서드가 없다. 그래서 두 열은 전 건 영구
     * '대기중'·빈칸이었고, 결재자는 무엇을 눌러야 할지 등록자는 왜 안 넘어가는지 알 수 없었다.
     */
    expect(client).not.toContain('승인상태');
    expect(client).not.toContain('승인일시');
  });

  it('승인자 ID 를 미리 박지 않는다 — 승인되지 않은 기록에 승인자를 쓰면 데이터가 거짓이 된다', () => {
    expect(client).not.toContain('sanctnerId');
  });

  it('서버 auditing 이 채우는 등록자·수정자를 클라이언트가 위조하지 않는다', () => {
    expect(client).not.toContain("frstRgtrId: 'SYSTEM'");
    expect(client).not.toContain("lastMdfrId: 'SYSTEM'");
  });

  it('승인 상태를 바꾸는 갱신 경로가 실제로 없다 — 있는데도 열을 지웠다면 이 계약이 틀린 것이다', () => {
    /*
     * 포상에 PUT(수정)·DELETE 가 생겼다. 그러나 열을 지운 근거였던 "승인 상태를
     * 바꾸는 경로가 없다" 는 그대로다 — PUT 은 화면이 편집하는 다섯 필드(수상자·코드·일자·명칭·공적)만
     * 갱신하고 승인 필드(confmYn·aprvDt·atrzrId·rtnRsnCn)는 건드리지 않는다. 승인 기능을 만들 때 열을 되살린다.
     */
    const controller = readRepo(
      'api-server/src/main/java/nuri/api/controller/business/operation/RewardManageApiController.java',
    );
    expect(controller, '수정 경로가 사라졌다 — 감사 D11-01 정정 경로 회귀').toContain('@PutMapping');
    expect(controller).not.toContain('@PatchMapping');

    const service = codeOfRepo(
      'business-app/src/main/java/nuri/business/service/reward/RewardManageService.java',
    );
    const updateStart = service.indexOf('public RewardManageDto updateReward(');
    expect(updateStart, 'updateReward 를 찾지 못했다 — 계약이 vacuous 하다').toBeGreaterThan(-1);
    const updateBody = service.slice(updateStart, service.indexOf('}', service.indexOf('reward.update(', updateStart)));
    for (const approvalField in { confmAt: 1, sanctnDt: 1, sanctnerId: 1, returnResn: 1, confmYn: 1, aprvDt: 1 }) {
      expect(updateBody, `updateReward 가 승인 필드(${approvalField})를 갱신한다 — 열을 되살리고 이 계약을 갱신하라`)
        .not.toContain(approvalField);
    }

    const entity = codeOfRepo('business-app/src/main/java/nuri/business/domain/reward/RewardManage.java');
    const updateSignature = entity.slice(entity.indexOf('public void update('), entity.indexOf('{', entity.indexOf('public void update(')));
    expect(updateSignature).not.toContain('confmYn');
    expect(updateSignature).not.toContain('aprvDt');
  });
});

describe('통계: 수집되지 않는 지표를 기간 탓으로 돌리지 않는다', () => {
  const client = codeOfSrc('app/admin/stats/IntelligenceHubClient.tsx');
  /*
   * [허브 분해 H4] 게시물·자료 이용 탭은 게시판의 stats-panels 기여다. 기능 탭의 미수집 여부는 그 기여가 uninstrumented 로
   * 밝힌다. 게시판이 빠진 생성물에는 기여가 없다. [2026-10-19] 셸의 미수집 목록(CORE_UNINSTRUMENTED_TABS)에 있던 유일한 탭
   * (운영 보고서)을 걷어 판정은 기여의 표시 하나다 — 아래 판정식이 셸 탭을 다시 섞으면 이 계약이 잡는다.
   */
  const uninstrumentedRule = client.match(/const isUninstrumentedTab = [^;]*;/)?.[0] ?? '';
  const BOARD_PANELS = 'extensions/board/stats-panels.ts';
  const boardPanels = srcPresent(BOARD_PANELS) ? codeOfSrc(BOARD_PANELS) : '';
  /** 기여 안에서 그 탭 항목 하나(id 부터 그 항목의 노출 술어까지). */
  const panelEntry = (id: string) => boardPanels.match(new RegExp(`id: '${id}'[\\s\\S]*?visibleWhen`))?.[0] ?? '';

  it('계측 writer 가 없는 탭은 기간 문구가 아니라 미수집 사실을 말한다', () => {
    /*
     * '선택한 기간에 집계된 통계가 없습니다' 는 기간을 바꾸면 나온다는 뜻이다. 아래 세 탭은
     * 읽는 테이블에 쓰는 쪽이 없어 어떤 기간에도 값이 없다 — 사용자는 조건만 계속 바꾸게 된다.
     *
     * [2026-08-28] CONTENT_STATS 는 이 목록에서 빠졌다 — 아래 별도 케이스가 그 근거를 고정한다.
     * [2026-09-25] USER_STATS 도 빠졌다 — writer 가 생겼다. 역시 아래 별도 케이스가 근거를 고정한다.
     */
    // [2026-10-19] 운영 보고서(REPORTS)는 쓰는 쪽 없는 원장만 읽어 탭·라우트·조회 API·메뉴(V2_134)를 함께 걷었다. 셸 탭은 모두
    //   값을 쓰는 쪽이 있으므로 셸이 미수집 목록을 다시 두거나 그 탭을 되살리면 이 계약을 고친다.
    expect(uninstrumentedRule, '미수집 판정을 찾지 못했다 — 계약이 vacuous 하다')
      .toBe("const isUninstrumentedTab = activePanel?.kind === 'series' && activePanel.uninstrumented;");
    expect(client).not.toContain("id: 'REPORTS'");
    // 기능 탭의 미수집 표시가 판정에 든다 — 셸이 기여의 uninstrumented 를 읽지 않으면 자료 이용 탭이 기간 문구로 돌아간다.
    expect(client).toMatch(/activePanel\?\.kind === 'series' && activePanel\.uninstrumented/);
    if (boardPanels) {
      expect(panelEntry('DATA_USAGE'), 'DATA_USAGE 가 미수집 표시를 잃었다').toContain('uninstrumented: true');
    }
    expect(client).toContain('아직 수집되지 않습니다');
  });

  /**
   * CONTENT_STATS 를 미수집 목록에서 뺀 근거를 **서버 배선에 결속**한다.
   *
   * 종전에는 이 탭도 `dtaUseStatsRepository.countByDate` 를 불러 DATA_USAGE 와 완전히 같은
   * 질의였다 — 게시글을 하나도 세지 않았고, 그 표에는 쓰는 코드가 없어 늘 비어 있었다.
   * 이제 게시글을 실제로 센다.
   *
   * 목록에서만 빼고 서버가 되돌아가면 화면이 다시 거짓말한다("기간을 바꾸면 나온다"). 그래서
   * 프런트 목록과 서버 배선을 **함께** 검사한다.
   */
  it('CONTENT_STATS 가 미수집이 아닌 이유는 서버가 게시글을 실제로 세기 때문이다', () => {
    expect(uninstrumentedRule).not.toContain('CONTENT_STATS');
    if (boardPanels) {
      expect(panelEntry('CONTENT_STATS'), 'CONTENT_STATS 항목을 찾지 못했다 — 계약이 vacuous 하다').toContain("kind: 'series'");
      expect(panelEntry('CONTENT_STATS')).toContain('uninstrumented: false');
    }

    const service = readRepo(
      'business-core/src/main/java/nuri/business/service/stats/ReportStatsService.java',
    );
    // [2026-10-20] 시계열은 StatsPoint 한 모양이다 — 반환 타입이 바뀌어도 시그니처를 찾지 못하면 vacuous 하게 통과하지 않는다.
    const start = service.indexOf('public List<StatsPoint> getBbsStatsByDate');
    expect(start, 'getBbsStatsByDate 를 찾지 못했다 — 계약이 vacuous 하다').toBeGreaterThan(-1);
    const method = service.slice(start);
    const body = method.slice(0, method.indexOf('}'));
    /*
     * [2026-09-15] stats→board 직접 주입은 foundation 포트로 역전됐다(GAP-ARCH-001).
     *   문자열만 새 표현으로 갈아 끼우면 "포트를 부른다" 까지만 보고 **그 포트가 무엇을 세는지**는
     *   놓친다 — 구현이 다시 빈 표를 읽어도 이 계약은 통과한다. 그래서 간접 참조를 한 단계
     *   따라가 구현까지 본다.
     */
    expect(body, '게시물 통계가 다시 자료이용현황 표를 읽는다').toContain('postStatistics');
    expect(body).toContain('countPostsByDate');
    expect(body).not.toContain('dtaUseStatsRepository');
    // [Phase 0c] 자료 이용 집계도 포트로 옮겼다. 옛 필드 이름만 보면 그 포트를 불러도 통과한다.
    expect(body).not.toContain('dataUsageStatistics');
    // [2026-10-20] 게시글은 쓰는 쪽이 있는 측정 계열이라 기간의 빈 날을 0 으로 채운다 — 화면이 '기간' 문구를 쓰는 근거다.
    expect(body).toContain('range.measured(');

    // 포트 구현은 게시판이 소유한다 — 게시판이 빠진 생성물에서는 구현이 없고 통계는 빈 목록이다.
    if (repoPresent('business-app/src/main/java/nuri/business/service/board/stats/BoardPostStatisticsContributor.java')) {
      const contributor = readRepo('business-app/src/main/java/nuri/business/service/board/stats/BoardPostStatisticsContributor.java');
      expect(contributor, '게시글 집계 포트 구현이 게시판을 세지 않는다')
        .toContain('boardRepository.countPostsByDate');
      expect(contributor).not.toContain('dtaUseStatsRepository');
    }
  });

  /**
   * DATA_USAGE 가 미수집인 근거를 **서버 배선에 결속**한다 — 위 CONTENT_STATS 케이스의 반대 방향이다.
   *
   * 자료 이용 탭은 `tb_dta_use_stats` 를 읽고 그 표에는 쓰는 코드가 없어 미수집이다. [Phase 0c] 그 질의를
   * 게시판 도메인의 포트 구현으로 옮겼다. 구현이 게시글을 세도록 바뀌면 숫자가 생기는데 화면은 계속
   * "수집되지 않는다" 고 말하게 된다. 그래서 포트를 부르는지와 그 구현이 무엇을 읽는지를 함께 본다.
   */
  it('DATA_USAGE 는 자료 이용 기록을 읽는다 — 게시글 집계로 갈아 끼우지 않는다', () => {
    const service = readRepo(
      'business-core/src/main/java/nuri/business/service/stats/ReportStatsService.java',
    );
    const start = service.indexOf('public List<StatsPoint> getDtaUseStatsByDate');
    expect(start, 'getDtaUseStatsByDate 를 찾지 못했다 — 계약이 vacuous 하다').toBeGreaterThan(-1);
    const method = service.slice(start);
    const body = method.slice(0, method.indexOf('}'));
    expect(body, '자료 이용 통계가 자료 이용 포트를 부르지 않는다').toContain('dataUsageStatistics');
    expect(body).toContain('countDataUsageByDate');
    expect(body).not.toContain('postStatistics');
    // [2026-10-20] 쓰는 쪽이 없는 계열은 빈 날을 0 으로 채우지 않는다 — 채우면 화면의 '미수집' 고지 옆에서 서버가
    //   측정하지 않은 0 을 날마다 지어낸다. 쓰는 쪽이 생기면 측정 계열로 옮기고 화면의 uninstrumented 를 함께 거둔다.
    expect(body, '자료 이용 통계가 빈 날을 0 으로 채운다').toContain('range.recorded(');
    expect(body).not.toContain('range.measured(');

    // 자료 이용 기록도 게시판이 소유한다(Phase 0c) — 게시판이 빠진 생성물에서는 구현이 없다.
    if (repoPresent('business-app/src/main/java/nuri/business/service/board/stats/BoardDataUsageStatisticsContributor.java')) {
      const contributor = codeOfRepo('business-app/src/main/java/nuri/business/service/board/stats/BoardDataUsageStatisticsContributor.java');
      expect(contributor, '자료 이용 포트 구현이 컴포넌트로 등록되지 않는다').toContain('@Component');
      expect(contributor, '자료 이용 포트 구현이 자료 이용 기록을 읽지 않는다')
        .toContain('dtaUseStatsRepository.countByDate');
      expect(contributor).not.toContain('boardRepository');
    }
  });

  /**
   * USER_STATS 를 미수집 목록에서 뺀 근거를 **서버 배선에 결속**한다.
   *
   * 2026-08-28 판정 당시 tb_user_log 에는 쓰는 코드가 없었다. 2026-09-03 에 UserActivityLogAggregator 가
   * 생겨 인증 사용자의 API 요청을 일자별로 적재하는데, 화면은 그 뒤에도 "수집되지 않는다" 고 말했다.
   * writer 가 다시 사라지면 화면이 거짓말하게 되므로(값 0 을 측정값처럼 보인다) writer 와 판독 경로를
   * 함께 검사한다. 계열 이름도 판독 값(질의의 열 순서 → 서비스의 계열 → 화면의 요청 구분)에 묶는다.
   */
  it('USER_STATS 가 미수집이 아닌 이유는 사용자 활동 writer 가 실제로 적재하기 때문이다', () => {
    expect(uninstrumentedRule).not.toContain('USER_STATS');

    const aggregator = codeOfRepo(
      'business-core/src/main/java/nuri/business/service/log/UserActivityLogAggregator.java',
    );
    expect(aggregator, '사용자 활동 writer 가 컴포넌트로 등록되지 않는다').toContain('@Component');
    expect(aggregator, '사용자 활동 writer 가 tb_user_log 에 적재하지 않는다')
      .toContain('userLogRepository.upsertActivityCounts');

    const service = readRepo('business-core/src/main/java/nuri/business/service/stats/ReportStatsService.java');
    const start = service.indexOf('public UserActivityStats getUserStatsByDate');
    expect(start, 'getUserStatsByDate 를 찾지 못했다 — 계약이 vacuous 하다').toBeGreaterThan(-1);
    const method = service.slice(start);
    const body = method.slice(0, method.indexOf('}'));
    expect(body).toContain('userLogRepository.countByDate');

    /*
     * [2026-10-20] 사용자 활동은 요청 구분 네 계열이다. 서비스는 질의의 열을 순서로 읽어 inqCnt·crtCnt·mdfcnCnt·delCnt 에 싣고,
     * 화면은 그 키를 '조회·등록·수정·삭제 요청' 으로 부른다. 질의 열 순서·서비스의 열 번호·화면 이름이 함께 움직여야 한다 —
     * 하나만 바뀌면 '조회 요청' 자리에 등록 수가 실린다(타입으로는 잡히지 않는다).
     */
    const repository = readRepo('business-core/src/main/java/nuri/business/domain/log/UserLogRepository.java');
    const signature = repository.indexOf('List<Object[]> countByDate');
    expect(signature, 'countByDate 를 찾지 못했다 — 계약이 vacuous 하다').toBeGreaterThan(-1);
    const query = repository.slice(signature - 900, signature);
    expect(query, '사용자 통계 질의의 열 순서가 [일자, 조회, 등록, 수정, 삭제] 가 아니다 — 서비스의 열 번호와 화면 이름을 함께 바꿔라')
      .toMatch(/SUM\(inq_cnt\)\s+as\s+inqCnt,\s*SUM\(crt_cnt\)\s+as\s+crtCnt,\s*SUM\(mdfcn_cnt\)\s+as\s+mdfcnCnt,\s*SUM\(del_cnt\)\s+as\s+delCnt/);
    expect(body).toMatch(/range\.measured\(rows, 1\),\s*range\.measured\(rows, 2\),\s*range\.measured\(rows, 3\),\s*range\.measured\(rows, 4\)\)/);
    const dto = readRepo('business-core/src/main/java/nuri/business/service/stats/dto/UserActivityStats.java');
    expect(dto).toMatch(/List<StatsPoint> inqCnt,[\s\S]*List<StatsPoint> crtCnt,[\s\S]*List<StatsPoint> mdfcnCnt,[\s\S]*List<StatsPoint> delCnt\)/);
    expect(client).toContain("{ key: 'inqCnt', label: '조회 요청', method: 'GET·HEAD' }");
    expect(client).toContain("{ key: 'crtCnt', label: '등록 요청', method: 'POST' }");
    expect(client).toContain("{ key: 'mdfcnCnt', label: '수정 요청', method: 'PUT·PATCH' }");
    expect(client).toContain("{ key: 'delCnt', label: '삭제 요청', method: 'DELETE' }");
  });

  it('SYSTEM_STATS 는 미수집 목록에 넣지 않는다 — 이 축만 실제 writer 가 있다', () => {
    // loginLog 는 LogService 가 실제로 기록한다. 값이 있는 탭까지 '미수집'이라고 하면 새 거짓말이다.
    expect(uninstrumentedRule).not.toContain('SYSTEM_STATS');
  });
});

describe('정책: 권한 벽을 일시 장애처럼 안내하지 않는다', () => {
  if (srcPresent('app/help/policies/[type]/page.tsx')) it('열람 실패가 권한 때문이면 기다리라고 하지 않는다', () => {
    /*
     * 정책 본문은 현재 기능권한을 요구한다. 권한 거부를 일시 장애로 안내하면
     * 사용자가 새로고침을 반복하게 되므로, 필요한 권한을 확인하도록 안내한다.
     */
    const page = codeOfSrc('app/help/policies/[type]/page.tsx');
    expect(page).toContain('403');
    expect(page).toContain('이 정보를 열람할 권한이 필요합니다');
    expect(page).not.toContain('관리자만 열람할 수 있습니다');
  });

  it('관리 허브가 이 화면을 공개 페이지라고 부르지 않는다', () => {
    // [2026-09-14] 정책 안내 패널은 UserOrgHubParts.tsx 로 분리했다 — 빈 검사가 되지 않도록 패널이 있는 파일을 함께 읽는다.
    const hub = codeOfSrc('app/admin/user/UserOrgHubClient.tsx') + codeOfSrc('app/admin/user/UserOrgHubParts.tsx');
    expect(hub).toContain('function OrgPolicyPanel');
    expect(hub).toContain('정책 본문을 편집합니다');
    expect(hub).not.toContain('공개 페이지에 노출되는 정책 본문');
  });
});

/**
 * 커뮤니티 상세: 없는 데이터를 'Live' 로 보여 주지 않는다.
 *
 * 이 화면은 회원 수를 '42_Active_Entities' 로 고정 출력하고, 하드코딩한 다섯 명을
 * 'Live' 라벨과 초록 점으로 **접속 중인 실제 회원처럼** 보여 줬다. 그런데 회원 수를 내려주는
 * API 도, 회원 목록을 내려주는 경로도 없다 — /api/v1/communities 는 목록·상세·join 3개뿐이고
 * CommunityDto 에 회원 수 필드가 없다(2026-08-28 실측).
 *
 * 지어낸 숫자는 단순한 잡음이 아니다. 관리자가 그 값을 근거로 판단하기 때문이다.
 */
describe('커뮤니티 상세: 지어낸 지표와 죽은 버튼을 두지 않는다', () => {
  const communityDetail = 'app/cop/cmy/selectCommunityDetail/[id]/CommunityDetailHubClient.tsx';
  const communityInProjection = srcPresent(communityDetail, 'app/cop/cmy/selectCommunityList/CommunityHubClient.tsx');
  const client = communityInProjection ? codeOfSrc(communityDetail) : '';

  if (communityInProjection) it('회원 수를 고정 문자열로 지어내지 않는다', () => {
    expect(client).not.toContain('42_Active_Entities');
    expect(client).not.toContain('Member Count');
  });

  if (communityInProjection) it("하드코딩한 회원 목록을 'Live' 로 보여 주지 않는다", () => {
    expect(client).not.toContain('Member_Pulse');
    expect(client).not.toContain('Active_Entity_');
  });

  if (communityInProjection) it('눌러도 아무 일이 없는 버튼을 두지 않는다', () => {
    expect(client).not.toContain('ADMIN_PANEL_LOGIN');
    expect(client).not.toContain('VIEW_ALL_ENTITIES');
  });

  /**
   * 개별 문자열만 금지하면 다음 지어낸 값이 그대로 들어온다.
   *
   * 실제로 그랬다 — '42_Active_Entities' 를 지운 뒤에도 바로 옆 줄에
   * `frstRegisterNm || 'System_Admin'` 이 남아 있었다. 서버는 그 필드를 **어떤 경로에서도
   * 채우지 않으므로**(CommunityDto.from() 이 frstRgtrId 만 매핑한다) 모든 커뮤니티가
   * '운영 담당자 = System_Admin' 으로 보였다. 같은 부류인데 계약이 이름 하나만 봤다.
   *
   * 그래서 검사를 **서버가 채우지 않는 필드를 읽지 않는다**는 축으로 넓힌다.
   */
  /**
   * [2026-09-26 DIP V10] 화면 하나·DTO 하나에 묶인 검사를 **생산 소스 전체**로 넓힌다.
   *
   * 같은 결함이 커뮤니티 화면에서 닫힌 뒤에도 업무 홈·지식 허브·게시글 상세가 서버가 한 번도 싣지 않는
   * 레거시 필드(`frstRegisterNm`·`frstRegisterPnttmStr`·`nttSj`)를 읽어 작성자·날짜를 '-' 로 그리고 있었다
   * (DIP V1·V2). 테스트 픽스처가 그 필드를 넣어 주니 단위 테스트도 모두 초록이었다.
   *
   * 판정의 기준은 생성 API 타입이다 — 이름이 `generated-api.d.ts` 의 어떤 스키마에도 없으면 생산 코드가
   * 그 이름을 쓸 수 없다. 서버가 그 필드를 다시 계약에 올리면 이 검사도 그 이름을 허용한다.
   */
  it('🚨 생산 코드는 생성 API 타입에 없는 레거시 응답 필드 이름을 읽지 않는다', () => {
    const LEGACY_RESPONSE_FIELDS = ['frstRegisterNm', 'frstRegisterPnttmStr', 'nttSj'];
    const generated = readSrc('types/generated-api.d.ts');
    const undeclared = LEGACY_RESPONSE_FIELDS.filter(
      (name) => !new RegExp(`\\b${name}\\??:`).test(generated),
    );
    expect(undeclared, '생성 타입이 이 이름을 선언하면 목록에서 빼고 계약을 다시 본다').toEqual(LEGACY_RESPONSE_FIELDS);

    const productionFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
          walk(full);
        } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)
          && !entry.name.startsWith('generated-')) {
          productionFiles.push(full);
        }
      }
    };
    walk(SRC);
    expect(productionFiles.length, '생산 소스를 찾지 못했다 — 계약이 vacuous 하다').toBeGreaterThan(300);

    const offenders: string[] = [];
    for (const file of productionFiles) {
      const code = codeWithoutComments(fs.readFileSync(file, 'utf8'), file);
      for (const name of undeclared) {
        if (new RegExp(`\\b${name}\\b`).test(code)) offenders.push(`${path.relative(SRC, file)} → ${name}`);
      }
    }
    expect(offenders, `서버가 싣지 않는 필드를 읽는 생산 코드:\n${offenders.join('\n')}`).toEqual([]);
  });

  if (communityInProjection) it('서버가 채우지 않는 필드를 읽고 기본값을 지어내지 않는다', () => {
    const dto = readRepo(
      'business-app/src/main/java/nuri/business/service/community/dto/CommunityDto.java',
    );
    const builder = dto.slice(dto.indexOf('CommunityDto.builder()'));
    // 선언만 있고 빌더에서 채우지 않는 필드는 화면이 읽으면 안 된다.
    expect(builder).not.toContain('.frstRegisterNm(');
    expect(client).not.toContain('frstRegisterNm');
    expect(client).not.toContain('System_Admin');

    /*
     * [2026-08-29] 검사 범위를 **같은 DTO 를 읽는 화면 전체**로 넓힌다.
     *
     * 종전에는 상세 화면 하나만 봤다. 그래서 커뮤니티 **목록**이 같은 필드를 읽어 방패
     * 아이콘만 있는 빈 '관리자' 배지를 모든 행에 그리고 있던 것을 놓쳤다 — 같은 결함이
     * 같은 웨이브 안에서 한 화면만 고쳐진 채 남았다. 계약이 파일 하나에 묶여 있으면
     * 다음 소비자가 생길 때 또 놓친다.
     */
    const communityScreens = [
      'app/cop/cmy/selectCommunityDetail/[id]/CommunityDetailHubClient.tsx',
      'app/cop/cmy/selectCommunityList/CommunityHubClient.tsx',
    ];
    for (const relative of communityScreens) {
      const source = codeOfSrc(relative);
      expect(source, `${relative} 을 읽지 못했다 — 계약이 vacuous 하다`).not.toHaveLength(0);
      expect(source, `${relative} 이 서버가 채우지 않는 frstRegisterNm 을 읽는다`).not.toContain('frstRegisterNm');
    }
  });

  /**
   * ADR-0002 는 UI 한국어 우선을 규정한다. 이 화면은 라벨 자체가 의사코드였다 —
   * 'Operational Manager'·'Visibility Protocol'·'PUBLIC_ACCESS' 는 데이터의 뜻을 가린다.
   */
  if (communityInProjection) it('업무 라벨을 의사코드로 쓰지 않는다', () => {
    for (const pseudo of [
      'Operational Manager', 'Initialization Date', 'Visibility Protocol',
      'PUBLIC_ACCESS', 'PRIVATE_NODE', 'Overview & Intelligence',
      'Knowledge Stream', 'Introduction_cn',
    ]) {
      expect(client).not.toContain(pseudo);
    }
    // [2026-09-26 DIP V9] '등록자' 칸은 개설자 로그인 ID 를 보여 걷었다 — 계정 식별자는 이름이
    //   아니다. 의사코드 대신 한국어 라벨을 쓴다는 대조군은 같은 블록에 남은 '등록일' 이 맡고, 로그인 ID
    //   칸이 되살아나는 것은 따로 막는다.
    expect(client).toContain('등록일');
    expect(client).toContain('사용 여부');
    expect(client).not.toMatch(/label="등록자"/);
    expect(client).not.toContain('community.frstRgtrId');
  });

  /*
    [2026-08-28] 원 계약: 이 섹션은 어떤 조회도 하지 않으면서 '등록된 게시글이 없습니다' 라고
    단정했다 — 실제로 글이 있는 커뮤니티에서도 비었다고 말했다. 그래서 '아직 제공되지 않습니다'
    (미제공 고지)를 동결했다.

    [2026-09-08 PD-CMTY-001] 이제 실제로 조회한다. 미제공 고지를 그대로 두면 그 문장이 거짓이
    되므로 동결 대상을 옮긴다 — 지키려던 규칙은 "미제공이라고 말하라" 가 아니라
    **"조회하지 않은 채 없다고 단정하지 말라"** 였다. 그 규칙을 지금 형태로 다시 고정한다:
    없다는 말은 조회한 뒤(회원)에만 하고, 조회하지 않는 경우(비회원)에는 못 보는 사유를 말한다.
  */
  if (communityInProjection) it('조회하지 않은 채 게시글이 없다고 단정하지 않는다', () => {
    // 실제로 조회한다 — 이 호출이 사라지면 아래 '없습니다' 는 다시 근거 없는 단정이 된다.
    expect(client).toContain('getCommunityBoards');
    expect(client).not.toContain('등록된 게시글이 없습니다');
    // 미제공 고지는 더 이상 사실이 아니다.
    expect(client).not.toContain('아직 제공되지 않습니다');
    // 조회한 뒤의 빈 결과와, 조회하지 않은 사유는 서로 다른 문장이어야 한다.
    expect(client).toContain('이 커뮤니티에 등록된 게시판이 없습니다.');
    expect(client).toContain('승인된 회원만 볼 수 있습니다.');
  });

  if (communityInProjection) it('회원 수 API 가 여전히 없다 — 생기면 이 계약을 갱신하고 값을 되살려야 한다', () => {
    const controller = codeOfRepo(
      'api-server/src/main/java/nuri/api/controller/business/community/CommunityUserApiController.java',
    );
    /*
     * 사용자 API 에 **내 멤버십 상태**(/{cmntySn}/membership — principal 자신의 행 하나)가
     * 생겼다. 그것은 회원 수도 회원 목록도 아니다 — 회원 수·목록을 사용자에게 내려주는 경로는 여전히 없으므로
     * 화면은 회원 수를 계속 지어내지 않는다. 종전의 부분 문자열 검사('members')는 'membership' 까지 잡아
     * 실제 절차를 막았으므로 매핑 경로·필드 이름으로 정밀화한다.
     */
    expect(controller).toContain('/{cmntySn}/membership');
    expect(controller).not.toMatch(/"\/\{cmntySn\}\/members"/);
    expect(controller).not.toMatch(/memberCount|mbrCnt|getMembers\(/);
  });
});

/**
 * 계측 원천이 없는 값을 지표처럼 보여 주지 않는다.
 *
 * ── 부류 ──────────────────────────────────────────────────────────────────────
 * 소스에 **문자열/숫자로 박힌 상수**를 화면이 '지표'·'실시간'·'측정' 어휘와 함께 렌더하면,
 * 사용자는 그것을 실행 중인 시스템을 계측한 값으로 읽는다. 관제 화면에서 특히 위험하다 —
 * 그 화면의 존재 이유가 "지금 상태를 알려 주는 것" 이기 때문이다.
 *
 * 문자열 하나를 금지하면 다음 사람이 다른 숫자를 넣는다. 그래서 **원천이 없는데 계측 어휘를
 * 쓰는 것** 자체를 막는다.
 */
describe('계측 원천 없는 지표 금지', () => {
  const monitoringPanels = codeOfRepo(
    'frontend/src/app/admin/system/monitoring/components/MonitoringPanels.tsx',
  );

  it('관제 패널이 하드코딩된 성능 수치를 지표로 보여 주지 않는다', () => {
    /*
      종전에는 meta 객체에 "메모리 점유 1.2GB | 스캔 속도 240ms | 정밀도 100%" 같은 문자열이
      박혀 있었고 화면이 'PERFORMANCE METRICS' 라벨로 그것을 렌더했다. 어떤 계측도 없었다.
    */
    for (const fabricated of [
      '메모리 점유', '스캔 속도', '계약 검증률', '보안 점수', '자가치유율', '평균 복구',
      'PERFORMANCE METRICS',
    ]) {
      expect(monitoringPanels, `계측 원천 없이 '${fabricated}' 를 표시한다`).not.toContain(fabricated);
    }
  });

  it("정적 요약을 '실시간'이라 부르지 않는다", () => {
    // 이 패널의 내용은 저장소 규범 문서를 요약한 정적 텍스트다. 폴링도 구독도 없다.
    expect(monitoringPanels).not.toMatch(/실시간 (?:DB 호출 스택|JPA)/);
  });

  it('현재 페이지만 반출하면서 서버 전량 반출이 불가능하다고 말하지 않는다', () => {
    /*
      모달은 현재 페이지만 반출한다(scope="page"). 그런데 안내가 "서버 전량 반출은 지원하지
      않으며" 라고 단정했다 — 이 제품에는 로그 5종의 서버측 전량 export 가 실재한다.
      할 수 있는 일을 없다고 말하면 사용자는 존재하는 기능을 찾지 않는다.
    */
    const hub = codeOfRepo(
      'frontend/src/app/admin/system/monitoring/components/MonitoringReportModal.tsx',
    );
    expect(hub).not.toContain('서버 전량 반출은 지원하지 않으며');
    expect(hub).toContain('이 모달은 현재 페이지만 반출하며');
  });
});

/**
 * 화면이 **없는 것을 있다고 말하지 않는다.**
 *
 * ── 부류 ──────────────────────────────────────────────────────────────────────
 * 세 가지 얼굴이 있고 셋 다 같은 뿌리다 — 화면 문구가 제품의 실제 상태보다 앞서 나간다.
 *
 * ① 도메인에 없는 필드를 조회한다고 말한다 (부서 업무 '기한·처리 상태')
 * ② 존재하지 않는 대체 경로로 안내한다 (결재 '기존 경로', 레이아웃 '[콘텐츠 운영] 탭')
 * ③ 서버가 하지 않는 일을 확인 문구가 약속한다 (그룹 삭제 '접근 정책이 함께 사라집니다')
 *
 * 어느 쪽이든 사용자는 있지도 않은 것을 찾아 헤매고, 그 시간은 전부 낭비다. ③은 더 나쁘다 —
 * 파괴적 동작의 범위를 잘못 알려 주면 되돌릴 수 없는 판단을 잘못하게 만든다.
 */
describe('없는 것을 있다고 말하지 않는다', () => {
  it('부서 업무가 도메인에 없는 필드를 조회한다고 말하지 않는다', () => {
    const entity = codeOfRepo(
      'business-core/src/main/java/nuri/business/domain/deptjob/DeptJob.java',
    );
    // 실제로 있는 축 — 이 단언이 계약의 입력이다.
    for (const field of ['picId', 'prrtyRnk', 'deptTaskBoxSn']) {
      expect(entity, `DeptJob 에서 ${field} 를 찾지 못했다 — 계약이 vacuous 하다`).toContain(field);
    }
    // 없는 축. 컬럼이 생기면(Flyway) 이 단언을 뒤집고 문구를 되살려라.
    expect(entity).not.toMatch(/dueDt|deadline|sttsCd/);

    // [2026-09-12] 문구의 소유자가 워크허브에서 core 소유 섹션으로 옮겨갔다
    // (`DeptJobListSection` — 재사용 base 프로필 cascade 제거 정합). 단언은 그대로다.
    const screen = codeOfRepo(
      'frontend/src/components/business/deptJob/DeptJobListSection.tsx',
    );
    expect(screen).not.toContain('담당·기한·처리 상태');
    expect(screen).toContain('담당자·우선순위·업무함');
  });

  it('업무 보고 범위를 실제 스코프보다 넓게 말하지 않는다', () => {
    /*
      서버는 비관리자에게 본인 보고만 준다(WorkReportService 가 인증 주체로 scopedId 를
      덮어쓴다). 그런데 화면은 '조직에서 작성된' 이라 말해, 일반 사용자는 조직 전체를
      본다고 믿으면서 실제로는 자기 것만 봤다.
    */
    // 업무 보고 서비스와 업무 보고 화면은 업무 보고 기능과 함께 빠진다(업무 허브 분해 W1 — 화면이 업무 보고 경로로 옮겨 왔다).
    const service = readRepoInProjection('business-app/src/main/java/nuri/business/service/report/WorkReportService.java');
    if (service !== undefined) expect(service).toContain('getCurrentLoginId');

    const screen = readRepoInProjection('frontend/src/app/smart-toolkit/work-report/WorkReportClient.tsx');
    if (screen !== undefined) {
      expect(screen).not.toContain('조직에서 작성된');
      expect(screen).toContain('관리자 권한이면 전체 보고가 조회됩니다');
    }
  });

  it('존재하지 않는 대체 경로로 안내하지 않는다', () => {
    // 결재 기안 화면과 레이아웃 화면은 서로 다른 기능과 함께 빠진다.
    const draft = readRepoInProjection('frontend/src/app/approvals/draft/ApprovalDraftHubClient.tsx');
    if (draft !== undefined) expect(draft).not.toContain('결재 목록 화면의 기존 경로');

    const layout = readRepoInProjection('frontend/src/app/admin/system/layout/LayoutManagerClient.tsx');
    // '[콘텐츠 운영]' 이라는 메뉴는 시드에 없다. 배너·팝업 관리 화면도 안내하지 않는다 — 그 화면은 다른 기능(홍보)의 것이라 시연
    //   기능만 고른 생성물에는 없는 메뉴가 된다(홍보·시연 기능 분리 뒤 T2 첫 실행, run 38275695802).
    if (layout !== undefined) {
      expect(layout).not.toContain('콘텐츠 운영');
      expect(layout).not.toContain('/admin/system/banner');
      expect(layout).not.toContain('배너 및 팝업');
    }
  });

  it('삭제 확인 문구가 서버가 하지 않는 정리를 약속하지 않는다', () => {
    const service = codeOfRepo(
      'business-core/src/main/java/nuri/business/service/group/GroupManageService.java',
    );
    // 서버가 실제로 하는 일: 배정 사용자의 groupId 해제 + 그룹 행 삭제. '접근 정책' 은 없다.
    expect(service).toContain('clearGroupIdByGroupIdIn');
    expect(service).not.toMatch(/accessPolicy|정책/);

    const screen = codeOfRepo(
      'frontend/src/app/admin/security/group/SecurityGroupClient.tsx',
    );
    expect(screen).not.toContain('연결된 접근 정책이 함께 사라집니다');
  });

  /*
    [2026-09-08 PD-MYPG-001] '눌러도 아무 일이 없는 버튼을 두지 않는다' 를 걷었다.

    그 계약의 대상이던 마이페이지 화면 자체를 제거했기 때문이다 — tb_indv_pg_conts 는 시드도
    생성 경로도 없고 무엇보다 그 값을 읽는 화면이 없었다(대시보드 위젯 SPI 구현 2개가 쓰지
    않는다). 죽은 ⋮ 버튼은 2026-08-29 에 이미 제거됐고, 이제 화면까지 사라져 계약의 소유자가
    없다. 같은 부류의 재유입은 이 파일의 다른 정직성 계약들이 계속 막는다.
  */
});

/**
 * 같은 화면 안에서 한쪽은 '미수집' 이라 하고 다른 쪽은 0을 측정값으로 보여 주지 않는다.
 *
 * 통계 허브의 차트는 사용자·자료이용·보고서 세 축을 이미 '미수집' 으로 고지했다. 그 표에
 * 쓰는 코드가 저장소에 없어(writer 0건) **아무도 기록하지 않기 때문**이다. 그런데 요약 카드는
 * 같은 축의 합계 0을 숫자로 찍었다. 사용자는 "활동이 0건" 으로 읽는다 — 없는 것과 세지 않는
 * 것은 다른데, 화면이 그 차이를 지웠다.
 */
describe('미수집 축을 0으로 보여 주지 않는다', () => {
  const statsHub = codeOfRepo(
    'frontend/src/app/admin/stats/IntelligenceHubClient.tsx',
  );

  it('미수집으로 고지한 축의 요약 카드가 합계를 숫자로 찍지 않는다', () => {
    // 고지 목록이 계약의 입력이다 — 여기서 축이 빠지면(writer 신설) 이 검사도 함께 판정한다.
    // [2026-10-19] 셸의 미수집 목록은 걷었다(운영 보고서 퇴역) — 미수집 축은 기여의 uninstrumented 뿐이다.
    expect(statsHub, '미수집 판정을 찾지 못했다 — 계약이 vacuous 하다')
      .toMatch(/const isUninstrumentedTab = activePanel\?\.kind === 'series' && activePanel\.uninstrumented;/);
    // [2026-10-20] 요약은 탭마다 그 탭의 계열이다(A7) — 미수집 탭의 요약은 세 칸 모두 '미수집' 이고, 셸은 그 판정을 값 계산보다
    //   먼저 한다(값이 들어와도 숫자를 찍지 않는다). 종전의 모든 탭 요약 칸(stats-panels 의 summary)은 걷었다.
    expect(statsHub).toMatch(/const UNMEASURED_SUMMARY = \{ total: '미수집', average: '미수집', peak: '미수집' \}/);
    expect(statsHub).toMatch(/const summary = isUninstrumentedTab\s*\?\s*UNMEASURED_SUMMARY/);

    expect(statsHub).not.toContain('sumStatsCo(dataUsage)');
    // 계측 원천이 있는 축은 그대로 값을 보여 준다 — 금지만 하는 계약이 되지 않게.
    // [2026-09-25] 사용자 축은 writer 가 생겨 값을 되살렸다(위 USER_STATS 결속 케이스).
    // 측정하는 탭(성공 로그인·사용자 활동·게시물)은 그 계열의 값으로 요약한다.
    expect(statsHub).toContain(': seriesSummary(points);');
  });
});

/**
 * 생성 마법사가 실제로 만드는 상태를 말한다.
 *
 * 게시판 생성 마법사는 메뉴를 `useYn: 'N'`(미사용)으로 만들었다. 그런데 안내는 '생성 즉시
 * 메뉴 시스템에 활성화됩니다', 완료 화면은 '메뉴에 성공적으로 연결되었습니다' 라고 했다.
 * 관리자는 메뉴가 나타날 것으로 믿고 기다렸고, 나타나지 않는 이유를 알 방법이 없었다.
 *
 * 문구만 검사하면 다음 사람이 `useYn` 을 'Y' 로 바꾸면서 문구를 되돌릴 수 있다 — 그건
 * 권한 축을 우회해 전 관리자에게 즉시 노출되는 제품 결정이다. 그래서 **소스의 실제 값과
 * 화면 문구를 함께** 고정한다.
 *
 * [2026-10-26 ADR-0043 결정 1·2] 마법사는 이제 메뉴를 만들지 않는다 — 게시판만 사용 안 함으로 만들고, 메뉴는 '메뉴에 붙이기'로
 * 메뉴 관리에 넘긴다(저장 권한은 메뉴 관리의 구조 저장이 집행한다). 공개는 결과 화면의 사용 전환이 확인을 거쳐 기존 경로로 한다.
 */
describe('생성 마법사가 만드는 상태를 사실대로 말한다', () => {
  const boardMakerWizard = 'frontend/src/app/admin/community/boards/maker/components/BoardMakerWizard.tsx';
  const boardMakerSummary = 'frontend/src/app/admin/community/boards/maker/components/BoardMakerStep3Summary.tsx';
  const boardMakerResult = 'frontend/src/app/admin/community/boards/maker/components/BoardMakerResultView.tsx';
  const wizardInProjection = repoPresent(boardMakerWizard);
  const wizard = wizardInProjection
    ? [boardMakerWizard, boardMakerSummary, boardMakerResult]
        .filter((file) => repoPresent(file))
        .map(codeOfRepo)
        .join('\n')
    : '';
  // 회원 범위 문장은 커뮤니티 마커 블록 안에 있다 — 그 블록과 함께 빠지는 커뮤니티 소유 파일로 커뮤니티가 구성에 있는지 가른다(가이드 §4.2).
  const communityInProjection = repoPresent('frontend/src/app/admin/community/page.tsx');

  if (wizardInProjection) it('메뉴를 만들지 않고, 만들지 않는다고 말한다 — 메뉴는 메뉴 관리로 넘긴다(ADR-0043 결정 1)', () => {
    // 실제 호출이 계약의 입력이다. 마법사가 메뉴 서비스를 다시 부르면(단건 등록·구조 저장 모두) 결정 1 을 바꾸는 일이다.
    expect(wizard, '마법사가 메뉴 서비스를 부른다 — 메뉴는 메뉴 관리가 만든다').not.toMatch(/menuAdminService|MenuAdminService/);
    expect(wizard).not.toContain('생성 즉시 메뉴 시스템에 활성화됩니다');
    expect(wizard).not.toContain('메뉴 관리에서 활성화');
    expect(wizard).not.toContain('비활성으로 등록');
    expect(wizard).toContain('메뉴: 만들지 않습니다');
    expect(wizard).toContain('메뉴는 만들지 않았습니다');
    // 메뉴 연결은 게시판 이용 화면 주소를 화면 인계로 넘기는 것뿐이다.
    expect(wizard, '메뉴에 붙이기가 화면 인계로 게시판 주소를 넘기지 않는다').toMatch(/handOffScreen\(\{\s*route: boardMenuRoute\(/);
  });

  // [2026-10-26 ADR-0043 결정 2] 공개는 결과 화면의 사용 전환이다. 이용자에게 여는 동작이라 확인을 거친 뒤 기존 사용 상태 경로로 바꾼다.
  if (wizardInProjection) it('사용 전환은 확인을 거쳐 기존 사용 상태 경로로 한다', () => {
    const switchToUse = wizard.match(/const switchBoardToUse = async \(\) => \{[\s\S]*?\n {2}\};/)?.[0] ?? '';
    expect(switchToUse, '사용 전환 함수를 찾지 못했다 — 계약이 vacuous 하다').not.toBe('');
    const confirmAt = switchToUse.indexOf('await confirm(');
    const cancelAt = switchToUse.indexOf('if (!confirmed) return;');
    const switchAt = switchToUse.indexOf("boardAdminService.batchUpdateBoardMasterStatus([bbsId], 'Y')");
    expect(confirmAt, '사용 전환이 확인을 묻지 않는다').toBeGreaterThan(-1);
    expect(cancelAt, '확인을 취소해도 사용 전환이 이어진다').toBeGreaterThan(confirmAt);
    expect(switchAt, '사용 전환이 확인보다 먼저이거나 기존 사용 상태 경로가 아니다').toBeGreaterThan(cancelAt);
  });

  // [2026-10-23 ADR-0040 A0] 게시판 이용 화면은 인증만 요구한다. 메뉴가 접근을 정한다는 안내는 사실이 아니었다.
  if (wizardInProjection) it('접근을 정하는 축을 사실대로 말한다 — 메뉴는 접근을 막지 않는다', () => {
    expect(wizard).not.toContain('메뉴 권한을 따릅니다');
    expect(wizard).not.toContain('메뉴가 보이지 않는 역할은 해당 게시판 화면에 접근하지 않습니다');
    expect(wizard).toContain('메뉴는 길 안내일 뿐 접근을 막지 않습니다');
    // [2026-10-23 ADR-0040 결정 1·§5.3] 게시판을 사용 안 함으로 만들고 그렇다고 말한다 — 값과 문구를 함께 고정한다.
    // [2026-10-26 ADR-0043] 생성 요청은 실패를 화면이 보이도록 요청 설정(QUIET)을 함께 넘긴다 — 본문의 마지막 값은 여전히 useYn 'N' 이다.
    const createBoard = wizard.match(/boardAdminService\.createBoardMaster\(\{[\s\S]*?\}(?:, QUIET)?\);/)?.[0] ?? '';
    expect(createBoard, '게시판 생성 호출을 찾지 못했다 — 계약이 vacuous 하다').not.toBe('');
    expect(createBoard, "게시판 생성의 useYn 이 'N' 이 아니다").toMatch(/useYn: 'N'\s*\}(?:, QUIET)?\);$/);
    expect(wizard).not.toContain('게시판은 만들자마자 사용 중 상태가 되어');
    expect(wizard).toContain('게시판: 사용 안 함으로 만들어져 이용자에게 닫혀 있습니다');
    // 회원 범위는 커뮤니티 기능의 축이다 — 커뮤니티 없이 만든 생성물에는 귀속 입력도 그 축도 없으므로 문장도 함께 빠져야 한다.
    //   투영 마커는 주석이라 원문에서 찾는다(codeOfRepo 는 주석을 지운다).
    const raw = readRepo(boardMakerWizard);
    const membership = raw.indexOf('회원 범위:');
    if (!communityInProjection) {
      // 커뮤니티 없는 생성물: 투영이 블록을 걷어 귀속도 회원 범위 축도 없다 — 문장이 남아 있으면 없는 축을 말하는 것이다.
      expect(membership, '커뮤니티가 없는 구성에 회원 범위 문장이 남았다 — 커뮤니티 마커 밖으로 나갔다').toBe(-1);
      return;
    }
    expect(membership, '회원 범위 문장을 찾지 못했다 — 계약이 vacuous 하다').toBeGreaterThan(-1);
    // 마커 문자열은 실행 시점에 조립한다 — 그대로 쓰면 생성기의 마커 탐지가 이 시험 파일을 커뮤니티 블록으로 읽는다.
    const marker = (edge: string) => ['reusable-base', 'community', edge].join(':');
    const start = raw.lastIndexOf(marker('start'), membership);
    const end = raw.lastIndexOf(marker('end'), membership);
    expect(start, '회원 범위 문장이 커뮤니티 마커 안에 있지 않다').toBeGreaterThan(end);
  });

  /**
   * 집행자 없는 게시판 옵션을 묻지 않는다.
   *
   * DOM 부재는 자매 파일(BoardMakerWizard.accessibility.test.tsx)이 잡는다. 여기서는 **왜**
   * 걷었는지를 고정한다 — 두 값이 조건문에 쓰이지 않는다는 사실이 그 근거이므로, 집행이
   * 생기면 이 계약이 red 가 되어 토글을 되살릴 시점을 알려 준다.
   */
  if (repoPresent(
    'frontend/src/app/admin/community/boards/detail/BoardDetailClient.tsx',
    'business-app/src/main/java/nuri/business/service/comment/CommentService.java',
  )) it('댓글·첨부 플래그의 집행자가 여전히 없다 — 생기면 이 계약을 갱신하고 토글을 되살려야 한다', () => {
    const detail = codeOfRepo(
      'frontend/src/app/admin/community/boards/detail/BoardDetailClient.tsx',
    );
    expect(detail, '게시글 상세에서 CommentSection 을 찾지 못했다 — 계약이 vacuous 하다').toContain('<CommentSection');
    // 렌더 자체가 무조건이다. 게이트가 생기면 이 단언이 red 가 된다.
    expect(detail).not.toMatch(/ansPsbltyYn\s*[=!]==?/);
    expect(detail).not.toMatch(/ansPsbltyYn\s*&&/);

    // 서버도 게시판 마스터를 보지 않는다.
    const commentService = codeOfRepo(
      'business-app/src/main/java/nuri/business/service/comment/CommentService.java',
    );
    expect(commentService, 'CommentService 를 찾지 못했다 — 계약이 vacuous 하다').toContain('class CommentService');
    expect(commentService).not.toContain('BoardMaster');
  });

  /**
   * 사용자 선택기가 서버에 없는 검색 축을 약속하지 않는다.
   *
   * 서버 술어는 `user.userNm.containsIgnoreCase(trimmed)` 하나이고, 특히 로그인 ID 매칭은
   * 계정 열거 방어를 위해 **의도적으로 배제**돼 있다(UserRepositoryImpl 주석). 화면이 그
   * 결정을 뒤집어 'ID 로도 찾을 수 있다' 고 말하면, 사용자는 되지 않는 검색을 반복하다
   * "그런 사람이 없다" 고 잘못 결론 내린다.
   *
   * 서버 술어 자체도 함께 본다 — 부서·ID 축이 실제로 생기면 이 계약이 red 가 되어 문구를
   * 되살릴 시점을 알려 준다.
   */
  it('사용자 선택기의 안내가 실제 검색 축(성명)과 일치한다', () => {
    const picker = codeOfRepo('frontend/src/app/components/ui/user-picker.tsx');
    expect(picker, '사용자 선택기를 찾지 못했다 — 계약이 vacuous 하다').toContain('사용자 검색어 입력');
    expect(picker).not.toContain('이름, 부서, ID');
    expect(picker).not.toContain('부서명');

    const repo = codeOfRepo(
      'business-core/src/main/java/nuri/business/domain/user/repository/UserRepositoryImpl.java',
    );
    // ⚠ 파일 전체를 보면 안 된다. 같은 파일의 getPagedUserList(관리자 사용자 목록)는 로그인 ID
    //   검색을 **정당하게** 쓴다 — 그 메서드까지 묶으면 계약이 엉뚱한 곳을 신고한다.
    const start = repo.indexOf('searchAssignableUsers');
    expect(start, 'searchAssignableUsers 를 찾지 못했다 — 계약이 vacuous 하다').toBeGreaterThan(-1);
    // 다음 메서드 선언 직전까지가 이 메서드의 본문이다.
    const next = repo.indexOf('public ', start);
    const body = repo.slice(start, next > start ? next : undefined);
    expect(body, '메서드 본문 추출이 깨졌다 — 계약이 vacuous 하다').toContain('userNm');
    // 성명 외 축이 이 메서드의 where 에 들어오면 red 다.
    expect(body).not.toContain('userId.containsIgnoreCase');
    expect(body).not.toContain('deptNm.containsIgnoreCase');
  });

  /**
   * 관리자 홈의 감사 타임라인이 하지 않는 일을 알리지 않는다.
   *
   * 특히 암호화 축은 **사실과 달랐다** — 화면은 'AES-256 (NIST)' 라고 했지만 이 제품의
   * 양방향 암호화는 ARIA 다. 관리자가 규제 대응 근거로 읽을 수 있는 문구라, 문구만
   * 고치면 다음 사람이 되돌린다. 실제 구현과 **함께** 고정한다.
   */
  /**
   * 여론조사 참여 화면 — 조건을 보지 않는 상태 표시와 실패를 삼킨 빈 상태.
   *
   * 이 화면에는 상태 판정 SSOT(`getPollStatus`·`isPollActive`)가 이미 있는데 하단 배지만
   * 그것을 무시하고 상수를 찍었다. 상단이 '종료' 를 표시하는 순간에도 하단은 지금 참여할
   * 수 있다고 말했다.
   */
  /**
   * 조회 조건 라벨이 서버가 실제로 거르는 축과 일치한다.
   *
   * 조회 조건은 틀려도 오류가 나지 않는다 — 목록이 그냥 안 좁혀질 뿐이라, 사용자는 검색이
   * 됐다고 믿고 결과를 잘못 읽는다("그 담당자의 업무가 이만큼"). 그래서 라벨과 **서버 술어**를
   * 함께 고정한다.
   */
  /**
   * 알림 표가 서버에 없는 심각도를 판단해 주지 않는다.
   *
   * 서버가 저장하는 알림 필드에는 분류도 우선순위도 없다. 종전 '우선순위' 열은 제목 키워드
   * → 분류 → 우선순위로 **두 단계 파생**한 값이라, 제목에 '보안' 이 없는 긴급 알림은 언제나
   * 'low' 로 보였다. 심각도를 판단해 준 적이 없는데 판단한 것처럼 보여 주면 관리자가 그 열로
   * 분류(triage)한다.
   */
  /**
   * 주소록의 '공개 범위' 가 접근을 바꾸지 않는다는 사실을 화면과 서버에 함께 고정한다.
   *
   * 서버가 이 값을 무시하는 것은 사고가 아니라 **의도된 결정**이고 사유도 코드에 남아 있다
   * (코드값이 'P'/'G'/'PUBLIC'/'COMPANY' 로 혼재해 표준화되지 않았고, 상세만 열면 열거
   * 취약점이 된다). 그런데 화면은 '공개 범위' 열과 '부서 및 외부 협업을 위한 통합 연락처'
   * 라는 머리말로 조직 공유를 약속했다. 두 방향 모두 위험하다 — 공유됐다고 믿고 민감한
   * 연락처를 넣거나, 공유했다고 믿고 상대가 못 보는 것을 모른다.
   */
  /**
   * 소비처가 없는 설정을 "대시보드에 배치된다" 고 말하지 않는다.
   *
   * 저장은 실제로 되므로 기능을 걷지는 않았다 — 걷어야 할 것은 **약속** 쪽이다.
   */
  /**
   * 지식 허브의 지표 카드가 센 것만 보여 준다.
   *
   * '지식 지수 NN/100' 은 측정값이 아니라 게시글 수에 상수를 더한 것이었고(글 0건이면 70점,
   * 15건이면 100 에 붙어 멈춘다), '최다 기여자' 는 서버가 없을 때 "System" 을 지어냈다.
   * 100 점 만점처럼 보이는 숫자와 사람 이름처럼 보이는 문자열은 관리자가 판단 근거로 쓴다.
   */
  /**
   * 저장소에 없는 시스템 이름을 화면에 쓰지 않는다.
   *
   * 이 부류는 단순한 영문 표기 문제가 아니다(ADR-0002 는 별개 축이다). 'Security Fabric',
   * 'Sentinel Topology Stream', 'Topology Stream', '보안 거버넌스 엔진' 은 **존재하지 않는
   * 구성요소**이고, 맥동 애니메이션·방패 아이콘과 함께 놓여 무언가 돌고 있다는 인상을 준다.
   * 관리자는 그 이름을 근거로 "그 시스템이 있다"고 믿고, 장애를 그쪽에서 찾는다.
   *
   * 'ENFORCE_MFA_AUTHENTICATION' 은 제품 어디에도 없는 식별자인데 한국어 라벨 밑에 초록색으로
   * 붙어 이미 적용된 설정 이름처럼 읽혔다. 'Core Subject Header'·'Intelligent Payload' 는
   * 사용자가 채우는 입력 라벨 자리에 놓인 의사코드다.
   */
  /**
   * 권한별 메뉴 화면이 응답에 없는 필드로 계층을 그리려 하지 않는다.
   *
   * `GET /authorities/{cd}/menus` 의 응답(MenuCreateDto)에는 menuNo 도 upperMenuId 도 없다 —
   * menuSn 과 할당 플래그 chkYeoBu 뿐이다. 그 필드로 트리를 만들려 하면 루트가 하나도 생기지
   * 않아 **모든 권한에서 '할당된 메뉴 없음'** 이 뜬다(지표 카드가 0 이 아닌 수를 찍는 옆에서).
   * 계층은 /menus/all 에서 가져와 할당 플래그로 교집합을 낸다.
   *
   * 서버 DTO 에 계층이 생기면 이 계약이 red 가 되어 단일 호출로 되돌릴 시점을 알려 준다.
   */
  /**
   * 권한 삭제 확인 문구가 서버의 실제 정리 범위와 일치한다.
   * ([2026-10-18 ADR-0034] 이 문구가 가리키던 구 권한 삭제 API 는 걷혔다 — 아래는 당시 기록이다.)
   *
   * `AuthorManageService.deleteAuthor` 는 롤 매핑과 메뉴 매핑만 지우고 사용자 할당
   * (tb_user_authrt_map)은 건드리지 않는다. 그 테이블에는 권한으로의 FK 도 없어 삭제가 그대로
   * 성공하고 행이 끊긴 참조로 남는다 — 같은 코드로 권한을 다시 만들면 그 사용자들이 아무도
   * 배정하지 않은 권한을 물려받는다. 문구가 "모두 사라집니다" 라고 하면 그 위험이 감춰진다.
   */
  /**
   * 보낸 쪽지함이 수신자의 읽음 여부를 아는 척하지 않는다.
   *
   * 보낸 쪽지 DTO 에는 openYn 이 없다 — `convertToDto(NoteTrnsmit)` 이 그 필드를 설정하지
   * 않는다(수신 목록용 오버로드만 채운다). 그래서 상태 열을 두면 **보낸 쪽지 전부가
   * '안 읽음'** 으로 보이고, 발신자는 그것을 "수신자가 아직 안 읽었다" 로 읽는다.
   *
   * 서버가 발신 DTO 에 읽음 상태를 담기 시작하면 이 계약이 red 가 되어 열을 되살릴 시점을
   * 알려 준다. (수신자가 여럿일 수 있으므로 그때는 집계 표현도 함께 정해야 한다.)
   */
  if (repoPresent(
    'frontend/src/app/note/page.tsx',
    'frontend/src/app/note/NoteHubClient.tsx',
    'business-app/src/main/java/nuri/business/service/note/NoteService.java',
  )) it('보낸 쪽지함이 읽음 상태를 표시하지 않는다', () => {
    const entry = codeOfSrc('app/note/page.tsx');
    const hub = codeOfSrc('app/note/NoteHubClient.tsx');
    expect(entry, '라우트 엔트리에 읽음 상태 표시가 새어 나가면 안 된다').not.toContain('openYn');
    expect(hub, '쪽지 화면을 찾지 못했다 — 계약이 vacuous 하다').toContain('openYn');
    expect(
      hub,
      "상태 열이 두 탭에 공유되면 보낸 쪽지가 전부 '안 읽음' 으로 보인다",
    ).toContain("tab === 'received' ? [{");

    const service = codeOfRepo(
      'business-app/src/main/java/nuri/business/service/note/NoteService.java',
    );
    const start = service.indexOf('private NoteDto convertTrnsmitToDto(NoteTrnsmit');
    expect(start, '발신 DTO 변환을 찾지 못했다 — 계약이 vacuous 하다').toBeGreaterThan(-1);
    const body = service.slice(start, service.indexOf('private NoteDto convertRecptnToDto(NoteRecptn'));
    expect(
      body,
      '발신 DTO 가 읽음 상태를 담기 시작했다 — 상태 열을 되살리고 다건 수신자 집계 표현을 정하라.',
    ).not.toContain('.openYn(');
  });

  it('권한 삭제 안내가 서버의 정리 범위를 넘어 약속하지 않는다', () => {
    const hub = codeOfSrc('app/admin/security/authority/components/AuthorizationGroupEditor.tsx');
    expect(hub, '권한 허브를 찾지 못했다 — 계약이 vacuous 하다').toContain('권한을 삭제하시겠습니까');
    expect(hub).not.toContain('관련 할당 정보가 모두 사라집니다');
    expect(hub, '보유자가 있으면 삭제되지 않는다는 사실을 화면이 말해야 한다').toContain('먼저 사용자 할당을 해제');

    const service = codeOfRepo(
      'business-core/src/main/java/nuri/business/service/auth/AuthorizationAdministrationService.java',
    );
    const start = service.indexOf('public void deleteGroup(');
    expect(start, '정규 삭제 실행 경로를 찾지 못했다').toBeGreaterThan(-1);
    const end = service.indexOf('@Transactional', start + 1);
    expect(end).toBeGreaterThan(start);
    const body = service.slice(start, end);
    expect(body).toContain('requireVersion(before.version(),expectedVersion)');
    expect(body).toContain('RESERVED.contains(code)');
    // [2026-11-27] 자료 접근 SQL 은 AuthorizationAdministrationDao 로 옮겼다(문장 그대로). 배정 수 확인(거부) → 그룹 삭제 순서는
    //   서비스 본문에서, 각 SQL 은 DAO 의 그 메서드에서 본다 — 종전 계약과 같은 것을 같은 강도로 지킨다.
    expect(body).toMatch(/dao\.countGroupAssignments\(code\)[\s\S]*RESOURCE_IN_USE/);
    expect(body.indexOf('RESOURCE_IN_USE')).toBeLessThan(body.indexOf('dao.deleteGroup(code)'));
    expect(body).not.toContain('deleteMembership(');
    expect(body).not.toContain('DELETE FROM tb_authrt_user_map');

    const dao = codeOfRepo(
      'business-core/src/main/java/nuri/business/service/auth/AuthorizationAdministrationDao.java',
    );
    const daoMethod = (signature: string) => {
      const methodStart = dao.indexOf(signature);
      expect(methodStart, `DAO 의 ${signature} 를 찾지 못했다 — 계약이 vacuous 하다`).toBeGreaterThan(-1);
      return dao.slice(methodStart, dao.indexOf('\n    }', methodStart));
    };
    expect(daoMethod('Long countGroupAssignments(String code)')).toContain('SELECT count(*) FROM tb_authrt_user_map WHERE authrt_cd=?');
    expect(daoMethod('void deleteGroup(String code)')).toContain('DELETE FROM tb_authrt_info WHERE authrt_cd=?');
    expect(daoMethod('void deleteGroup(String code)')).not.toContain('tb_authrt_user_map');
  });

  it('권한별 메뉴 화면이 계층을 실제로 가진 API 에서 가져온다', () => {
    const client = codeOfSrc(
      'app/admin/system/menus/by-authority/MenuByAuthorityClient.tsx',
    );
    expect(client, '권한별 메뉴 화면을 찾지 못했다 — 계약이 vacuous 하다').toContain('buildMenuTree');
    expect(client, '계층을 가진 API 를 쓰지 않으면 트리가 영구히 빈다').toContain('menuAdminService.getAllMenus');
    expect(client, '할당 플래그로 거르지 않으면 전 메뉴가 부여된 것처럼 보인다').toContain('chkYeoBu === 1');

    const dto = codeOfRepo(
      'business-core/src/main/java/nuri/business/service/menu/dto/MenuCreateDto.java',
    );
    expect(dto, '권한별 메뉴 DTO 를 찾지 못했다 — 계약이 vacuous 하다').toContain('chkYeoBu');
    expect(
      dto,
      '응답 DTO 에 계층이 생겼다 — 두 번 호출하지 않아도 되니 화면을 되돌리고 이 계약을 갱신하라.',
    ).not.toContain('upperMenuId');
  });

  it('없는 시스템 이름과 의사코드 라벨을 화면에 쓰지 않는다', () => {
    const cases: Array<[string, string[]]> = [
      ['app/admin/security/authority/page.tsx', ['Security Fabric']],
      ['app/admin/system/monitoring/MonitoringHubClient.tsx', ['Initializing Topology Stream']],
      ['app/admin/security/login-policy/LoginPolicyAdminClient.tsx', ['ENFORCE_MFA_AUTHENTICATION']],
      ['app/approvals/draft/ApprovalDraftHubClient.tsx', [
        'Core Subject Header', 'Intelligent Payload', 'Draft Center', 'Document Entry',
      ]],
    ];
    for (const [relative, banned] of keepInProjection(cases, ([relative]) => path.join(SRC, relative))) {
      const source = codeOfSrc(relative);
      expect(source, `${relative} 을 읽지 못했다 — 계약이 vacuous 하다`).not.toHaveLength(0);
      for (const term of banned) {
        expect(source, `${relative} 에 '${term}' 가 남아 있다`).not.toContain(term);
      }
    }
  });

  it('지식 허브가 지어낸 점수와 기여자를 보여 주지 않는다', () => {
    // 지식 허브는 게시판 셸이다(허브 분해 H2). 화면과 서버 파일을 따로 거른다 — 서버 단언은 서버 파일로만 거른다.
    const client = readRepoInProjection('frontend/src/app/admin/help/KnowledgeHubClient.tsx');
    if (client !== undefined) {
      expect(client, '지식 허브를 찾지 못했다 — 계약이 vacuous 하다').toContain('StatsCard');
      expect(client).not.toContain('지식 지수');
      expect(client).not.toContain('intelligenceScore');
    }

    const boardService = readRepoInProjection('business-app/src/main/java/nuri/business/service/board/BoardService.java');
    if (boardService === undefined) return;
    expect(boardService, '게시판 통계 서비스를 찾지 못했다 — 계약이 vacuous 하다').toContain('getBoardStats');
    // 통계 응답 조립은 BoardPolicySupport 로 옮겨졌다(2026-10-18 분해). 두 파일을 함께 읽어야 폴백·점수가
    // 옮긴 쪽에 되살아나도 붉다 — 서비스만 읽으면 조립부가 계약 밖으로 빠진다.
    const policy = readRepoInProjection('business-app/src/main/java/nuri/business/service/board/BoardPolicySupport.java');
    expect(policy, '통계 응답 조립부를 찾지 못했다 — 계약이 vacuous 하다').toContain('toStatsResponse');
    const service = `${boardService}\n${policy}`;
    expect(
      service,
      '기여자가 없을 때 이름을 지어내는 폴백이 되살아났다 — 화면이 없는 사용자를 최다 기여자로 보여 준다.',
    ).not.toContain('"System"');
    expect(
      service,
      '지어낸 지식화 점수가 응답 계약으로 되살아났다 — 글 수에 상수를 더한 값은 측정값이 아니다',
    ).not.toContain('intelligenceScore');
  });

  /*
    [2026-09-08 PD-MYPG-001] 이 계약이 지키던 것을 **화면 제거로 종결했다.**

    종전에는 "마이페이지 설정이 렌더하는 화면 없이 배치를 약속하지 않는다" 를 검사했다 —
    문구만 사실로 고치고 기능은 남긴 상태였기 때문이다. 이번에 사용자 결정으로 화면·API·
    서비스·DTO·엔티티를 걷었으므로 약속할 주체가 없다.

    ⚠ 아래 SPI 검사는 남긴다. 대시보드 위젯 구현체가 이 값을 읽기 시작하면(=소비처가 생기면)
    red 가 되어, 표면을 되살릴 때가 왔음을 알려 준다.
  */
  it('대시보드 위젯 SPI 는 여전히 마이페이지 콘텐츠를 소비하지 않는다', () => {
    const providers = collectJavaSources(path.join(ROOT, 'business-app', 'src', 'main'))
      .filter((source) => source.includes('DashboardItemProvider'));
    // 구현체는 게시판 기능에 있다(결재 대기 수 공급자는 읽는 화면이 없어 2026-10-20 걷었다). 투영으로 빠진 구현체만 빼고
    // 남은 것은 모두 찾아야 한다.
    const knownProviders = keepInProjection([
      'business-app/src/main/java/nuri/business/service/board/BoardDashboardProvider.java',
    ], relative => path.join(ROOT, relative));
    expect(providers.length, 'DashboardItemProvider 구현체를 찾지 못했다 — 계약이 vacuous 하다')
      .toBeGreaterThanOrEqual(knownProviders.length);
    for (const known of knownProviders) {
      expect(providers, `${path.basename(known)} 가 구현체로 잡히지 않는다`).toContain(fs.readFileSync(path.join(ROOT, known), 'utf8'));
    }
    expect(providers.filter((source) => source.includes('MyPage'))).toEqual([]);
  });

  /**
   * 설문 응답 상세가 계약에 없는 필드를 읽고 '정보 없음' 으로 위장하지 않는다.
   *
   * 읽던 `srvyTtl` 은 응답 DTO 에 아예 없는 필드라 **모든 응답이** '설문 정보 없음' 이었다.
   * 그 문구는 "이 응답에 한해 비어 있다" 로 읽혀 관리자가 데이터 파손을 의심하게 만든다.
   */
  if (repoPresent(
    'frontend/src/app/survey/response/[id]/SurveyResponseDetailClient.tsx',
    'business-app/src/main/java/nuri/business/service/survey/dto/SurveyResultDto.java',
  )) it('설문 응답 상세가 응답 DTO 에 없는 설문 제목을 읽지 않는다', () => {
    const detail = codeOfSrc('app/survey/response/[id]/SurveyResponseDetailClient.tsx');
    expect(detail, '응답 상세를 찾지 못했다 — 계약이 vacuous 하다').toContain('srvySn');
    expect(detail).not.toContain('srvyTtl');
    expect(detail).not.toContain('설문 정보 없음');

    const dto = codeOfRepo(
      'business-app/src/main/java/nuri/business/service/survey/dto/SurveyResultDto.java',
    );
    expect(dto, '응답 DTO 를 찾지 못했다 — 계약이 vacuous 하다').toContain('SurveyResultDto');
    expect(
      dto,
      '응답 DTO 에 설문 제목이 생겼다 — 화면에서 제목을 되살리고 이 계약을 갱신하라.',
    ).not.toContain('srvyTtl');
  });

  if (repoPresent(
    'frontend/src/app/admin/collaboration/address-book/select-address-book-list/AddressBookListClient.tsx',
    'frontend/src/app/admin/collaboration/address-book/select-address-book-detail/[id]/SelectAddressBookDetailClient.tsx',
    'business-app/src/main/java/nuri/business/domain/addressbook/AddressBookRepositoryImpl.java',
  )) it('주소록이 집행되지 않는 공개 범위로 공유를 약속하지 않는다', () => {
    // 공개 범위는 저장만 되고 열람 판정에 쓰이지 않으므로 목록·상세에 보이지 않는다(값은 상세 저장 때 그대로 되돌려 보낸다).
    const list = codeOfSrc(
      'app/admin/collaboration/address-book/select-address-book-list/AddressBookListClient.tsx',
    );
    expect(list, '주소록 목록을 찾지 못했다 — 계약이 vacuous 하다').toContain("header: '주소록 명칭'");
    expect(list).not.toContain('부서 및 외부 협업');
    expect(list).not.toContain('공개 범위');
    expect(list).not.toContain('rlsScopeCd');
    const detail = codeOfSrc(
      'app/admin/collaboration/address-book/select-address-book-detail/[id]/SelectAddressBookDetailClient.tsx',
    );
    expect(detail, '주소록 상세를 찾지 못했다 — 계약이 vacuous 하다').toContain('rlsScopeCd');
    expect(detail).not.toContain('공개 범위');
    expect(detail).not.toContain('id="rlsScopeCd"');

    // 목록 질의가 소유자 스코프를 유지하는지 — 공개 범위가 술어에 들어오면 red 다.
    const repo = codeOfRepo(
      'business-app/src/main/java/nuri/business/domain/addressbook/AddressBookRepositoryImpl.java',
    );
    expect(repo, '주소록 저장소를 찾지 못했다 — 계약이 vacuous 하다').toContain('wrterIdEq');
    expect(
      repo,
      '공개 범위가 조회 술어에 들어왔다 — 집행이 생겼으니 화면 문구를 되살리고 이 계약을 갱신하라.',
    ).not.toContain('rlsScopeCd');
  });

  if (repoPresent(
    'frontend/src/app/components/ui/smart-notification-hub.tsx',
    'business-app/src/main/java/nuri/business/service/notification/dto/NotificationDto.java',
  )) it('알림 표가 서버에 없는 우선순위를 보여 주지 않는다', () => {
    const hub = codeOfSrc('app/components/ui/smart-notification-hub.tsx');
    expect(hub, '알림 허브를 찾지 못했다 — 계약이 vacuous 하다').toContain('SmartNotificationHub');
    expect(hub).not.toContain('우선순위');
    expect(hub).not.toContain("'critical'");
    // 분류는 제목 추론이라는 사실을 헤더가 밝힌다.
    expect(hub).toContain('분류(제목 기준)');

    // 서버 DTO 에 두 축이 없다는 것이 판정 근거다 — 생기면 red 가 되어 열을 되살릴 때를 알려 준다.
    const dto = codeOfRepo(
      'business-app/src/main/java/nuri/business/service/notification/dto/NotificationDto.java',
    );
    expect(dto, '알림 DTO 를 찾지 못했다 — 계약이 vacuous 하다').toContain('notiTtlNm');
    expect(dto).not.toContain('priority');
    expect(dto).not.toContain('notiSeCd');
  });

  it('업무 허브·게시판 마스터의 조회 조건이 서버 술어와 일치한다', () => {
    // [2026-09-12] 부서 업무 목록은 core 소유 섹션으로 옥겨갔고 보고 목록만 허브에 남았다.
    // [업무 허브 분해 W1] 보고 목록은 업무 보고 화면으로 옮겨 갔다. 두 소유자를 각각 읽고 단언은 종전과 같은 것을 그대로 유지한다.
    const jobList = codeOfSrc('components/business/deptJob/DeptJobListSection.tsx');
    expect(jobList, '부서 업무 목록을 찾지 못했다 — 계약이 vacuous 하다').toContain('KeywordFilter');
    // 담당자·작성자 축은 서버에 없다(업무는 picId, 보고는 rptTtl 단일).
    expect(jobList).not.toContain('업무명·담당자');
    // 조건을 보내지 않으면 서버가 아무것도 거르지 않는다.
    expect(jobList, '부서업무 조회가 다시 조건 없이 나간다 — 검색어가 무시된다').toContain("searchCondition: '0'");

    // 업무 보고 화면과 업무 보고 저장소는 업무 보고 기능과 함께 빠진다.
    const hub = readRepoInProjection('frontend/src/app/smart-toolkit/work-report/WorkReportClient.tsx');
    if (hub !== undefined) {
      expect(hub, '업무 보고 화면을 찾지 못했다 — 계약이 vacuous 하다').toContain('KeywordFilter');
      expect(hub).not.toContain('업무명·담당자');
      expect(hub).not.toContain('보고 제목·작성자');
    }
    const reportRepo = readRepoInProjection('business-app/src/main/java/nuri/business/domain/report/WorkReportRepositoryImpl.java');
    if (reportRepo !== undefined) {
      expect(reportRepo, '보고 저장소를 찾지 못했다 — 계약이 vacuous 하다').toContain('searchWrd');
      expect(
        reportRepo,
        '보고 검색에 작성자 축이 생겼다 — 라벨을 되살리고 이 계약을 갱신하라.',
      ).not.toContain('userNm.contains');
    }

    // 게시판 마스터는 게시판과 함께 투영으로 빠진다.
    if (repoPresent(
      'frontend/src/app/admin/community/boards/master/BoardMasterListClient.tsx',
      'business-app/src/main/java/nuri/business/domain/board/BoardMasterRepositoryImpl.java',
    )) {
      const master = codeOfSrc(
        'app/admin/community/boards/master/BoardMasterListClient.tsx',
      );
      expect(master, '게시판 마스터를 찾지 못했다 — 계약이 vacuous 하다').toContain('KeywordFilter');
      expect(master).not.toContain('시스템 ID');
      const masterRepo = codeOfRepo(
        'business-app/src/main/java/nuri/business/domain/board/BoardMasterRepositoryImpl.java',
      );
      expect(masterRepo, '마스터 저장소를 찾지 못했다 — 계약이 vacuous 하다').toContain('getSearchWrd');
      expect(masterRepo).not.toContain('bbsId.contains');
    }
  });

  if (srcPresent('app/admin/survey/polls/participate/OnlinePollParticipateClient.tsx')) it('여론조사 카드가 조건 없는 상태 표시와 실패를 삼킨 빈 상태를 두지 않는다', () => {
    const client = codeOfSrc(
      'app/admin/survey/polls/participate/OnlinePollParticipateClient.tsx',
    );
    expect(client, '참여 화면을 찾지 못했다 — 계약이 vacuous 하다').toContain('getPollStatus');

    // 조건을 보지 않는 고정 배지.
    expect(client).not.toContain('Ready for Interaction');
    // 영문 의사코드(ADR-0002 한국어 우선).
    expect(client).not.toContain('Syncing Matrix Data');
    expect(client).not.toContain('SELECT YOUR OPTION');
    expect(client).not.toContain('AGGREGATED METRICS');

    // 조회 실패를 '없음' 으로 그리지 않는다 — 실패 상태를 남기고, 빈 상태보다 먼저 판정한다.
    expect(client, '조회 실패 상태가 사라졌다 — 실패가 다시 빈 목록으로 위장한다').toContain('pollListQuery.isError');
    // ⚠ 빈 상태의 **본문 문구**와 비교하면 안 된다. 조건을 뒤로 밀어도 문구는 여전히 뒤에
    //   있어 통과한다(이 계약을 만들며 red 실측 중 실제로 그렇게 새어 나갔다).
    //   두 분기의 **조건끼리** 비교한다.
    const errorAt = client.indexOf('loadError ?');
    const emptyAt = client.indexOf('(polls || []).length === 0');
    expect(errorAt, '오류 분기를 찾지 못했다 — 계약이 vacuous 하다').toBeGreaterThan(-1);
    expect(emptyAt, '빈 상태 분기를 찾지 못했다 — 계약이 vacuous 하다').toBeGreaterThan(-1);
    expect(
      errorAt,
      '오류 분기가 빈 상태 뒤로 밀렸다 — 실패 시 목록이 비므로 오류 화면에 도달하지 못한다.',
    ).toBeLessThan(emptyAt);
  });

  /**
   * 게시 시작일·종료일을 모두 집행하고, 예약 게시는 게시판 설정이 정한다는 사실을 화면과 서버에 함께 고정한다.
   *
   * [2026-10-01 결정 23] 종료일만 집행하고 시작일은 기록만 했다 — 그때의 계약은 술어에 시작일이 들어오는 순간 red 가 되어 문구를
   * 바꿀 시점을 알렸다. [2026-10-23 ADR-0040 결정 3] 그 집행이 생겼다. 이제는 반대 방향을 고정한다 — 서버가 시작일을 집행하는데 화면이
   * '기록만' 이라고 말하거나, 화면이 예약을 받지 않는다고 말하는데 서버가 설정을 보지 않거나, 예약 글의 첨부가 본문보다 먼저 열리거나,
   * 이용 화면이 서버 판정 대신 브라우저의 오늘로 상태를 다시 계산하면 red 다.
   */
  if (repoPresent(
    'frontend/src/app/admin/community/boards/insert-board-article/BoardRegistClient.tsx',
    'business-app/src/main/java/nuri/business/domain/board/BoardPredicate.java',
    'business-app/src/main/java/nuri/business/service/board/BoardPolicySupport.java',
    'business-core/src/main/java/nuri/business/service/file/JdbcAttachmentReferenceResolver.java',
  )) it('게시 시작일·종료일 집행과 예약 설정을 화면이 그대로 말한다', () => {
    const write = codeOfSrc(
      'app/admin/community/boards/insert-board-article/BoardRegistClient.tsx',
    );
    expect(write, '작성 화면을 찾지 못했다 — 계약이 vacuous 하다').toContain('pstBgngYmd');
    expect(write).toContain('시작일이 오늘보다 뒤면 그날까지 작성자와 게시판 관리자에게만 보입니다');
    expect(write).toContain('종료일이 지나면 일반 사용자의 목록·상세·검색에서');
    expect(write, '집행하는 시작일을 기록만 한다고 말한다').not.toContain('시작일은 기록만 하며 노출을 늦추지 않습니다');
    expect(write, '집행하는 기간을 집행하지 않는다고 말한다').not.toContain('노출 여부를 자동으로 바꾸지는 않습니다');
    // 예약을 받지 않는 게시판이면 그 사실을 말한다 — 설정 값을 화면이 실제로 읽는다.
    expect(write, '작성 화면이 예약 설정을 읽지 않는다').toContain('rsvtPstgPsbltyYn');
    expect(write).toContain('이 게시판은 예약 게시를 받지 않아 시작일을 오늘보다 뒤로 정할 수 없습니다');

    const predicate = codeOfRepo(
      'business-app/src/main/java/nuri/business/domain/board/BoardPredicate.java',
    );
    expect(predicate, '술어 조립기를 찾지 못했다 — 계약이 vacuous 하다').toContain('searchBoard');
    expect(predicate, '게시 종료일 조건이 술어에서 사라졌다 — 화면은 집행한다고 말한다.').toContain('pstEndYmd');
    expect(predicate, '게시 시작일 조건이 술어에서 사라졌다 — 화면은 예약 글이 그날까지 숨는다고 말한다.').toContain('pstBgngYmd');

    const policy = codeOfRepo('business-app/src/main/java/nuri/business/service/board/BoardPolicySupport.java');
    expect(policy, '서버가 예약 설정을 보지 않는다 — 화면은 받지 않는다고 말한다.').toContain('getRsvtPstgPsbltyYn');
    expect(policy).toContain('이 게시판은 예약 게시를 받지 않습니다');

    const attachments = codeOfRepo('business-core/src/main/java/nuri/business/service/file/JdbcAttachmentReferenceResolver.java');
    expect(attachments, '첨부 판정이 게시 시작일을 보지 않는다 — 예약 글의 첨부가 본문보다 먼저 열린다.').toContain('pst_bgng_ymd');

    // 이용 화면의 게시 상태 표지는 서버 판정 그대로다 — 브라우저의 오늘로 다시 계산하지 않는다.
    for (const screen of [
      'app/admin/community/boards/select-board-list/components/BoardTemplates.tsx',
      'app/admin/community/boards/detail/BoardDetailClient.tsx',
    ]) {
      const code = codeOfSrc(screen);
      expect(code, `${screen}: 게시 상태 표지를 찾지 못했다 — 계약이 vacuous 하다`).toContain('PostingStatusBadge');
      expect(code, `${screen}: 서버 게시 상태를 넘기지 않는다`).toContain('postingStatus');
      expect(code, `${screen}: 화면이 오늘을 구해 게시 상태를 다시 계산한다`).not.toContain('useTodayStorageYmd');
      expect(code, `${screen}: 날짜로 판정하던 옛 표지를 다시 쓴다`).not.toContain('PostingEndedBadge');
    }
    const badge = codeOfSrc('app/admin/community/boards/components/PostingStatusBadge.tsx');
    expect(badge, '게시 상태 표지가 오늘을 구한다').not.toMatch(/useTodayStorageYmd|getTodayYmd|todayStorageYmd|new Date\(/);
  });

  /**
   * 비밀글 정책과 추천 받기를 화면이 말하는 대로 서버가 집행한다(ADR-0040 결정 6·7).
   *
   * 작성 화면이 '이 게시판의 글은 비밀글로 저장됩니다'·'저장하면 비밀글로 바뀝니다' 라고 말하는데 서버의 저장값 결정이 정책을 보지
   * 않거나 수정 경로가 그 결정을 지나지 않으면, 이용자는 비밀글이라 믿고 공개 글을 남긴다. 추천을 받지 않는 게시판에서 화면이 새 추천
   * 단추를 감추는데 서버가 새 추천을 받거나, 화면이 '내 추천은 거둘 수 있다' 고 말하는데 취소가 설정에 막혀도 red 다.
   */
  if (repoPresent(
    'frontend/src/app/admin/community/boards/insert-board-article/BoardRegistClient.tsx',
    'frontend/src/app/admin/community/boards/detail/BoardDetailClient.tsx',
    'frontend/src/app/admin/community/boards/select-board-list/BoardListClient.tsx',
    'business-app/src/main/java/nuri/business/service/board/BoardPolicySupport.java',
    'business-app/src/main/java/nuri/business/service/board/BoardService.java',
  )) it('비밀글 정책과 추천 받기를 화면이 말하는 대로 서버가 집행한다', () => {
    /** 주석을 지운 Java 원문에서 메서드 본문(첫 여는 중괄호부터 짝이 맞는 닫는 중괄호까지)을 꺼낸다. */
    const javaMethodBody = (source: string, name: string): string => {
      const signature = source.search(new RegExp(`\\b(?:public|protected|private|static)\\b[^;{=]*\\b${name}\\s*\\(`));
      expect(signature, `${name} 메서드를 찾지 못했다 — 계약이 vacuous 하다`).toBeGreaterThan(-1);
      const open = source.indexOf('{', signature);
      let depth = 0;
      for (let index = open; index < source.length; index += 1) {
        if (source[index] === '{') depth += 1;
        if (source[index] === '}') depth -= 1;
        if (depth === 0) return source.slice(open, index + 1);
      }
      throw new Error(`${name} 메서드 본문이 닫히지 않는다`);
    };

    const write = codeOfSrc('app/admin/community/boards/insert-board-article/BoardRegistClient.tsx');
    expect(write, '작성 화면이 비밀글 정책을 읽지 않는다').toContain('prvtPstPlcyCd');
    expect(write).toContain('이 게시판의 글은 비밀글로 저장됩니다');
    expect(write).toContain('저장하면 비밀글로 바뀝니다');

    const policy = codeOfRepo('business-app/src/main/java/nuri/business/service/board/BoardPolicySupport.java');
    const resolveSecret = javaMethodBody(policy, 'resolveSecretYn');
    expect(resolveSecret, '화면은 필수 정책이면 비밀글로 저장된다고 말하는데 서버가 정책을 보지 않는다').toContain('requiresPrivatePosts()');
    expect(resolveSecret).toContain('return "Y"');
    const service = codeOfRepo('business-app/src/main/java/nuri/business/service/board/BoardService.java');
    expect(
      javaMethodBody(service, 'updateOwnedPost'),
      "화면은 공개 글을 고치면 비밀글로 바뀐다고 말하는데 수정 경로가 비밀글 정책을 지나지 않는다",
    ).toContain('resolveSecretYn(');

    // 추천을 받지 않는 게시판: 새 추천은 서버가 막고, 내 추천 취소는 막지 않는다.
    expect(javaMethodBody(service, 'incrementLike'), '화면은 새 추천을 감추는데 서버가 새 추천을 받는다').toContain('assertRecommendationEnabled(');
    const cancel = javaMethodBody(service, 'cancelLike');
    expect(cancel, '추천 취소가 내 이력만 지우지 않는다').toContain('deleteRecommendation(');
    expect(cancel, '화면은 추천을 꺼도 내 추천을 거둘 수 있다고 말하는데 취소가 설정에 막힌다').not.toContain('assertRecommendationEnabled(');

    const detail = codeOfSrc('app/admin/community/boards/detail/BoardDetailClient.tsx');
    expect(detail, '상세 화면이 추천 받기 설정을 읽지 않는다').toContain('rcmdtnUseYn');
    expect(detail, '상세 화면에 추천 취소 경로가 없다').toContain('cancelLikePost');
    expect(detail).toContain('내 추천은 거둘 수 있습니다');
    const list = codeOfSrc('app/admin/community/boards/select-board-list/BoardListClient.tsx');
    expect(list, '목록 화면이 추천 받기 설정을 읽지 않는다').toContain('rcmdtnUseYn');
    // 추천 단추는 추천 권한으로 보인다 — 쓰기 권한 census 축 3 이 같은 리터럴을 센다.
    for (const code of [detail, list]) expect(code).toContain("canPermission(user, 'BOARD_LIKE')");
  });

  it('감사 타임라인이 죽은 액션과 거짓 시스템 상태를 두지 않는다', () => {
    const timeline = codeOfRepo(
      'frontend/src/app/components/ui/visual-audit-timeline.tsx',
    );
    expect(timeline, '타임라인을 찾지 못했다 — 계약이 vacuous 하다').toContain('VisualAuditTimeline');

    // 되돌릴 API 가 없는 파괴적 어포던스.
    expect(timeline).not.toContain('스냅샷 롤백');
    expect(timeline).not.toContain('시각화 검증');
    expect(timeline).not.toContain('분석 리포트 생성');
    expect(timeline).not.toContain('필터 설정');
    // 계측 원천이 없는 시스템 상태.
    expect(timeline).not.toContain('마스터 저장소');
    expect(timeline).not.toContain('무결성 검증 완료');
    // 헤더 배지도 같은 부류다 — 그런 엔진도, 그런 모니터링도 저장소에 없다.
    expect(timeline).not.toContain('보안 거버넌스 엔진');
    expect(timeline).not.toContain('무결성 모니터링');
    // 총계가 아닌 값을 총계라 부르지 않는다(대시보드가 slice(0, 5) 한 최근 5건이다).
    expect(timeline).not.toContain('Total Audit Records');

    // 암호화 표기는 실제 구현과 함께 본다.
    expect(timeline).not.toContain('AES-256');
    const crypto = codeOfRepo(
      'foundation/src/main/java/nuri/foundation/core/config/ProjectCryptoConfig.java',
    );
    expect(
      crypto,
      '암호화 구현이 ARIA 가 아니게 됐다면 화면 표기 판단도 함께 갱신해야 한다',
    ).toContain('EgovARIACryptoServiceImpl');
  });

  if (repoPresent('frontend/src/app/components/ui/app-notification-drawer.tsx')) it('알림 드로어에 갈 곳 없는 버튼과 지어낸 시스템 이름을 두지 않는다', () => {
    const drawer = codeOfRepo(
      'frontend/src/app/components/ui/app-notification-drawer.tsx',
    );
    expect(drawer, '드로어를 찾지 못했다 — 계약이 vacuous 하다').toContain('AppNotificationDrawer');

    // 전체 삭제: 서버에 일괄 삭제 경로가 없다(단건 DELETE 뿐).
    expect(drawer).not.toContain('알림 전체 삭제');
    // 상세 보기: /admin/notifications 에 [id] 세그먼트가 없다.
    expect(drawer).not.toContain('상세 보기');
    // '무결성 피드' 는 저장소에 없는 시스템 이름이다 — 이 화면은 알림 목록을 보여 준다.
    expect(drawer).not.toContain('무결성 피드');
  });

  if (repoPresent(
    boardMakerWizard,
    'frontend/src/app/admin/community/boards/maker/components/BoardPreview.tsx',
  )) it('예시 데이터로 그린 미리보기를 실시간 시스템이라 부르지 않는다', () => {
    expect(wizard).not.toContain('LIVE_SYSTEM_PREVIEW');
    const preview = codeOfRepo(
      'frontend/src/app/admin/community/boards/maker/components/BoardPreview.tsx',
    );
    expect(preview).not.toContain('SYSTEM_PREVIEW_GENERATOR');
    // 미리보기가 외부 호스트로 나가지 않는다 — 레이아웃 확인에 사진이 필요하지 않다.
    expect(preview).not.toContain('unsplash.com');
  });
});
