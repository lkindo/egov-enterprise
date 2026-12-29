import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import ko from '../../messages/ko.json';
import en from '../../messages/en.json';
import { REQUEST_PATHNAME_HEADER, TRANSLATED_SURFACES, effectiveLocale, isTranslatedRoute } from '@/i18n/surfaces';
import { keepInProjection, missingOutsideLedger, projectionRemovedFiles } from '@/test-utils/projection';

/**
 * 화면 카탈로그 완결성(ADR-0063 결정 5). 한국어·영어 카탈로그는 같은 키를 갖고, 번역을 마친 화면의 파일은 고정 문구를 모두 카탈로그에서
 * 그린다(주석·정규식 밖의 문자열·JSX 글자에 한글이 남지 않는다). 그 파일이 가져오는 다른 모듈에 한글 문구가 있으면, 화면에 닿지 않는
 * 이름만 가져오는지 아래 허용 목록으로 본다. 번역 키(`t('…')`·`catalogKey('…')`)의 오타는 타입 검사가 막는다(use-intl-config.d.ts).
 * 렌더 결과의 완결성(표지 없는 한글이 없다)은 login-english 렌더 시험과 E2E 가 본다.
 */
const FRONTEND = path.resolve(__dirname, '..', '..');

/**
 * 번역 화면 파일이 가져와도 되는, 한글 문구를 가진 모듈과 그 이름. 이름마다 화면에 문구가 닿지 않는 까닭을 적는다. 새 이름을 더하려면
 * 그 값이 화면에 그려지지 않거나(형식·종류 판정) 번역하지 않는 고유 문구(사이트 정체, 결정 6)로서 `lang` 표지를 다는지 확인한다.
 */
const LANGUAGE_NEUTRAL_IMPORTS: Record<string, Record<string, string>> = {
  'src/config/site-identity.ts': {
    SITE_IDENTITY: '사이트 정체(기관·제품 고유 이름) — 번역하지 않고 contentLang 으로 lang="ko" 를 단다(결정 6)',
  },
  'src/lib/auth/login-error.ts': {
    loginErrorKind: 'BFF 응답 본문 문구를 보이지 않고 실패 종류만 돌려준다 — 화면은 카탈로그로 그린다',
  },
  'src/extensions/generated-shell-links.ts': {
    shellLinks: '한국어로만 제공하는 화면(/help·/pages)으로 가는 링크 이름 — 번역하지 않고 바닥글이 contentLang 으로 lang="ko" 를 단다(결정 6)',
  },
  'src/lib/auth/server-user.ts': {
    getServerUser: '서버 컴포넌트의 현재 사용자 조회 — 사용자 정보만 돌려주고 문구를 돌려주지 않는다(로그인 문서 제목의 관문 판정)',
  },
  'src/services/foundation/auth/mfaService.ts': {
    mfaService: '추가 인증 BFF 호출 — 응답을 계약으로 검증해 값만 돌려주고 문구를 돌려주지 않는다(실패는 화면이 카탈로그 키로 그린다)',
  },
  'src/services/foundation/auth/ssoService.ts': {
    ssoService: '통합로그인 BFF 호출 — 응답을 계약으로 검증해 값만 돌려주고 문구를 돌려주지 않는다(실패는 화면이 카탈로그 키로 그린다)',
  },
  'src/lib/auth/sso-bff-contract.ts': {
    MAX_PASSWORD_LENGTH: '길이 상한',
    ssoAnswerSchema: '인증 서버가 돌려준 값의 형식 — 화면 문구 없이 통과 여부만 본다',
  },
  'src/types/generated-zod.ts': {
    LoginRequestSchema: '문구를 적지 않은 생성 계약 스키마(한글은 같은 모듈의 다른 스키마) — 검증 문구는 전역 오류 맵에서 오고 수동 폼 검증이 로케일별로 바꾼다',
  },
  'src/lib/auth/mfa-bff-contract.ts': {
    MFA_CODE_PATTERN: '형식 정규식',
    MFA_RECOVERY_CODE_PATTERN: '형식 정규식',
    mfaBrowserRequests: '추가 인증 BFF 요청 URL·스펙 정의 — 화면 문구 없이 요청 계약만 제공한다(오류 문구는 화면이 카탈로그로 그린다)',
  },
  'src/app/actions/actionUtils.ts': {
    extractFieldErrors: '서버 응답에서 필드별 오류 키/코드 맵만 꺼낸다 — useAppForm 이 카탈로그로 번역한다',
    extractErrorMessage: '응답 예외 메시지 문자열을 추출하는 공통 helper — 번역 화면은 카탈로그 키($t:) 또는 원문을 분기해 그린다',
  },
  'src/app/providers.tsx': {
    default: '전역 Provider 컨텍스트/훅 진입점 — 화면 문구를 돌려주지 않고 상태·콜백만 제공한다',
  },
  'src/lib/api/menu-loader.ts': {
    getInitialMenus: 'DB 메뉴 트리 데이터 로더 — 메뉴 이름은 DB 원본이라 번역하지 않고 contentLang 으로 lang="ko" 를 단다',
  },
  'src/services/business/user/MenuService.ts': {
    menuService: '메뉴 조회 BFF 서비스 — DB 메뉴 데이터만 반환하고 고정 UI 문구를 돌려주지 않는다',
  },
  'src/app/components/layout/nav-icon-map.ts': {
    navIconForMenu: '메뉴 코드→아이콘 컴포넌트 매핑 helper — UI 문구를 반환하지 않는다',
  },
  'src/lib/navigation/search-url-state.ts': {
    SEARCH_URL_STATE: 'URL 검색 쿼리 키 상수 객체 — UI 문구를 반환하지 않는다',
    parseSearchUrlState: 'URL 검색 파라미터 파서 — 식별자/필터 값만 반환한다',
    serializeSearchQuery: 'URL 검색 파라미터 직렬화 helper — 쿼리 문자열만 생성한다',
  },
  'src/extensions/generated-notification-actions.ts': {
    notificationActions: '알림 바로가기 확장 목록 — 한국어/생성 메타 라벨은 카탈로그가 아니라 contentLang 으로 lang="ko" 를 단다',
  },
  'src/lib/api/generated-api-client.ts': {
    executeGeneratedOperation: '생성 API 연산 실행기 — HTTP 결과 데이터만 반환하고 오류 문구는 화면이 카탈로그로 그린다',
  },
  'src/types/generated-operations.ts': {
    deleteNotificationOperation: '알림 삭제 API 연산 메타 — 엔드포인트/스키마 식별자만 제공한다',
    getNotificationsOperation: '알림 목록 API 연산 메타 — 엔드포인트/스키마 식별자만 제공한다',
    getUnreadCountOperation: '미확인 알림 수 API 연산 메타 — 엔드포인트/스키마 식별자만 제공한다',
    markAllAsReadOperation: '전체 읽음 API 연산 메타 — 엔드포인트/스키마 식별자만 제공한다',
    markAsReadOperation: '단건 읽음 API 연산 메타 — 엔드포인트/스키마 식별자만 제공한다',
  },
  'src/lib/notifications/notification-reconciler.ts': {
    DEFAULT_NOTIFICATION_WINDOW_SIZE: '알림 목록 기본 창 크기 숫자 상수',
    QUIET: '알림 동기화 상태 플래그 상수',
    compareNotificationsNewestFirst: '알림 최신순 정렬 비교 함수 — 문구를 반환하지 않는다',
    deduplicateNotifications: '알림 중복 제거 순수 함수 — 문구를 반환하지 않는다',
    normalizeNotification: '알림 DTO 정규화 helper — 데이터 필드만 정리한다',
    overlayLocalChanges: '알림 낙관적 상태 병합 helper — 문구를 반환하지 않는다',
    rememberNotificationId: '최근 알림 ID 기록 helper — 문구를 반환하지 않는다',
  },
  'src/types/generated-zod/user.ts': {
    UserSelfProfileUpdateRequestSchema: '프로필 수정 생성 Zod 스키마 — useAppForm 이 로케일별 validation.* 으로 변환한다',
    PasswordChangeRequestSchema: '비밀번호 변경 생성 Zod 스키마 — useAppForm 이 로케일별 validation.* 으로 변환한다',
  },
  'src/lib/validations/password-policy.ts': {
    PASSWORD_MAX_LENGTH: '비밀번호 최대 길이 숫자 상수',
    passwordRuleSchema: '비밀번호 규칙 스키마 빌더 — 화면이 messages 인자로 카탈로그 문구를 주입한다',
  },
  'src/lib/auth/authorization-state.ts': {
    beginSessionTransition: '세션 전환 상태 동기화 helper — 플래그·라우팅만 수행하고 화면 문구를 반환하지 않는다',
    getAuthorizationRequestEpoch: '인증 요청 세대 번호(숫자·undefined)만 돌려준다 — 화면 문구를 반환하지 않는다',
    subscribeAuthorizationEpochChange: '인증 요청 세대 변경 구독/해제 helper — 화면 문구를 반환하지 않는다',
  },
  'src/extensions/generated-home-sections.ts': {
    homeSections: '홈 섹션 레지스트리 데이터 — 권한/컴포넌트 식별만 제공하고 고정 문구는 각 카드가 카탈로그로 그린다',
  },
  'src/lib/board/qna-status.ts': {
    isQnaSolved: 'Q&A 완료 여부 판정 boolean helper — 문구를 반환하지 않는다',
  },
  'src/queries/approval-home-query.ts': {
    pendingApprovalCountQuery: '결재 대기 건수 React Query 옵션 — 숫자 조회만 수행한다',
  },
  'src/services/business/memoreport/memoReportService.ts': {
    memoReportService: '메모/보고 조회 BFF 서비스 — 데이터만 반환하고 고정 UI 문구를 돌려주지 않는다',
  },
  'src/services/foundation/survey/SurveyParticipationService.ts': {
    surveyParticipationService: '설문 참여 조회 BFF 서비스 — 데이터만 반환한다',
  },
  'src/lib/date/today-ymd.ts': {
    nextKoreanMidnight: '한국 자정 시각 계산 유틸 — Date/타이머 계산만 수행한다',
  },
  'src/queries/cms-query-options.ts': {
    cmsHomeIntroQuery: 'CMS 홈 소개 React Query 옵션 — DB CMS 본문만 조회한다',
    cmsKeys: 'CMS React Query 키 팩토리 — 캐시 키 배열만 반환한다',
  },
  'src/lib/cms/document.ts': {
    cellHasContent: 'CMS 표 셀 비어 있음 판정 boolean helper',
    isInternalHref: 'CMS 내부 링크 판정 boolean helper',
    safeHref: 'CMS 링크 정제 helper — 안전한 URL 문자열만 반환한다',
  },
  'src/i18n/global-error-copy.ts': {
    globalErrorCopy: 'root global-error 전용 한국어/영어 자급 사전 선택기 — I18nProvider 밖에서 현재 로케일 문구만 돌려준다',
  },
};

function flatten(value: unknown, prefix = ''): Record<string, string> {
  if (typeof value === 'string') return { [prefix]: value };
  if (!value || typeof value !== 'object') throw new Error(`카탈로그 값이 문자열·객체가 아니다: ${prefix}`);
  return Object.entries(value as Record<string, unknown>)
    .reduce<Record<string, string>>((all, [key, child]) => ({ ...all, ...flatten(child, prefix ? `${prefix}.${key}` : key) }), {});
}

function parse(file: string): ts.SourceFile {
  const text = fs.readFileSync(path.join(FRONTEND, file), 'utf8');
  const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.ts$/.test(file) ? ts.ScriptKind.TS : /\.jsx$/.test(file) ? ts.ScriptKind.JSX : ts.ScriptKind.JS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

/** 한글(완성형 음절과 자모). */
const HANGUL = /\p{Script=Hangul}/u;

/** 파일의 주석·정규식 밖 문자열·템플릿 조각·JSX 글자 가운데 한글이 든 것. */
function hangulLiterals(file: string): string[] {
  const source = parse(file);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const literal = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node)
      || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node);
    if (literal && HANGUL.test(node.text)) {
      found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.text.trim().slice(0, 40)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function resolveLocalImport(from: string, specifier: string): string | undefined {
  let base: string;
  if (specifier.startsWith('@/')) base = path.join(FRONTEND, 'src', specifier.slice(2));
  else if (specifier.startsWith('.')) base = path.resolve(path.dirname(path.join(FRONTEND, from)), specifier);
  else return undefined;
  const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
  for (const candidate of [base, ...extensions.map((extension) => `${base}${extension}`), ...extensions.map((extension) => path.join(base, `index${extension}`))]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return path.relative(FRONTEND, candidate).split(path.sep).join('/');
  }
  throw new Error(`${from}: 가져온 모듈을 찾지 못했다 — ${specifier}`);
}

/** 스크립트 모듈(TS·JS — 프로젝트는 allowJs 다). JSON·CSS·그림은 문구 모듈이 아니다. */
const isSourceModule = (file: string | undefined): file is string => !!file && /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(file);

/** 식 안에서 쓰인 식별자(속성 이름 제외). */
function identifiersIn(node: ts.Node): string[] {
  const found: string[] = [];
  const visit = (child: ts.Node) => {
    // 값을 가리키는 식별자만 — 속성 접근의 이름(ns.label 의 label), 객체 리터럴의 키({ label: … }), 선언되는 이름은 빼고, 단축
    //   속성({ label })은 변수를 가리키므로 넣는다.
    const parent = child.parent;
    const namePosition = (ts.isPropertyAccessExpression(parent) && parent.name === child)
      || ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent)
        || ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)) && parent.name === child);
    if (ts.isIdentifier(child) && !namePosition) found.push(child.text);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/**
 * 모듈이 다른 지역 모듈의 값을 그대로 내보내는 곳 — `export … from`, 가져온 이름의 `export { 이름 }`·`export default 식`·
 * `export const X = 식`(식이 가져온 이름·네임스페이스 멤버를 쓰면). 한글 문구를 가진 모듈을 한 번 거쳐 내보내면 거친 모듈에는 한글
 * 글자가 없다(Codex 2·3차 검토 반례). 타입만 다시 내보내는 항목은 화면에 닿지 않아 따라가지 않는다.
 */
function reexportSources(file: string): string[] {
  const source = parse(file);
  const imported = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.importClause?.isTypeOnly) continue;
    const target = resolveLocalImport(file, statement.moduleSpecifier.text);
    if (!isSourceModule(target)) continue;
    const clause = statement.importClause;
    if (clause?.name) imported.set(clause.name.text, target);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) imported.set(bindings.name.text, target);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) if (!element.isTypeOnly) imported.set(element.name.text, target);
    }
  }
  // 최상위 지역 상수가 가져온 이름을 쓰면 그 출처를 기억한다 — `const label = ns.label; export { label }` 처럼 나눠 내보내도 따라간다.
  const localOrigins = new Map<string, Set<string>>();
  const originsOf = (expression: ts.Node): Set<string> => {
    const origins = new Set<string>();
    for (const name of identifiersIn(expression)) {
      const origin = imported.get(name);
      if (origin) origins.add(origin);
      for (const local of localOrigins.get(name) ?? []) origins.add(local);
    }
    return origins;
  };
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) localOrigins.set(declaration.name.text, originsOf(declaration.initializer));
    }
  }
  const sources = new Set<string>();
  const follow = (expression: ts.Node) => {
    for (const origin of originsOf(expression)) sources.add(origin);
  };
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      const clause = statement.exportClause;
      const valueElements = clause && ts.isNamedExports(clause) ? clause.elements.filter((element) => !element.isTypeOnly) : undefined;
      if (statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
        const target = resolveLocalImport(file, statement.moduleSpecifier.text);
        if (isSourceModule(target) && (valueElements === undefined || valueElements.length > 0)) sources.add(target);
      } else if (valueElements) {
        for (const element of valueElements) follow(element.propertyName ?? element.name);
      }
    }
    if (ts.isExportAssignment(statement)) follow(statement.expression);
    if (ts.isVariableStatement(statement) && statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      for (const declaration of statement.declarationList.declarations) if (declaration.initializer) follow(declaration.initializer);
    }
  }
  return [...sources];
}

/** 이 모듈이나 이 모듈이 그대로 내보내는 모듈(재수출을 따라)에 한글 문구가 있는가. */
function koreanBearing(file: string, seen = new Set<string>()): boolean {
  if (seen.has(file)) return false;
  seen.add(file);
  return hangulLiterals(file).length > 0 || reexportSources(file).some((origin) => koreanBearing(origin, seen));
}

/**
 * 번역 화면 파일이 JSX 글자로 그리는 사이트 정체(`{SITE_IDENTITY.키}`)는 감싼 요소가 `lang={contentLang(SITE_IDENTITY.키)}` 를 단다
 * (결정 6) — 도입 기관이 로고 표기·이름을 한글로 바꿔도 영어 화면에서 표지 없는 한글이 생기지 않는다.
 */
function unmarkedIdentity(file: string): string[] {
  const source = parse(file);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxExpression(node) && node.expression && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'SITE_IDENTITY' && ts.isJsxElement(node.parent)) {
      const key = node.expression.name.text;
      const lang = node.parent.openingElement.attributes.properties.find((attribute) => ts.isJsxAttribute(attribute) && attribute.name.getText(source) === 'lang');
      const marked = lang && ts.isJsxAttribute(lang) && lang.initializer?.getText(source).replace(/\s/g, '') === `{contentLang(SITE_IDENTITY.${key})}`;
      if (!marked) found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} SITE_IDENTITY.${key}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** 번역 화면 파일이 값으로 가져오는 지역 모듈과 그 이름(타입 전용 가져오기는 화면에 닿지 않아 뺀다). */
function valueImports(file: string): { module: string; names: string[] }[] {
  return parse(file).statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return [];
    const clause = statement.importClause;
    if (clause?.isTypeOnly) return [];
    const target = resolveLocalImport(file, statement.moduleSpecifier.text);
    if (!target || target.endsWith('.json') || target.endsWith('.css')) return [];
    const names: string[] = [];
    if (clause?.name) names.push('default');
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) names.push('*');
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) if (!element.isTypeOnly) names.push((element.propertyName ?? element.name).text);
    }
    return [{ module: target, names }];
  });
}

describe('i18n 카탈로그 완결성 (ADR-0063)', () => {
  const koKeys = flatten(ko);
  const enKeys = flatten(en);
  const surfaceFiles = new Set(
    TRANSLATED_SURFACES.flatMap((surface) => keepInProjection(surface.files, (file) => `frontend/${file}`)),
  );

  it('한국어·영어 카탈로그는 같은 키를 갖고 빈 문구가 없다', () => {
    expect(Object.keys(enKeys).sort()).toEqual(Object.keys(koKeys).sort());
    expect(Object.entries({ ...koKeys }).filter(([, value]) => value.trim() === '').map(([key]) => `ko:${key}`)).toEqual([]);
    expect(Object.entries({ ...enKeys }).filter(([, value]) => value.trim() === '').map(([key]) => `en:${key}`)).toEqual([]);
  });

  it('영어 카탈로그에 한글 문장이 남지 않는다 — 언어 이름(endonym)만 예외다', () => {
    const endonyms = new Set(['locale.ko']);
    expect(Object.entries(enKeys).filter(([key, value]) => !endonyms.has(key) && HANGUL.test(value)).map(([key]) => key)).toEqual([]);
  });

  it('번역 원장의 화면은 실제 경로이고 정확히 그 경로만이며, 그 파일은 고정 문구를 모두 카탈로그에서 그린다', () => {
    expect(TRANSLATED_SURFACES.length).toBeGreaterThan(0);
    for (const surface of TRANSLATED_SURFACES) {
      expect(missingOutsideLedger(surface.files.map((file) => `frontend/${file}`))).toEqual([]);
      for (const route of surface.routes) {
        expect(fs.existsSync(path.join(FRONTEND, 'src', 'app', ...route.split('/').filter(Boolean), 'page.tsx')), `${surface.id}: ${route}`).toBe(true);
        expect(isTranslatedRoute(route)).toBe(true);
        expect(isTranslatedRoute(route === '/' ? '//' : `${route}/`)).toBe(true);
        expect(isTranslatedRoute(route === '/' ? '/child' : `${route}/child`), '아래 경로를 저절로 번역 화면으로 보지 않는다').toBe(false);
      }
      for (const file of keepInProjection(surface.files, (f) => `frontend/${f}`)) {
        expect(fs.existsSync(path.join(FRONTEND, file)), `${surface.id}: ${file}`).toBe(true);
      }
    }
    const leftovers = [...surfaceFiles].flatMap(hangulLiterals);
    expect(leftovers, '번역을 마친 화면 파일에 한글 고정 문구가 남았다 — 카탈로그로 옮긴다').toEqual([]);
    expect(isTranslatedRoute('/loginx')).toBe(false);
    expect(isTranslatedRoute(null)).toBe(false);
    expect(effectiveLocale('en', null), '경로를 모르면 한국어로 그린다').toBe('ko');
  });

  it('번역 화면 파일은 한글 문구를 가진 다른 모듈에서 화면에 닿지 않는 이름만 가져온다', () => {
    const violations: string[] = [];
    const used = new Map<string, Set<string>>();
    for (const file of surfaceFiles) {
      for (const { module, names } of valueImports(file)) {
        for (const name of names) used.set(module, (used.get(module) ?? new Set()).add(name));
        if (surfaceFiles.has(module) || !isSourceModule(module) || !koreanBearing(module)) continue;
        const allowed = LANGUAGE_NEUTRAL_IMPORTS[module] ?? {};
        for (const name of names) if (!(name in allowed)) violations.push(`${file} → ${module}#${name}`);
      }
    }
    expect(violations, '한글 문구를 가진 모듈에서 허용 목록 밖의 이름을 가져왔다 — 그 문구를 카탈로그로 옮기거나 화면에 닿지 않음을 확인해 적는다').toEqual([]);
    // 허용 목록이 낡지 않게 — 번역 화면 파일이 더는 가져오지 않는 항목은 걷는다. 가져오기만 본다: 기능을 뺀 생성물에서는 같은
    //   모듈에 한글이 없어질 수 있다(빈 바닥글 링크 목록) — 그때도 항목은 낡지 않았다(Codex 4차 검토, 생성물 투영에서 붉었다).
    //   투영으로 일부 파일이 빠진 생성물에서는 미사용처럼 보일 수 있으므로 원본 저장소에서만 낡은 항목을 검사한다.
    if (projectionRemovedFiles().size === 0) {
      const stale = Object.entries(LANGUAGE_NEUTRAL_IMPORTS).flatMap(([module, names]) =>
        Object.keys(names).filter((name) => !used.get(module)?.has(name)).map((name) => `${module}#${name}`));
      expect(stale).toEqual([]);
    }
  });

  it('번역 화면 파일이 글자로 그리는 사이트 정체는 내용 언어 표지를 단다', () => {
    const scanned = [...surfaceFiles].filter((file) => fs.readFileSync(path.join(FRONTEND, file), 'utf8').includes('{SITE_IDENTITY.'));
    expect(scanned.length, '사이트 정체를 그리는 번역 화면 파일이 없다 — 검사가 빈다').toBeGreaterThan(0);
    expect(scanned.flatMap(unmarkedIdentity)).toEqual([]);
  });

  it('proxy 는 레이아웃이 읽는 요청 경로 헤더를 문서 요청마다 덮어 싣는다', () => {
    const proxy = fs.readFileSync(path.join(FRONTEND, 'src', 'proxy.ts'), 'utf8');
    expect(proxy).toContain('requestHeaders.set(REQUEST_PATHNAME_HEADER, pathname);');
    expect(REQUEST_PATHNAME_HEADER).toBe('x-app-pathname');
  });
});
