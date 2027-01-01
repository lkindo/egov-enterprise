# 지속 배포 — main 병합에서 단일 서버까지

main 에 병합된 커밋을 사람 손 없이 서버 한 대(Docker Compose)에 배포하는 경로다. 기본은 꺼져 있고, 켜도 태그 릴리스
경로([release.yml](../../.github/workflows/release.yml)의 `v*` 태그)는 그대로다.

## 1. 흐름

1. PR 이 병합되면 main 에서 CI(`Java CI with Gradle`)가 돈다. 기반 설비 문제(Maven 429 등)로 실패하면 그 실행의
   실패한 잡만 다시 돌린다 — 성공하면 배포 계기가 된다. main 에서 CI 를 수동 실행(전수)해 성공해도 배포 계기가 되지만,
   그 커밋이 이미 배포돼 있으면 다시 배포하지 않는다(1.1절).
2. 그 CI 가 성공하고 그 커밋이 여전히 main 끝이면 `release.yml` 이 `workflow_run` 으로 돈다. 그새 다른 병합이
   들어왔으면 건너뛰고, 그 커밋의 CI 완료가 다시 부른다.
3. `verify` — 그 커밋의 main 포함과 필수 체크 6개 성공을 확인하고 컴파일·하네스·타입 검사를 다시 돈다. 태그 릴리스가
   보는 직전 릴리스 이후 main 이력 검사([release-main-history.mjs](../../scripts/release-main-history.mjs))는 돌지 않는다 —
   앞 커밋의 빨간 실행 하나가 이후 배포를 모두 멈추고, 풀려면 그때마다 main 에서 CI 를 수동 전수 실행해야 한다. 그래서
   push CI 가 직전 커밋과의 차이만 본 커밋도 배포된다. 앞 커밋의 실패가 그대로 남은 결함인지는 병합하는 사람이 본다.
   끝으로 마지막 배포 이후 문서만 바뀌었는지 보고, 그렇다면 4·5단계를 건너뛴다(1.1절).
4. `build-and-push` — 두 이미지를 빌드해 revision 라벨을 대조하고, 취약점 검사(Trivy)·SBOM 을 만든 뒤 GHCR 에
   `sha-<커밋>` 태그로 올리고 digest 매니페스트를 내며 `actions/attest-build-provenance` 로 각 이미지의 빌드 provenance attestation 을 레지스트리에 서명 게시한다. GitHub 릴리스는 만들지 않는다.
5. `deploy` — `production` 환경의 SSH 키로 서버에 접속해 GHCR 읽기 토큰 한 줄과 매니페스트만 표준 입력으로 보낸다.
   서버의 [수신기](../../scripts/deploy-receiver.sh)가 검증한 뒤 같은 커밋의 compose 파일로 번들 DB 를 덤프하고
   [deploy.sh](../../scripts/deploy.sh) 를 실행한다. 새 API 는 기동하면서 Flyway 마이그레이션을 적용한다.

번들 PostgreSQL에서는 이미지와 서비스 상태를 확인한 뒤 읽기 전용으로 `public`의 Flyway 최신 성공 버전(설치 순서 기준)과 `installed_on` 원래 시각(시간대 정보 없음), 실패 이력 건수, 미검증 CHECK 수를 배포 리비전과 함께 남긴다.
`node scripts/migration-release-draft.mjs <deploy_job_ID>`로 수신기의 완료 리비전과 대조한다. 관리형 DB, 과거 로그, 조회 실패, 중복·불일치 시 실측은 미확인이며 이 명령은 실패한다. 조회 실패만으로 서버를 되돌리지는 않는다.
실패 이력이나 미검증 제약이 있으면 적용 상태를 별도 확인한다. 요약은 개별 제약의 정의·최초 적용 시각·7일 관측을 증명하지 않는다([릴리스 기록](migration-release-log.md#기록-규칙)).

운영 시크릿(JWT·MFA·주민번호 키링, DB 비밀번호 등)은 서버 파일에만 있고 GitHub 에는 없다. 배포 키는 서버에서 수신기만
실행하게 묶여 있고, 수신기는 main 이력에 있는 커밋과 이 저장소 소유자의 GHCR 이미지(`egov-api`·`egov-frontend`)만
받는다. 첫 배포는 그때의 main 끝 커밋만 받고, 그 뒤로는 지금까지 배포한 가장 새 커밋보다 과거인 커밋을 건너뛴다. 그래서
키가 새도 셸을 얻거나 다른 코드·과거 버전을 올릴 수 없다. 첫 배포 잡이 도는 사이 main 에 다른 병합이 들어오면 그 잡은
실패하고, 새 main 끝 커밋의 배포가 첫 배포가 된다.

### 1.1 문서만 바뀐 병합은 배포하지 않는다

서버는 배포마다 API·프런트 컨테이너를 다시 만들고 그동안 서비스가 끊긴다(5절). 그래서 마지막으로 성공한 배포 이후 문서만
바뀐 커밋은 이미지를 만들지도 배포하지도 않는다(`verify` 의 판정 단계, [release-main-history.mjs](../../scripts/release-main-history.mjs)
`--deploy-scope`).

- 비교 기준은 그 커밋의 부모가 아니라 `production` 환경에 마지막으로 성공한 배포의 커밋이다(GitHub 배포 기록). 앞 커밋의
  배포가 건너뛰어졌으면(2단계) 그 변경은 뒤 커밋의 배포에 실려 가므로, 끝 커밋만 보면 배포되지 않은 운영 변경을 놓친다.
  가장 최근 배포 기록이 실패했거나 아직 돌고 있으면 서버가 어느 커밋에 있는지 알 수 없으므로 배포한다.
- 기준과 그 커밋의 끝 상태를 비교하지 않고, 그 사이 커밋마다 바꾼 경로를 모두 본다. 운영 변경과 그것을 되돌린 커밋이 함께
  있으면 끝 상태가 같아도 배포한다 — 그 사이의 배포가 돌고 있거나 실패했으면 서버에는 바뀐 쪽이 남아 있을 수 있다.
- 문서 전용인지는 CI 가 쓰는 분류([ci-change-scope.mjs](../../scripts/ci-change-scope.mjs)의 `docsOnly`)를 그대로 쓴다. 그
  분류의 문서 경로에 운영 이미지·compose·edge 가 읽는 파일을 넣으면 그 변경이 배포되지 않으니 넣지 않는다. AGENTS.md·
  오케스트레이션 프로토콜·헌법은 문서여도 그 분류에서 빠져 있어 배포된다.
- 배포 기록을 읽지 못하거나, 기록의 커밋이 이 커밋의 조상이 아니거나, 분류되지 않은 경로가 있으면 배포한다.
- 실행을 다시 돌리면(Re-run all jobs) 판정하지 않고 배포한다 — 문서만 바뀌어 건너뛴 커밋도 올라간다. 새 서버의 첫 배포나
  서버에서 되돌린 뒤처럼 GitHub 의 배포 기록이 서버와 어긋났을 때, main 끝 커밋의 실행을 다시 돌려 맞춘다. 그래서 문서만 바뀐
  커밋의 실행이 기반 설비 문제로 실패했다면 다시 돌리지 않는다.
- main 수동 전수 실행이 부른 실행은 그 커밋이 이미 배포돼 있으면 건너뛴다. 수동 전수 실행은 릴리스 이력의 빨간 실행을 덮으려고
  돌리는 것이라([릴리스 런북 4절](release-runbook.md#4-절차)), 같은 커밋을 다시 올려 서비스를 끊지 않는다. 배포되지 않은 변경이
  있으면 push 실행과 똑같이 판정한다. 그 커밋의 배포가 아직 돌고 있거나 실패했으면 기록을 확인하지 못한 것이라 배포하고,
  가장 최근 배포 기록이 그보다 앞 커밋이면(옛 커밋의 배포 잡을 다시 돌려 수신기가 건너뛴 기록) 그 사이의 변경을 보고
  배포한다 — 수동 전수 실행은 가장 최근 배포 기록이 main 끝 커밋이고 성공일 때 시작한다. 판정은 이 단계가 도는 시점의
  기록으로 하므로, 수동 전수 실행을 시작한 뒤에 기록이 바뀌면 다시 배포될 수 있다.
- 건너뛴 동안 서버의 가동본은 main 끝 커밋보다 뒤에 머문다 — 차이는 문서뿐이다.
- 서버에서 되돌린 뒤(4절)에는 GitHub 의 기록이 서버보다 앞선다. 그동안 문서만 바뀐 병합은 서버를 앞으로 옮기지 않고, 운영
  변경이 든 다음 병합이나 main 끝 커밋의 실행을 다시 돌리는 것이 옮긴다.

### 1.2 SSH 연결이 끊긴 배포의 판정

2026-12-20에 [직전 조사 종료](https://github.com/lkindo/egov-enterprise/actions/runs/50446565043) 이후 [50574774640](https://github.com/lkindo/egov-enterprise/actions/runs/50574774640)까지 릴리스 17개를 추가 확인했다. SSH 배포 단계가 실행된 13건은 모두 성공했다. 격리 Linux에서 [수신기 시험](../../scripts/deploy-receiver.test.mjs) 5건도 통과했다. 이 시험은 전환 실패·마이그레이션 포함 실패·edge 복구를 모의 실행하며 실제 SSH 연결은 열지 않는다.

연결 종료를 조사할 때는 다음 세 가지를 구분한다.

| 확인한 증거 | 판정과 조치 |
|---|---|
| 키 교환 중 연결 재설정 | 해당 연결은 원격 명령 실행 전 종료됐다. 해당 시각의 SSH 서비스 접속 제한 기록과 네트워크 종료 기록을 대조한다. |
| 종료 코드 255와 연결 종료 문구만 존재 | 원격 실행 여부는 미확정이다. 배포 잠금과 현재 이미지 리비전, 마지막 성공 기록을 확인할 때까지 재실행하지 않는다. |
| 서비스 전환 후 완료 기록이 없음 | 가동본과 DB 마이그레이션 적용 상태를 대조한다. 스키마가 바뀌었으면 4.1절의 복구 순서를 따른다. |

2026-12-19에 [49313603062](https://github.com/lkindo/egov-enterprise/actions/runs/49313603062)부터 [50446565043](https://github.com/lkindo/egov-enterprise/actions/runs/50446565043)까지 자동 릴리스 60개를 확인했다. 이 중 5개 실행에서 SSH 단계가 총 7회 실패했다. GitHub가 기록한 단계 시작과 종료의 차이는 0~1초였고 종료 코드는 모두 255였다. 60개에는 배포를 건너뛴 실행도 포함된다.

- [실행 50075115203](https://github.com/lkindo/egov-enterprise/actions/runs/50075115203)은 세 번 모두 실패했고, [50122284601](https://github.com/lkindo/egov-enterprise/actions/runs/50122284601)과 [50182225644](https://github.com/lkindo/egov-enterprise/actions/runs/50182225644)도 연결 종료로 실패했다.
- 12월 19일 한국시간 [12시 59분 50초](https://github.com/lkindo/egov-enterprise/actions/runs/50439694893/job/155635991339)와 [13시 46분 47초](https://github.com/lkindo/egov-enterprise/actions/runs/50444061627/job/155650287810)에 실패한 두 실행은 배포 잡만 다시 돌려 같은 리비전이 적용됐다. 두 번째 시도에서 각각 API·frontend·edge의 정상 상태와 수신기의 완료 기록을 확인했다.

7회 중 2회는 `kex_exchange_identification`과 연결 재설정, 5회는 연결 종료만 기록됐다. 수신기 완료 기록이 없는 실패에서 종료 코드만으로 어느 구간이 연결을 끊었는지, 서버가 변경됐는지 판정할 수 없다. 서버·네트워크 측 원인은 미확정이다.

재발 시 해당 잡의 시각과 단계, 마지막 성공 배포의 리비전, 수신기 완료 여부를 먼저 대조한다. 운영 담당자가 같은 시각의 SSH 서비스와 네트워크 측 종료 사유를 대조한다. 0~1초 내 종료와 완료 기록 부재만으로 재시도하지 않는다. 적용 여부가 불명확하면 서버의 현재 리비전과 상태를 먼저 확인한다. 접속 정보와 원시 로그는 공유 기록에 남기지 않는다. 기반 설비 문제로 판정했고 [문서만 바뀐 경우](#11-문서만-바뀐-병합은-배포하지-않는다)에 해당하지 않으며 아직 배포가 필요할 때만 실패한 잡을 재실행한다. 성공 여부는 수신기가 적용한 리비전과 서비스 상태로 확인한다.

## 2. 켜고 끄기

| 위치 | 이름 | 값 |
|---|---|---|
| 저장소 변수 | `CD_DEPLOY_ENABLED` | `true` 면 켜진다. 지우거나 다른 값이면 main CI 뒤에 아무것도 발행·배포하지 않는다 |
| 저장소 변수 | `BACKEND_API_URL`·`NEXT_PUBLIC_API_URL` | 프런트 이미지 빌드 인자. compose 안의 `http://api:8080/api/v1` |
| `production` 환경 시크릿 | `DEPLOY_SSH_KEY` | 배포 전용 ed25519 개인키(서버에서 수신기만 실행하게 묶은 키) |
| `production` 환경 시크릿 | `DEPLOY_SSH_TARGET` | `<배포 사용자>@<서버 주소>` |
| `production` 환경 시크릿 | `DEPLOY_SSH_KNOWN_HOSTS` | 서버 호스트 키 한 줄. `ssh-keyscan` 결과를 이미 신뢰하는 접속에서 본 지문과 대조한 뒤 넣는다 |
| `production` 환경 배포 가지 | Selected branches and tags → `main` | 다른 가지에서 돈 워크플로가 위 시크릿을 받지 못하게 한다 |
| 서버 파일 | `/opt/egov-service/deploy.hold` | 있으면 수신기가 자동 배포를 받지 않고 실패로 돌려준다(되돌리기는 받는다). 지운 뒤 그 `deploy` 잡을 다시 돌린다 |

`deploy` 잡만 다시 돌려도 서버가 이미 더 새 커밋을 배포했으면 건너뛴다. 과거로 돌리는 것은 4절의 서버 명령으로만 한다.
서버에서 되돌린 뒤 지금까지 배포한 가장 새 커밋의 `deploy` 잡을 다시 돌리면 그 커밋이 다시 올라간다 — 되돌린 가동본을
지켜야 하는 동안은 `deploy.hold` 를 둔다.
배포 잡끼리는 동시성 그룹으로 묶지 않는다. 동시에 도착하면 수신기가 잠금으로 하나씩 받는다(최대 30분 대기).

## 3. 서버 준비(한 번)

1. Docker Engine 과 compose 플러그인(시스템 경로 설치 — 수신기는 `DOCKER_CONFIG` 를 임시 디렉터리로 바꾼다), `git`·`jq`·`openssl`·`flock`·`timeout`.
2. 배포 사용자(예: `egov-deploy`)를 만들고 `docker` 그룹에 넣는다. `docker` 그룹은 root 와 같은 권한이므로 이 사용자의
   `authorized_keys` 에는 아래 묶인 키만 둔다.
3. `/opt/egov-service` 를 배포 사용자 소유로 만들고 `/opt/egov-service/src` 에 이 저장소를 `https://github.com/<소유자>/<저장소>`
   로 clone 한다. 수신기는 이 origin 의 소유자로 허용할 GHCR 이미지를 정한다.
4. `/etc/egov-service/deploy.env` 를 `root:<배포 사용자>` `0640` 으로 만든다. 한 줄에 `KEY=값` 하나이고, 값은 따옴표 없이
   글자 그대로 쓴다(셸로 실행하지 않는다 — JSON 키링도 그대로 한 줄). 필수 항목은 deploy.sh 첫 부분과
   [운영 오버레이](../../docker-compose.prod.yml)의 `:?` 항목이 정본이며, 키 형식과 생성 명령은
   [crypto-key-rotation.md](crypto-key-rotation.md)(§2 `ALGORITHM_KEY`, §7.1 주민번호 키링, §8 JWT)와
   [mfa-operations.md](mfa-operations.md) 를 따른다. 단일 서버에서 정할 값은 다음과 같다.
   - `COMPOSE_PROJECT_NAME` — 같은 서버의 다른 compose 프로젝트와 볼륨·네트워크 이름이 겹치지 않게 정한다.
   - `DB_URL=jdbc:postgresql://db:5432/egovdb` (번들 DB), `DB_USERNAME`·`DB_PASSWORD` — 번들 DB 는 첫 기동 때 이 계정으로 만들어진다. 외부 관리형 PostgreSQL 은 `DEPLOY_DB_MODE=managed` 로 두며, 수신기는 번들 DB 덤프·반복 실패 덤프 상한을 건너뛰고 `docker-compose.managed-db.yml` 을 `DEPLOY_COMPOSE_OVERLAY` 앞에 겹친다(백업·복원은 공급자 절차, 잘못된 값은 기동 전 거부).
   - `CORS_ORIGIN_1=https://<접속 주소>`
   - `MAIL_HOST` — SMTP 가 없으면 `127.0.0.1`. 기동은 되지만 메일은 나가지 않는다.
   - `AI_CHAT_*`(선택, [`.env.example`](../../.env.example)) — 매뉴얼 AI 채팅용 10개 환경변수(`AI_CHAT_ENABLED`, `AI_CHAT_RATE_LIMIT_PER_HOUR`, `AI_CHAT_BASE_URL`, `AI_CHAT_API_KEY`, `AI_CHAT_MODEL`, `AI_CHAT_TIMEOUT_MS`, `AI_CHAT_MAX_TOKENS`, `AI_CHAT_TEMPERATURE`, `AI_CHAT_THINKING`, `AI_CHAT_ALLOW_DEV_ENDPOINT_IN_PROD`). 외부로 보내는 내용과 키를 넣기 전에 확인할 것은 [ADR-0089](../02-architecture/decisions/ADR-0089-help-assistant-external-ai.md)를 본다. `AI_CHAT_API_KEY` 가 비면 외부 LLM 없이 검색 발췌(`RETRIEVAL_ONLY`) 모드로 동작하고, 키만 있고 `base-url`·`model` 중 하나가 빠지거나 `AI_CHAT_BASE_URL` 이 `https` 도 루프백 `http` 도 아니면 경고 로그 뒤 LLM 모드를 끈다. `prod` 프로필에서는 `AI_CHAT_ALLOW_DEV_ENDPOINT_IN_PROD=true` 가 없으면 `integrate.api.nvidia.com` 을 자동 비활성화한다([`OpenAiCompatibleHelpChatLlmAdapter`](../../business-app/src/main/java/nuri/business/service/help/chat/OpenAiCompatibleHelpChatLlmAdapter.java), 응답 본문 상한 256KiB·동시 호출 상한 8건). 외부 LLM 이 `AI_CHAT_TIMEOUT_MS`(기본 20초) 안에 답하지 않으면 그 API 노드는 5분 동안 부르지 않고 바로 발췌로 답한다. 채팅 화면은 25초 뒤 요청을 끊으므로 이 값은 그보다 짧게 둔다. 답이 `AI_CHAT_MAX_TOKENS`(기본 1024)에 걸리면 끝난 줄이나 문장까지만 보여 준다. 이 값을 늘리면 답하는 시간도 길어져 제한 시간에 걸릴 수 있다. Qwen 모델은 보이지 않는 생각도 이 분량을 쓰므로 생각하기를 끄고 부른다. `AI_CHAT_THINKING=true` 로 두면 이 값을 보내지 않아 모델의 기본값을 따른다. 생각하기를 다시 켤 때나 연결한 서비스가 이 값(`chat_template_kwargs`)을 거절할 때 쓴다. API 로그에 `[HelpChatLlm] call timed out` 이 5분마다 되풀이되면 접속 주소·모델 이름과 서버의 외부 접속을 확인한다.
   - `FILE_UPLOAD_ALLOW_UNSCANNED` — 검사기 없는 이미지면 `true`([upload-malware-scanning.md](upload-malware-scanning.md)).
   - `ADMIN_INITIAL_PASSWORD` — 첫 기동 때 관리자 계정에 한 번 설정된다. 보호계정이라 첫 로그인 뒤 TOTP 등록을 요구한다(`MFA_REQUIRE_PROTECTED` 기본 `true`).
   - `EDGE_HTTP_PORT=127.0.0.1:8088`, `EDGE_TRUSTED_UPSTREAM=<edge 가 보는 TLS 프록시 출발지>/32` — 아래 6번.
   - 메모리가 작은 서버는 `API_MEM_LIMIT`(힙은 그 70%)·`FRONTEND_MEM_LIMIT`·`DB_MEM_LIMIT` 를 줄인다. `EDGE_MEM_LIMIT` 는
     160MiB(edge `/tmp` 128MB + 32MiB) 아래로 내리면 `deploy.sh` 가 배포를 멈춘다 — edge 가 받는 중인 요청 본문이 그 메모리에
     들어, 상한이 `/tmp` 에 가까우면 겹친 업로드에서 edge 가 OOM 으로 종료된다([실측](deployment-topology-boundary.md#4-업로드-본문과-컨테이너-메모리)).
     1GB 서버에서는 API 기동이 스왑 탓에 8~15분 걸려 기본 상태 점검(시작 유예 45초 뒤 10초 간격으로 12번 연속 실패하면 비정상,
     약 165초)을 넘으므로, 이 파일에 `API_HEALTH_START_PERIOD=35m` 을 두고 아래 5번의 overlay 에서 api 의 `JAVA_OPTS` 로 힙을
     물리 여유에 맞춰 줄인다(예: `-XX:MaxRAMPercentage=50 -XX:+UseSerialGC -XX:TieredStopAtLevel=1`) — 큰 힙이 스왑되면 GC 가
     그것을 훑느라 기동이 더 늦어진다. overlay 에 이미 둔 `healthcheck.start_period` 는 이 변수보다 우선하며, 변수를 모르는 앞선
     릴리스로 되돌릴 수 있는 동안은 지우지 않는다. 그래도 기동 검사의 5초 질의 제한을 넘겨 API 가 한 번 재시작되면 그 배포 잡은
     실패하니, API 가 healthy 가 된 뒤 그 잡을 다시 돌린다.
5. 같은 서버의 다른 컨테이너와 컨테이너 이름·호스트 포트가 겹치면 서버에만 둔 overlay 를 `DEPLOY_COMPOSE_OVERLAY` 로
   지정한다(deploy.sh 와 수신기가 저장소 compose 뒤에 겹친다). API 컨테이너 이름(`egov-api`)은 deploy.sh 의 첨부 저장소
   검사가 찾는 이름이라 바꾸지 않는다. 예: 이미 `egov-postgres`·5432 를 쓰는 DB 가 있을 때
   ```yaml
   services:
     db:
       container_name: egov-service-postgres
       ports: !reset []
   ```

   compose 네트워크는 `172.28.0.0/24` 로 고정돼 있다(frontend 고정 주소 `172.28.0.10` 을 API 가 유일한 프록시로 믿는다).
   `docker network inspect $(docker network ls -q) --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}'` 로
   서버의 다른 네트워크와 겹치지 않는지 먼저 본다. 겹치면 overlay 에서 서브넷·게이트웨이·`ip_range`·frontend
   `ipv4_address`·`TRUSTED_PROXIES`(그 주소의 `/32`)를 함께 바꾼다.

   `DEPLOY_COMPOSE_OVERLAY` 는 파일 하나만 받는다. 관측 스택([관측 기준선](observability-baseline.md))을 지속 배포와 함께 쓰려면
   서버 overlay 와 `docker-compose.observability.yml` 의 내용을 서버의 한 overlay 파일로 합쳐 지정한다. 합친 파일은 저장소 변경을
   따라가지 않으므로, 관측 오버레이가 바뀐 병합 뒤에는 서버 파일도 다시 맞춘다.
6. TLS 종단 프록시를 edge 앞에 둔다. edge 는 평문만 받고, 운영 프로필은 로그인 쿠키를 HTTPS 전용으로 보내므로 HTTPS 없이는
   로그인할 수 없다. 예: Caddy 를 호스트 네트워크로 띄우고 Caddyfile 에 `<주소> { reverse_proxy 127.0.0.1:8088 }` 를 둔다.
   도메인이 없으면 `<IP 의 점을 대시로>.sslip.io` 로도 Let's Encrypt 인증서를 받는다. edge 는 `EDGE_TRUSTED_UPSTREAM` 이 보낸
   `X-Forwarded-For` 만 따르므로, 그 값은 edge 접근 로그에 찍히는 프록시 출발지 주소(호스트에서 게시 포트로 들어오면 보통
   compose 네트워크 게이트웨이) 하나로 둔다.
7. 수신기를 설치하고 배포 키를 묶는다.

   ```bash
   sudo install -m 755 /opt/egov-service/src/scripts/deploy-receiver.sh /usr/local/bin/egov-deploy-receiver
   # 배포 사용자의 ~/.ssh/authorized_keys 한 줄
   restrict,command="/usr/local/bin/egov-deploy-receiver" ssh-ed25519 AAAA… egov-ci-deploy
   ```

   수신기는 저장소에서 자동으로 갱신하지 않는다 — 배포 키가 자기 실행 파일을 바꿀 수 없게 하려는 것이다.
   수신기를 바꾼 커밋이 병합되면 서버에서 위 `install` 을 다시 한다.
8. 클라우드 보안 목록과 서버 방화벽에서 TCP 80·443 을 연다. 8080(API)·9090(관리)은 루프백에만 열린다.
9. 번들 DB 를 새로 만드는 첫 배포에서 API 는 기동하지 못한다 — Flyway 가 V2_99 까지 적용한 뒤 V2_100 이
   `Menu reorganization requires authorization Contract after V2_99` 로 멈춘다. 이 저장소의 전체 제품 마이그레이션은 구 인가
   테이블을 만든 뒤 운영자 승인 절차로만 걷고, 자동 리허설은 `e2e` 격리 DB 에만 열려 있기 때문이다. `deploy.hold` 를 두고
   API 를 정지한 채 `SPRING_FLYWAY_TARGET=2.99` 로 api 를 한 번 실행해 repeatable(초기 관리자 bootstrap)까지 적용한다 —
   Flyway 가 끝난 뒤 권한 전환 장벽에서 멈추는 것이 정상이다. 그다음 [권한 모델 배포 전환 절차](authorization-cutover-runbook.md)의
   백업·증거·Contract 를 거치고 hold 를 지운 뒤 실패한 배포 잡을 다시 돌린다(main 이 그새 앞서갔으면 새 끝 커밋의 배포를
   기다린다). 재사용 생성물의 DB 번들은 Contract 까지 리허설한 최종 스키마라 이 단계가 없다.

## 4. 되돌리기

수신기는 `/opt/egov-service/deploy-state.json` 한 파일에 지금 가동 중인 배포(`current`)·그 앞 가동본(`previous`)·지금까지
배포한 가장 새 커밋(`highWater`)을 남기고, 가동본과 직전 가동본의 이미지를 지우지 않는다. 기록은 배포가 성공한 뒤에만
바뀐다. 서버에서 배포 사용자로 실행한다.

자동 배포가 실패하면(deploy.sh 의 사전 검증·기동·헬스 판정 실패, 템플릿이 바뀐 edge 를 다시 만들지 못한 경우 포함) 수신기가 스스로 직전 가동본(`current`)으로 되돌린 뒤 배포를
실패로 끝낸다. 단 이번 전환에 마이그레이션(`api-server/src/main/resources/db/migration`)이 바뀌었으면 DB 가 이미 앞으로 갔을 수
있어 앱만 되돌리지 않는다 — 그때는 4.1 절대로 DB 를 먼저 되돌린다. 첫 배포는 되돌릴 가동본이 없어 실패로만 끝난다. 자동
되돌리기마저 실패했거나 마이그레이션 때문에 멈췄으면 아래 `--restore deployed` 로 맞춘다.

API 의 시작 유예는 기본 45초다. 마이그레이션이 바뀐 전환, 첫 배포, 가동본이 정상이 아닌 전환은 `deploy.sh` 가 35분으로 늘린다 —
마이그레이션 문장의 가장 긴 상한이 30분이라 그보다 길게 둔다. 더 긴 상한을 쓰는 마이그레이션을 넣으면 `deploy.sh` 의 값도 함께
늘린다. 유예는 상한일 뿐이라 API 가 정상이 되면 바로 다음 단계로 가고, 마이그레이션이 실패해 API 가 종료되면 곧 실패로 끝난다.
`deploy.env` 에 `API_HEALTH_START_PERIOD` 를 두면 모든 배포가 그 값을 쓴다. `deploy` 잡의 제한 45분에는 잠금 대기·덤프·이미지
받기도 들어간다. 그 시간을 넘겨 실패했으면 마이그레이션이 아직 돌고 있을 수 있으니, DB 를 되돌리기 전에
[오래 걸리는 마이그레이션의 확인 순서](database-optimization-guide.md#db-오류-응답과-timeout)를 먼저 따른다.

- **배포가 실패해 서비스가 반쯤 바뀐 채일 때** — 마지막 성공 배포로 다시 맞춘다.
  `sudo -u egov-deploy /usr/local/bin/egov-deploy-receiver --restore deployed`
- **성공한 배포를 취소할 때** — 그 앞 가동본으로 돌린다. 성공하면 기록의 `current`·`previous` 가 서로 바뀐다(한 번 더
  실행하면 다시 앞으로 간다). `highWater` 는 그대로라 그보다 과거인 커밋은 자동 배포되지 않는다.
  `sudo -u egov-deploy /usr/local/bin/egov-deploy-receiver --restore previous`

되돌리기도 deploy.sh 를 거치므로 이미지 digest 를 레지스트리에서 다시 받는다. 패키지가 비공개면 그 전에 배포 사용자로
`docker login ghcr.io`(읽기 권한 토큰)를 해 둔다.

### 4.1 스키마를 바꾼 배포의 DB 되돌리기

배포 전에 [합성 백업으로 새 버전 적용과 이전 버전 복원을 연습한다](backup-and-restore-runbook.md#배포-전-스키마-변경-리허설). 이 시험은 운영 덤프와 가동본의 일치 확인을 대체하지 않는다.

마이그레이션은 앞으로만 간다. 스키마를 바꾼 배포를 되돌릴 때는 앱보다 DB 를 먼저 그 전환 직전 덤프로 돌린다. 덤프 이후의
쓰기는 모두 사라지므로 승인된 점검 창에서 한다. 덤프는 DB 만 담는다 — 덤프 뒤에 올린 첨부 실물은 볼륨에 남지만 그 기록은
사라진다. 첨부까지 맞추는 전체 복원은 [백업·복원 런북](backup-and-restore-runbook.md)의 백업 세트로 한다.

수신기는 배포 시도마다 `/opt/egov-service/backups/<KST 시각>-from-<가동본 12자>-to-<배포 커밋 12자>.dump` 를, 되돌리기마다
`<KST 시각>-restore-to-<커밋 12자>.dump` 를 남긴다. 마지막 성공 배포 뒤 시도 덤프가 5개면 배포를 더 받지 않고, 성공한 배포
뒤에만 시도 덤프를 최근 7개로 줄인다 — 그래서 한 전환의 첫 시도 덤프는 다음 성공 뒤에도 남는다. 되돌리기 덤프와 운영자가
뜬 덤프는 지우지 않는다.

서버에서 배포 사용자로, 단계마다 결과를 확인하며 진행한다. `svc` 는 이 프로젝트(`COMPOSE_PROJECT_NAME`)의 서비스 컨테이너를
찾는다.

```bash
svc() { docker ps -aq --filter "label=com.docker.compose.project=egov-service" --filter "label=com.docker.compose.service=$1"; }
```

1. **자동 배포를 멈추고 진행 중인 배포를 기다린다.** `touch /opt/egov-service/deploy.hold` 뒤
   `flock /opt/egov-service/deploy.lock true`. 이후 들어오는 배포 잡은 실패로 남는다. 정기 백업을 돌리는 서버는 이어서 이 셸이
   백업의 잠금 파일을 잡아 7단계가 끝날 때까지 쥔다 — `exec 7>"<백업 환경의 BACKUP_LOCK_FILE>"; flock 7`(스케줄이 실제로 쓰는
   경로여야 한다 — [런북 §3](backup-and-restore-runbook.md#3-복원-절차) 머리). 받고 있던 백업이
   끝나기를 기다리고, 그 뒤 시작하는 백업은 "이미 실행 중"으로 끝난다. 잠금 없이 진행하면 앱을 멈추기 전에 시작한 백업이
   되돌린 DB 를 지금 릴리스의 백업으로 묶거나(정지형은 멈춘 앱을 다시 띄운다) 한다. 셸을 닫으면 잠금이 풀린다.
2. **되돌아갈 가동본과 덤프를 정한다.** 배포 잠금이 풀린 뒤의 `deploy-state.json` 을 본다(백업 잠금은 쥔 채다). 되돌아갈 가동본 R 은 성공한 배포를
   취소하면 `previous`, 실패한 배포를 정리하면 `current` 다(7단계의 `--restore previous`·`deployed`). 덤프는 이름이
   `-from-<R 의 12자>-` 인 시도 덤프 가운데 **가장 이른 것**이다 — R 이 가동 중일 때 뜬 첫 덤프라 그 뒤 시도의
   마이그레이션이 들어 있지 않다.
3. **덤프를 끝까지 읽어 본다.** `docker exec -i "$(svc db)" pg_restore --file=/dev/null < <덤프>` — 목차만 보는 `--list`
   와 달리 데이터 본문까지 읽어, 잘린 덤프를 DB 를 지우기 전에 잡는다.
4. **쓰기를 멈춘다.** `docker stop $(svc frontend)`·`docker stop $(svc api)` 를 따로 실행하고,
   `docker ps --filter label=com.docker.compose.project=egov-service` 에 api·frontend 가 없음을 확인한다.
   api·frontend·edge 모두 `restart: always`이므로 4~6단계 도중 호스트나 Docker가 재시작됐으면 1단계의 백업 잠금을 다시 잡고 4단계부터 다시 한다. 6단계를 시작한 뒤였으면 5단계는 건너뛰고 6단계를 처음부터 한다.
5. **지금 DB 를 떠 둔다.** 쓰기가 멈춘 뒤라 이 안전 덤프가 지금 상태 전부다.
   `docker exec "$(svc db)" sh -c 'exec pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > /opt/egov-service/backups/<KST 시각>-before-db-restore.dump`
   가 성공하고 파일이 비어 있지 않은지 본다. 이때 `deploy-state.json` 의 `current` 커밋도 적어 둔다.
6. **DB 를 새로 만들어 복원한다**(런북 §3 의 3단계와 같은 명령).

   ```bash
   docker exec -i "$(svc db)" sh -c \
     'dropdb -U "$POSTGRES_USER" --maintenance-db=postgres --if-exists --force "$POSTGRES_DB" && \
      createdb -U "$POSTGRES_USER" --maintenance-db=postgres --owner="$POSTGRES_USER" --template=template0 "$POSTGRES_DB" && \
      exec pg_restore --exit-on-error --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < <덤프>
   ```

7. **앱을 R 로 올린다.** `/usr/local/bin/egov-deploy-receiver --restore previous`(또는 `deployed`). 확인한 뒤
   `rm /opt/egov-service/deploy.hold` 로 자동 배포를 다시 켠다. 멈춘 동안 실패로 남은 배포 잡을 다시 돌리면 R 보다 새 커밋이
   다시 올라가므로, R 을 지켜야 하면 hold 를 둔 채 둔다.

6·7단계가 실패하면 hold 를 둔 채 멈춘다. 7단계가 실패하면 일부 컨테이너가 떠 있을 수 있으니 4단계의 확인을 다시 한다.
원래대로 돌리려면 5단계의 안전 덤프와 그때 적어 둔 `current` 커밋으로 3·4·6·7단계를 되풀이한다(5단계는 건너뛴다 — DB 가
이미 지워졌을 수 있다). 7단계의 인자는 그 커밋이 지금 기록의 `current`·`previous` 어느 쪽인지로 고른다.

## 5. 한계

- 서버 한 대, API 노드 하나다. compose 가 컨테이너를 다시 만드는 동안 끊기며, API 종료 유예와 기동·헬스 대기를 합치면
  몇 분이 될 수 있다.
- 배포 직전 덤프는 DB 만 담고 성공한 배포 뒤 최근 7개만 남긴다. 첨부 실물과 키를 포함한 정기 백업은 런북대로 따로 한다.
  이 서버의 정기 백업은 `BACKUP_DEPLOY_STATE` 로 배포 기록을 가리켜 가동본 이미지에 맞추고 배포 잠금을 함께 쓴다
  ([백업·복원 런북 §2.1](backup-and-restore-runbook.md#21-자동화-스크립트오프호스트-연계스케줄-템플릿)). 백업이 DB 를 받는 동안 들어온 배포는
  잠금을 기다리고, 수신기의 대기 상한(30분)을 넘기면 그 배포는 실패로 끝나므로 다시 돌린다. DB 를 되돌릴 때(4.1)는 1단계에서
  백업의 잠금을 잡아 정기 백업과 겹치지 않게 한다. 잠금 없이 앱만 멈춰 두면, 정기 백업은
  컨테이너가 떠 있지 않은 것을 본 때에 받지 않고 멈춘다.
- `highWater` 는 커밋만 기억하고 그 커밋으로 처음 배포한 이미지 digest 는 기억하지 않는다. 같은 커밋을 다시 빌드한 이미지도
  받는다(GHCR 패키지에 쓰려면 이 저장소의 쓰기 권한이 필요하다).
- 서버는 이미지의 빌드 provenance attestation 을 검증하지 않는다(`release.yml` 은 서명해 레지스트리에 게시한다). 배포를 받을 때
  수신기는 소유자 GHCR 이미지인지와 커밋이 main 이력에 있는지를, `deploy.sh` 는 두 이미지의 revision 라벨을 본다. 서버 검증을
  넣으려면 `gh` 설치, `gh` 가 요구하는 로그인 자격의 공급, 되돌리기(`--restore`) 때의 자격이 먼저 정해져야 한다
  ([GAP-DEPLOY-001](../../.agent/memory/known-gaps.md)). 손으로는 `gh` 에 로그인한 자리에서(비공개 패키지면
  `docker login ghcr.io` 로 읽기 자격도 준다)
  `gh attestation verify oci://<이미지@digest> --repo <소유자>/<저장소> --signer-workflow <소유자>/<저장소>/.github/workflows/release.yml --bundle-from-oci`
  로 확인한다.
- 수신기의 `--restore`는 edge가 `unhealthy`, `restarting` 또는 `exited`로 확인될 때만 대상 템플릿으로 먼저 다시 만든다.
  상태 조회 실패, `created`·`dead` 등 판정 범위 밖의 상태에서는 중단한다. 정상 또는 기동 중인 edge는 앱 전환 후 교체한다.
  전체 서비스의 최종 헬스는 `deploy.sh`가 확인한다. 마이그레이션이 있으면 4.1절의 DB 복구가 먼저다.
- 메일·문자 발송은 서버의 `MAIL_HOST`·`NURI_SMS_*` 를 실제 값으로 넣기 전에는 나가지 않는다.
