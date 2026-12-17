package nuri.business.service.system.policy;

import nuri.business.domain.system.policy.SystemPolicy;
import nuri.business.domain.system.policy.SystemPolicyRepository;
import nuri.business.domain.system.policy.SystemPolicyRevision;
import nuri.business.domain.system.policy.SystemPolicyRevisionRepository;
import nuri.foundation.core.util.RichTextHtmlSanitizer;
import nuri.foundation.core.util.ServiceTime;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.stream.Collectors;

/**
 * 시스템 정책(저작권, 개인정보처리방침 등) 관련 서비스 클래스.
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class PolicyService {

    /** 이전 판 열람이 한 번에 돌려주는 최대 개수. 정책 본문은 4,000자까지라 응답이 커지지 않게 둔다. */
    public static final int MAX_PREVIOUS_REVISIONS = 50;

    private final SystemPolicyRepository systemPolicyRepository;
    private final nuri.foundation.core.audit.SensitiveAuditPort sensitiveAudit;
    private final SystemPolicyRevisionRepository revisionRepository;

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class Policy {
        private String plcyTypeCd;
        private String plcyTtl;
        private String plcyCn;
        /** 낙관적 잠금 버전. 수정 요청에 그대로 돌려보내며 불일치 시 409로 거부한다. */
        private Integer version;
        private LocalDateTime crtDt;
        private LocalDateTime mdfcnDt;
        private String lastMdfrId;
    }

    /** 일반 사용자 열람용 정책 DTO. 관리용 버전·수정자 식별자는 노출하지 않는다. */
    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class PublicPolicy {
        private String plcyTypeCd;
        private String plcyTtl;
        private String plcyCn;
        private LocalDateTime mdfcnDt;
    }

    /** 지금 판보다 앞선 정책 판. 저장한 관리자는 싣지 않는다. */
    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class PublicPolicyRevision {
        private Long plcyRvsnSn;
        private String plcyTtl;
        private String plcyCn;
        /** 이 판을 저장한 시각(한국 시각). 옮겨 온 첫 판은 게시 시작을 모르면 비어 있다. */
        private LocalDateTime rvsnDt;
        /** 다음 판이 이 판을 대신한 시각(한국 시각). */
        private LocalDateTime replacedDt;
    }

    // 늦은 reader가 writer의 evict 뒤에 옛 값을 다시 넣을 수 있어 정책은 DB에서 읽는다.
    public List<Policy> getPolicies() {
        return systemPolicyRepository.findAll().stream()
                .map(PolicyService::toPolicy)
                .collect(Collectors.toList());
    }

    /** 관리용 정책 조회. PK 가 대문자 규약이라 일반 사용자용 조회와 같이 정규화한다 — 소문자 유형으로 불러도 같은 정책을 찾는다. */
    public Optional<Policy> getPolicy(String type) {
        String normalized = type == null ? "" : type.trim().toUpperCase(Locale.ROOT);
        return systemPolicyRepository.findById(normalized).map(PolicyService::toPolicy);
    }

    /**
     * 일반 사용자용 정책 조회. PK가 대문자 규약이므로 대소문자를 정규화해 조회하며,
     * 미등록 또는 비정규 유형은 기본 본문을 만들지 않고 빈 값을 반환한다.
     */
    public Optional<PublicPolicy> getPublicPolicy(String type) {
        String normalized = type == null ? "" : type.trim().toUpperCase(Locale.ROOT);
        if (!isValidPolicyType(normalized)) {
            return Optional.empty();
        }
        return systemPolicyRepository.findById(normalized).map(PolicyService::toPublicPolicy);
    }

    /**
     * 일반 사용자용 이전 판 목록 — 최근 것부터 {@value #MAX_PREVIOUS_REVISIONS}개까지. 가장 최근 판은 지금 정책과 같아 뺀다.
     * 미등록·비정규 유형은 {@link #getPublicPolicy} 와 같이 빈 값이다(404).
     */
    public Optional<List<PublicPolicyRevision>> getPublicPolicyRevisions(String type) {
        String normalized = type == null ? "" : type.trim().toUpperCase(Locale.ROOT);
        if (!isValidPolicyType(normalized) || !systemPolicyRepository.existsById(normalized)) {
            return Optional.empty();
        }
        List<SystemPolicyRevision> newestFirst = revisionRepository.findByPlcyTypeCdOrderByPlcyRvsnSnDesc(
                normalized, PageRequest.of(0, MAX_PREVIOUS_REVISIONS + 1));
        List<PublicPolicyRevision> previous = new ArrayList<>();
        for (int i = 1; i < newestFirst.size(); i++) {
            SystemPolicyRevision revision = newestFirst.get(i);
            previous.add(PublicPolicyRevision.builder()
                    .plcyRvsnSn(revision.getPlcyRvsnSn())
                    .plcyTtl(revision.getPlcyNm())
                    .plcyCn(RichTextHtmlSanitizer.sanitize(revision.getPlcyCn()))
                    .rvsnDt(revision.getRvsnDt())
                    .replacedDt(newestFirst.get(i - 1).getRvsnDt())
                    .build());
        }
        return Optional.of(previous);
    }

    private static Policy toPolicy(SystemPolicy entity) {
        return Policy.builder()
                .plcyTypeCd(entity.getPlcyTypeCd())
                .plcyTtl(entity.getPlcyTtl())
                .plcyCn(RichTextHtmlSanitizer.sanitize(entity.getPlcyCn()))
                .version(entity.getVersion())
                .crtDt(entity.getCrtDt())
                .mdfcnDt(entity.getMdfcnDt())
                .lastMdfrId(entity.getLastMdfrId())
                .build();
    }

    private static PublicPolicy toPublicPolicy(SystemPolicy entity) {
        return PublicPolicy.builder()
                .plcyTypeCd(entity.getPlcyTypeCd())
                .plcyTtl(entity.getPlcyTtl())
                .plcyCn(RichTextHtmlSanitizer.sanitize(entity.getPlcyCn()))
                .mdfcnDt(entity.getMdfcnDt())
                .build();
    }

    /**
     * 이미 있는 정책은 화면이 읽은 버전과 대조해 동시 덮어쓰기를 409로 거부하며,
     * 없는 유형에 버전을 보내면 삭제된 정책의 재생성을 막기 위해 409로 거부한다. 커밋 시 민감 작업 감사 원장에 기록한다.
     */
    @Transactional
    public void updatePolicy(String type, String title, String content, Integer version) {
        nuri.business.security.util.SecurityUtil.assertPermission("POLICY_UPDATE");
        validatePolicyType(type);
        Optional<SystemPolicy> existing = systemPolicyRepository.findById(type);
        if (existing.isEmpty() && version != null) {
            throw new nuri.foundation.core.exception.BusinessException(
                    nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION,
                    nuri.foundation.core.util.EntityVersions.STALE_VERSION_MESSAGE);
        }
        existing.ifPresent(current -> nuri.foundation.core.util.EntityVersions.assertCurrent(version, current.getVersion()));
        SystemPolicy policy = existing.orElseGet(() -> SystemPolicy.builder()
                .plcyTypeCd(type)
                .build());

        String sanitized = sanitizeContent(content);
        // 제목·본문이 그대로인 저장은 새 판이 아니다. 바뀐 필드가 없어 버전 조건 UPDATE 도 나가지 않으므로, 판을 더하면 그사이
        //   다른 관리자가 고친 지금 정책보다 옛 내용이 '가장 최근 판'이 되고 지금 정책이 이전 방침으로 보인다.
        boolean revised = existing.isEmpty()
                || !java.util.Objects.equals(policy.getPlcyTtl(), title)
                || !java.util.Objects.equals(policy.getPlcyCn(), sanitized);
        policy.update(title, sanitized);
        // 정책 변경을 감사 호출 전에 flush해 실제 낙관적 잠금 실패(409)가 감사 catch-block 에서 503으로 변환되지 않게 한다.
        systemPolicyRepository.saveAndFlush(policy);
        if (revised) {
            appendRevision(type, title, sanitized);
        }
        sensitiveAudit.recordMutation("POLICY_UPDATE", type);
    }

    /** 저장한 판을 개정 이력에 더한다(V2_165). 같은 트랜잭션이라 정책 저장이 실패하면 판도 남지 않는다. */
    private void appendRevision(String type, String title, String sanitizedContent) {
        revisionRepository.save(java.util.Objects.requireNonNull(SystemPolicyRevision.create(type, title, sanitizedContent,
                nuri.business.security.util.SecurityUtil.getCurrentLoginId().orElse(null), ServiceTime.now())));
    }

    /** 첫 등록은 기존 PUT upsert와 구분하고 DB PK로 동시 중복 생성도 거부한다. */
    @Transactional
    public void createPolicy(String type, String title, String content) {
        nuri.business.security.util.SecurityUtil.assertPermission("POLICY_UPDATE");
        validatePolicyType(type);
        if (systemPolicyRepository.existsById(type)) {
            throw new nuri.foundation.core.exception.BusinessException(
                    nuri.foundation.core.exception.CommonErrorCode.DUPLICATE_RESOURCE,
                    "이미 등록된 정책 유형입니다. 기존 정책을 수정해 주세요.");
        }
        String sanitized = sanitizeContent(content);
        systemPolicyRepository.insert(SystemPolicy.builder()
                .plcyTypeCd(type).plcyTtl(title).plcyCn(sanitized).build());
        appendRevision(type, title, sanitized);
        sensitiveAudit.recordMutation("POLICY_CREATE", type);
    }

    /** {@code tb_plcy_manage.plcy_cn}·{@code tb_plcy_rvsn.plcy_cn} 의 물리 폭(varchar). */
    static final int POLICY_CONTENT_MAX_LENGTH = 4000;

    /**
     * 정제한 본문을 저장 전에 검사한다. 요청 규칙은 정제 전 문자열만 본다 — 태그만 있는 본문은 정제 뒤 빈 정책이 되고, 정제가
     * 더하는 속성({@code rel})으로 칼럼 폭을 넘으면 DB 오류가 된다. 둘 다 저장 전에 400 과 이유로 돌려준다(게시판 본문과 같은 검사).
     */
    private static String sanitizeContent(String content) {
        String sanitized = RichTextHtmlSanitizer.sanitize(content);
        if (!RichTextHtmlSanitizer.hasVisibleText(sanitized)) {
            throw new nuri.foundation.core.exception.BusinessException(
                    nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE,
                    "정책 내용이 비어 있거나 허용되지 않는 태그만 들어 있습니다.");
        }
        if (sanitized.length() > POLICY_CONTENT_MAX_LENGTH) {
            throw new nuri.foundation.core.exception.BusinessException(
                    nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE,
                    "정책 내용이 허용 길이(" + POLICY_CONTENT_MAX_LENGTH + "자)를 넘었습니다.");
        }
        return sanitized;
    }

    /** {@code tb_plcy_manage.plcy_type_cd} 의 물리 폭. PK 라 넘치면 INSERT 가 통째로 실패한다. */
    static final int POLICY_TYPE_MAX_LENGTH = 12;

    private static boolean isValidPolicyType(String type) {
        return type != null
                && !type.isBlank()
                && type.length() <= POLICY_TYPE_MAX_LENGTH
                && type.matches("[A-Z0-9_]+");
    }

    /**
     * 정책 유형 키를 물리 계약에 맞춰 검증한다.
     *
     * <p><b>왜 필요한가.</b> 등록과 없는 유형의 첫 저장(upsert)에서는 경로 변수 {@code type} 이 그대로 새 행의 PK 가 되는데,
     * 요청 DTO 의 검증은 경로 변수에 걸리지 않는다. 여기서 막지 않으면 varchar(12) 를 넘는 값은 DB 제약 위반으로 500 이 되고,
     * 공백·제어문자는 그대로 PK 가 된다.
     *
     * <p><b>값 도메인(허용 목록)은 두지 않는다.</b> 어떤 유형 코드가 정당한지는 시드·공통코드·화면
     * 어디에도 정의돼 있지 않다 — 그 목록을 여기서 지어내면 첫 실사용에서 맞지 않는다(H4).
     * 물리 폭과 식별자 문자셋(영대문자·숫자·밑줄)만 강제한다. 값 도메인 확정은 제품 결정이다.
     */
    private static void validatePolicyType(String type) {
        if (type == null || type.isBlank()) {
            throw new nuri.foundation.core.exception.BusinessException(
                    nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE,
                    "정책 유형 코드는 비어 있을 수 없습니다.");
        }
        if (type.length() > POLICY_TYPE_MAX_LENGTH) {
            throw new nuri.foundation.core.exception.BusinessException(
                    nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE,
                    "정책 유형 코드는 " + POLICY_TYPE_MAX_LENGTH + "자 이내여야 합니다: " + type.length() + "자");
        }
        if (!type.matches("[A-Z0-9_]+")) {
            throw new nuri.foundation.core.exception.BusinessException(
                    nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE,
                    "정책 유형 코드는 영대문자·숫자·밑줄만 쓸 수 있습니다.");
        }
    }
}
