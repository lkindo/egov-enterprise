#!/bin/bash
# 지속 배포 수신기 — 서버에서 배포 키의 authorized_keys 항목이 command="…/egov-deploy-receiver" 로 이것만 실행하게 묶는다.
# 표준 입력의 첫 줄은 GHCR 읽기 토큰이고(빈 줄이면 로그인하지 않고 서버에 남은 이미지로 배포한다 — 수동 되돌리기),
# 나머지는 release.yml 이 낸 릴리스 매니페스트다. 운영 시크릿은 서버의 ENV_FILE 에만 있고 CI 는 받지 못한다.
# 설치·되돌리기: docs/04-operations/continuous-deploy.md
set -euo pipefail
umask 077

SERVICE_ROOT=/opt/egov-service
SOURCE_DIR="$SERVICE_ROOT/src"
ENV_FILE=/etc/egov-service/deploy.env
CURRENT_MANIFEST="$SERVICE_ROOT/deployed-manifest.json"
PREVIOUS_MANIFEST="$SERVICE_ROOT/previous-manifest.json"

exec 9>"$SERVICE_ROOT/deploy.lock"
if ! flock -w 1800 9; then
    echo "ERROR: 앞선 배포가 30분 안에 끝나지 않았습니다." >&2
    exit 1
fi

WORK=$(mktemp -d)
export DOCKER_CONFIG="$WORK/docker"
cleanup() {
    docker logout ghcr.io >/dev/null 2>&1 || true
    rm -rf "$WORK"
}
trap cleanup EXIT

IFS= read -r REGISTRY_TOKEN || REGISTRY_TOKEN=""
head -c 65536 > "$WORK/release-manifest.json"
if ! REVISION=$(jq -er 'select(type == "object") | .revision | select(type == "string" and test("^[0-9a-f]{40}$"))' \
        "$WORK/release-manifest.json" 2>/dev/null); then
    echo "ERROR: 릴리스 매니페스트가 올바르지 않습니다." >&2
    exit 1
fi

mkdir -p "$DOCKER_CONFIG"
if [ -n "$REGISTRY_TOKEN" ]; then
    printf '%s' "$REGISTRY_TOKEN" | docker login ghcr.io -u x-access-token --password-stdin >/dev/null
fi
unset REGISTRY_TOKEN

# compose 파일·edge 설정은 이미지와 같은 커밋의 것을 쓴다.
git -C "$SOURCE_DIR" fetch --quiet --no-tags origin "$REVISION"
git -C "$SOURCE_DIR" checkout --quiet --force --detach "$REVISION"

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

cd "$SOURCE_DIR"

# 새 API 는 기동하면서 Flyway 마이그레이션을 적용하므로, 번들 DB 가 떠 있으면 먼저 덤프한다(최근 7개 보존).
# 첨부 실물은 담지 않는다 — 전체 백업·복원은 backup-and-restore-runbook.md 를 따른다.
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.prod.yml)
BACKUP_DIR="$SERVICE_ROOT/backups"
if [ -n "$("${COMPOSE[@]}" ps -q db 2>/dev/null)" ]; then
    mkdir -p "$BACKUP_DIR"
    DUMP="$BACKUP_DIR/$(TZ=Asia/Seoul date +%Y%m%dT%H%M%S)-before-${REVISION:0:12}.dump"
    "${COMPOSE[@]}" exec -T db sh -c 'exec pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > "$DUMP.partial"
    mv "$DUMP.partial" "$DUMP"
    find "$BACKUP_DIR" -maxdepth 1 -name '*.dump' -printf '%T@ %p\n' | sort -rn | tail -n +8 | cut -d' ' -f2- | xargs -r rm -f
fi

scripts/deploy.sh "$WORK/release-manifest.json"

if [ -f "$CURRENT_MANIFEST" ] && ! cmp -s "$CURRENT_MANIFEST" "$WORK/release-manifest.json"; then
    cp "$CURRENT_MANIFEST" "$PREVIOUS_MANIFEST"
fi
cp "$WORK/release-manifest.json" "$CURRENT_MANIFEST"

# 받은 릴리스 이미지는 지금 것과 직전 것(되돌리기용)만 남긴다. 다른 저장소의 이미지는 건드리지 않는다.
KEEP_MANIFESTS=("$CURRENT_MANIFEST")
if [ -f "$PREVIOUS_MANIFEST" ]; then
    KEEP_MANIFESTS+=("$PREVIOUS_MANIFEST")
fi
KEEP=$(jq -r '.apiImage, .frontendImage' "${KEEP_MANIFESTS[@]}")
for repository in $(jq -r '.apiImage, .frontendImage | sub("@sha256:.*$"; "")' "$CURRENT_MANIFEST"); do
    docker images --digests --format '{{.Repository}}@{{.Digest}}' "$repository" | while IFS= read -r reference; do
        case "$reference" in *@sha256:*) ;; *) continue ;; esac
        if ! printf '%s\n' "$KEEP" | grep -qxF "$reference"; then
            docker image rm "$reference" >/dev/null 2>&1 || true
        fi
    done
done

echo "배포 완료: revision $REVISION"
