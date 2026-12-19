---
audience: admin
workflow: admin-community-manage
title: 커뮤니티 개설·수정·폐쇄 및 회원 승인 관리
order: 290
routes:
  - /admin/help
  - /admin/community
  - /admin/community/boards
  - /admin/community/[id]
tabs:
  - COMMUNITY
---

## 1. 업무 개요 및 적용 범위

이 안내는 관리자가 지식 허브 `커뮤니티` 탭(`/admin/help?tab=COMMUNITY`)의 **커뮤니티 관리** 대화상자에서 커뮤니티를 개설·수정·폐쇄(논리 삭제)·재오픈하고, 템플릿 원장을 연결하며, 가입 신청 승인·반려·회원 탈퇴 처리를 수행하는 절차를 설명합니다.

- **대상 사용자**: 커뮤니티·콘텐츠 운영 관리자(`ROLE_ADMIN`, `ROLE_SYSTEM`)
- **적용 구성**: `커뮤니티(community)` 선택 모듈(`template` 선택 연동)
- **선행 조건**: `COMMUNITY_READ_ALL`, `COMMUNITY_CREATE_ALL`, `COMMUNITY_UPDATE_ALL`, `COMMUNITY_DELETE_ALL`, `COMMUNITY_APPROVE`, `COMMUNITY_REJECT`, 템플릿 연결 조회 시 `TEMPLATE_READ`

## 2. 메뉴 및 화면 진입

| 진입 경로 | 설명 |
|---|---|
| `소통·지식 → 커뮤니티` (`/admin/help?tab=COMMUNITY`) → **커뮤니티 관리** | 관리자 커뮤니티 관리 대화상자 오픈 |
| `/admin/community`, `/admin/community/boards` | `/admin/help?tab=COMMUNITY`로 리다이렉트되는 별칭 |
| `/admin/community/[id]` | `/cop/cmy/selectCommunityDetail/[id]`로 리다이렉트되는 별칭 |

## 3. 업무 흐름 및 상태

| 현재 상태 | 가능한 동작 | 수행 주체/권한 | 전환 후 상태 | 주요 제약 |
|---|---|---|---|---|
| 신규 개설 | `커뮤니티 등록` | `COMMUNITY_CREATE_ALL` | `사용`(`useYn='Y'`) | 개설자는 자동으로 승인 회원(`P`)이자 운영자(`mngrYn='Y'`)로 등록됩니다. |
| `사용` | `수정 저장` / `폐쇄` | `COMMUNITY_UPDATE_ALL` / `DELETE_ALL` | 수정(`version` `+1`) / `사용 안 함`(`useYn='N'`) | 폐쇄는 **논리 삭제**이며 회원·게시글·템플릿 참조는 보존됩니다. |
| `사용 안 함`(폐쇄) | `수정`에서 `사용`으로 변경 | `COMMUNITY_UPDATE_ALL` | 재오픈(`useYn='Y'`) | 폐쇄 중에는 가입 승인 불가(409 `C014`), 반려는 허용됩니다. |
| 가입 신청(`REQUESTED`) | `승인` / `반려` | `COMMUNITY_APPROVE` / `REJECT` | `APPROVED` / 신청 행 삭제 | 폐쇄 상태에서는 `승인` 버튼이 숨겨집니다. |
| 승인 회원(`APPROVED`) | `탈퇴 처리` | `COMMUNITY_UPDATE_ALL` | `WITHDRAWN`(`mngrYn='N'`) | — |

## 4. 화면 구성 및 기능

### 4.1 커뮤니티 관리 대화상자 (`CommunityManageDialog`)

<!-- shot: community-admin-manage-dialog -->

**그림 CMN-4. 커뮤니티 관리 대화상자**

| 번호 | 화면 요소 | 동작 및 설명 | 노출 조건 |
|---|---|---|---|
| ① | 등록된 커뮤니티 목록 | `사용`/`사용 안 함` 상태 배지, `가입 신청 N` 배지, `회원 관리`·`수정`·`폐쇄` 아이콘 버튼을 표시합니다. | `COMMUNITY_READ_ALL` |
| ② | 새 커뮤니티 / 수정 폼 | `커뮤니티 이름`(필수, 300자), `소개`(선택, 4,000자), `템플릿`(활성 원장만 선택), `사용 여부`(수정 시만)를 입력합니다. | 등록/수정 권한 보유 시 |
| ③ | 등록·저장 버튼 | `커뮤니티 등록` 또는 `수정 취소` + `수정 저장`을 실행합니다. | 등록/수정 권한 보유 시 |

템플릿 선택 목록이 `50`건을 초과하면 `템플릿 이름 또는 ID 검색`과 이전·다음 페이지 버튼이 자동으로 나타납니다.

### 4.2 회원 관리 하위 패널 (`CommunityMembersPanel`)

<!-- shot: community-admin-members-panel -->

**그림 CMN-5. 커뮤니티 관리 — 회원 관리 패널**

`가입 신청`(기본 `REQUESTED`), `회원`(`APPROVED`), `탈퇴`(`WITHDRAWN`), `전체`(`ALL`) 상태 필터를 제공하며, 행마다 **승인**·**반려**·**탈퇴 처리** 버튼이 표시됩니다.

## 5. 단계별 업무 수행

1. **관리 창 열기**: `/admin/help?tab=COMMUNITY`에서 **커뮤니티 관리** 버튼을 누릅니다.
2. **개설·수정**: 우측/하단 폼에 **커뮤니티 이름**, **소개**, 필요 시 **템플릿**을 입력하고 **커뮤니티 등록**을 누릅니다. 기존 항목을 폐쇄 해제할 때는 **수정**에서 `사용 여부`를 `사용`으로 바꿔 저장합니다.
3. **회원 승인·반려**: 목록의 **회원 관리** 아이콘을 눌러 `가입 신청` 탭에서 **승인** 또는 **반려**를 실행합니다.
4. **폐쇄**: 더 이상 운영하지 않는 커뮤니티는 **폐쇄** 아이콘을 눌러 논리 폐쇄합니다.

## 6. 입력 및 업무 제약

| 항목명 | 필수 | 형식·길이 | 기본값 | 수정 가능 조건 | 오류 메시지 | 해결 방법 |
|---|---|---|---|---|---|---|
| 커뮤니티 이름(`cmntyNm`) | 필수 | `1~300자` | 빈 값 | 생성·수정 | 커뮤니티 이름을 입력하세요. | 공백 없이 1~300자로 입력해 주세요. |
| 소개(`cmntyIntroCn`) | 선택 | 최대 `4,000자` | 빈 값 | 생성·수정 | — | 4,000자 이내로 입력해 주세요. |
| 템플릿(`tmpltId`) | 선택 | 사용 중(`Y`) 원장 | `템플릿 없음` | 새 선택은 활성만 | 비활성/없는 템플릿(400) | 기존 선택이 비활성화됐으면 `(기존 선택 유지·사용 상태 확인 필요)` 상태로 유지할 수 있습니다. |
| 사용 여부(`useYn`) | 수정 시 필수 | `Y` / `N` | 생성 시 `Y` 고정 | 수정 시 | — | 폐쇄를 풀 때 `사용`으로 변경해 주세요. |

- **[폐쇄 제약 / 제품 고정]** `사용 안 함(폐쇄)` 커뮤니티는 가입 신청 승인이 409(`C014`)로 거부되며, 반려는 허용됩니다.
- **[API 상태 파라미터 차이 / 제품 참고]** 관리 API(`/admin/content/community/{sn}/members?status=`)는 `REQUESTED`/`APPROVED`/`WITHDRAWN` 열거형을, 운영자 API(`/communities/{sn}/operator/members?status=`)는 `A`/`P`/`W` 코드를 받습니다.

## 7. 처리 결과 및 후속 업무

- 폐쇄된 커뮤니티도 `tb_cmnty_info.tmplt_id` 참조를 유지하므로, 해당 템플릿을 삭제하려면 먼저 참조를 해제해야 합니다.
- 관리자는 마지막 운영자인 상태에서도 본인 탈퇴가 허용되어 운영자 0명이 될 수 있으므로 사전에 다른 운영자를 지정해 주세요.

## 8. 문제 해결 및 알려진 한계

### 8.1 자주 발생하는 오류 및 복구 방법

| 증상 | 원인 | 입력값 보존 | 재시도 가능 | 사용자 조치 | 관리자 문의 |
|---|---|---|---|---|---|
| 템플릿 선택지에 `템플릿 없음`만 표시 | `TEMPLATE_READ` 미보유로 `/template-options` 403 무음 실패 | — | 권한 부여 후 가능 | `TEMPLATE_READ` 권한 배정을 확인해 주세요. | 권한 관리자 |
| 승인 실패(409) | 커뮤니티가 폐쇄(`useYn='N'`)됨 | — | 재오픈 후 가능 | 수정에서 `사용`으로 변경한 뒤 승인하거나 반려해 주세요. | — |
| 템플릿 목록 변경이 안 보임 | `community-template-options` 5분 캐시 | — | 새로고침 후 가능 | 창을 닫고 페이지를 새로고침해 주세요. | — |

### 8.2 메뉴나 버튼이 안 보일 때

| 상황 | 확인 항목 |
|---|---|
| `커뮤니티 관리` 버튼이 없음 | `COMMUNITY_READ_ALL` 권한이 필요합니다. |
| 회원 패널에 `운영자 지정` 버튼이 없음 | 현재 관리 모달 UI에는 운영자 배지·지정/해제 버튼이 없습니다(아래 8.3절). |

### 8.3 알려진 한계

- 백엔드(`PUT /api/v1/communities/{cmntySn}/operator/members/{userId}/manager`)는 `COMMUNITY_UPDATE_ALL` 관리자의 운영자 지정을 지원하지만, **관리자 모달(`CommunityMembersPanel.tsx`)에는 `운영자` 배지와 지정/해제 UI가 없습니다**.
- `COMMUNITY_*` 권한만 있고 `TEMPLATE_READ`가 없는 관리자는 `/template-options` 403이 화면에 오류로 드러나지 않고 `템플릿 없음`만 표시됩니다.
- 승인-폐쇄 경합 시 관리자는 `409 C014`, 운영자는 `OptimisticLockingFailureException`으로 서로 다른 예외 형식을 반환합니다.
