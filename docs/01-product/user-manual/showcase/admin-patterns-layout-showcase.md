---
audience: admin
workflow: admin-patterns-layout-showcase
title: 업무 화면 패턴 갤러리 및 화면 구성 예제(시연 전용)
order: 520
routes:
  - /admin/patterns
  - /admin/system/layout
---

## 1. 업무 개요 및 적용 범위

이 안내는 `demo` 프리셋 전용 참조·시연 모듈(`showcase`)이 제공하는 **업무 화면 패턴 갤러리**(`/admin/patterns`)와 **시스템 테마 및 디자인 토큰 제어**(`/admin/system/layout`)의 동작과 제약을 설명합니다.

- **대상 사용자**: `OPS_READ`(`/admin/patterns`) 또는 `MENU_READ`(`/admin/system/layout`) 권한 관리자(`ROLE_ADMIN`, `ROLE_SYSTEM`)
- **적용 구성**: **`demo` 프리셋 전용**(`showcase`, 프런트엔드 전용 — DB 표·백엔드 API 없음). `collaboration`·`core`·`survey`·`approval` 프리셋에서는 제외됩니다.
- **중요 안내**: 두 화면 모두 **서버 DB에 데이터를 저장하지 않습니다**. 패턴 갤러리는 정적 표본 데이터를, 디자인 토큰 제어는 현재 브라우저의 `localStorage`(`hub-theme-config`)만 사용합니다.

## 2. 메뉴 및 화면 진입

| 메뉴 상태 | URL | 진입 권한 | 설명 |
|---|---|---|---|
| 미등록(`not-menued`) | `/admin/patterns` | `OPS_READ` | A1 조회형, A2+A3 마스터-디테일 인라인 편집, A7 현황+원본 표 정적 표본 |
| 비활성(`9010300`, `use_yn='N'`) | `/admin/system/layout` | `MENU_READ` | 곡률·브랜드 색상 토큰 로컬 미리보기 및 시뮬레이터 |

사이드바 메뉴에 노출되지 않으므로 **직접 URL**로 진입해야 합니다. 권한 없이 접근하면 `/?auth_error=unauthorized`로 리다이렉트됩니다.

## 3. 업무 흐름 및 상태

| 화면 | 데이터 출처 | 저장소 / 범위 | 다크 모드 동작 |
|---|---|---|---|
| `/admin/patterns` | TSX 내 정적 표본(`12건`/`6그룹`/`5부서`) | 메모리 상태(`localStorage`에는 필터 열림 상태만 저장) | 기본 토큰 추종 |
| `/admin/system/layout` | 브라우저 `localStorage` | 키 `hub-theme-config` (**현재 브라우저·기기 한정**) | **색상 토큰은 적용·복원하지 않고 곡률 토큰만 반영** |

## 4. 화면 구성 및 기능

### 4.1 업무 화면 패턴 갤러리 (`/admin/patterns`)

<!-- shot: show-patterns-overview -->

**그림 SHW-1. 업무 화면 패턴 갤러리 전체 화면**

- 상단에 **`정적 표본 데이터로 동작하는 참조 화면`** 안내문이 표시되며 A1 `업무 요청 목록`, A2+A3 `코드 그룹 관리`, A7 `부서별 요청 처리 현황` 3개 섹션이 세로로 배치됩니다.
- A1 목록은 페이지당 `10/20/50`건, 현재 페이지 클라이언트 정렬(`totalPages > 1`일 때 안내 표시)을 제공합니다.

<!-- shot: show-patterns-a2-editing -->

**그림 SHW-2. A2+A3 코드 그룹 관리 — 인라인 편집 및 미저장 전환 경고**

`COM001`~`COM006` 항목을 `↑`/`↓`로 이동하며 상세 인라인 폼(`Ctrl/Cmd+S` 저장, `Esc` 취소)을 확인합니다. 저장하지 않은 채 다른 항목을 고르면 `"저장하지 않은 변경이 있습니다. 다른 항목으로 옮기면 변경이 사라집니다."` 경고가 열립니다.

<!-- shot: show-patterns-a7-report -->

**그림 SHW-3. A7 부서별 요청 처리 현황(요약·막대·원본 데이터)**

`부서` 키워드 필터에 따라 `접수`·`처리`·`기한 경과` 지표, 가로 막대 차트, 원본 표가 함께 갱신됩니다(`집계 기준: 2026-08-16 ~ 2026-08-21 접수분, 정적 표본`).

### 4.2 시스템 테마 및 디자인 토큰 제어 (`/admin/system/layout`)

<!-- shot: show-layout-default -->

**그림 SHW-4. 디자인 토큰 제어 기본 화면**

<!-- shot: show-layout-preview-modified -->

**그림 SHW-5. 곡률·색상 조정 미리보기(이 브라우저에 적용 전)**

좌측에서 `기준 곡률`(`0~1.5rem`, `0.05` 단위, 기본 `0.5rem`), `브랜드 색상` 프리셋 4종(`#0050ff`, `#10b981`, `#f43f5e`, `#8b5cf6`) 또는 색상 선택기를 바꾸면 우측 **실시간 시뮬레이터**에만 먼저 반영됩니다. **이 브라우저에 적용**을 눌러야 `localStorage`에 저장되고, **기본값 복원**으로 초기화합니다.

## 5. 단계별 업무 수행

1. **패턴 참조**: `/admin/patterns`에 접속해 A1 검색/정렬, A2+A3 인라인 편집·키보드 단축키, A7 집계 연동 방식을 확인합니다.
2. **로컬 토큰 시연**: `/admin/system/layout`에서 곡률과 색상을 조정해 시뮬레이터 결과를 확인한 뒤 **이 브라우저에 적용**으로 시험하고, 종료 시 **기본값 복원**으로 되돌립니다.

## 6. 입력 및 업무 제약

| 항목명 | 범위·형식 | 기본값 | 저장 위치 | 비고 |
|---|---|---|---|---|
| `기준 곡률` | `0 ~ 1.5rem` (`step 0.05`) | `0.5rem` | `hub-theme-config` | 섹션 `×2`, 아이템 `×1` 자동 계산 |
| `브랜드 색상` | HEX 색상값 | `#0050ff` | `hub-theme-config` | 다크 모드에서는 적용·복원 시 생략 |

- 두 화면 모두 `NODE_ENV` 또는 런타임 환경 가드가 없으므로 `demo` 프리셋 프로덕션 빌드에서도 권한만 있으면 직접 URL로 열립니다.

## 7. 처리 결과 및 후속 업무

- 실제 전사 테마나 디자인 토큰을 바꾸려면 소스 디자인 시스템 토큰 정의 파일을 수정해 배포해야 합니다.

## 8. 문제 해결 및 알려진 한계

### 8.1 자주 발생하는 오류 및 복구 방법

| 증상 | 원인 | 입력값 보존 | 재시도 가능 | 사용자 조치 | 관리자 문의 |
|---|---|---|---|---|---|
| `/?auth_error=unauthorized` 리다이렉트 | `OPS_READ` 또는 `MENU_READ` 미보유 | — | — | 권한 배정을 확인해 주세요. | 권한 관리자 |
| 다크 모드에서 색상 변경이 안 보임 | 다크 대비 보호 정책(곡률만 반영) | 저장됨 | — | 라이트 모드에서 확인하거나 **기본값 복원**을 이용해 주세요. | — |
| `krds-aligned`에서 새로고침 시 `#0050ff` 복귀 | 기본값 하드코딩 불일치 | — | — | 커스텀 색상을 선택해 적용해 주세요. | 프런트엔드 담당 |

### 8.2 메뉴나 버튼이 안 보일 때

| 상황 | 확인 항목 |
|---|---|
| 사이드바에 두 화면이 보이지 않음 | `/admin/patterns`는 `not-menued`, `/admin/system/layout`(`9010300`)은 `use_yn='N'` 비활성 상태입니다. 직접 URL로 접속해 주세요. |

### 8.3 알려진 한계

- `config/modules/showcase.json:29`의 `owns.permissionDomains`가 퇴역한 `["WORKFLOW"]`(ADR-0049)로 기재돼 실제 페이지 권한(`OPS_READ`·`MENU_READ`)과 무관합니다.
- `layout-theme.ts` 기본 색상이 `#0050ff`로 하드코딩돼 `BRAND_THEME=krds-aligned`(`#256EF4`) 환경에서 적용 후 새로고침 시 조용히 `#256EF4`로 되돌아갑니다.
- `/admin/system/layout`은 `h1→h3` 헤딩 건너뛰기, 슬라이더 `aria-label` WCAG 2.5.3 불일치, 시뮬레이터 카드 `border` 폭 클래스 누락, `0.5rem`/`1.00rem` 표기 불일치, 미사용 `layoutMode`·`sidebarWidth` 필드를 포함합니다.
- `config/ui-navigation-disposition-proposal.json:3128`에 퇴역 경로(`reusable-base-profiles.json`)가 남아 있으며, `/admin/patterns`의 `표본 초기화`/`초기화`는 `pageSize`를 되돌리지 않고 `상태` select는 즉시 반영·`검색어`는 `조회`/Enter 시 반영됩니다.
