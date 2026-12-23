#!/bin/bash
# 지속 배포 수신기. 두 가지로만 실행된다.
#   1) 배포 키의 authorized_keys 항목 command="…/egov-deploy-receiver" — 인자 없이 실행된다. 표준 입력의 첫 줄은
#      GHCR 읽기 토큰, 나머지는 release.yml 이 낸 릴리스 매니페스트다. main 이력에 있는 커밋과 이 저장소가 GHCR 에 올린
#      이미지만 받는다. 첫 배포는 main 끝 커밋만, 그 뒤로는 지금까지 배포한 가장 새 커밋 이후만 받는다 — 키가 새도
#      임의 코드나 과거 버전을 올릴 수 없게 한다.
#   2) 서버에서 운영자가 `--restore deployed|previous` 로 실행 — 서버가 앞서 검증해 보관한 매니페스트로 되돌린다.
# 자동 배포가 실패하면(헬스 판정 실패 포함) 마이그레이션 없는 전환에 한해 직전 가동본으로 스스로 되돌린 뒤 실패로 끝난다.
# 운영 시크릿은 ENV_FILE 에만 있고 CI 는 받지 못한다. 설치·되돌리기: docs/04-operations/continuous-deploy.md
set -euo pipefail
umask 077

SERVICE_ROOT=/opt/egov-service
SOURCE_DIR="$SERVICE_ROOT/src"
ENV_FILE=/etc/egov-service/deploy.env
# current(지금 가동 중인 배포)·previous(그 앞 가동본)·highWater(배포한 가장 새 커밋)를 한 파일에 두어 한 번에 바꾼다.
STATE="$SERVICE_ROOT/deploy-state.json"
BACKUP_DIR="$SERVICE_ROOT/backups"
# 이 파일이 있으면 자동 배포를 받지 않는다. 운영자가 DB 복원이나 되돌린 가동본을 지키는 동안 둔다(되돌리기는 막지 않는다).
HOLD="$SERVICE_ROOT/deploy.hold"
# 마지막 성공 배포(되돌리기 제외) 뒤 배포 시도마다 뜬 덤프의 상한. 실패가 거듭되면 디스크를 채우기 전에 멈추고, 성공 뒤
# 최근 7개 정리가 이번 전환의 첫 시도(마이그레이션 전) 덤프를 지우지 않게 한다. 시도 덤프만 이름(-from-…-to-…)으로 센다.
MAX_ATTEMPT_DUMPS=5
LAST_DEPLOY_OK="$SERVICE_ROOT/last-deploy-ok"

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
RESTORE_TARGET=""
if [ "$#" -gt 0 ]; then
    [ "$#" -eq 2 ] && [ "$1" = "--restore" ] || fail "사용법: egov-deploy-receiver [--restore deployed|previous]"
    case "$2" in
        deployed) RESTORE_TARGET=current ;;
        previous) RESTORE_TARGET=previous ;;
        *) fail "되돌릴 대상은 deployed 또는 previous 다." ;;
    esac
    MODE=restore
else
    # 잠그기 전에 입력을 시간·길이 상한 안에서 끝까지 받는다. 연결이 멎거나 개행 없는 긴 입력이 와도 잠금과 메모리를
    # 쥐고 있지 않게 한다.
    IFS= read -r -t 60 -n 1025 REGISTRY_TOKEN || fail "레지스트리 토큰 줄을 받지 못했습니다."
    [ -n "$REGISTRY_TOKEN" ] && [ "${#REGISTRY_TOKEN}" -le 1024 ] || fail "레지스트리 토큰 줄이 비었거나 너무 깁니다."
    timeout 60 head -c 65537 > "$WORK/incoming.json" || fail "매니페스트를 60초 안에 받지 못했습니다."
    [ "$(wc -c < "$WORK/incoming.json")" -le 65536 ] || fail "매니페스트가 너무 큽니다."
fi

# 이미지 저장소는 이 서버가 clone 한 GitHub 저장소 소유자의 GHCR 로 고정한다.
OWNER=$(git -C "$SOURCE_DIR" remote get-url origin | sed -nE 's#^https://github\.com/([A-Za-z0-9-]+)/[A-Za-z0-9._-]+(\.git)?$#\1#p' | tr '[:upper:]' '[:lower:]')
[ -n "$OWNER" ] || fail "소스 저장소 origin 이 GitHub HTTPS 주소가 아닙니다."
[ "$(git -C "$SOURCE_DIR" rev-parse --is-shallow-repository)" = false ] \
    || fail "소스 저장소가 얕은 clone 이라 커밋 순서를 판정할 수 없습니다."

exec 9>"$SERVICE_ROOT/deploy.lock"
flock -w 1800 9 || fail "앞선 배포가 30분 안에 끝나지 않았습니다."
if [ "$MODE" = deploy ] && [ -e "$HOLD" ]; then
    fail "운영자가 서버에서 자동 배포를 멈춰 두었습니다($HOLD). 점검이 끝나 그 파일을 지운 뒤 이 배포를 다시 실행합니다."
fi

if [ "$MODE" = restore ]; then
    # 되돌릴 대상은 잠금 안에서 골라야 동시에 끝난 배포가 바꾼 기록을 본다.
    [ -f "$STATE" ] || fail "배포 기록($STATE)이 없어 되돌릴 대상이 없습니다."
    jq -e --arg t "$RESTORE_TARGET" '.[$t] | objects' "$STATE" > "$WORK/incoming.json" \
        || fail "배포 기록에 되돌릴 대상($2)이 없습니다."
fi

# JSON 값이 정확히 하나인 객체만 받고, 검증한 그 값만 다시 써서 deploy.sh 에 넘긴다. 정규식은 문자열 전체 경계(\A·\z)로
# 본다 — ^·$ 는 끝 개행 앞에서도 맞는다.
if ! jq -se --arg api "ghcr.io/$OWNER/egov-api@sha256:" --arg web "ghcr.io/$OWNER/egov-frontend@sha256:" '
        length == 1 and (.[0] | type == "object" and (keys == ["apiImage", "frontendImage", "revision", "schemaVersion"])
          and .schemaVersion == 1
          and (.revision | type == "string" and test("\\A[0-9a-f]{40}\\z"))
          and (.apiImage | type == "string" and startswith($api) and (ltrimstr($api) | test("\\A[0-9a-f]{64}\\z")))
          and (.frontendImage | type == "string" and startswith($web) and (ltrimstr($web) | test("\\A[0-9a-f]{64}\\z"))))' \
        "$WORK/incoming.json" >/dev/null 2>&1; then
    fail "릴리스 매니페스트가 올바르지 않거나 이 저장소의 이미지가 아닙니다."
fi
jq -sc '.[0]' "$WORK/incoming.json" > "$WORK/release-manifest.json"
REVISION=$(jq -r '.revision' "$WORK/release-manifest.json")
API_IMAGE_REF=$(jq -r '.apiImage' "$WORK/release-manifest.json")
FRONTEND_IMAGE_REF=$(jq -r '.frontendImage' "$WORK/release-manifest.json")
export API_IMAGE_REF FRONTEND_IMAGE_REF

# 조상이면 0, 아니면 1, 판정하지 못하면 그 밖의 값을 돌려준다. 판정 실패를 "조상 아님"으로 읽지 않게 호출부가 셋을 가른다.
ancestry() {
    local rc=0
    git -C "$SOURCE_DIR" merge-base --is-ancestor "$1" "$2" 2>/dev/null || rc=$?
    echo "$rc"
}

if [ "$MODE" = deploy ]; then
    # 소스는 컨테이너(비루트 nginx 등)가 읽을 수 있어야 한다. main 만 받아 오고, 이번에 받은 main 끝을 기준으로 판정한다.
    (umask 022 && git -C "$SOURCE_DIR" fetch --quiet --no-tags origin main)
    MAIN_TIP=$(git -C "$SOURCE_DIR" rev-parse --verify --quiet 'FETCH_HEAD^{commit}') || fail "main 끝 커밋을 읽지 못했습니다."
    git -C "$SOURCE_DIR" cat-file -e "$REVISION^{commit}" 2>/dev/null || fail "main 에 없는 커밋입니다: $REVISION"
    case "$(ancestry "$REVISION" "$MAIN_TIP")" in
        0) ;;
        1) fail "main 에 없는 커밋입니다: $REVISION" ;;
        *) fail "커밋이 main 이력에 있는지 판정하지 못했습니다: $REVISION" ;;
    esac
    HIGH_WATER=""
    if [ -f "$STATE" ]; then
        HIGH_WATER=$(jq -er '.highWater | strings' "$STATE") || fail "배포 기록($STATE)에 가장 새 배포 커밋이 없습니다."
    fi
    if [ -z "$HIGH_WATER" ]; then
        [ "$REVISION" = "$MAIN_TIP" ] \
            || fail "첫 배포는 main 끝 커밋만 받습니다(받은 커밋 $REVISION, main 끝 $MAIN_TIP). main 끝 커밋의 배포를 기다립니다."
    elif [ "$REVISION" != "$HIGH_WATER" ]; then
        case "$(ancestry "$HIGH_WATER" "$REVISION")" in
            0) ;;
            1)
                [ "$(ancestry "$REVISION" "$HIGH_WATER")" = 0 ] \
                    || fail "배포한 커밋($HIGH_WATER)과 받은 커밋의 앞뒤를 판정하지 못했습니다."
                echo "건너뜀: 이미 더 새 커밋($HIGH_WATER)을 배포했습니다. 과거로 돌리려면 서버에서 --restore 를 씁니다."
                exit 0
                ;;
            *) fail "배포한 커밋($HIGH_WATER)과 받은 커밋의 앞뒤를 판정하지 못했습니다." ;;
        esac
    fi
else
    git -C "$SOURCE_DIR" cat-file -e "$REVISION^{commit}" 2>/dev/null || fail "되돌릴 커밋이 소스 저장소에 없습니다: $REVISION"
fi

# edge 는 설정 템플릿을 기동할 때만 읽는다. 가동 중인 배포와 템플릿이 다르면 edge 를 다시 만든다. 되돌리기는 앞선 실패가
# edge 를 어떤 템플릿으로 띄웠는지 모르므로 늘 다시 만든다.
RUNNING_REVISION=""
if [ -f "$STATE" ]; then
    RUNNING_REVISION=$(jq -r '.current.revision // empty' "$STATE")
fi
EDGE_CHANGED=1
if [ "$MODE" = deploy ]; then
    if [ -n "$RUNNING_REVISION" ] \
            && git -C "$SOURCE_DIR" diff --quiet "$RUNNING_REVISION" "$REVISION" -- config/edge 2>/dev/null; then
        EDGE_CHANGED=0
    fi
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
DEPLOY_DB_MODE_EFFECTIVE=$(printf '%s' "${DEPLOY_DB_MODE:-bundled}" | tr '[:upper:]' '[:lower:]')
case "$DEPLOY_DB_MODE_EFFECTIVE" in
    bundled|managed) ;;
    *) fail "DEPLOY_DB_MODE 는 bundled 또는 managed 여야 합니다(현재 값: ${DEPLOY_DB_MODE})." ;;
esac
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.prod.yml)
if [ "$DEPLOY_DB_MODE_EFFECTIVE" = managed ]; then
    COMPOSE+=(-f docker-compose.managed-db.yml)
fi
if [ -n "${DEPLOY_COMPOSE_OVERLAY:-}" ]; then
    COMPOSE+=(-f "$DEPLOY_COMPOSE_OVERLAY")
fi

if [ "$MODE" = deploy ]; then
    export DOCKER_CONFIG="$WORK/docker"
    mkdir -p "$DOCKER_CONFIG"
    printf '%s' "$REGISTRY_TOKEN" | docker login ghcr.io -u x-access-token --password-stdin >/dev/null
    unset REGISTRY_TOKEN
fi

# 새 API 는 기동하면서 Flyway 마이그레이션을 적용하므로 번들 DB 를 먼저 덤프한다. 조회에 실패하거나, DB 컨테이너가
# 멈춰 있거나, 컨테이너 없이 데이터 볼륨만 남아 있으면 덤프할 수 없으니 배포하지 않는다. 관리형 DB(DEPLOY_DB_MODE=managed)는
# 번들 DB 덤프를 건너뛰고 공급자 백업·복원 절차와 deploy.sh 의 관리형 DB 사전 점검에 맡긴다.
if [ "$DEPLOY_DB_MODE_EFFECTIVE" = bundled ]; then
    DB_CONTAINER=$("${COMPOSE[@]}" ps -a -q db) || fail "번들 DB 상태를 조회하지 못했습니다."
    if [ -n "$DB_CONTAINER" ]; then
        [ "$(docker inspect -f '{{.State.Running}}' "$DB_CONTAINER")" = true ] \
            || fail "번들 DB 컨테이너가 멈춰 있어 배포 전 덤프를 할 수 없습니다."
        mkdir -p "$BACKUP_DIR"
        STAMP=$(TZ=Asia/Seoul date +%Y%m%dT%H%M%S)
        if [ "$MODE" = deploy ]; then
            NEWER=()
            if [ -f "$LAST_DEPLOY_OK" ]; then NEWER=(-newer "$LAST_DEPLOY_OK"); fi
            ATTEMPTS=$(find "$BACKUP_DIR" -maxdepth 1 -name '*-from-*-to-*.dump' "${NEWER[@]}" | wc -l)
            [ "$ATTEMPTS" -lt "$MAX_ATTEMPT_DUMPS" ] \
                || fail "마지막 성공 배포 뒤 배포 전 덤프가 ${ATTEMPTS}개입니다 — 배포가 거듭 실패했습니다. 원인을 고치고 덤프를 정리한 뒤 다시 배포합니다."
            DUMP="$BACKUP_DIR/$STAMP-from-${RUNNING_REVISION:0:12}-to-${REVISION:0:12}.dump"
        else
            DUMP="$BACKUP_DIR/$STAMP-restore-to-${REVISION:0:12}.dump"
        fi
        "${COMPOSE[@]}" exec -T db sh -c 'exec pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > "$DUMP.partial"
        mv "$DUMP.partial" "$DUMP"
    else
        DB_VOLUME=$("${COMPOSE[@]}" config --format json | jq -er '.volumes.postgres_data.name') \
            || fail "번들 DB 볼륨 이름을 해석하지 못했습니다."
        VOLUMES=$(docker volume ls -q) || fail "Docker 볼륨 목록을 조회하지 못했습니다."
        if grep -qxF -- "$DB_VOLUME" <<< "$VOLUMES"; then
            fail "DB 컨테이너 없이 데이터 볼륨($DB_VOLUME)만 남아 있습니다. 덤프 없이 마이그레이션하지 않게 배포를 멈춥니다."
        fi
    fi
fi

# 전환 한 번은 앱(deploy.sh)과 edge 다시 만들기까지다. 어느 쪽이 실패해도 아래 되돌리기 분기로 간다 — edge 만 실패한 채 끝내면
# 새 앱이 뜬 상태에서 진입점이 죽고 기록은 직전 가동본을 가리킨다.
# 되돌릴 때 비정상·재시작·종료가 확인된 edge만 먼저 복구한다. deploy.sh가 전체 기동을 기다리므로 여기서 앱을 기다리지 않는다.
if [ "$MODE" = restore ]; then
    edge_id=$("${COMPOSE[@]}" ps -a -q edge) || fail "edge 컨테이너를 조회하지 못했습니다."
    if [ -n "$edge_id" ]; then
        edge_state=$(docker inspect "$edge_id" --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}') || fail "edge 상태를 조회하지 못했습니다."
        case "$edge_state" in
            "running unhealthy"|"restarting "*|"exited "*)
                "${COMPOSE[@]}" up -d --no-deps --force-recreate edge || fail "되돌릴 템플릿으로 edge 를 복구하지 못했습니다."
                EDGE_CHANGED=0 ;;
            "running healthy"|"running starting") ;; # 앱 사전 검증과 전환이 끝난 뒤에만 교체한다.
            *) fail "edge 상태를 판정하지 못했습니다." ;;
        esac
    fi
fi
EDGE_RECREATED=0
roll_out() {
    scripts/deploy.sh "$WORK/release-manifest.json" || return 1
    if [ "$EDGE_CHANGED" -eq 1 ]; then
        EDGE_RECREATED=1
        "${COMPOSE[@]}" up -d --no-deps --force-recreate --wait edge || {
            echo "edge 를 다시 만들지 못했습니다." >&2
            return 1
        }
    fi
}

if ! roll_out; then
    # 배포가 실패하면(헬스 판정 실패 포함) 기록은 마지막 성공 배포를 가리킨 채 남는다. 자동 배포였고 가동본이 있으며 이번 전환에
    # 마이그레이션이 없으면 그 가동본으로 바로 되돌린다. 마이그레이션이 있으면 DB 가 이미 앞으로 갔을 수 있어 앱만 되돌리지 않는다
    # (continuous-deploy.md 4.1: DB 를 먼저 그 전환 직전 덤프로 돌린다). 되돌린 뒤에도 이 배포는 실패로 끝난다.
    [ "$MODE" = deploy ] || fail "되돌리기 배포가 실패했습니다(revision $REVISION). 서버에서 상태를 확인합니다."
    [ -n "$RUNNING_REVISION" ] || fail "첫 배포가 실패했습니다(revision $REVISION). 되돌릴 가동본이 없습니다."
    if ! git -C "$SOURCE_DIR" diff --quiet "$RUNNING_REVISION" "$REVISION" -- api-server/src/main/resources/db/migration; then
        fail "배포가 실패했습니다(revision $REVISION). 이번 전환에 마이그레이션이 있어 앱만 자동으로 되돌리지 않습니다 — continuous-deploy.md 4.1절대로 DB 를 먼저 되돌린 뒤 --restore deployed 를 씁니다."
    fi
    echo "배포가 실패해 직전 가동본(${RUNNING_REVISION:0:12})으로 되돌립니다." >&2
    jq -c '.current' "$STATE" > "$WORK/rollback-manifest.json"
    (umask 022 && git -C "$SOURCE_DIR" checkout --quiet --force --detach "$RUNNING_REVISION")
    API_IMAGE_REF=$(jq -r '.apiImage' "$WORK/rollback-manifest.json")
    FRONTEND_IMAGE_REF=$(jq -r '.frontendImage' "$WORK/rollback-manifest.json")
    export API_IMAGE_REF FRONTEND_IMAGE_REF
    # 방금 새 템플릿으로 다시 만들다 실패한 edge 는 체크아웃으로 돌아온 템플릿을 읽지 않는다. 직전 템플릿으로 먼저 다시 만들어 두어야
    # deploy.sh 의 헬스 판정이 깨진 edge 에서 멈추지 않는다(헬스는 deploy.sh 가 앱과 함께 기다린다).
    if [ "$EDGE_RECREATED" -eq 1 ]; then
        "${COMPOSE[@]}" up -d --no-deps --force-recreate edge \
            || fail "배포가 실패했고 직전 가동본으로도 되돌리지 못했습니다. 서버에서 --restore deployed 로 맞춥니다."
    fi
    scripts/deploy.sh "$WORK/rollback-manifest.json" \
        || fail "배포가 실패했고 직전 가동본으로도 되돌리지 못했습니다. 서버에서 --restore deployed 로 맞춥니다."
    fail "배포가 실패해 직전 가동본(${RUNNING_REVISION:0:12})으로 되돌렸습니다. 원인을 고친 뒤 다시 배포합니다."
fi

# 성공한 뒤에만 기록을 바꾼다. 실패하면 기록은 마지막 성공 배포를 가리킨 채 남아 --restore deployed 가 그리로 맞춘다.
if [ "$MODE" = deploy ]; then
    if [ -f "$STATE" ]; then cp "$STATE" "$WORK/old-state.json"; else echo '{}' > "$WORK/old-state.json"; fi
    jq --slurpfile m "$WORK/release-manifest.json" --arg rev "$REVISION" '
        (.current // null) as $old
        | {current: $m[0],
           previous: (if $old != null and $old != $m[0] then $old else (.previous // null) end),
           highWater: $rev}' "$WORK/old-state.json" > "$STATE.next"
    mv "$STATE.next" "$STATE"
    touch "$LAST_DEPLOY_OK"
elif [ "$RESTORE_TARGET" = previous ]; then
    jq '{current: .previous, previous: .current, highWater: .highWater}' "$STATE" > "$STATE.next"
    mv "$STATE.next" "$STATE"
fi

# 배포 시도 덤프는 성공한 배포 뒤에만 최근 7개로 줄인다. 시도 상한(5) 덕에 이번 전환의 첫 시도 덤프는 그 7개 안에 남는다.
# 되돌리기 덤프와 운영자가 뜬 덤프는 지우지 않는다.
if [ "$MODE" = deploy ] && [ -d "$BACKUP_DIR" ]; then
    find "$BACKUP_DIR" -maxdepth 1 -name '*-from-*-to-*.dump' -printf '%T@ %p\n' | sort -rn | tail -n +8 | cut -d' ' -f2- \
        | xargs -r rm -f
fi

# 받은 릴리스 이미지는 가동본과 직전 가동본(되돌리기용)만 남긴다. 다른 저장소의 이미지는 건드리지 않는다.
KEEP=$(jq -r '.current.apiImage, .current.frontendImage, (.previous // empty | .apiImage, .frontendImage)' "$STATE")
for repository in "ghcr.io/$OWNER/egov-api" "ghcr.io/$OWNER/egov-frontend"; do
    docker images --digests --format '{{.Repository}}@{{.Digest}}' "$repository" | while IFS= read -r reference; do
        case "$reference" in *@sha256:*) ;; *) continue ;; esac
        if ! printf '%s\n' "$KEEP" | grep -qxF "$reference"; then
            docker image rm "$reference" >/dev/null 2>&1 || echo "경고: 지난 이미지를 지우지 못했습니다: $reference" >&2
        fi
    done
done

echo "배포 완료($MODE): revision $REVISION"
