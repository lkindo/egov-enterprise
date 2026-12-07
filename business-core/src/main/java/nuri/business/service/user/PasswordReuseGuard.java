package nuri.business.service.user;

import nuri.business.domain.user.entity.PasswordChangeHistory;
import nuri.business.domain.user.repository.PasswordChangeHistoryRepository;
import nuri.business.security.service.EgovPasswordEncoder;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Objects;

/**
 * 최근 비밀번호 재사용 금지 — 로그인 정책의 선택 항목({@code nuri.security.login.password-history-count}). 0 이면 끄며 기본값이다.
 *
 * <p>켜면 비밀번호가 바뀔 때마다 바뀌기 전 해시를 남기고(tb_pswd_chg_hstry, 사용자마다 그 개수만), 본인이 새 비밀번호를 정할 때 남긴
 * 해시 가운데 하나와 같으면 거부한다(지금 비밀번호와 같은 값은 변경 경로가 따로 거부한다). 관리자가 정한 임시 비밀번호는 본인이 고른
 * 비밀번호가 아니라 남기지 않는다. 꺼져 있으면 표를 읽지도 쓰지도 않는다.
 *
 * <p>해시 대조는 한 건에 수백 ms 라 개수에 상한({@value #MAX_HISTORY_COUNT})을 두고, 대조는 DB 연결을 쥐지 않는 트랜잭션 밖에서 한다.
 */
@Component
public class PasswordReuseGuard {

    /** 남길 수 있는 최대 개수. BCrypt 비용 12 로 한 건 약 0.25초라 변경 한 번이 몇 초 안에 끝나게 둔다. */
    public static final int MAX_HISTORY_COUNT = 10;

    /** 꺼진 재사용 금지. 스프링 밖에서 만든 서비스(단위 시험)의 기본값이다. */
    public static final PasswordReuseGuard DISABLED = new PasswordReuseGuard(null, null, 0);

    private final PasswordChangeHistoryRepository histories;
    private final PasswordEncoder passwordEncoder;
    private final int historyCount;

    @Autowired
    public PasswordReuseGuard(PasswordChangeHistoryRepository histories, PasswordEncoder passwordEncoder,
            @Value("${nuri.security.login.password-history-count:0}") int historyCount) {
        if (historyCount < 0 || historyCount > MAX_HISTORY_COUNT) {
            throw new IllegalStateException("nuri.security.login.password-history-count 는 0(끔)~" + MAX_HISTORY_COUNT
                    + " 이어야 합니다: " + historyCount);
        }
        if (historyCount > 0) {
            Objects.requireNonNull(histories, "histories");
            Objects.requireNonNull(passwordEncoder, "passwordEncoder");
        }
        this.histories = histories;
        this.passwordEncoder = passwordEncoder;
        this.historyCount = historyCount;
    }

    public boolean enabled() {
        return historyCount > 0;
    }

    /** 최근 해시부터 설정한 개수만큼. 꺼져 있으면 빈 목록이다. 사용자 행을 읽는 트랜잭션 안에서 부른다. */
    public List<String> recentHashes(String esntlId) {
        if (!enabled()) {
            return List.of();
        }
        return histories.findByUserInsdIdntfrOrderByPswdChgHstrySnDesc(esntlId, PageRequest.of(0, historyCount)).stream()
                .map(PasswordChangeHistory::getUserEnpswd)
                .toList();
    }

    /**
     * 새 비밀번호가 남긴 해시 가운데 하나와 같은가. 트랜잭션 밖에서 부른다. 모든 해시를 끝까지 대조한다 — 일찍 멈추면 응답 시간이
     * 몇 번째 이력과 같은지를 알린다.
     *
     * <p>이관 계정이 첫 로그인 전에 관리자 초기화를 받으면 옛 eGov 해시(SHA-256)가 남는다. 그 해시는 로그인 검증
     * ({@code EgovAuthenticationProvider})과 같이 로그인 ID 와 고유 ID 두 소금으로 대조한다 — 표준 인코더는 그 형식을 읽지 못해,
     * 그대로 두면 옛 비밀번호로 돌아가는 변경을 받는다. 그 밖에 해석할 수 없는 형식은 같지 않은 것으로 본다.
     */
    public boolean reusesAny(String rawPassword, List<String> hashes, String loginId, String esntlId) {
        boolean reused = false;
        for (String hash : hashes) {
            reused |= matches(rawPassword, hash, loginId, esntlId);
        }
        return reused;
    }

    private boolean matches(String rawPassword, String hash, String loginId, String esntlId) {
        if (isLegacy(hash)) {
            String legacyHash = hash.startsWith(LEGACY_PREFIX) ? hash.substring(LEGACY_PREFIX.length()) : hash;
            boolean byLoginId = LEGACY_ENCODER.matches(rawPassword, legacyHash, loginId);
            boolean byEsntlId = LEGACY_ENCODER.matches(rawPassword, legacyHash, esntlId);
            return byLoginId | byEsntlId;
        }
        try {
            return passwordEncoder.matches(rawPassword, hash);
        } catch (IllegalArgumentException unsupportedFormat) {
            return false;
        }
    }

    private static final String LEGACY_PREFIX = "{egov}";

    /** 상태 없는 옛 eGov 대조기. 소금을 받는 대조만 쓴다. */
    private static final EgovPasswordEncoder LEGACY_ENCODER = new EgovPasswordEncoder();

    /** 로그인 검증과 같은 판정 — {@code {egov}} 표식이나 표식 없는 해시는 옛 eGov 해시다. */
    private static boolean isLegacy(String hash) {
        return hash != null && (hash.startsWith(LEGACY_PREFIX) || !hash.startsWith("{"));
    }

    /**
     * 바뀌기 전 해시를 남기고 개수를 넘친 오래된 행을 지운다. 사용자 행을 잠근 쓰기 트랜잭션 안에서 부른다 — 같은 사용자의 변경은 그
     * 잠금으로 줄을 서므로 개수 정리가 서로 겹치지 않는다. 꺼져 있거나 바뀌기 전 비밀번호가 임시였으면 아무것도 하지 않는다.
     */
    public void recordReplaced(String esntlId, String replacedHash, boolean replacedWasTemporary, String changedBy) {
        if (!enabled() || replacedWasTemporary || replacedHash == null) {
            return;
        }
        histories.saveAndFlush(Objects.requireNonNull(
                PasswordChangeHistory.create(esntlId, replacedHash, changedBy, ServiceTime.now())));
        List<PasswordChangeHistory> kept = histories.findByUserInsdIdntfrOrderByPswdChgHstrySnDesc(
                esntlId, PageRequest.of(0, historyCount));
        if (kept.size() == historyCount) {
            histories.deleteOlderThan(esntlId, kept.get(kept.size() - 1).getPswdChgHstrySn());
        }
    }
}
