# 지속 배포 — main 병합에서 단일 서버까지

main 에 병합된 커밋을 사람 손 없이 서버 한 대(Docker Compose)에 배포하는 경로다. 기본은 꺼져 있고, 켜도 태그 릴리스
경로([release.yml](../../.github/workflows/release.yml)의 `v*` 태그)는 그대로다.

## 1. 흐름

1. PR 이 병합되면 main 에서 CI(`Java CI with Gradle`)가 돈다.
2. CI 가 성공하고 그 커밋이 여전히 main 끝이면 `release.yml` 이 `workflow_run` 으로 돈다. 그새 다른 병합이 들어왔으면
   건너뛰고, 그 커밋의 CI 완료가 다시 부른다. 연달아 병합되면 기다리던 실행은 최신 것으로 바뀐다.
3. `verify` — 그 커밋에 필수 체크 6개가 성공으로 있는지 확인하고 컴파일·하네스·타입 검사를 다시 돈다.
4. `build-and-push` — 두 이미지를 빌드해 revision 라벨을 대조하고, 취약점 검사(Trivy)·SBOM 을 만든 뒤 GHCR 에
   `sha-<커밋>` 태그로 올리고 digest 매니페스트를 낸다. GitHub 릴리스는 만들지 않는다.
5. `deploy` — `production` 환경의 SSH 키로 서버에 접속해 GHCR 읽기 토큰과 매니페스트만 표준 입력으로 보낸다.
   서버의 [수신기](../../scripts/deploy-receiver.sh)가 같은 커밋의 compose 파일을 꺼내고, 번들 DB 를 덤프한 뒤
   [deploy.sh](../../scripts/deploy.sh) 를 실행한다. 새 API 는 기동하면서 Flyway 마이그레이션을 적용한다.

운영 시크릿(JWT·MFA·주민번호 키링, DB 비밀번호 등)은 서버 파일에만 있고 GitHub 에는 없다. 배포 키는 서버에서
수신기만 실행하게 묶여 있어, 키가 새도 셸을 얻거나 시크릿을 읽을 수 없다.

## 2. 켜고 끄기

| 위치 | 이름 | 값 |
|---|---|---|
| 저장소 변수 | `CD_DEPLOY_ENABLED` | `true` 면 켜진다. 지우거나 다른 값이면 main CI 뒤에 아무것도 발행·배포하지 않는다 |
| 저장소 변수 | `BACKEND_API_URL`·`NEXT_PUBLIC_API_URL` | 프런트 이미지 빌드 인자. compose 안의 `http://api:8080/api/v1` |
| `production` 환경 시크릿 | `DEPLOY_SSH_KEY` | 배포 전용 ed25519 개인키(서버에서 수신기만 실행하게 묶은 키) |
| `production` 환경 시크릿 | `DEPLOY_SSH_TARGET` | `<배포 사용자>@<서버 주소>` |
| `production` 환경 시크릿 | `DEPLOY_SSH_KNOWN_HOSTS` | 서버 호스트 키 한 줄. `ssh-keyscan` 결과를 서버 콘솔에서 본 지문과 대조한 뒤 넣는다 |

배포 하나만 다시 하려면 Actions 에서 실패한 `release.yml` 실행의 `deploy` 잡을 다시 돌린다.

## 3. 서버 준비(한 번)

1. Docker Engine 과 compose 플러그인(시스템 경로 설치 — 수신기는 `DOCKER_CONFIG` 를 임시 디렉터리로 바꾼다), `git`·`jq`·`openssl`.
2. 배포 사용자(예: `egov-deploy`)를 만들고 `docker` 그룹에 넣는다. `docker` 그룹은 root 와 같은 권한이므로 이 사용자의
   `authorized_keys` 에는 아래 묶인 키만 둔다.
3. `/opt/egov-service` 를 배포 사용자 소유로 만들고 `/opt/egov-service/src` 에 이 저장소를 clone 한다(공개 저장소 HTTPS).
4. `/etc/egov-service/deploy.env` 를 `root:<배포 사용자>` `0640` 으로 만든다. `KEY=값` 줄만 둔다. 필수 항목은 deploy.sh
   첫 부분과 [운영 오버레이](../../docker-compose.prod.yml)의 `:?` 항목이 정본이며, 키 형식과 생성 명령은
   [crypto-key-rotation.md](crypto-key-rotation.md)(§2 `ALGORITHM_KEY`, §7.1 주민번호 키링, §8 JWT)와
   [mfa-operations.md](mfa-operations.md) 를 따른다. 단일 서버에서 정할 값은 다음과 같다.
   - `DB_URL=jdbc:postgresql://db:5432/egovdb` (번들 DB), `DB_USERNAME`·`DB_PASSWORD` — 번들 DB 는 첫 기동 때 이 계정으로 만들어진다.
   - `CORS_ORIGIN_1=https://<접속 주소>`
   - `MAIL_HOST` — SMTP 가 없으면 `127.0.0.1`. 기동은 되지만 메일은 나가지 않는다.
   - `FILE_UPLOAD_ALLOW_UNSCANNED` — 검사기 없는 이미지면 `true`([upload-malware-scanning.md](upload-malware-scanning.md)).
   - `ADMIN_INITIAL_PASSWORD` — 첫 기동 때 관리자 계정에 한 번 설정된다. 보호계정이라 첫 로그인 뒤 TOTP 등록을 요구한다(`MFA_REQUIRE_PROTECTED` 기본 `true`).
   - `EDGE_HTTP_PORT=127.0.0.1:8088`, `EDGE_TRUSTED_UPSTREAM=<edge 가 보는 TLS 프록시 출발지>/32` — 아래 5번.
   - `COMPOSE_PROJECT_NAME` — 같은 서버의 다른 compose 프로젝트와 볼륨·네트워크 이름이 겹치지 않게 정한다.
5. TLS 종단 프록시를 edge 앞에 둔다. edge 는 평문만 받고, 운영 프로필은 로그인 쿠키를 HTTPS 전용으로 보내므로 HTTPS 없이는
   로그인할 수 없다. 예: Caddy 를 호스트 네트워크로 띄우고 Caddyfile 에 `<주소> { reverse_proxy 127.0.0.1:8088 }` 를 둔다.
   도메인이 없으면 `<IP 의 점을 대시로>.sslip.io` 로도 Let's Encrypt 인증서를 받는다. edge 는 `EDGE_TRUSTED_UPSTREAM` 이 보낸
   `X-Forwarded-For` 만 따르므로, 그 값은 edge 접근 로그에 찍히는 프록시 출발지 주소(호스트에서 게시 포트로 들어오면 보통
   compose 네트워크 게이트웨이) 하나로 둔다.
6. 수신기를 설치하고 배포 키를 묶는다.

   ```bash
   sudo install -m 755 /opt/egov-service/src/scripts/deploy-receiver.sh /usr/local/bin/egov-deploy-receiver
   # 배포 사용자의 ~/.ssh/authorized_keys 한 줄
   restrict,command="/usr/local/bin/egov-deploy-receiver" ssh-ed25519 AAAA… egov-ci-deploy
   ```

   수신기는 저장소에서 자동으로 갱신하지 않는다 — 배포 키가 자기 실행 파일을 바꿀 수 없게 하려는 것이다.
   수신기를 바꾼 커밋이 병합되면 서버에서 위 `install` 을 다시 한다.
7. 클라우드 보안 목록과 서버 방화벽에서 TCP 80·443 을 연다. 8080(API)·9090(관리)·5432(번들 DB)는 루프백에만 열린다.

## 4. 되돌리기

수신기는 지금 배포(`deployed-manifest.json`)와 직전 배포(`previous-manifest.json`)의 이미지를 서버에 남긴다.
직전 이미지로 돌아가려면 서버에서 빈 첫 줄(레지스트리 로그인 없음)과 직전 매니페스트를 넣는다.

```bash
sudo -u egov-deploy sh -c '{ echo; cat /opt/egov-service/previous-manifest.json; } | /usr/local/bin/egov-deploy-receiver'
```

마이그레이션은 앞으로만 간다. 스키마를 바꾼 배포를 되돌릴 때는 `/opt/egov-service/backups/` 의 배포 직전 덤프로
[백업·복원 런북](backup-and-restore-runbook.md)의 복원 절차를 따른다.

## 5. 한계

- 서버 한 대, API 노드 하나다. compose 가 컨테이너를 다시 만드는 동안 잠깐 끊긴다.
- 배포 직전 덤프는 DB 만 담고 최근 7개만 남긴다. 첨부 실물과 키를 포함한 정기 백업은 런북대로 따로 한다.
- 메일·문자 발송은 서버의 `MAIL_HOST`·`NURI_SMS_*` 를 실제 값으로 넣기 전에는 나가지 않는다.
