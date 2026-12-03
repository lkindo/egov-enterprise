# 지속 배포 — main 병합에서 단일 서버까지

main 에 병합된 커밋을 사람 손 없이 서버 한 대(Docker Compose)에 배포하는 경로다. 기본은 꺼져 있고, 켜도 태그 릴리스
경로([release.yml](../../.github/workflows/release.yml)의 `v*` 태그)는 그대로다.

## 1. 흐름

1. PR 이 병합되면 main 에서 CI(`Java CI with Gradle`)가 돈다. main 에서 CI 를 수동 실행(전수)해도 같다.
2. 그 CI 가 성공하고 그 커밋이 여전히 main 끝이면 `release.yml` 이 `workflow_run` 으로 돈다. 그새 다른 병합이
   들어왔으면 건너뛰고, 그 커밋의 CI 완료가 다시 부른다.
3. `verify` — 그 커밋의 필수 체크 6개 성공과, 직전 릴리스 이후 main 커밋 가운데 빨간 채 남은 CI 가 없는지
   ([release-main-history.mjs](../../scripts/release-main-history.mjs))를 확인하고 컴파일·하네스·타입 검사를 다시 돈다.
   main 의 push CI 는 직전 커밋과의 차이만 보므로, 앞 커밋의 실패가 남아 있으면 main 에서 CI 를 수동 실행(전수)해 초록을
   만들어야 배포된다 — 그 수동 실행의 성공이 곧 배포 계기가 된다.
4. `build-and-push` — 두 이미지를 빌드해 revision 라벨을 대조하고, 취약점 검사(Trivy)·SBOM 을 만든 뒤 GHCR 에
   `sha-<커밋>` 태그로 올리고 digest 매니페스트를 낸다. GitHub 릴리스는 만들지 않는다.
5. `deploy` — `production` 환경의 SSH 키로 서버에 접속해 GHCR 읽기 토큰 한 줄과 매니페스트만 표준 입력으로 보낸다.
   서버의 [수신기](../../scripts/deploy-receiver.sh)가 검증한 뒤 같은 커밋의 compose 파일로 번들 DB 를 덤프하고
   [deploy.sh](../../scripts/deploy.sh) 를 실행한다. 새 API 는 기동하면서 Flyway 마이그레이션을 적용한다.

운영 시크릿(JWT·MFA·주민번호 키링, DB 비밀번호 등)은 서버 파일에만 있고 GitHub 에는 없다. 배포 키는 서버에서 수신기만
실행하게 묶여 있고, 수신기는 main 이력에 있는 커밋과 이 저장소 소유자의 GHCR 이미지(`egov-api`·`egov-frontend`)만
받으며 지금 배포보다 과거 커밋은 건너뛴다. 그래서 키가 새도 셸을 얻거나 다른 코드·과거 버전을 올릴 수 없다.

## 2. 켜고 끄기

| 위치 | 이름 | 값 |
|---|---|---|
| 저장소 변수 | `CD_DEPLOY_ENABLED` | `true` 면 켜진다. 지우거나 다른 값이면 main CI 뒤에 아무것도 발행·배포하지 않는다 |
| 저장소 변수 | `BACKEND_API_URL`·`NEXT_PUBLIC_API_URL` | 프런트 이미지 빌드 인자. compose 안의 `http://api:8080/api/v1` |
| `production` 환경 시크릿 | `DEPLOY_SSH_KEY` | 배포 전용 ed25519 개인키(서버에서 수신기만 실행하게 묶은 키) |
| `production` 환경 시크릿 | `DEPLOY_SSH_TARGET` | `<배포 사용자>@<서버 주소>` |
| `production` 환경 시크릿 | `DEPLOY_SSH_KNOWN_HOSTS` | 서버 호스트 키 한 줄. `ssh-keyscan` 결과를 이미 신뢰하는 접속에서 본 지문과 대조한 뒤 넣는다 |

`deploy` 잡만 다시 돌려도 서버가 이미 더 새 커밋을 배포했으면 건너뛴다. 과거로 돌리는 것은 4절의 서버 명령으로만 한다.

## 3. 서버 준비(한 번)

1. Docker Engine 과 compose 플러그인(시스템 경로 설치 — 수신기는 `DOCKER_CONFIG` 를 임시 디렉터리로 바꾼다), `git`·`jq`·`flock`·`timeout`.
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
   - `DB_URL=jdbc:postgresql://db:5432/egovdb` (번들 DB), `DB_USERNAME`·`DB_PASSWORD` — 번들 DB 는 첫 기동 때 이 계정으로 만들어진다.
   - `CORS_ORIGIN_1=https://<접속 주소>`
   - `MAIL_HOST` — SMTP 가 없으면 `127.0.0.1`. 기동은 되지만 메일은 나가지 않는다.
   - `FILE_UPLOAD_ALLOW_UNSCANNED` — 검사기 없는 이미지면 `true`([upload-malware-scanning.md](upload-malware-scanning.md)).
   - `ADMIN_INITIAL_PASSWORD` — 첫 기동 때 관리자 계정에 한 번 설정된다. 보호계정이라 첫 로그인 뒤 TOTP 등록을 요구한다(`MFA_REQUIRE_PROTECTED` 기본 `true`).
   - `EDGE_HTTP_PORT=127.0.0.1:8088`, `EDGE_TRUSTED_UPSTREAM=<edge 가 보는 TLS 프록시 출발지>/32` — 아래 6번.
   - 메모리가 작은 서버는 `API_MEM_LIMIT`(힙은 그 70%)·`FRONTEND_MEM_LIMIT`·`DB_MEM_LIMIT`·`EDGE_MEM_LIMIT` 를 줄인다.
5. 같은 서버의 다른 컨테이너와 컨테이너 이름·호스트 포트가 겹치면 서버에만 둔 overlay 를 `DEPLOY_COMPOSE_OVERLAY` 로
   지정한다(deploy.sh 와 수신기가 저장소 compose 뒤에 겹친다). 예: 이미 `egov-postgres`·5432 를 쓰는 DB 가 있을 때
   ```yaml
   services:
     db:
       container_name: egov-service-postgres
       ports: !reset []
   ```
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

## 4. 되돌리기

수신기는 마지막으로 성공한 배포(`deployed-manifest.json`)와 그 앞 배포(`previous-manifest.json`)를 서버에 남기고, 두 배포의
이미지를 지우지 않는다. 서버에서 배포 사용자로 실행한다.

- **배포가 실패해 서비스가 반쯤 바뀐 채일 때** — 마지막 성공 배포로 다시 맞춘다.
  `sudo -u egov-deploy /usr/local/bin/egov-deploy-receiver --restore deployed`
- **성공한 배포를 취소할 때** — 그 앞 배포로 돌린다.
  `sudo -u egov-deploy /usr/local/bin/egov-deploy-receiver --restore previous`

되돌리기도 deploy.sh 를 거치므로 이미지 digest 를 레지스트리에서 다시 확인한다. 패키지가 비공개면 그 전에 배포 사용자로
`docker login ghcr.io`(읽기 권한 토큰)를 해 둔다. 마이그레이션은 앞으로만 간다 — 스키마를 바꾼 배포를 되돌릴 때는 쓰기를
멈추고 `/opt/egov-service/backups/` 의 그 배포 직전 덤프로 [백업·복원 런북](backup-and-restore-runbook.md)의 복원 절차를 따른다.

## 5. 한계

- 서버 한 대, API 노드 하나다. compose 가 컨테이너를 다시 만드는 동안 끊기며, API 종료 유예와 기동·헬스 대기를 합치면
  몇 분이 될 수 있다.
- 배포 직전 덤프는 DB 만 담고 최근 7개만 남긴다. 첨부 실물과 키를 포함한 정기 백업은 런북대로 따로 한다.
- 메일·문자 발송은 서버의 `MAIL_HOST`·`NURI_SMS_*` 를 실제 값으로 넣기 전에는 나가지 않는다.
