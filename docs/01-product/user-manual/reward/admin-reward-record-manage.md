---
audience: admin
workflow: admin-reward-record-manage
title: 포상 기록 관리
order: 500
routes:
  - /admin/operation/rewards
---

## 1. 업무 개요 및 적용 범위

이 안내는 관리자가 **포상 기록 관리**(`/admin/operation/rewards`)에서 조직 내 성과·공헌 포상 기록을 조회·등록·수정·삭제하는 절차를 설명합니다.

- **대상 사용자**: `REWARD_*` 권한 관리자(`ROLE_ADMIN`, `ROLE_SYSTEM`)
- **적용 구성**: `포상 기록(reward)` 선택 모듈(**포상 기록 관리 전용** — 마일리지/포인트, 상벌/징계, 결재 워크플로우 없음)
- **선행 조건**: `REWARD_READ`, `REWARD_CREATE`, `REWARD_UPDATE`, `REWARD_DELETE`(+ `*_ALL`).

## 2. 메뉴 및 화면 진입

| 메뉴 경로 | URL | 설명 |
|---|---|---|
| `관리 센터 > 업무 지원 > 포상 기록 관리` | `/admin/operation/rewards` | 포상 명칭 검색, 포상 기록 등록·수정·삭제 |

## 3. 업무 흐름 및 상태

| 작업 | 권한 / 규칙 | API | 삭제·잠금 |
|---|---|---|---|
| 목록 조회 | `REWARD_READ` | `GET /api/v1/admin/operation/rewards` (`200`) | 단건 `GET` API 없음. `crtDt DESC, rwrdSn DESC` 정렬 |
| 등록 | `REWARD_CREATE` | `POST /api/v1/admin/operation/rewards` (`201`) | 수상자(`rwardwnrId`, `esntlId`)가 활성 계정(`userSttsCd='P'`)이어야 함 |
| 수정 | 작성자 / `REWARD_UPDATE_ALL` | `PUT /api/v1/admin/operation/rewards/{rwrdSn}` (`200`) | 수상자를 바꿀 때만 활성 여부 확인(퇴사자 기존 기록 편집 가능), `version` 낙관적 잠금(`409 C013`) |
| 삭제 | 작성자 / `REWARD_DELETE_ALL` | `DELETE /api/v1/admin/operation/rewards/{rwrdSn}` (`200`) | **물리 삭제** + 미참조 첨부 해제 |

## 4. 화면 구성 및 기능

### 4.1 포상 기록 목록

<!-- shot: rwd-admin-list -->

**그림 RW-1. 포상 기록 관리 목록 화면**

| 번호 | 화면 요소 | 동작 및 설명 | 노출 조건 |
|---|---|---|---|
| ① | `포상 명칭` 필터 | 포상 명칭 부분 일치 검색(`Enter`/`조회`, **초기화**) | 항상 |
| ② | **포상 기록 등록** | 등록 모달을 엽니다. | `REWARD_CREATE` |
| ③ | 포상 기록 목록 표 | `번호`, `포상 명칭`(코드 병기), `수상자`(성명·부서·`esntlId`), `포상일자`(`yyyyMMdd`), `관리`(수정/상세·삭제) | 기본 `10`건/페이지 |

### 4.2 등록 모달 및 수상자 검색

<!-- shot: rwd-admin-create-modal -->

**그림 RW-2. 포상 기록 등록 모달**

`포상 명칭`, `수상자`(**수상자 선택**), `포상 코드`(자유 입력), `포상 일자 (8자리)`, `공적 내용`을 입력합니다. 미저장 닫기 보호(`useDirtyCloseGuard`)가 적용됩니다.

<!-- shot: rwd-admin-user-picker -->

**그림 RW-3. 수상자 검색 및 선택 모달(`UserPicker`)**

성명으로 최소 `2자` 이상 검색해 활성 수상자를 선택합니다(부재 배지·부서·고유 ID 확인 가능).

## 5. 단계별 업무 수행

1. **기록 등록**: **포상 기록 등록** → `포상 명칭`·**수상자 선택**·`포상 코드`·`포상 일자 (8자리)`·`공적 내용` 입력 → **최종 등록**.
2. **기록 수정**: 목록 행의 수정 아이콘으로 내용을 고치고 **수정 저장**을 누릅니다.
3. **기록 삭제**: 목록 행의 삭제 아이콘을 눌러 확인 창(`포상 기록 삭제`)에서 **삭제**를 누릅니다.

## 6. 입력 및 업무 제약

| 항목명 | 필수 | 형식·길이 | 기본값 | 수정 가능 조건 | 오류 메시지 | 해결 방법 |
|---|---|---|---|---|---|---|
| `포상 명칭`(`rwardNm`) | 필수 | `1~300자` | 빈 값 | 작성자 / `REWARD_UPDATE_ALL` | 공백 거부(`400`) | 앞뒤 공백 없이 입력해 주세요. |
| `수상자`(`rwardwnrId`) | 필수 | 활성 `esntlId`, `20자` 이하 | 미선택 | 동일 | 비활성 계정(`400`) | `UserPicker`에서 활성 사용자를 선택해 주세요. |
| `포상 코드`(`rwardCode`) | 필수 | 자유 입력, `1~12자` | 빈 값 | 동일 | — | 기관 기준 코드(예: `R01`)를 입력해 주세요. |
| `포상 일자`(`rwardDe`) | UI 필수 | `8자리 yyyyMMdd` | 빈 값 | 동일 | — | 하이픈 없이 `20260515` 형식으로 입력해 주세요(백엔드는 선택). |
| `공적 내용`(`pblenCn`) | UI 필수 | — | 빈 값 | 동일 | — | 공적 사유를 입력해 주세요(백엔드는 선택). |

- 구 결재 연동 컬럼(`atrzrId`, `confmYn`, `aprvDt`, `rtnRsnCn`, `ifmlAtrzSn`)은 API/화면에서 읽기 전용·미사용입니다.

## 7. 처리 결과 및 후속 업무

- 등록·수정한 포상 기록은 목록에 즉시 반영됩니다.
- 현재 화면에서는 파일 첨부 업로드·조회를 제공하지 않습니다.

## 8. 문제 해결 및 알려진 한계

### 8.1 자주 발생하는 오류 및 복구 방법

| 증상 | 원인 | 입력값 보존 | 재시도 가능 | 사용자 조치 | 관리자 문의 |
|---|---|---|---|---|---|
| `409 C013` 충돌 | 다른 관리자가 먼저 수정 | 입력 유지 | 예 | 모달을 닫고 새로고침한 뒤 다시 수정해 주세요. | — |
| 수상자 검색 결과 없음 | 1자 이하 입력 또는 이름 불일치 | — | 예 | 성명 2자 이상으로 다시 검색해 주세요. | — |

### 8.2 메뉴나 버튼이 안 보일 때

| 상황 | 확인 항목 |
|---|---|
| `포상 기록 등록`·`삭제` 버튼이 없음 | `REWARD_CREATE`/`REWARD_DELETE`(타인 작성분은 `REWARD_DELETE_ALL`) 권한을 확인해 주세요. |

### 8.3 알려진 한계

- `RewardManageClient.tsx:399`의 `<StandardDataTable>`이 `keyField="rwrdSn"`을 누락해 행 키가 배열 인덱스로 폴백됩니다.
- 백엔드는 첨부(`atchFileSn`, `clearAttachment`)를 지원하나 UI에 업로드·표시 기능이 없으며, `config/modules/reward.json`에는 제거된 결재 연동(`ifml_atrz_sn`, `requires: ["informalsanction"]`) 메타데이터가 남아 있습니다.
- `rwardNm`·`rwardCode`·`pblenCn`이 `.trim()`을 생략하며, DTO `rwardNm`에 `@NotBlank`가 누락돼 있고, 페이지 번호가 `?page=` URL에 동기화되지 않으며 브라우저 `<title>`(`포상 및 상훈 관리`)과 화면명(`포상 기록 관리`)이 다릅니다.
