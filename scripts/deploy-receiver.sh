#!/bin/bash
# 지속 배포 수신기. 두 가지로만 실행된다.
#   1) 배포 키의 authorized_keys 항목 command="…/egov-deploy-receiver" — 인자 없이 실행된다. 표준 입력의 첫 줄은
#      GHCR 읽기 토큰, 나머지는 release.yml 이 낸 릴리스 매니페스트다. main 이력에 있는 커밋과 이 저장소가 GHCR 에 올린
#      이미지만 받고, 지금 배포보다 과거 커밋이면 배포하지 않는다 — 키가 새도 임의 코드나 과거 버전을 올릴 수 없게 한다.
#   2) 서버에서 운영자가 `--restore deployed|previous` 로 실행 — 서버가 앞서 검증해 보관한 매니페스트로 되돌린다.
# 운영 시크릿은 ENV_FILE 에만 있고 CI 는 받지 못한다. 설치·되돌리기: docs/04-operations/continuous-deploy.md
set -euo pipefail
umask 077

SERVICE_ROOT=/opt/egov-service
SOURCE_DIR="$SERVICE_ROOT/src"
ENV_FILE=/etc/egov-service/deploy.env
CURRENT_MANIFEST="$SERVICE_ROOT/deployed-manifest.json"
PREVIOUS_MANIFEST="$SERVICE_ROOT/previous-manifest.json"
BACKUP_DIR="$SERVICE_ROOT/backups"

fail() {
    echo "ERROR: $*" >&2
    exit 1
}

WORK=$(mktemp -d)
DUMP=""
cleanup() {
    [ -n "$DUMP" ] && rm -f "$DUMP.partial"
    rm -rf "$WORK"
}
trap cleanup EXIT

MODE=deploy
if [ "$#" -gt 0 ]; then
    [ "$#" -eq 2 ] && [ "$1" = "--restore" ] || fail "사용법: egov-deploy-receiver [--restore deployed|previous]"
    case "$2" in
        deployed) cp "$CURRENT_MANIFEST" "$WORK/release-manifest.json" ;;
        previous) cp "$PREVIOUS_MANIFEST" "$WORK/release-manifest.json" ;;
        *) fail "되돌릴 대상은 deployed 또는 previous 다." ;;
    esac
    MODE=restore
else
    # 잠그기 전에 입력을 시간·길이 상한 안에서 끝까지 받는다. 연결이 멎어도 잠금을 쥐고 있지 않게 한다.
    IFS= read -r -t 60 REGISTRY_TOKEN || fail "레지스트리 토큰 줄을 받지 못했습니다."
    [ -n "$REGISTRY_TOKEN" ] && [ "${#REGISTRY_TOKEN}" -le 1024 ] || fail "레지스트리 토큰 줄이 비었거나 너무 깁니다."
    timeout 60 head -c 65537 > "$WORK/release-manifest.json" || fail "매니페스트를 60초 안에 받지 못했습니다."
    [ "$(wc -c < "$WORK/release-manifest.json")" -le 65536 ] || fail "매니페스트가 너무 큽니다."
fi

# 이미지 저장소는 이 서버가 clone 한 GitHub 저장소 소유자의 GHCR 로 고정한다.
OWNER=$(git -C "$SOURCE_DIR" remote get-url origin | sed -nE 's#^https://github\.com/([A-Za-z0-9-]+)/[A-Za-z0-9._-]+(\.git)?$#\1#p' | tr '[:upper:]' '[:lower:]')
[ -n "$OWNER" ] || fail "소스 저장소 origin 이 GitHub HTTPS 주소가 아닙니다."
if ! REVISION=$(jq -er --arg api "ghcr.io/$OWNER/egov-api@sha256:" --arg web "ghcr.io/$OWNER/egov-frontend@sha256:" '
        select(type == "object" and (keys == ["apiImage", "frontendImage", "revision", "schemaVersion"])
          and .schemaVersion == 1
          and (.revision | type == "string" and test("^[0-9a-f]{40}$"))
          and (.apiImage | type == "string" and startswith($api) and (ltrimstr($api) | test("^[0-9a-f]{64}$")))
          and (.frontendImage | type == "string" and startswith($web) and (ltrimstr($web) | test("^[0-9a-f]{64}$"))))
        | .revision' "$WORK/release-manifest.json" 2>/dev/null); then
    fail "릴리스 매니페스트가 올바르지 않거나 이 저장소의 이미지가 아닙니다."
fi
API_IMAGE_REF=$(jq -r '.apiImage' "$WORK/release-manifest.json")
FRONTEND_IMAGE_REF=$(jq -r '.frontendImage' "$WORK/release-manifest.json")
export API_IMAGE_REF FRONTEND_IMAGE_REF

exec 9>"$SERVICE_ROOT/deploy.lock"
flock -w 1800 9 || fail "앞선 배포가 30분 안에 끝나지 않았습니다."

# 소스는 컨테이너(비루트 nginx 등)가 읽을 수 있어야 한다. main 만 받아 오고, 그 이력에 있는 커밋만 꺼낸다.
(umask 022 && git -C "$SOURCE_DIR" fetch --quiet --no-tags origin main)
git -C "$SOURCE_DIR" cat-file -e "$REVISION^{commit}" 2>/dev/null || fail "main 에 없는 커밋입니다: $REVISION"
git -C "$SOURCE_DIR" merge-base --is-ancestor "$REVISION" origin/main || fail "main 에 없는 커밋입니다: $REVISION"

DEPLOYED_REVISION=""
if [ -f "$CURRENT_MANIFEST" ]; then
    DEPLOYED_REVISION=$(jq -r '.revision' "$CURRENT_MANIFEST")
fi
if [ "$MODE" = deploy ] && [ -n "$DEPLOYED_REVISION" ] && [ "$DEPLOYED_REVISION" != "$REVISION" ] \
        && ! git -C "$SOURCE_DIR" merge-base --is-ancestor "$DEPLOYED_REVISION" "$REVISION"; then
    echo "건너뜀: 이미 더 새 커밋($DEPLOYED_REVISION)이 배포돼 있습니다. 과거로 돌리려면 서버에서 --restore 를 씁니다."
    exit 0
fi
EDGE_CHANGED=1
if [ "$MODE" = deploy ] && [ -n "$DEPLOYED_REVISION" ] \
        && git -C "$SOURCE_DIR" diff --quiet "$DEPLOYED_REVISION" "$REVISION" -- config/edge 2>/dev/null; then
    EDGE_CHANGED=0
fi
(umask 022 && git -C "$SOURCE_DIR" checkout --quiet --force --detach "$REVISION")

# 환경 파일은 셸로 실행하지 않고 KEY=값 줄을 글자 그대로 읽는다(JSON 키링의 따옴표·특수문자를 해석하지 않는다).
# 형식 오류는 값이 아닌 줄 번호만 알린다 — 이 출력은 공개 Actions 로그로 간다.
line_no=0
while IFS= read -r line || [ -n "$line" ]; do
    line_no=$((line_no + 1))
    line=${line%$'\r'}
    case "$line" in '' | '#'*) continue ;; esac
    key=${line%%=*}
    [[ "$line" == *=* && "$key" =~ ^[A-Z_][A-Z0-9_]*$ ]] || fail "$ENV_FILE ${line_no}번째 줄이 KEY=값 형식이 아닙니다."
    export "$key=${line#*=}"
done < "$ENV_FILE"

cd "$SOURCE_DIR"
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.prod.yml)
if [ -n "${DEPLOY_COMPOSE_OVERLAY:-}" ]; then
    COMPOSE+=(-f "$DEPLOY_COMPOSE_OVERLAY")
fi

if [ "$MODE" = deploy ]; then
    export DOCKER_CONFIG="$WORK/docker"
    mkdir -p "$DOCKER_CONFIG"
    printf '%s' "$REGISTRY_TOKEN" | docker login ghcr.io -u x-access-token --password-stdin >/dev/null
fi
unset REGISTRY_TOKEN

# 새 API 는 기동하면서 Flyway 마이그레이션을 적용하므로 번들 DB 를 먼저 덤프한다(최근 7개 보존). 조회에 실패하거나,
# DB 컨테이너가 멈춰 있거나, 컨테이너 없이 데이터 볼륨만 남아 있으면 덤프할 수 없으니 배포하지 않는다.
# 첨부 실물은 담지 않는다 — 전체 백업·복원은 backup-and-restore-runbook.md 를 따른다.
DB_CONTAINER=$("${COMPOSE[@]}" ps -a -q db) || fail "번들 DB 상태를 조회하지 못했습니다."
if [ -n "$DB_CONTAINER" ]; then
    [ "$(docker inspect -f '{{.State.Running}}' "$DB_CONTAINER")" = true ] \
        || fail "번들 DB 컨테이너가 멈춰 있어 배포 전 덤프를 할 수 없습니다."
    mkdir -p "$BACKUP_DIR"
    DUMP="$BACKUP_DIR/$(TZ=Asia/Seoul date +%Y%m%dT%H%M%S)-before-${REVISION:0:12}.dump"
    "${COMPOSE[@]}" exec -T db sh -c 'exec pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > "$DUMP.partial"
    mv "$DUMP.partial" "$DUMP"
    find "$BACKUP_DIR" -maxdepth 1 -name '*.dump' -printf '%T@ %p\n' | sort -rn | tail -n +8 | cut -d' ' -f2- | xargs -r rm -f
else
    DB_VOLUME=$("${COMPOSE[@]}" config --format json | jq -er '.volumes.postgres_data.name') \
        || fail "번들 DB 볼륨 이름을 해석하지 못했습니다."
    if docker volume inspect "$DB_VOLUME" >/dev/null 2>&1; then
        fail "DB 컨테이너 없이 데이터 볼륨($DB_VOLUME)만 남아 있습니다. 덤프 없이 마이그레이션하지 않게 배포를 멈춥니다."
    fi
fi

scripts/deploy.sh "$WORK/release-manifest.json"

# edge 는 설정 템플릿을 기동할 때만 읽는다. 템플릿이 바뀐 배포는 edge 를 다시 만든다.
if [ "$EDGE_CHANGED" -eq 1 ]; then
    "${COMPOSE[@]}" up -d --no-deps --force-recreate --wait edge
fi

if [ "$MODE" = deploy ]; then
    if [ -f "$CURRENT_MANIFEST" ] && ! cmp -s "$CURRENT_MANIFEST" "$WORK/release-manifest.json"; then
        cp "$CURRENT_MANIFEST" "$PREVIOUS_MANIFEST.next"
        mv "$PREVIOUS_MANIFEST.next" "$PREVIOUS_MANIFEST"
    fi
    cp "$WORK/release-manifest.json" "$CURRENT_MANIFEST.next"
    mv "$CURRENT_MANIFEST.next" "$CURRENT_MANIFEST"
fi

# 받은 릴리스 이미지는 지금 것과 직전 것(되돌리기용)만 남긴다. 다른 저장소의 이미지는 건드리지 않는다.
KEEP_MANIFESTS=("$CURRENT_MANIFEST")
if [ -f "$PREVIOUS_MANIFEST" ]; then
    KEEP_MANIFESTS+=("$PREVIOUS_MANIFEST")
fi
KEEP=$(jq -r '.apiImage, .frontendImage' "${KEEP_MANIFESTS[@]}")
for repository in "ghcr.io/$OWNER/egov-api" "ghcr.io/$OWNER/egov-frontend"; do
    docker images --digests --format '{{.Repository}}@{{.Digest}}' "$repository" | while IFS= read -r reference; do
        case "$reference" in *@sha256:*) ;; *) continue ;; esac
        if ! printf '%s\n' "$KEEP" | grep -qxF "$reference"; then
            docker image rm "$reference" >/dev/null 2>&1 || echo "경고: 지난 이미지를 지우지 못했습니다: $reference" >&2
        fi
    done
done

echo "배포 완료($MODE): revision $REVISION"
