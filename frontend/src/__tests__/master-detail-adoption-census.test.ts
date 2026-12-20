import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inProjection, keepInProjection, readInProjection } from '@/test-utils/projection';

const FRONTEND_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const APP_DIR = join(FRONTEND_DIR, 'src', 'app');
const URL_CENSUS_PATH = join(FRONTEND_DIR, '..', 'config', 'ui-url-state-census.json');
const A2_IMPORT = /from\s+['"]@\/app\/components\/patterns\/master-detail-page['"]/;
const FORBIDDEN_SELECTION_IDS = new Set(['menuId', 'menuNo', 'ognzId', 'deptId', 'emlDsptchSn']);

// 선택하지 않은 기능의 파일은 생성물에서 투영으로 빠진다 — 원장에 있고 실제로 없는 파일만 뺀다(원본에서는 그대로다).
const inFrontend = (file: string) => join(FRONTEND_DIR, file);
const EXPECTED_IMPORTERS = keepInProjection([
  'src/app/admin/collaboration/mail-history/MailHistoryHubClient.tsx',
  // 패턴 갤러리의 A2 + A3 인라인 편집 표본(정적 표본, 시연 기능 소유).
  'src/app/admin/patterns/MasterDetailSample.tsx',
  'src/app/admin/security/dept-authority/SecurityDeptAuthorityClient.tsx',
  'src/app/admin/system/common-code/CommonCodeClient.tsx',
  'src/app/admin/system/content-pages/ContentPagesClient.tsx',
  'src/app/admin/system/menus/MenuAdminClient.tsx',
  'src/app/admin/user/UserOrgHubClient.tsx',
  'src/app/approvals/ApprovalHubClient.tsx',
], inFrontend);

function screenFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : screenFiles(path);
    if (!entry.name.endsWith('.tsx') || entry.name === 'loading.tsx' || entry.name.endsWith('.test.tsx')) return [];
    return [path];
  });
}

function source(relativePath: string): string {
  return readFileSync(join(FRONTEND_DIR, relativePath), 'utf8');
}

describe('A2 master-detail adoption census', () => {
  it('A2 셸 importer를 부서·메뉴·메일 이력·공통코드·콘텐츠 페이지·결재함·조직권한 일곱 소비자와 갤러리 표본으로 exact 고정한다', () => {
    const importers = screenFiles(APP_DIR)
      .filter((path) => A2_IMPORT.test(readFileSync(path, 'utf8')))
      .map((path) => relative(FRONTEND_DIR, path).split(sep).join('/'))
      .sort();

    expect(importers).toEqual(EXPECTED_IMPORTERS);
  });

  it('/admin/system/menus가 전체 A2 페이지 셸과 선택 시맨틱을 경유한다', () => {
    const route = source('src/app/admin/system/menus/page.tsx');
    const client = source('src/app/admin/system/menus/MenuAdminClient.tsx');
    // [2026-10-02 D1] 마스터는 보드(영역 탭 → 카드 → 줄)다. 선택 단위(영역 머리·카드 머리·줄)는 MenuBoard.tsx 의 같은 선택
    //   단추가 갖고(공통코드 CodeTreeNode 선례 — 노드 파일을 읽는다), 화면이 실제로 그 보드를 쓰는지 함께 본다.
    const board = source('src/app/admin/system/menus/MenuBoard.tsx');

    expect(route).toMatch(/<MenuAdminClient\b/);
    expect(client).toMatch(/<MasterDetailPage\b/);
    expect(client).toMatch(/import \{[^}]*\bMenuBoard\b[^}]*\} from '\.\/MenuBoard'/);
    expect(client).toMatch(/<MenuBoard\b/);
    // `data-a2-master-item-type` 같은 이름도 부분 문자열로 걸리므로 속성 식 전체로 고정한다. 선택 단추는 하나뿐이다 —
    // 영역 머리·카드·줄이 모두 그 단추를 쓰므로, 다른 곳에 두 번째 선택 표시가 생기면 의미가 갈린다.
    expect(board.match(/data-a2-master-item=""/g)).toHaveLength(1);
    expect(board.match(/aria-current=\{isSelected \? 'true' : undefined\}/g)).toHaveLength(1);
    expect(client).toContain('aria-label="메뉴 검색"');
    // 메뉴 구조 저장은 여러 메뉴의 위치·속성·그룹 배정 초안을 저장한다 — 선택과 무관한 저장이라 셸의 페이지 범위 단축키를 쓴다.
    expect(client).toContain('saveShortcutScope="page"');
    // 마스터(보드)가 작업 대상이고 상세는 고른 항목의 속성 칸이다 — 넓은 마스터를 쓴다.
    expect(client).toContain('masterSize="wide"');
  });

  it('/admin/user/departments만 공유 허브의 A2 레이아웃을 활성화한다', () => {
    const route = source('src/app/admin/user/departments/page.tsx');
    const page = source('src/app/admin/user/UserOrgHubPage.tsx');
    const client = source('src/app/admin/user/UserOrgHubClient.tsx');
    // [2026-09-14] 부서 노드는 UserOrgHubParts.tsx 로 분리했다. 선택 시맨틱은 그 파일에, 사용은 허브에 있어야 한다.
    const parts = source('src/app/admin/user/UserOrgHubParts.tsx');
    // [2026-10-18 허브 분해] 부서 마스터(조직 구조 트리·스크롤 영역)는 UserOrgDeptMaster.tsx 로 옮겼다. 허브가 그것을 그리고,
    //   노드 사용과 스크롤 영역 이름은 그 파일에 있어야 한다 — 허브가 부서 마스터를 그리지 않으면 아래 단언이 함께 red 다.
    const deptMaster = source('src/app/admin/user/UserOrgDeptMaster.tsx');

    expect(route).toMatch(/import UserOrgHubPage from '\.\.\/UserOrgHubPage'/);
    expect(route).toMatch(/<UserOrgHubPage\b[^>]*tab="DEPTS"/);
    expect(page).toMatch(/import UserOrgHubClient from '\.\/UserOrgHubClient'/);
    expect(page).toMatch(/<UserOrgHubClient\b[^>]*defaultTab=\{tab\}/);
    expect(client).toMatch(/<MasterDetailLayout[\s\S]*active=\{activeTab === 'DEPTS'\}/);
    expect(client).toMatch(/import \{[^}]*\bUserOrgDeptMaster\b[^}]*\} from '\.\/UserOrgDeptMaster'/);
    expect(client).toMatch(/<UserOrgDeptMaster\b/);
    expect(deptMaster).toMatch(/import \{[^}]*\bSortableDeptNode\b[^}]*\} from '\.\/UserOrgHubParts'/);
    expect(deptMaster).toMatch(/<SortableDeptNode\b/);
    expect(parts).toContain("data-a2-master-item={isOverlay ? undefined : ''}");
    expect(parts).toContain("aria-current={isSelected ? 'true' : undefined}");
    // [2026-09-20] 종전 단언은 탭 분기 삼항(`activeTab === 'DEPTS' ? '부서 조직 구조' : …`)을 문자열로
    //   고정했다. 업무 화면 이행에서 USERS·ABSENCES 가 표 자체 스크롤을 쓰게 되어 이 스크롤 영역이
    //   DEPTS 전용이 됐고, 삼항의 else 가지는 도달할 수 없는 코드가 됐다. 불변식(부서 마스터
    //   스크롤 영역이 이 접근 이름을 갖는다)은 그대로이고 표현만 좁힌다 — 라벨을 지우거나 바꾸면
    //   여전히 red 다.
    expect(deptMaster).toContain('aria-label="부서 조직 구조"');
    expect(client).toContain("data-a2-detail={activeTab === 'DEPTS' ? '' : undefined}");
  });

  if (inProjection(inFrontend('src/app/admin/collaboration/mail-history/MailHistoryHubClient.tsx'))) it('/admin/collaboration/mail-history가 전체 A2 페이지 셸과 선택 시맨틱을 경유한다', () => {
    const route = source('src/app/admin/collaboration/mail-history/page.tsx');
    const client = source('src/app/admin/collaboration/mail-history/MailHistoryHubClient.tsx');

    expect(route).toMatch(/<MailHistoryHubClient\b/);
    expect(client).toMatch(/<MasterDetailPage\b/);
    expect(client).toContain('data-a2-master-item');
    expect(client).toContain("aria-current={isSelected ? 'true' : undefined}");
    expect(client).toContain('aria-label="메일 검색"');
  });

  const approvalsInProjection = inProjection(inFrontend('src/app/approvals/ApprovalHubClient.tsx'));
  if (approvalsInProjection) it('/approvals가 전체 A2 페이지 셸과 선택 시맨틱을 경유한다', () => {
    const client = source('src/app/approvals/ApprovalHubClient.tsx');
    // [2026-10-18 허브 분해] 마스터 목록(문서 행의 선택 단추)은 ApprovalQueueList.tsx 로 옮겼다. 선택 시맨틱은 그 파일이 갖고,
    //   화면이 실제로 그 목록을 그리는지 함께 본다(메뉴 보드·부서 마스터와 같은 방식).
    const queueList = source('src/app/approvals/ApprovalQueueList.tsx');

    expect(client).toMatch(/<MasterDetailPage\b/);
    expect(client).toMatch(/import \{[^}]*\bApprovalQueueList\b[^}]*\} from '\.\/ApprovalQueueList'/);
    expect(client).toMatch(/<ApprovalQueueList\b/);
    // 선택 단추는 하나뿐이다 — 다른 곳에 두 번째 선택 표시가 생기면 의미가 갈린다.
    expect(queueList.match(/data-a2-master-item\b/g)).toHaveLength(1);
    expect(queueList).toContain("aria-current={isSelected ? 'true' : undefined}");
    // e2e(11-enterprise-workflow)가 붙잡는 두 접근 이름 — 셸 이행 뒤에도 같은 이름으로 남는다.
    expect(client).toContain('title="결재 허브"');
    expect(client).toContain('새 결재 기안');
    // 이름만 고정하면 **역할이 바뀐 것**을 놓친다(2026-08-24 CI 실측: 기안 버튼이 button -> link 로
    // 바뀌어 e2e 가 180초 타임아웃). [2026-09-05] 상신은 같은 화면의 다이얼로그가 실제 API 로
    // 수행하므로 페이지 이동이 없다 — 이제는 button 이 옳은 역할이고, 목업 라우트로 가는 링크가
    // 되살아나면 red 다.
    // 작성 중 의견을 먼저 확인하고 인증·권한 세대를 재검증한 뒤 새 기안을 연다. 역할·pending 차단·유실 방지 경로를 함께 고정한다.
    const draftButton = /<Button type="button" disabled=\{isActionPending\} onClick=\{\(\) => \{\s*const originAuthScopeKey = liveAuthRef\.current\.authScopeKey;\s*const originEpoch = getAuthorizationRequestEpoch\(\);\s*void navigate\(\(\) => \{\s*if \(\s*unmountedRef\.current\s*\|\| liveAuthRef\.current\.authScopeKey !== originAuthScopeKey\s*\|\| getAuthorizationRequestEpoch\(\) !== originEpoch\s*\|\| !liveAuthRef\.current\.canDraft\s*\) return;\s*setRejectReason\(''\);\s*decisionValidation\.setFormErrors\(\{\}, false\);\s*setResubmission\(undefined\);\s*setDraftTemplate\(undefined\);\s*setDraftOpen\(true\);\s*\}\);\s*\}\}>[\s\S]*?새 결재 기안\s*<\/Button>/;
    expect(draftButton.test(client), '새 기안은 의견 유실 확인을 거치는 button이어야 한다').toBe(true);
    for (const invalid of [
      client.replace('<Button type="button" disabled={isActionPending} onClick', '<Link href="/approvals/draft" onClick'),
      client.replace('disabled={isActionPending} onClick', 'onClick'),
      client.replace(
        /const originEpoch = getAuthorizationRequestEpoch\(\);(\s*)void navigate\(\(\) => \{/,
        'const originEpoch = getAuthorizationRequestEpoch();$1void (() => {',
      ),
    ]) {
      expect(invalid).not.toBe(client);
      expect(draftButton.test(invalid), '링크 전환·중복 실행·의견 유실 경로는 거절한다').toBe(false);
    }
    expect(client).not.toMatch(/<Link href="\/approvals\/draft">/);
    expect(client).toMatch(/isDraftOpen \? \(\s*<ApprovalDraftDialog\b/);
    // 표가 아니라 compact 마스터 목록이다 — 6열 표를 좁은 마스터 폭에 두지 않는다.
    expect(client).not.toMatch(/from\s+['"]@\/app\/components\/ui\/standard-data-table['"]/);
    expect(queueList).not.toMatch(/from\s+['"]@\/app\/components\/ui\/standard-data-table['"]/);
  });

  if (approvalsInProjection) it('결재함 탭은 실제 질의 축을 이름으로 말하고 죽은 보관함 컨트롤을 두지 않는다', () => {
    const client = source('src/app/approvals/ApprovalHubClient.tsx');
    const queries = source('src/queries/approval-query-options.ts');

    // 종전 ARCHIVE 탭은 처리 이력과 같은 데이터를 다른 이름으로 보여줬고, 그 뒤 '결재 처리 이력' 탭은
    // 신청자 기준(/approvals/my)을 불렀다. [2026-09-05] 세 탭이 각각 자기 축의 API 를 부른다 —
    // 대기(pending)·내가 올린(my)·내가 처리한(processed). 비활성 보관함 버튼은 G10 에 따라 걷었다.
    expect(client).not.toMatch(/setActiveTab\('ARCHIVE'\)/);
    expect(client).not.toContain('결재 문서 보관함');
    expect(client).not.toContain('결재 처리 이력');
    expect(client).toContain("SUBMITTED: '내가 올린 결재'");
    expect(client).toContain("PROCESSED: '내가 처리한 결재'");
    expect(queries).toMatch(/case 'SUBMITTED':\s*return approvalUserService\.getMyHistory\(params\)/);
    expect(queries).toMatch(/case 'PROCESSED':\s*return approvalUserService\.getProcessed\(params\)/);
    // [2026-10-04 D4] 참조된 결재 탭도 자기 축(/approvals/referenced)을 부른다.
    expect(client).toContain("REFERENCED: '참조된 결재'");
    expect(queries).toMatch(/case 'REFERENCED':\s*return approvalUserService\.getReferenced\(params\)/);
  });

  it('/admin/system/common-code의 STANDARD만 전체 A2 페이지 셸을 사용하고 두 A1 탭은 보존한다', () => {
    const route = source('src/app/admin/system/common-code/page.tsx');
    const hub = source('src/app/admin/system/common-code/CommonCodeHubClient.tsx');
    const client = source('src/app/admin/system/common-code/CommonCodeClient.tsx');
    // [2026-09-14] 트리 노드는 CodeTreeNode.tsx 로 분리했다. 선택 시맨틱은 그 파일이 갖고, 화면이 실제로 그 노드를 쓰는지 함께 본다.
    const treeNode = source('src/app/admin/system/common-code/CodeTreeNode.tsx');
    // [2026-11-16] 끌어 놓기 탐색기(상태·트리)는 CodeHierarchyExplorer.tsx 로 옮겼다 — 화면 → 탐색기 → 노드 사슬을 함께 본다.
    const explorer = source('src/app/admin/system/common-code/CodeHierarchyExplorer.tsx');
    const administ = source('src/app/admin/system/codes/administ/AdministCodeClient.tsx');
    const institution = source('src/app/admin/system/codes/institution/InstitutionCodeClient.tsx');

    expect(route).toMatch(/<CommonCodeHubClient\b/);
    expect(hub).toMatch(/activeTab\s*===\s*['"]STANDARD['"]\s*\?\s*\(\s*<CommonCodeClient\b/);
    expect(hub.match(/<PageHeader\b/g)).toHaveLength(1);
    // [2026-09-22] 종전에는 `animateEntrance={false}` 를 여기서 단언했다. 그 프롭과 진입 모션을
    //   공용 PageHeader 에서 함께 걷었으므로, 같은 불변식(A2 화면에 진입 모션 없음)은 이제
    //   `entry-animation-guard` 가 src/app 전체에 대해 본다 — 적용 범위가 줄지 않는 중복 제거다.
    expect(hub).toMatch(/<CommonCodeClient\b[^>]*\bembedded\b\s*\/>/);
    expect(client).toMatch(/<MasterDetailPage\b/);
    expect(client).toMatch(/import \{[^}]*\bCodeHierarchyTree\b[^}]*\} from '\.\/CodeHierarchyExplorer'/);
    expect(client).toMatch(/<CodeHierarchyTree\b/);
    expect(explorer).toMatch(/import \{[^}]*\bSortableCodeNode\b[^}]*\} from '\.\/CodeTreeNode'/);
    expect(explorer).toMatch(/<SortableCodeNode\b/);
    // `data-a2-master-item-type` 도 부분 문자열로 걸리므로 속성 식 전체로 고정한다.
    expect(treeNode).toContain("data-a2-master-item={isOverlay ? undefined : ''}");
    expect(treeNode).toContain("aria-current={isSelected ? 'true' : undefined}");
    expect(client).toContain('aria-label="분류·그룹명 또는 코드로 검색"');

    expect(hub).toMatch(/activeTab\s*===\s*['"]ADMINIST['"]\s*\?\s*\(\s*<AdministCodeClient\b/);
    expect(hub).toMatch(/<AdministCodeClient\b[\s\S]*?\)\s*:\s*\(\s*<InstitutionCodeClient\b/);
    expect(hub).toMatch(/<AdministCodeClient\b[^>]*\bembedded\b\s*\/>/);
    expect(hub).toMatch(/<InstitutionCodeClient\b[^>]*\bembedded\b\s*\/>/);
    expect(hub).not.toMatch(/<(?:HubHeader|HubMetricGrid|HubMetricCard)\b/);
    expect(administ).toMatch(/headingLevel=\{embedded\s*\?\s*2\s*:\s*1\}/);
    expect(institution).toMatch(/headingLevel=\{embedded\s*\?\s*2\s*:\s*1\}/);
    expect(administ).toContain('showBreadcrumb={!embedded}');
    expect(institution).toContain('showBreadcrumb={!embedded}');
    expect(administ).toMatch(/<WorkListPage\b/);
    expect(institution).toMatch(/<WorkListPage\b/);
    expect(administ).not.toMatch(A2_IMPORT);
    expect(institution).not.toMatch(A2_IMPORT);
  });

  it('공통코드 groupId URL 소비는 기존 미승인 legacy 한 건으로 고정하고 새 producer·저장소를 만들지 않는다', () => {
    const route = source('src/app/admin/system/common-code/page.tsx');
    // 화면을 여러 파일로 나눠도 가드가 빈 검사가 되지 않도록 디렉터리의 비테스트 모듈 전체를 읽는다.
    const codeClients = readdirSync(join(APP_DIR, 'admin', 'system', 'common-code'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && entry.name !== 'page.tsx')
      .map((entry) => source(`src/app/admin/system/common-code/${entry.name}`))
      .join('\n');
    expect(codeClients).toContain('export default function CommonCodeClient');
    expect(codeClients).toContain('export default function CommonCodeHubClient');

    expect(route).toMatch(/typeof\s+rawGroupId\s*===\s*['"]string['"]/);
    expect(route).toMatch(/item\.cdId\s*===\s*groupId/);
    expect(codeClients).not.toMatch(/(?:searchParams|params)\.(?:set|append)\(\s*['"]groupId['"]/);
    expect(codeClients).not.toMatch(/['"`][^'"`\n]*[?&]groupId=/);
    expect(codeClients).not.toMatch(/new URLSearchParams\s*\(\s*\{[^}]*\bgroupId\s*:/);
    expect(codeClients).not.toMatch(/['"`]groupId['"`]/);
    expect(codeClients).not.toMatch(
      /(?:localStorage|sessionStorage)\.(?:getItem|setItem)\([^)]*\b(?:groupId|selectedGroupId)\b/,
    );
    expect(codeClients).not.toMatch(
      /(?:localStorage|sessionStorage)(?:\.(?:groupId|selectedGroupId)|\[['"](?:groupId|selectedGroupId)['"]\])/,
    );

    const census = JSON.parse(readFileSync(URL_CENSUS_PATH, 'utf8')) as {
      records: Array<{
        routePattern?: string;
        source?: string;
        producerFile?: string | null;
        consumerFile?: string | null;
        surface?: string;
        kind?: string;
        operation?: string;
        resolutionStatus?: string;
        ambiguityReasons?: string[];
        canonical?: { status?: string };
        review?: { status?: string; decisionSafe?: boolean };
        evidence?: { detector?: string; occurrenceCount?: number };
        stateItems?: Array<{
          name?: string;
          dataClass?: string;
          recommendation?: string;
          approvalStatus?: string;
          exception?: string;
          riskSignals?: string[];
        }>;
      }>;
    };
    const groupIdRecords = census.records.filter((record) => (
      record.routePattern === '/admin/system/common-code'
      && record.stateItems?.some((item) => item.name === 'groupId')
    ));

    expect(groupIdRecords.map((record) => ({
      routePattern: record.routePattern,
      source: record.source,
      producerFile: record.producerFile,
      consumerFile: record.consumerFile,
      surface: record.surface,
      kind: record.kind,
      operation: record.operation,
      stateItem: record.stateItems?.find((item) => item.name === 'groupId'),
      resolutionStatus: record.resolutionStatus,
      ambiguityReasons: record.ambiguityReasons,
      canonicalStatus: record.canonical?.status,
      reviewStatus: record.review?.status,
      decisionSafe: record.review?.decisionSafe,
      detector: record.evidence?.detector,
      occurrenceCount: record.evidence?.occurrenceCount,
    }))).toEqual([{
      routePattern: '/admin/system/common-code',
      source: 'frontend/src/app/admin/system/common-code/page.tsx',
      producerFile: null,
      consumerFile: 'frontend/src/app/admin/system/common-code/page.tsx',
      surface: 'navigation',
      kind: 'query-consumer',
      operation: 'read',
      stateItem: {
        name: 'groupId',
        dataClass: 'unverified',
        recommendation: 'deny',
        approvalStatus: 'unverified',
        exception: 'none-proposed',
        riskSignals: ['record-locator-name-signal'],
      },
      resolutionStatus: 'ambiguous',
      ambiguityReasons: ['producer-consumer-join-unresolved'],
      canonicalStatus: 'unverified',
      reviewStatus: 'unverified',
      decisionSafe: false,
      detector: 'server-search-param-property',
      occurrenceCount: 1,
    }]);
  });

  it('승인 전 record identifier를 URL이나 브라우저 저장소에 복원하지 않는다', () => {
    // [2026-10-02] 메뉴 화면을 여러 모듈(트리 행·옮기기·변경 목록·초안 모델)로 나눴다. 가드가 빈 검사가 되지 않도록
    //   디렉터리의 비테스트 모듈 전체를 읽는다(하위 라우트 by-authority 는 제외). 펼침 상태·구조 초안도 메모리에만 둔다.
    const menuModules = readdirSync(join(APP_DIR, 'admin', 'system', 'menus'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
      .map((entry) => source(`src/app/admin/system/menus/${entry.name}`));
    expect(menuModules.join('\n')).toContain('export default function MenuAdminClient');
    expect(menuModules.join('\n')).toContain('export function MenuBoard');
    const consumers = [
      ...menuModules,
      source('src/app/admin/user/UserOrgHubClient.tsx'),
      source('src/app/admin/user/UserOrgHubParts.tsx'),
      readInProjection(inFrontend('src/app/admin/collaboration/mail-history/MailHistoryHubClient.tsx')) ?? '',
      // 조직 권한 일괄 관리도 선택 식별자(ognzId)를 가진 A2 소비자다 — 같은 금지 계약을 받는다.
      source('src/app/admin/security/dept-authority/SecurityDeptAuthorityClient.tsx'),
    ].join('\n');

    expect(consumers).not.toMatch(
      /(?:searchParams|params)\.(?:get|set|append)\(\s*['"](?:menuId|menuNo|ognzId|deptId|emlDsptchSn)['"]/,
    );
    expect(consumers).not.toMatch(/(?:localStorage|sessionStorage)\.(?:getItem|setItem)\(/);
    expect(consumers).not.toMatch(/['"`][^'"`\n]*[?&](?:menuId|menuNo|ognzId|deptId|emlDsptchSn)=/);
    expect(consumers).not.toMatch(/new URLSearchParams\s*\(\s*\{[^}]*\b(?:menuId|menuNo|ognzId|deptId|emlDsptchSn)\s*:/);
    expect(consumers).not.toMatch(
      /(?:localStorage|sessionStorage)(?:\.(?:menuId|menuNo|ognzId|deptId|emlDsptchSn)|\[['"](?:menuId|menuNo|ognzId|deptId|emlDsptchSn)['"]\])/,
    );

    const census = JSON.parse(readFileSync(URL_CENSUS_PATH, 'utf8')) as {
      records: Array<{
        routePattern?: string;
        source?: string;
        stateItems?: Array<{ name?: string }>;
      }>;
    };
    const targetRoutes = new Set([
      '/admin/system/menus',
      '/admin/user/departments',
      '/admin/collaboration/mail-history',
      '/admin/security/dept-authority',
    ]);
    const targetSources = new Set([
      'frontend/src/app/admin/system/menus/MenuAdminClient.tsx',
      'frontend/src/app/admin/user/UserOrgHubClient.tsx',
      'frontend/src/app/admin/collaboration/mail-history/MailHistoryHubClient.tsx',
      'frontend/src/app/admin/security/dept-authority/SecurityDeptAuthorityClient.tsx',
    ]);
    const forbiddenRecords = census.records.filter((record) => (
      targetRoutes.has(record.routePattern ?? '') || targetSources.has(record.source ?? '')
    ) && record.stateItems?.some((item) => FORBIDDEN_SELECTION_IDS.has(item.name ?? '')));

    expect(forbiddenRecords).toEqual([]);
  });

  it('A2 셸은 viewport별 데이터 분기나 중복 DOM을 만들지 않는다', () => {
    const shell = source('src/app/components/patterns/master-detail-page.tsx');

    expect(shell).not.toMatch(/matchMedia|useSyncExternalStore|\{\s*ssr:\s*false\s*\}/);
    expect(shell).not.toMatch(/(?:md|lg):hidden|hidden\s+(?:md|lg):/);
    expect(shell.match(/data-testid="master-detail-master"/g)).toHaveLength(1);
    expect(shell.match(/data-testid="master-detail-detail"/g)).toHaveLength(1);
  });
});
