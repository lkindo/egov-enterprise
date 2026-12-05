#!/usr/bin/env bash
# eGov Enterprise — 정합 백업 자동화 스크립트 (bundled PostgreSQL + attachment_storage + 비비밀 키 메타)
#
# 사용법:
#   scripts/backup-consistent.sh [--backup-root <경로>] [--dry-run]
#
# 경계:
# - DB_URL 이 bundled PostgreSQL(jdbc:postgresql://db:5432/egovdb)일 때만 동작한다.
# - 키 원문(ALGORITHM_KEY/RRNO_KEYS_JSON/MFA_KEYS_JSON/JWT_SIGNING_KEYS_JSON)이나 DB 비밀번호는
#   절대 읽거나 백업 세트에 기록하지 않으며, 비밀이 아닌 key-id/version 만 manifest.txt 에 결속한다.
# - BACKUP_POST_HOOK 이 지정되면 앱 재기동과 SHA-256 봉인이 끝난 뒤에 오프호스트 전송·백업 암호화를 호출한다.
set -euo pipefail
umask 077

BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/egov-enterprise}"
BACKUP_LOCK_FILE="${BACKUP_LOCK_FILE:-/var/lock/egov-backup.lock}"
BACKUP_DAILY_KEEP="${BACKUP_DAILY_KEEP:-14}"
BACKUP_WEEKLY_KEEP="${BACKUP_WEEKLY_KEEP:-8}"
BACKUP_SKIP_PRUNE="${BACKUP_SKIP_PRUNE:-false}"
DRY_RUN=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --backup-root)
      [ "$#" -ge 2 ] || { echo "ERROR: --backup-root 인자가 비어 있습니다." >&2; exit 1; }
      BACKUP_ROOT="$2"
      shift 2
      ;;
    *)
      echo "ERROR: 알 수 없는 인자입니다: $1" >&2
      exit 1
      ;;
  esac
done

case "${DB_URL:-}" in
  (jdbc:postgresql://db:5432/egovdb|jdbc:postgresql://db:5432/egovdb\?*) ;;
  (*) echo "ERROR: 이 스크립트는 compose 번들 DB(jdbc:postgresql://db:5432/egovdb) 전용입니다." >&2; exit 1 ;;
esac

COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.prod.yml)

: "${API_IMAGE_REF:?pull 가능한 digest 고정 API 이미지 reference 를 설정하십시오}"
: "${FRONTEND_IMAGE_REF:?pull 가능한 digest 고정 frontend 이미지 reference 를 설정하십시오}"
: "${ALGORITHM_KEY_ID:?현재 ALGORITHM_KEY 의 비밀이 아닌 key-id/version 을 설정하십시오}"
: "${RRNO_ACTIVE_KEY_ID:?현재 RRNO_KEYS_JSON 의 활성 key-id 를 설정하십시오}"
: "${MFA_ACTIVE_KEY_ID:?현재 MFA_KEYS_JSON 의 활성 key-id 를 설정하십시오}"
: "${JWT_SIGNING_ACTIVE_KID:?현재 JWT_SIGNING_KEYS_JSON 의 활성 kid 를 설정하십시오}"

for ref in "$API_IMAGE_REF" "$FRONTEND_IMAGE_REF"; do
  printf '%s\n' "$ref" | grep -Eq '^[^[:space:]@]+@sha256:[0-9a-f]{64}$' || {
    echo "ERROR: image reference 는 tag 가 아닌 registry digest 로 고정해야 합니다: $ref" >&2
    exit 1
  }
done

case "$BACKUP_DAILY_KEEP" in ''|*[!0-9]*) echo "ERROR: BACKUP_DAILY_KEEP 는 0 이상 정수여야 합니다." >&2; exit 1 ;; esac
case "$BACKUP_WEEKLY_KEEP" in ''|*[!0-9]*) echo "ERROR: BACKUP_WEEKLY_KEEP 는 0 이상 정수여야 합니다." >&2; exit 1 ;; esac

if [ -n "${BACKUP_POST_HOOK:-}" ]; then
  test -f "$BACKUP_POST_HOOK" -a -x "$BACKUP_POST_HOOK" || {
    echo "ERROR: BACKUP_POST_HOOK 은 실행 가능한 일반 파일이어야 합니다: $BACKUP_POST_HOOK" >&2
    exit 1
  }
  perm=$(stat -c '%a' "$BACKUP_POST_HOOK" 2>/dev/null || printf '000')
  case "$perm" in
    *[2367]) echo "ERROR: BACKUP_POST_HOOK 에 world-writable 권한이 허용되지 않습니다." >&2; exit 1 ;;
  esac
fi

resolve_attachment_volume() {
  "${COMPOSE[@]}" config | awk '
    /^volumes:$/ { in_volumes = 1; next }
    in_volumes && /^[^[:space:]]/ { exit }
    in_volumes && /^  attachment_storage:$/ { in_target = 1; next }
    in_target && /^    name:/ {
      sub(/^    name:[[:space:]]*/, "")
      gsub(/^[" ]|[" ]$/, "")
      print
      exit
    }
    in_target && /^  [^[:space:]]/ { exit }
  '
}

if [ "$DRY_RUN" -eq 1 ]; then
  "${COMPOSE[@]}" config --quiet
  echo "DRY-RUN OK: backup_root=$BACKUP_ROOT daily_keep=$BACKUP_DAILY_KEEP weekly_keep=$BACKUP_WEEKLY_KEEP"
  exit 0
fi

mkdir -p "$BACKUP_ROOT" "$(dirname "$BACKUP_LOCK_FILE")"
exec 9>"$BACKUP_LOCK_FILE"
if ! flock -n 9; then
  echo "ERROR: 다른 백업 프로세스가 이미 실행 중입니다 ($BACKUP_LOCK_FILE)." >&2
  exit 1
fi

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
BACKUP_DIR="${BACKUP_ROOT}/backup-${STAMP}"
test ! -e "$BACKUP_DIR"
BACKUP_TMP=$(mktemp -d "${BACKUP_ROOT}/.backup-${STAMP}.tmp.XXXXXX")
APP_STOPPED=0

cleanup_backup() {
  rc=$?
  if [ "$APP_STOPPED" -eq 1 ]; then
    "${COMPOSE[@]}" start api frontend || \
      echo "ERROR: 앱 자동 재기동에 실패했습니다. 운영자가 즉시 확인하십시오." >&2
  fi
  if [ -n "${BACKUP_TMP:-}" ] && [ -d "$BACKUP_TMP" ]; then
    rm -rf -- "$BACKUP_TMP"
  fi
  trap - EXIT
  exit "$rc"
}
trap cleanup_backup EXIT

ATTACHMENT_VOLUME=$(resolve_attachment_volume)
: "${ATTACHMENT_VOLUME:?compose 형상에서 attachment_storage 볼륨명을 찾을 수 없습니다}"

for ref in "$API_IMAGE_REF" "$FRONTEND_IMAGE_REF"; do
  docker pull "$ref"
done

API_CONTAINER=$("${COMPOSE[@]}" ps -aq api)
: "${API_CONTAINER:?api 컨테이너를 찾을 수 없습니다}"
FRONTEND_CONTAINER=$("${COMPOSE[@]}" ps -aq frontend)
: "${FRONTEND_CONTAINER:?frontend 컨테이너를 찾을 수 없습니다}"
test "$(docker inspect "$API_CONTAINER" --format '{{.Image}}')" = \
  "$(docker image inspect "$API_IMAGE_REF" --format '{{.Id}}')"
test "$(docker inspect "$FRONTEND_CONTAINER" --format '{{.Image}}')" = \
  "$(docker image inspect "$FRONTEND_IMAGE_REF" --format '{{.Id}}')"
CURRENT_ATTACHMENT_VOLUME=$(docker inspect "$API_CONTAINER" \
  --format '{{range .Mounts}}{{if eq .Destination "/app/storage"}}{{.Name}}{{end}}{{end}}')
: "${CURRENT_ATTACHMENT_VOLUME:?api의 /app/storage named volume 을 찾을 수 없습니다}"
test "$CURRENT_ATTACHMENT_VOLUME" = "$ATTACHMENT_VOLUME"

API_RELEASE_REVISION=$(docker image inspect "$API_IMAGE_REF" \
  --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
FRONTEND_RELEASE_REVISION=$(docker image inspect "$FRONTEND_IMAGE_REF" \
  --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
printf '%s\n' "$API_RELEASE_REVISION" | grep -Eq '^([0-9a-f]{40}|[0-9a-f]{64})$'
test "$API_RELEASE_REVISION" = "$FRONTEND_RELEASE_REVISION"

CHECKOUT_REVISION=$(git rev-parse HEAD)
test "$CHECKOUT_REVISION" = "$API_RELEASE_REVISION"
test -z "$(git status --porcelain --untracked-files=no -- \
  docker-compose.yml docker-compose.prod.yml)"
COMPOSE_BASE_SHA256=$(sha256sum docker-compose.yml | awk '{print $1}')
COMPOSE_PROD_SHA256=$(sha256sum docker-compose.prod.yml | awk '{print $1}')

APP_STOPPED=1
"${COMPOSE[@]}" stop frontend api

"${COMPOSE[@]}" exec -T db sh -c \
  'exec pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > "$BACKUP_TMP/db.dump"

docker run --rm --network none --user 0:0 --entrypoint sh \
  -v "${ATTACHMENT_VOLUME}:/data:ro" "$API_IMAGE_REF" \
  -c 'tar czf - -C /data .' > "$BACKUP_TMP/files.tar.gz"

"${COMPOSE[@]}" exec -T db sh -c \
  'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc \
  "SELECT version FROM flyway_schema_history WHERE success AND version IS NOT NULL ORDER BY installed_rank DESC LIMIT 1"' \
  > "$BACKUP_TMP/schema-version.txt"
test -s "$BACKUP_TMP/schema-version.txt"

"${COMPOSE[@]}" exec -T db sh -c \
  'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At' \
  > "$BACKUP_TMP/table-counts.tsv" <<'TABLE_COUNTS_SQL'
SELECT table_name || E'\t' || (xpath('/row/c/text()', query_to_xml(
         format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text
  FROM information_schema.tables
 WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
 ORDER BY table_name;
TABLE_COUNTS_SQL

{
  printf 'stamp=%s\n' "$STAMP"
  printf 'algorithm_key_id=%s\n' "$ALGORITHM_KEY_ID"
  printf 'rrno_active_key_id=%s\n' "$RRNO_ACTIVE_KEY_ID"
  printf 'mfa_active_key_id=%s\n' "$MFA_ACTIVE_KEY_ID"
  printf 'jwt_signing_active_kid=%s\n' "$JWT_SIGNING_ACTIVE_KID"
  printf 'api_image_ref=%s\n' "$API_IMAGE_REF"
  printf 'frontend_image_ref=%s\n' "$FRONTEND_IMAGE_REF"
  printf 'release_revision=%s\n' "$API_RELEASE_REVISION"
  printf 'compose_base_sha256=%s\n' "$COMPOSE_BASE_SHA256"
  printf 'compose_prod_sha256=%s\n' "$COMPOSE_PROD_SHA256"
} > "$BACKUP_TMP/manifest.txt"

(
  cd "$BACKUP_TMP"
  sha256sum db.dump files.tar.gz schema-version.txt manifest.txt table-counts.tsv > sha256.txt
  sha256sum -c sha256.txt
)

mv "$BACKUP_TMP" "$BACKUP_DIR"
BACKUP_TMP=
"${COMPOSE[@]}" start api frontend
APP_STOPPED=0
trap - EXIT

if [ -n "${BACKUP_POST_HOOK:-}" ]; then
  "$BACKUP_POST_HOOK" "$BACKUP_DIR"
fi

if [ "$BACKUP_SKIP_PRUNE" != "true" ]; then
  mapfile -t all_backups < <(find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -name 'backup-*' | sort -r)
  declare -A keep_dirs=()
  daily_count=0
  weekly_count=0
  for dir in "${all_backups[@]}"; do
    base=$(basename "$dir")
    stamp_part=${base#backup-}
    date_part=${stamp_part%%T*}
    dow=$(date -u -d "${date_part}" +%u 2>/dev/null || printf '')
    if [ "$daily_count" -lt "$BACKUP_DAILY_KEEP" ]; then
      keep_dirs["$dir"]=1
      daily_count=$((daily_count + 1))
    fi
    if [ "$dow" = "7" ] && [ "$weekly_count" -lt "$BACKUP_WEEKLY_KEEP" ]; then
      keep_dirs["$dir"]=1
      weekly_count=$((weekly_count + 1))
    fi
  done
  for dir in "${all_backups[@]}"; do
    if [ -z "${keep_dirs[$dir]:-}" ]; then
      rm -rf -- "$dir"
    fi
  done
fi

echo "BACKUP OK: $BACKUP_DIR"
