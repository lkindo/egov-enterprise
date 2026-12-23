# Stage 1: Build
# Gradle 버전 단일 정본은 gradle-wrapper.properties 다(PIT 호환성으로 <9.8.0 고정).
FROM eclipse-temurin:21-jdk-alpine-3.24@sha256:c07bb82e004a166b5d3d63b84ad70e2e822f228505e2e0c0b8dfdc2890d22f13 AS builder
WORKDIR /app
# Only copy dependency files first for better caching
COPY gradle /app/gradle
COPY gradlew /app/gradlew
COPY build.gradle /app/
COPY settings.gradle /app/
COPY gradle.properties /app/
# [2026-07-26 정정] business-suite 는 business-core / business-app 으로 분할돼 **존재하지 않는다.**
#   없는 경로를 COPY 하면 이미지 빌드가 즉시 실패하고, 그 결과 `docker compose up -d db api` 가
#   컨테이너를 하나도 만들지 못한 채 exit 1 로 죽는다 — E2E 잡이 이 지점에서 실패했다(실측).
#   당시 이 드리프트는 CI 이미지 빌드 단계에서 뒤늦게 드러났다.
#   settings.gradle 의 include 목록과 1:1 로 유지할 것.
COPY foundation/build.gradle /app/foundation/
COPY business-core/build.gradle /app/business-core/
COPY business-app/build.gradle /app/business-app/
COPY api-server/build.gradle /app/api-server/
COPY migration-tool/build.gradle /app/migration-tool/
COPY gradle/libs.versions.toml /app/gradle/

# [방어] gradlew 의 실행 비트가 없으면 `/bin/sh: ./gradlew: Permission denied` 로 빌드가 죽는다.
#   git 인덱스 모드를 100755 로 교정했지만(2026-07-26), Windows 체크아웃 등으로 모드가 유실되는
#   경로가 있어 이미지 안에서 한 번 더 보장한다. Windows 로컬 Docker 빌드는 exec 비트가 없어
#   임의로 755 를 부여하므로 **이 결함을 재현하지 못한다** — 로컬 성공이 CI 성공을 보장하지 않았다.
#
# [방어 2 / 2026-07-28 신설] CR 제거. 실행비트가 있어도 줄바꿈이 CRLF 면 shebang 이 `#!/bin/sh\r`
#   로 읽혀 커널이 인터프리터를 찾지 못하고 **exit 127** 로 죽는다(Permission denied 가 아니라
#   "not found" 라 원인이 전혀 달라 보인다). 실측(2026-07-28): core.autocrlf=true 인 Windows
#   체크아웃에서 정확히 이 증상으로 이미지 빌드가 실패했다. 근본 해결은 `.gitattributes` 의
#   `gradlew text eol=lf` 이며, 여기서는 그 설정이 없는 클론에서도 빌드가 서도록 한 번 더 막는다.
RUN sed -i 's/\r$//' ./gradlew && chmod +x ./gradlew

# Build dependencies only
RUN ./gradlew :api-server:classes --no-daemon || true

# Copy source and build
COPY . .

# [필수] 위 `COPY . .` 가 gradlew 를 호스트 원본으로 **다시 덮어쓴다** — 앞선 sed/chmod 방어는
#   이 시점에 통째로 무효화된다. 따라서 소스 복사 직후 한 번 더 보장해야 실효가 있다.
#   (이 줄이 없으면 위의 방어는 vacuous 하며, 실제 실패 지점은 언제나 아래 bootJar 였다.)
RUN sed -i 's/\r$//' ./gradlew && chmod +x ./gradlew

# 의존성 저장소가 요청을 제한할 때만 기다린다. 다른 실패와 마지막 실패는 Gradle 종료 코드를 보존한다.
RUN set -- ./gradlew :api-server:bootJar -x test --no-daemon; \
    log=$(mktemp) || exit 1; trap 'rm -f "$log"' EXIT; \
    for delay in 15 45 0; do \
        if "$@" >"$log" 2>&1; then cat "$log"; exit 0; else status=$?; fi; \
        cat "$log" >&2; \
        if [ "$delay" = 0 ] || ! grep -q 'Received status code 429 from server' "$log"; then exit "$status"; fi; \
        echo "Gradle dependency HTTP 429, retrying in ${delay}s" >&2; \
        sleep "$delay" || exit "$status"; \
    done

# Stage 2: Run
FROM eclipse-temurin:21-jre-alpine-3.24@sha256:5d7689f47d670aca766b9503a70bccc2d73b4eb9221ae8f714ae958313c4ce70
ARG BASELINE_BUILD_SHA
ARG BASELINE_BUILD_INPUT_TREE_SHA256
LABEL org.opencontainers.image.revision="${BASELINE_BUILD_SHA}" \
      io.egov.ui-quality.build-input-tree-sha256="${BASELINE_BUILD_INPUT_TREE_SHA256}"
WORKDIR /app

# 기반 이미지를 digest 로 고정했으므로 그 뒤 나온 OS 보안 수정은 여기서 올린다. 릴리스 스캔(HIGH 이상 차단)이 짚은
# 패키지만 올리고 나머지는 기반 이미지 그대로 둔다. 상류가 같은 태그를 수정판으로 다시 빌드하면 digest 갱신과 함께 걷는다.
RUN apk add --no-cache --upgrade busybox busybox-binsh ssl_client libcrypto3 libssl3 openssl sqlite-libs

# Create non-root user and setup directory permissions
#
# [2026-09-02] storage/uploads 를 **이미지 안에 미리 만든다.**
#   첨부 저장 경로는 application.yml 의 `./storage/uploads`(= /app/storage/uploads)다. 운영에서
#   이 경로를 named volume 으로 마운트하는데, Docker 는 <b>이미지에 없는 경로</b>에 빈 볼륨을
#   붙이면 그 디렉터리를 root 소유로 만든다. 컨테이너는 spring 유저로 돌므로 그 상태에서는
#   업로드가 전부 permission denied 로 죽는다 — 컨테이너는 기동하고 화면도 뜨므로 파일을
#   올리기 전까지 아무도 모른다.
#   이미지에 올바른 소유자로 존재하면 Docker 가 첫 마운트 때 그 소유권을 볼륨에 복사한다.
RUN addgroup -S spring && adduser -S spring -G spring && \
    mkdir -p logs storage/uploads && \
    chown -R spring:spring /app

USER spring:spring

COPY --from=builder --chown=spring:spring /app/api-server/build/libs/*.jar app.jar

ENV TZ=Asia/Seoul
ENV JAVA_OPTS="-Xms512m -Xmx512m -XX:+UseParallelGC"

EXPOSE 8080

ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar app.jar"]
