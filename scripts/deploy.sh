#!/bin/bash
set -euo pipefail

# Configuration
APP_NAME="egov-enterprise"
WORKSPACE_DIR=$(pwd)
# [W0-04] 운영 오버레이를 항상 함께 적용한다. base 단독으로 올리면 application-prod.yml 이
#   한 번도 적용되지 않아 개발 형상(dev 시크릿·actuator 확대 노출·비-graceful 종료)이 그대로 운영이 된다.
COMPOSE_FILES=(-f docker-compose.yml -f docker-compose.prod.yml)
ATTACHMENT_MIGRATION_MARKER=".egov-attachment-migration-v1"

# Colors
GREEN='\033[0;32m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}=== Starting Deployment for ${APP_NAME} ===${NC}"

# 두 이미지 push가 모두 끝난 GitHub Release 자산만 배포 입력으로 받는다.
# JSON을 source/eval하지 않으며, 기존 환경 reference가 있으면 같은 쌍인지 대조한다.
if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
    echo "ERROR: 사용법: scripts/deploy.sh <release-manifest.json>" >&2
    exit 1
fi
if ! command -v jq >/dev/null 2>&1; then
    echo "ERROR: release manifest 검증에는 jq가 필요합니다." >&2
    exit 1
fi
if ! command -v openssl >/dev/null 2>&1; then
    echo "ERROR: JWT 비대칭 키쌍 검증에는 openssl이 필요합니다." >&2
    exit 1
fi
RELEASE_MANIFEST="$1"
if ! MANIFEST_VALUES=$(jq -ers '
    if length != 1 then error("Invalid complete release manifest.") else .[0] end
    | if type == "object" and
    (keys == ["apiImage", "frontendImage", "revision", "schemaVersion"]) and
    .schemaVersion == 1 and
    (.revision | type == "string" and test("^([0-9a-f]{40}|[0-9a-f]{64})$") and (test("[[:space:]]") | not)) and
    (.apiImage | type == "string" and test("^[a-z0-9][a-z0-9._:/-]*@sha256:[0-9a-f]{64}$") and (test("[[:space:]]") | not)) and
    (.frontendImage | type == "string" and test("^[a-z0-9][a-z0-9._:/-]*@sha256:[0-9a-f]{64}$") and (test("[[:space:]]") | not))
    then [.apiImage, .frontendImage, .revision] | @tsv
    else error("Invalid complete release manifest.") end
' -- "$RELEASE_MANIFEST" 2>/dev/null); then
    echo "ERROR: 완성된 API/frontend digest release manifest가 필요합니다." >&2
    exit 1
fi
# 검증한 단일 parse 결과만 소비한다. 원본 파일을 필드별로 다시 읽지 않는다.
IFS=$'\t' read -r MANIFEST_API_IMAGE MANIFEST_FRONTEND_IMAGE MANIFEST_REVISION <<< "$MANIFEST_VALUES"
if { [ -n "${API_IMAGE_REF:-}" ] && [ "$API_IMAGE_REF" != "$MANIFEST_API_IMAGE" ]; } ||
   { [ -n "${FRONTEND_IMAGE_REF:-}" ] && [ "$FRONTEND_IMAGE_REF" != "$MANIFEST_FRONTEND_IMAGE" ]; }; then
    echo "ERROR: 환경의 이미지 reference와 release manifest가 다릅니다." >&2
    exit 1
fi
export API_IMAGE_REF="$MANIFEST_API_IMAGE" FRONTEND_IMAGE_REF="$MANIFEST_FRONTEND_IMAGE"

# 1. 배포 필수 시크릿 검증
#    [W0-04] 종전에는 서명 비밀 미설정 시 **저장소에 커밋된 dev 키를 경고만 남기고 그대로 주입**했다.
#    공개 저장소의 서명 키로 운영 토큰을 서명하면 임의 esntlId 를 subject 로 하는 토큰을 누구나 위조할 수 있다.
#    조용한 대체를 금지하고 배포를 중단한다. [ADR-0060 2차 · 2026-11-25] 서명은 ES256 키링(아래 둘)만 쓰고
#    HMAC 서명 비밀(JWT_SECRET)은 요구·전달하지 않는다 — Next 에 서명 비밀을 두지 않기 위해서다.
MISSING=""
# [W1-13 정합] MAIL_HOST 는 docker-compose.prod.yml 이 `${MAIL_HOST:?...}` 로 이미 하드 차단한다.
#   이 목록에서 빠져 있으면 사전 검증을 통과한 뒤 `docker compose up` 단계에서 죽어,
#   운영자가 받는 안내가 갈린다. 차단 지점을 여기로 앞당겨 메시지를 한 곳으로 모은다.
for v in JWT_SIGNING_ACTIVE_KID JWT_SIGNING_KEYS_JSON JWT_VERIFY_KEYS_JSON ALGORITHM_KEY DB_URL DB_USERNAME DB_PASSWORD ADMIN_INITIAL_PASSWORD MAIL_HOST CORS_ORIGIN_1; do
    eval "val=\${$v:-}"
    if [ -z "$val" ]; then
        MISSING="$MISSING $v"
    fi
done
if [ -n "$MISSING" ]; then
    echo "ERROR: 다음 필수 시크릿이 설정되지 않았습니다:$MISSING" >&2
    echo "       배포를 중단합니다. 개발용 기본값으로 대체하지 않습니다." >&2
    exit 1
fi

# [ADR-0054] docker-compose.prod.yml 은 MFA_REQUIRE_PROTECTED 기본값을 true 로 둔다.
#   deploy.sh 는 .env 를 읽지 않고 export 된 셸 환경변수만 읽는다.
#   오타 값(예: no/0)이 조용히 비활성화로 해석되지 않게 true/false 만 허용하고,
#   true 일 때는 키링 두 변수(MFA_ACTIVE_KEY_ID·MFA_KEYS_JSON) 누락을 이미지 pull 전에 즉시 차단한다.
#   운영 기본(true)으로 배포하기 전에 MFA_RECOVER 담당 배정·키 백업·복구코드 보관 절차가 준비돼 있어야 한다.
MFA_REQUIRE_PROTECTED_EFFECTIVE=$(printf '%s' "${MFA_REQUIRE_PROTECTED:-true}" | tr '[:upper:]' '[:lower:]')
case "$MFA_REQUIRE_PROTECTED_EFFECTIVE" in
    true)
        MFA_MISSING=""
        for v in MFA_ACTIVE_KEY_ID MFA_KEYS_JSON; do
            eval "val=\${$v:-}"
            if [ -z "$val" ]; then
                MFA_MISSING="$MFA_MISSING $v"
            fi
        done
        if [ -n "$MFA_MISSING" ]; then
            echo "ERROR: 운영 보호계정 MFA 강제(MFA_REQUIRE_PROTECTED=true, 기본값)에는 키링 시크릿이 필수입니다:$MFA_MISSING" >&2
            echo "       강제 활성화 전 MFA_RECOVER 담당 배정·암호화 키 백업·복구코드 보관 준비를 함께 확인하십시오(ADR-0054)." >&2
            echo "       승인된 전환 유예로 비활성화하려면 셸 환경에 export MFA_REQUIRE_PROTECTED=false 를 명시하십시오(.env 만으로는 deploy.sh 에 반영되지 않음)." >&2
            exit 1
        fi
        ;;
    false) ;;
    *)
        echo "ERROR: MFA_REQUIRE_PROTECTED 는 true 또는 false 여야 합니다(현재 값: ${MFA_REQUIRE_PROTECTED:-})." >&2
        exit 1
        ;;
esac

# 운영 API 는 업로드 악성코드 검사기(UploadContentScanner 빈)를 실은 이미지이거나 FILE_UPLOAD_ALLOW_UNSCANNED=true 여야 기동한다
#   (UploadContentScanGuard). 이 스크립트는 이미지에 검사기가 있는지 알 수 없어서, 기존 컨테이너를 바꾼 뒤에야 기동 실패로
#   알게 되지 않도록 어느 쪽인지 배포 전에 명시하게 한다 — 검사기를 실은 이미지면 false, 아니면 true.
UPLOAD_SCAN_CHOICE=$(printf '%s' "${FILE_UPLOAD_ALLOW_UNSCANNED:-}" | tr '[:upper:]' '[:lower:]')
if [ "$UPLOAD_SCAN_CHOICE" != "true" ] && [ "$UPLOAD_SCAN_CHOICE" != "false" ]; then
    echo "ERROR: FILE_UPLOAD_ALLOW_UNSCANNED 를 true 또는 false 로 명시해야 합니다(현재 값: ${FILE_UPLOAD_ALLOW_UNSCANNED:-없음})." >&2
    echo "       검사기(UploadContentScanner 빈)를 실은 이미지면 false, 확장자·파일 머리 대조만으로 업로드를 받으려면 true 입니다." >&2
    echo "       셸 환경에 export 해야 반영됩니다(.env 만으로는 반영되지 않음). docs/04-operations/upload-malware-scanning.md 참고." >&2
    exit 1
fi

# [2026-11-17] 운영 배포는 주민등록번호 키링(AES-256-GCM)을 필수로 요구한다. 비우면 앱이 종전 ARIA 유틸(IV·무결성 없음 —
#   같은 값은 같은 암호문)로 새 값을 암호화한다. 기존 ARIA 암호문은 키링을 켜도 그대로 읽히고, 새로 쓰는 값부터 v2 봉투가 된다.
#   키 생성·백업·회전은 docs/04-operations/crypto-key-rotation.md §2·§7.1 을 따른다(잃으면 v2 값을 읽지 못한다).
#   개발·격리 스모크는 이 스크립트를 쓰지 않으므로 영향이 없다.
for v in RRNO_ACTIVE_KEY_ID RRNO_KEYS_JSON; do
    eval "val=\${$v:-}"
    if [ -z "$val" ]; then
        echo "ERROR: 운영 배포에는 주민등록번호 키링 RRNO_ACTIVE_KEY_ID와 RRNO_KEYS_JSON이 모두 필요합니다(누락: $v)." >&2
        echo "       키 생성·보관은 docs/04-operations/crypto-key-rotation.md §2·§7.1 을 따르십시오. 기존 ARIA 암호문은 그대로 읽힙니다." >&2
        exit 1
    fi
done
if ! printf '%s' "$RRNO_KEYS_JSON" | jq -e --arg active "$RRNO_ACTIVE_KEY_ID" '
    ($active | test("\\A[A-Za-z0-9_-]{1,32}\\z"))
    and (type == "object")
    and (length >= 1 and length <= 16)
    and has($active)
    and (to_entries | all(
        (.key | test("\\A[A-Za-z0-9_-]{1,32}\\z"))
        and (.value | type == "string" and length == 44 and test("\\A[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=\\z"))
    ))
' >/dev/null 2>&1; then
    echo "ERROR: RRNO 키링 설정(RRNO_ACTIVE_KEY_ID/RRNO_KEYS_JSON)이 올바르지 않습니다. keyId([A-Za-z0-9_-]{1,32}, 최대 16개)와 32바이트 표준 Base64(44자) 및 활성 키 포함 여부를 확인해 주세요." >&2
    exit 1
fi

# [ADR-0060 1차 배포] ES256 서명 개인키 키링(API)과 공개키(Next) 정합성 및 개발용 키 차단 사전 검증
if ! printf '%s' "$JWT_SIGNING_KEYS_JSON" | jq -e --arg kid "$JWT_SIGNING_ACTIVE_KID" '
    ($kid | test("\\A[A-Za-z0-9._-]{1,64}\\z"))
    and ($kid != "dev-es256-1")
    and (type == "object")
    and (length >= 1 and length <= 16)
    and has($kid)
    and (to_entries | all(
        (.key | test("\\A[A-Za-z0-9._-]{1,64}\\z"))
        and (.value | type == "string" and (gsub("\\s+"; "") | (length >= 4 and (length % 4) == 0 and test("\\A[A-Za-z0-9+/]+={0,2}\\z"))))
    ))
' >/dev/null 2>&1; then
    echo "ERROR: JWT 서명 키링(JWT_SIGNING_ACTIVE_KID/JWT_SIGNING_KEYS_JSON)이 올바르지 않습니다. 운영 키를 생성해 주입해 주세요." >&2
    exit 1
fi

DEV_JWT_VERIFY_SPKI_B64="MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEFCkLmpfLgQUqDWWzzBAdV7oKO7Hvtltivk4PlGoMa+dn+6myuWj6EcyRdFFvm0CgWhIiqpujMY7lBU5LmpKGsw=="
if ! printf '%s' "$JWT_VERIFY_KEYS_JSON" | jq -e --arg kid "$JWT_SIGNING_ACTIVE_KID" --arg devPub "$DEV_JWT_VERIFY_SPKI_B64" '
    (type == "object")
    and (length >= 1 and length <= 16)
    and has($kid)
    and (to_entries | all(
        (.key | test("\\A[A-Za-z0-9._-]{1,64}\\z"))
        and (.key != "dev-es256-1")
        and (.value | type == "string" and (gsub("\\s+"; "") | (length >= 4 and (length % 4) == 0 and test("\\A[A-Za-z0-9+/]+={0,2}\\z") and . != $devPub)))
    ))
' >/dev/null 2>&1; then
    echo "ERROR: JWT 검증 공개키(JWT_VERIFY_KEYS_JSON)가 활성 서명 kid를 포함하지 않거나 개발용 공개키를 사용했습니다." >&2
    exit 1
fi

while IFS= read -r signing_kid; do
    [ -n "$signing_kid" ] || continue
    DERIVED_SPKI_B64=$(printf '%s' "$JWT_SIGNING_KEYS_JSON" \
        | jq -r --arg k "$signing_kid" '.[$k]' \
        | tr -d '[:space:]' \
        | (base64 -d 2>/dev/null || base64 --decode 2>/dev/null || base64 -D 2>/dev/null) \
        | openssl pkey -inform DER -pubout -outform DER 2>/dev/null \
        | base64 \
        | tr -d '\r\n' || true)
    if [ -z "$DERIVED_SPKI_B64" ] || [ "$DERIVED_SPKI_B64" = "$DEV_JWT_VERIFY_SPKI_B64" ]; then
        echo "ERROR: JWT 서명 키링(kid=$signing_kid)이 올바른 운영 PKCS#8 개인키가 아닙니다." >&2
        exit 1
    fi
    EXPECTED_SPKI_B64=$(printf '%s' "$JWT_VERIFY_KEYS_JSON" | jq -r --arg k "$signing_kid" '.[$k] // empty' | tr -d '[:space:]')
    if [ -n "$EXPECTED_SPKI_B64" ] && [ "$DERIVED_SPKI_B64" != "$EXPECTED_SPKI_B64" ]; then
        echo "ERROR: JWT 서명 개인키와 검증 공개키(kid=$signing_kid)가 한 키쌍이 아닙니다." >&2
        exit 1
    fi
done < <(printf '%s' "$JWT_SIGNING_KEYS_JSON" | jq -r 'keys[]')

# 같은 호스트의 다른 컨테이너와 이름·호스트 포트가 겹치는 경우처럼 서버에만 있는 조정은 서버에 둔 overlay 하나로 더한다.
# 저장소의 compose 보다 뒤에 겹치므로 그 파일은 운영자만 쓸 수 있는 곳에 둔다. 아래 DB 모드 검사가 실제 기동과 같은
# 구성을 보도록 검사 전에 파일 목록에 넣는다.
if [ -n "${DEPLOY_COMPOSE_OVERLAY:-}" ] && [ ! -f "$DEPLOY_COMPOSE_OVERLAY" ]; then
    echo "ERROR: DEPLOY_COMPOSE_OVERLAY 파일이 없습니다: $DEPLOY_COMPOSE_OVERLAY" >&2
    exit 1
fi
add_server_overlay() {
    if [ -n "${DEPLOY_COMPOSE_OVERLAY:-}" ]; then
        COMPOSE_FILES+=(-f "$DEPLOY_COMPOSE_OVERLAY")
    fi
}

# DB 배포 모드(bundled 기본값 / managed 외부 관리형 PostgreSQL).
# 오타 값이 조용히 번들 DB 나 미검증 외부 DB 로 넘어가지 않도록 bundled·managed 만 허용한다.
DEPLOY_DB_MODE_EFFECTIVE=$(printf '%s' "${DEPLOY_DB_MODE:-bundled}" | tr '[:upper:]' '[:lower:]')
if [ "$DEPLOY_DB_MODE_EFFECTIVE" = "bundled" ]; then
case "$DB_URL" in
    jdbc:postgresql://db:5432/egovdb|jdbc:postgresql://db:5432/egovdb\?*) ;;
    *)
        echo "ERROR: 현재 DEPLOY_DB_MODE=bundled 는 compose 번들 DB(jdbc:postgresql://db:5432/egovdb) 전용입니다." >&2
        echo "       외부 관리형 PostgreSQL 을 쓰려면 export DEPLOY_DB_MODE=managed 와 DB_SSL_CA_DIR 을 설정하고 공급자 백업·복원 절차를 따르십시오." >&2
        exit 1
        ;;
esac
    add_server_overlay
elif [ "$DEPLOY_DB_MODE_EFFECTIVE" = "managed" ]; then
    if ! command -v node >/dev/null 2>&1; then
        echo "ERROR: DEPLOY_DB_MODE=managed 사전 검증에는 node가 필요합니다." >&2
        exit 1
    fi
    if [ ! -f "$WORKSPACE_DIR/docker-compose.managed-db.yml" ] || [ ! -f "$WORKSPACE_DIR/scripts/managed-db-env-check.mjs" ]; then
        echo "ERROR: 관리형 DB 오버레이(docker-compose.managed-db.yml) 또는 검증 스크립트(scripts/managed-db-env-check.mjs)가 없습니다." >&2
        exit 1
    fi
    node "$WORKSPACE_DIR/scripts/managed-db-env-check.mjs" --check-ca-files --defer-runtime-uid
    COMPOSE_FILES+=(-f docker-compose.managed-db.yml)
    add_server_overlay
    if ! MANAGED_SERVICES=$(docker compose "${COMPOSE_FILES[@]}" config --services 2>/dev/null); then
        echo "ERROR: DEPLOY_DB_MODE=managed compose 구성을 해석하지 못했습니다." >&2
        exit 1
    fi
    NL=$'\n'
    case "${NL}${MANAGED_SERVICES//$'\r'/}${NL}" in
        *"${NL}db${NL}"*)
            echo "ERROR: DEPLOY_DB_MODE=managed 에서 번들 db 서비스가 활성화되어 있습니다(COMPOSE_PROFILES 등을 확인하십시오)." >&2
            exit 1
            ;;
    esac
    if ! EXISTING_BUNDLED_DB=$(docker compose -f docker-compose.yml -f docker-compose.prod.yml ps -q db 2>/dev/null); then
        echo "ERROR: DEPLOY_DB_MODE=managed 사전 점검 중 compose 번들 db 상태를 조회하지 못했습니다." >&2
        exit 1
    fi
    if ! EXISTING_NAMED_DB=$(docker ps -a --format '{{.Names}}' 2>/dev/null); then
        echo "ERROR: DEPLOY_DB_MODE=managed 사전 점검 중 Docker 컨테이너 목록을 조회하지 못했습니다." >&2
        exit 1
    fi
    EXISTING_NAMED_DB_MATCH=0
    case "${NL}${EXISTING_NAMED_DB//$'\r'/}${NL}" in
        *"${NL}egov-postgres${NL}"*)
            EXISTING_NAMED_DB_MATCH=1
            ;;
    esac
    if [ -n "$EXISTING_BUNDLED_DB" ] || [ "$EXISTING_NAMED_DB_MATCH" -eq 1 ]; then
        echo "ERROR: DEPLOY_DB_MODE=managed 전환 전에 기존 번들 db 컨테이너(egov-postgres)를 중지·백업한 뒤 정리하십시오." >&2
        exit 1
    fi
else
    echo "ERROR: DEPLOY_DB_MODE 는 bundled 또는 managed 만 허용합니다." >&2
    exit 1
fi

# edge 는 받는 중인 요청 본문을 /tmp(tmpfs)에 두고, 그 바이트는 edge 컨테이너의 메모리 상한에 든다. 상한이 /tmp 크기에 가까우면
# 겹친 업로드에서 edge 가 OOM 으로 종료돼 받던 연결이 모두 끊긴다 — 기존 컨테이너를 바꾸기 전에 서버 overlay 까지 겹친 최종
# 구성으로 확인한다. 여유 32MiB 는 edge 가 본문 합계 위에 더 쓴 실측 최고(25MiB)를 덮는다. 상한이 없거나 /tmp 크기를
# size=<숫자>[kmg] 로 읽을 수 없는 구성(무제한·비율·긴 문법)은 판정하지 않는다. 해석된 구성에는 시크릿이 들어 있고 이 출력은
# 공개 배포 로그로 가므로 두 명령의 오류 출력은 버린다.
if ! EDGE_MEMORY_SHORTFALL=$(docker compose "${COMPOSE_FILES[@]}" config --format json 2>/dev/null | jq -er '
    def bytes: capture("^(?<n>[0-9]+)(?<u>[kmg]?)b?$") | (.n | tonumber) * ({"": 1, "k": 1024, "m": 1048576, "g": 1073741824}[.u]);
    (.services.edge // {}) as $edge
    | ($edge.mem_limit // "0" | tostring | ascii_downcase | bytes) as $limit
    | ([$edge.tmpfs] | flatten
        | map(strings | ascii_downcase | select(startswith("/tmp:")) | capture("[:,]size=(?<size>[0-9]+[kmg]?)(,|$)").size | bytes)
        | last // 0) as $tmp
    | if $limit > 0 and $tmp > 0 and $limit < $tmp + 33554432
      then "\($limit / 1048576 | floor) \($tmp / 1048576 | floor)" else "" end
' 2>/dev/null); then
    echo "ERROR: 최종 compose 구성에서 edge 의 메모리 상한과 /tmp 크기를 읽지 못했습니다(서버에서 docker compose config --quiet 로 확인하십시오)." >&2
    exit 1
fi
if [ -n "$EDGE_MEMORY_SHORTFALL" ]; then
    echo "ERROR: edge 메모리 상한(${EDGE_MEMORY_SHORTFALL% *}MiB)이 edge /tmp(${EDGE_MEMORY_SHORTFALL#* }MiB)에 32MiB 를 더한 값보다 작습니다." >&2
    echo "       EDGE_MEM_LIMIT 를 올리십시오(docs/04-operations/deployment-topology-boundary.md 4절)." >&2
    exit 1
fi

# 운영 배포와 백업/복원은 같은 immutable release 이미지를 사용해야 한다. 로컬 checkout을
# `up --build`로 즉석 빌드하면 registry에서 다시 얻을 수 없어 clean host 복원이 불가능하고,
# 백업 manifest의 image provenance도 거짓이 된다. API/프런트 이미지는 동일 revision label을
# 가진 digest reference만 허용한다.
for v in API_IMAGE_REF FRONTEND_IMAGE_REF; do
    eval "ref=\${$v:-}"
    if ! printf '%s\n' "$ref" | grep -Eq '^[^[:space:]@]+@sha256:[0-9a-f]{64}$'; then
        echo "ERROR: $v 는 pull 가능한 registry digest reference여야 합니다." >&2
        exit 1
    fi
    if ! docker image inspect "$ref" >/dev/null 2>&1; then
        docker pull "$ref"
    fi
done

API_RELEASE_REVISION=$(docker image inspect "$API_IMAGE_REF" \
    --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
FRONTEND_RELEASE_REVISION=$(docker image inspect "$FRONTEND_IMAGE_REF" \
    --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
if ! printf '%s\n' "$API_RELEASE_REVISION" | grep -Eq '^([0-9a-f]{40}|[0-9a-f]{64})$' || \
   [ "$API_RELEASE_REVISION" != "$FRONTEND_RELEASE_REVISION" ] ||
   [ "$API_RELEASE_REVISION" != "$MANIFEST_REVISION" ]; then
    echo "ERROR: API와 frontend 이미지는 같은 유효한 release revision label을 가져야 합니다." >&2
    exit 1
fi

if [ "$DEPLOY_DB_MODE_EFFECTIVE" = "managed" ]; then
    if ! CA_CERT_IN_CONTAINER=$(node "$WORKSPACE_DIR/scripts/managed-db-env-check.mjs" --print-sslrootcert); then
        echo "ERROR: DB_URL 에서 검증된 sslrootcert 경로를 추출하지 못했습니다." >&2
        exit 1
    fi
    CA_CERT_IN_CONTAINER="${CA_CERT_IN_CONTAINER//$'\r'/}"
    if ! MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' docker run --rm --entrypoint sh -v "${DB_SSL_CA_DIR}:/app/certs/db:ro" "$API_IMAGE_REF" -c 'test -f "$1" && test -r "$1" && head -c 1 "$1" >/dev/null' _ "$CA_CERT_IN_CONTAINER" >/dev/null 2>&1; then
        echo "ERROR: API 컨테이너 실행 계정으로 마운트된 CA 인증서(${CA_CERT_IN_CONTAINER})를 읽을 수 없습니다(소유권·권한·userns-remap 확인 필요)." >&2
        exit 1
    fi
fi

# 2. 첨부 저장소 첫 전환 안전장치
#
# 이 배포가 attachment_storage named volume 을 처음 도입할 때, 기존 egov-api 컨테이너의
# /app/storage 는 컨테이너 쓰기 계층에 있다. 그 상태에서 곧바로 `compose up` 하면 기존
# 컨테이너가 제거되고 새 빈 볼륨이 붙어, DB 레코드는 남지만 첨부 실물은 잃는다.
#
# 기존 컨테이너가 이미 이번 compose 가 가리키는 볼륨을 쓰는 경우와 완전한 신규 설치만
# 자동 진행한다. 그 외에는 런북에 따라 기존 데이터를 목표 볼륨으로 복사하고 무결성을
# 확인한 뒤 marker 를 만든 경우에만 진행한다. marker 없는 볼륨을 임의로 통과시키지 않는다.
resolve_attachment_volume() {
    docker compose "${COMPOSE_FILES[@]}" config | awk '
        /^volumes:$/ { in_volumes = 1; next }
        in_volumes && /^[^[:space:]]/ { exit }
        in_volumes && /^  attachment_storage:$/ { in_target = 1; next }
        in_target && /^    name:/ {
            sub(/^    name:[[:space:]]*/, "")
            gsub(/^['\''"]|['\''"]$/, "")
            print
            exit
        }
        in_target && /^  [^[:space:]]/ { exit }
    '
}

if docker inspect egov-api >/dev/null 2>&1; then
    ATTACHMENT_VOLUME=$(resolve_attachment_volume)
    if [ -z "$ATTACHMENT_VOLUME" ]; then
        echo "ERROR: compose 형상에서 attachment_storage 실제 볼륨명을 해석하지 못했습니다." >&2
        exit 1
    fi

    CURRENT_ATTACHMENT_VOLUME=$(docker inspect egov-api --format \
        '{{range .Mounts}}{{if eq .Destination "/app/storage"}}{{if eq .Type "volume"}}{{.Name}}{{else}}{{.Source}}{{end}}{{end}}{{end}}')

    if [ "$CURRENT_ATTACHMENT_VOLUME" != "$ATTACHMENT_VOLUME" ]; then
        if ! docker volume inspect "$ATTACHMENT_VOLUME" >/dev/null 2>&1; then
            echo "ERROR: 기존 egov-api의 첨부 저장소가 목표 볼륨으로 이관되지 않았습니다." >&2
            echo "       docs/04-operations/backup-and-restore-runbook.md의 '최초 볼륨 전환' 절차를 먼저 실행하십시오." >&2
            exit 1
        fi

        LEGACY_API_IMAGE=$(docker inspect egov-api --format '{{.Image}}')
        if ! docker run --rm --user 0:0 --entrypoint sh \
            -v "${ATTACHMENT_VOLUME}:/migration:ro" \
            "$LEGACY_API_IMAGE" -c "test -f /migration/${ATTACHMENT_MIGRATION_MARKER}"; then
            echo "ERROR: 목표 첨부 볼륨의 이관 완료 marker를 확인하지 못했습니다." >&2
            echo "       기존 컨테이너를 재생성하지 않았습니다. 런북의 복사·무결성 검증을 완료하십시오." >&2
            exit 1
        fi
    fi
fi

# 새 API 는 기동하면서 마이그레이션을 적용하고, 끝나야 정상이 된다. 마이그레이션이 바뀐 전환은 그 문장의 가장 긴 상한(30분)보다 길게
# 기다린다. 그 밖의 전환은 기본 유예를 써서, 떠 있지만 응답하지 않는 앱을 일찍 실패로 판정하고 수신기가 직전 가동본으로 되돌리게 한다.
# 정상인 가동본만 자기 마이그레이션을 모두 마쳤다고 볼 수 있다. 가동본이 없거나 정상이 아니거나 커밋을 비교하지 못하면 길게 기다린다.
if [ -z "${API_HEALTH_START_PERIOD:-}" ]; then
    read -r RUNNING_HEALTH RUNNING_REVISION RUNNING_GRACE <<< "$(docker inspect egov-api --format \
        '{{.State.Health.Status}} {{index .Config.Labels "org.opencontainers.image.revision"}} {{.Config.Healthcheck.StartPeriod}}' 2>/dev/null)"
    if [ "$RUNNING_HEALTH" = healthy ] && [ "$RUNNING_REVISION" = "$MANIFEST_REVISION" ]; then
        # 같은 릴리스를 다시 올릴 때(재실행·자동 되돌리기) 유예가 달라지면 Compose 가 정상인 API 를 다시 만든다. 단위 없는 값은 나노초다.
        [[ $RUNNING_GRACE == *[!0-9]* ]] || RUNNING_GRACE+=ns
        export API_HEALTH_START_PERIOD=$RUNNING_GRACE
    elif [ "$RUNNING_HEALTH" != healthy ] || ! git diff --quiet "$RUNNING_REVISION" "$MANIFEST_REVISION" -- \
            ':(glob)**/src/main/resources/db/migration/**' 2>/dev/null; then
        export API_HEALTH_START_PERIOD=35m
        echo "마이그레이션이 바뀌었거나 가동본을 판정할 수 없어 API 시작 유예를 ${API_HEALTH_START_PERIOD}으로 늘립니다."
    fi
fi

# 4. 검증한 immutable release 이미지로 Docker Compose 기동
echo -e "${GREEN}Starting Verified Release Containers...${NC}"
# docker-compose(v1) 는 GitHub 러너·최신 Docker 배포에서 제거됐다 — v2 서브커맨드를 쓴다.
docker compose "${COMPOSE_FILES[@]}" up --no-build -d --wait

# 5. Compose의 이름/과거 컨테이너 상태가 아니라 이번에 기동한 두 서비스의 image와 health를
#    검증한다. 이전 egov-api만 healthy인 상태나 frontend 단독 실패를 성공으로 오판하지 않는다.
API_CONTAINER=$(docker compose "${COMPOSE_FILES[@]}" ps -q api)
FRONTEND_CONTAINER=$(docker compose "${COMPOSE_FILES[@]}" ps -q frontend)
if [ -z "$API_CONTAINER" ] || [ -z "$FRONTEND_CONTAINER" ]; then
    echo "ERROR: 이번 release의 api/frontend 컨테이너를 모두 찾지 못했습니다." >&2
    exit 1
fi

if [ "$(docker inspect "$API_CONTAINER" --format '{{.Image}}')" != \
     "$(docker image inspect "$API_IMAGE_REF" --format '{{.Id}}')" ] || \
   [ "$(docker inspect "$FRONTEND_CONTAINER" --format '{{.Image}}')" != \
     "$(docker image inspect "$FRONTEND_IMAGE_REF" --format '{{.Id}}')" ]; then
    echo "ERROR: 실행 중인 컨테이너가 검증한 digest release 이미지와 다릅니다." >&2
    exit 1
fi

# 브라우저 진입점인 edge까지 정상이어야 배포가 완료된다.
EDGE_CONTAINER=$(docker compose "${COMPOSE_FILES[@]}" ps -q edge)
for container in "$API_CONTAINER" "$FRONTEND_CONTAINER" "$EDGE_CONTAINER"; do
    if [ -z "$container" ] || [ "$(docker inspect "$container" --format '{{.State.Health.Status}}')" != "healthy" ]; then
        echo "ERROR: api/frontend/edge 가 모두 healthy 상태가 아닙니다." >&2
        exit 1
    fi
done
echo -e "${GREEN}API, frontend and edge are healthy on the verified release images.${NC}"

# 배포와 독립된 관측이다. 조회 실패나 예상 밖 출력은 원문을 남기지 않고 미확인으로 표시한다.
if [[ $DEPLOY_DB_MODE_EFFECTIVE == bundled && $DB_URL == jdbc:postgresql:* ]]; then
    if summary=$(timeout -k 2s 10s docker compose "${COMPOSE_FILES[@]}" exec -T db sh -c \
        'exec psql -XqAtw -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' 2>/dev/null <<'SQL'
BEGIN READ ONLY;
SET LOCAL statement_timeout = '3s';
SELECT version, to_char(installed_on, 'YYYY-MM-DD"T"HH24:MI:SS'),
       (SELECT count(*) FROM public.flyway_schema_history WHERE NOT success),
       (SELECT count(*) FROM pg_catalog.pg_constraint
        WHERE connamespace = 'public'::regnamespace AND contype = 'c' AND NOT convalidated)
FROM public.flyway_schema_history
WHERE success AND version IS NOT NULL
ORDER BY installed_rank DESC LIMIT 1;
COMMIT;
SQL
    ) && [[ $summary =~ ^([0-9]+(\.[0-9]+)*)\|([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})\|([0-9]+)\|([0-9]+)$ ]]; then
        printf 'Flyway (public) %s latest=%s installed_on=%s failed=%s unvalidated_checks=%s\n' \
            "$MANIFEST_REVISION" "${BASH_REMATCH[1]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]}" "${BASH_REMATCH[5]}"
    else
        echo "Flyway (public) unavailable" >&2
    fi
fi

echo -e "${BLUE}=== Deployment Completed Successfully ===${NC}"
# Next(3000)는 운영에서 호스트에 공개하지 않는다 — 접속은 edge 로만 한다(사용자 IP 신뢰 경계).
echo -e "Frontend (edge): http://localhost:${EDGE_HTTP_PORT:-80}"
echo -e "Backend API: http://localhost:8080/api/v1"
# prod 프로파일은 springdoc 을 비활성화하므로 Swagger UI 안내를 출력하지 않는다.
