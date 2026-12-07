#!/usr/bin/env bash
# eGov Enterprise — 정합 백업 자동화 스크립트 (bundled PostgreSQL + attachment_storage + 비비밀 키 메타)
#
# 사용법:
#   scripts/backup-consistent.sh [--backup-root <경로>] [--stop-app] [--dry-run]
#
# 경계:
# - DB_URL 이 bundled PostgreSQL(jdbc:postgresql://db:5432/egovdb)일 때만 동작한다.
# - 기본은 온라인 백업이다. 앱을 멈추지 않고 첨부 실물 삭제만 보류한 채, PostgreSQL 이 내보낸 한 스냅숏으로 덤프·행 수·
#   스키마 버전을 받고 첨부를 담는다. 정합 근거는 backup-and-restore-runbook.md §2.2 다. --stop-app 은 앱을 멈춘 한
#   시점으로 받는다(정지형).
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
BACKUP_MODE="${BACKUP_MODE:-online}"
# 첨부 저장 루트(file.upload.path)의 볼륨 안 경로. 앱은 이 루트의 보류 표시를 읽는다.
BACKUP_STORAGE_PREFIX="${BACKUP_STORAGE_PREFIX:-uploads}"
# 보류 만료까지의 초. 첨부를 다 담기 전에 만료되면 백업을 실패로 끝낸다. 비정상 종료로 남은 표시도 이 시각에 풀린다.
BACKUP_HOLD_MAX_SECONDS="${BACKUP_HOLD_MAX_SECONDS:-21600}"
# 보류 전에 시작한 삭제가 끝나기를 기다리는 초. 영속 작업 임대(120초)보다 길어야 한다.
BACKUP_DRAIN_TIMEOUT_SECONDS="${BACKUP_DRAIN_TIMEOUT_SECONDS:-180}"
DELETION_HOLD_FILE=.backup-deletion-hold
DRY_RUN=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --stop-app)
      BACKUP_MODE=stop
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
case "$BACKUP_MODE" in online|stop) ;; *) echo "ERROR: BACKUP_MODE 는 online 또는 stop 이어야 합니다." >&2; exit 1 ;; esac
case "$BACKUP_HOLD_MAX_SECONDS" in ''|*[!0-9]*|0) echo "ERROR: BACKUP_HOLD_MAX_SECONDS 는 양의 정수여야 합니다." >&2; exit 1 ;; esac
case "$BACKUP_DRAIN_TIMEOUT_SECONDS" in ''|*[!0-9]*|0) echo "ERROR: BACKUP_DRAIN_TIMEOUT_SECONDS 는 양의 정수여야 합니다." >&2; exit 1 ;; esac
printf '%s\n' "$BACKUP_STORAGE_PREFIX" | grep -Eq '^[A-Za-z0-9_-][A-Za-z0-9._-]*(/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$' || {
  echo "ERROR: BACKUP_STORAGE_PREFIX 는 볼륨 안의 상대 경로여야 합니다(. 으로 시작하는 구간 금지)." >&2
  exit 1
}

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
  echo "DRY-RUN OK: mode=$BACKUP_MODE backup_root=$BACKUP_ROOT daily_keep=$BACKUP_DAILY_KEEP weekly_keep=$BACKUP_WEEKLY_KEEP"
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
TAR_ERRORS="${BACKUP_TMP}.tar-errors"
APP_STOPPED=0
HOLD_PLACED=0
SNAPSHOT_IN=
SNAPSHOT_PID=

db_psql() {
  "${COMPOSE[@]}" exec -T db sh -c 'exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At'
}

# 첨부 볼륨에서 짧은 셸 명령을 돌린다. 인자는 $1 부터 넘긴다(볼륨 경로를 셸 문자열에 끼우지 않는다).
in_attachment_volume() {
  local script=$1
  shift
  docker run --rm --network none --user 0:0 --entrypoint sh \
    -v "${ATTACHMENT_VOLUME}:/data" "$API_IMAGE_REF" -c "$script" sh "$@"
}

release_deletion_hold() {
  in_attachment_volume 'rm -f -- "/data/$1/$2" "/data/$1/$2.tmp"' "$BACKUP_STORAGE_PREFIX" "$DELETION_HOLD_FILE"
}

close_snapshot_session() {
  if [ -n "$SNAPSHOT_IN" ]; then
    { exec {SNAPSHOT_IN}>&-; } 2>/dev/null || true
    SNAPSHOT_IN=
    wait "$SNAPSHOT_PID" 2>/dev/null || true
  fi
}

cleanup_backup() {
  rc=$?
  close_snapshot_session
  if [ "$HOLD_PLACED" -eq 1 ]; then
    release_deletion_hold || \
      echo "ERROR: 첨부 삭제 보류 표시를 지우지 못했습니다. ${HOLD_EXPIRES_AT:-만료 시각}이 지나면 앱이 무시합니다." >&2
  fi
  if [ "$APP_STOPPED" -eq 1 ]; then
    "${COMPOSE[@]}" start api frontend || \
      echo "ERROR: 앱 자동 재기동에 실패했습니다. 운영자가 즉시 확인하십시오." >&2
  fi
  if [ -n "${BACKUP_TMP:-}" ] && [ -d "$BACKUP_TMP" ]; then
    rm -rf -- "$BACKUP_TMP"
  fi
  rm -f -- "$TAR_ERRORS"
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

if [ "$BACKUP_MODE" = stop ]; then
  APP_STOPPED=1
  "${COMPOSE[@]}" stop frontend api
else
  # 1) 첨부 실물 삭제를 보류한다. 앱의 영속 작업 분배기는 표시가 있는 동안 첨부 삭제 작업을 새로 집지 않는다.
  in_attachment_volume 'test -d "/data/$1"' "$BACKUP_STORAGE_PREFIX" || {
    echo "ERROR: 첨부 볼륨에 저장 루트($BACKUP_STORAGE_PREFIX)가 없습니다. BACKUP_STORAGE_PREFIX 를 file.upload.path 에 맞추십시오." >&2
    exit 1
  }
  HOLD_EXPIRES_EPOCH=$(( $(date -u +%s) + BACKUP_HOLD_MAX_SECONDS ))
  HOLD_EXPIRES_AT=$(date -u -d "@${HOLD_EXPIRES_EPOCH}" +%Y-%m-%dT%H:%M:%SZ)
  HOLD_PLACED=1
  in_attachment_volume 'printf "%s\n" "$3" > "/data/$1/$2.tmp" && mv -f -- "/data/$1/$2.tmp" "/data/$1/$2"' \
    "$BACKUP_STORAGE_PREFIX" "$DELETION_HOLD_FILE" "$HOLD_EXPIRES_AT"

  # 2) 보류 전에 집힌 삭제가 끝나기를 기다린다. 임대가 살아 있는 RUNNING 삭제가 0 이 된 뒤에 뜬 스냅숏은
  #    그 뒤에 지워질 실물을 가리키지 않는다(집은 뒤 보류를 본 삭제는 처리기가 지우지 않는다).
  drain_deadline=$(( $(date -u +%s) + BACKUP_DRAIN_TIMEOUT_SECONDS ))
  while :; do
    running=$(db_psql <<'RUNNING_DELETIONS_SQL'
SELECT count(*) FROM tb_sys_job
 WHERE job_se_nm = 'FILE_DELETE' AND prcs_stts_nm = 'RUNNING'
   AND job_prnmnt_dt > (now() AT TIME ZONE 'Asia/Seoul');
RUNNING_DELETIONS_SQL
)
    [ "$running" = 0 ] && break
    if [ "$(date -u +%s)" -ge "$drain_deadline" ]; then
      echo "ERROR: 진행 중인 첨부 삭제 ${running}건이 ${BACKUP_DRAIN_TIMEOUT_SECONDS}초 안에 끝나지 않았습니다." >&2
      exit 1
    fi
    sleep 2
  done
fi

# 3) 한 스냅숏을 내보내고 덤프·스키마 버전·행 수를 모두 그 스냅숏으로 받는다. 내보낸 트랜잭션이 열려 있어야
#    다른 세션이 스냅숏을 가져올 수 있으므로, 덤프가 끝날 때까지 이 세션을 열어 둔다.
coproc SNAPSHOT_SESSION { db_psql; }
SNAPSHOT_IN=${SNAPSHOT_SESSION[1]}
SNAPSHOT_OUT=${SNAPSHOT_SESSION[0]}
SNAPSHOT_PID=$SNAPSHOT_SESSION_PID
printf '%s\n' 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;' 'SELECT pg_export_snapshot();' >&"$SNAPSHOT_IN"
IFS= read -r -t 120 SNAPSHOT_ID <&"$SNAPSHOT_OUT" || {
  echo "ERROR: PostgreSQL 스냅숏을 내보내지 못했습니다." >&2
  exit 1
}
printf '%s\n' "$SNAPSHOT_ID" | grep -Eq '^[0-9A-F]+-[0-9A-F]+-[0-9]+$' || {
  echo "ERROR: 스냅숏 식별자 형식이 다릅니다." >&2
  exit 1
}

snapshot_psql() {
  {
    printf 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n'
    printf "SET TRANSACTION SNAPSHOT '%s';\n" "$SNAPSHOT_ID"
    cat
    printf 'COMMIT;\n'
  } | db_psql
}

"${COMPOSE[@]}" exec -T -e BACKUP_SNAPSHOT="$SNAPSHOT_ID" db sh -c \
  'exec pg_dump -U "$POSTGRES_USER" -Fc --snapshot="$BACKUP_SNAPSHOT" "$POSTGRES_DB"' > "$BACKUP_TMP/db.dump"

snapshot_psql > "$BACKUP_TMP/schema-version.txt" <<'SCHEMA_VERSION_SQL'
SELECT version FROM flyway_schema_history WHERE success AND version IS NOT NULL ORDER BY installed_rank DESC LIMIT 1;
SCHEMA_VERSION_SQL
test -s "$BACKUP_TMP/schema-version.txt"

snapshot_psql > "$BACKUP_TMP/table-counts.tsv" <<'TABLE_COUNTS_SQL'
SELECT table_name || E'\t' || (xpath('/row/c/text()', query_to_xml(
         format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text
  FROM information_schema.tables
 WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
 ORDER BY table_name;
TABLE_COUNTS_SQL

printf 'COMMIT;\n' >&"$SNAPSHOT_IN"
{ exec {SNAPSHOT_IN}>&-; } 2>/dev/null || true
SNAPSHOT_IN=
wait "$SNAPSHOT_PID"

# 4) 첨부 실물. 온라인에서는 커밋 전 업로드의 보상 삭제·삭제 영수증 정리처럼 스냅숏이 가리키지 않는 파일이 담는
#    도중에 사라질 수 있다 — busybox tar 는 그런 파일을 건너뛰고 종료 코드 1 로 끝낸다. 사라진 파일만 있을 때 받는다.
TAR_STATUS=0
docker run --rm --network none --user 0:0 --entrypoint sh \
  -v "${ATTACHMENT_VOLUME}:/data:ro" "$API_IMAGE_REF" \
  -c 'tar czf - -C /data --exclude "$1" .' sh "./${BACKUP_STORAGE_PREFIX}/${DELETION_HOLD_FILE}" \
  > "$BACKUP_TMP/files.tar.gz" 2> "$TAR_ERRORS" || TAR_STATUS=$?
if [ "$TAR_STATUS" -ne 0 ]; then
  if [ "$BACKUP_MODE" = online ] && [ "$TAR_STATUS" -eq 1 ] && [ -s "$TAR_ERRORS" ] && \
     ! grep -qvE '(: No such file or directory|^tar: error exit delayed from previous errors)$' "$TAR_ERRORS"; then
    echo "첨부를 담는 동안 사라진 파일 $(grep -c ': No such file or directory$' "$TAR_ERRORS")개는 건너뛰었습니다(스냅숏이 가리키지 않는 파일)."
  else
    cat "$TAR_ERRORS" >&2
    echo "ERROR: 첨부 묶음을 만들지 못했습니다(tar 종료 코드 $TAR_STATUS)." >&2
    exit 1
  fi
fi
rm -f -- "$TAR_ERRORS"

if [ "$BACKUP_MODE" = online ]; then
  if [ "$(date -u +%s)" -ge "$HOLD_EXPIRES_EPOCH" ]; then
    echo "ERROR: 첨부를 다 담기 전에 삭제 보류가 만료됐습니다. BACKUP_HOLD_MAX_SECONDS 를 늘려 다시 실행하십시오." >&2
    exit 1
  fi
  release_deletion_hold
  HOLD_PLACED=0
fi

{
  printf 'stamp=%s\n' "$STAMP"
  printf 'backup_mode=%s\n' "$BACKUP_MODE"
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
if [ "$APP_STOPPED" -eq 1 ]; then
  "${COMPOSE[@]}" start api frontend
  APP_STOPPED=0
fi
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
