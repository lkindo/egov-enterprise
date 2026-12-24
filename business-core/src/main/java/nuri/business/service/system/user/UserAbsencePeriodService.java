package nuri.business.service.system.user;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.user.entity.UserAbsencePeriod;
import nuri.business.domain.user.repository.UserAbsencePeriodRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.user.dto.AbsentTodayDto;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.audit.SensitiveAuditPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.ServiceTime;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 다른 업무가 확정한 부재 기간(승인된 휴가)을 더하고 거둔다. 기간의 날짜는 결재에 참여하지 않은 사람에게 내주지 않는다 — 부재를 보는
 * 사람은 오늘 부재인지만 안다.
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class UserAbsencePeriodService {

    static final int MAX_USERS = 100;

    private final UserAbsencePeriodRepository periodRepository;
    private final UserRepository userRepository;
    private final SensitiveAuditPort sensitiveAudit;

    /**
     * 부재 기간을 더한다. 확정한 업무의 트랜잭션 안에서만 부른다 — 확정됐는데 부재가 빠지거나 그 반대인 상태를 만들지 않는다.
     *
     * <p>사용자 행을 잠그고 본다. 계정 삭제가 먼저 끝났으면 더하지 않는다(확정한 업무는 그대로 끝난다). 감사 원장에는 적지 않는다 —
     * 원장은 요청마다 한 행만 받는데, 대리결재자의 승인이 같은 요청에서 이미 한 행을 남긴다.
     *
     * @return 더했으면 참. 계정이 없거나 그 문서로 이미 더했으면 거짓
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean register(String userId, LocalDate from, LocalDate to, String documentNo) {
        if (userRepository.findByEsntlIdForUpdate(Objects.requireNonNull(userId)).isEmpty()
                || periodRepository.existsByBssDocNo(Objects.requireNonNull(documentNo))) {
            return false;
        }
        periodRepository.save(UserAbsencePeriod.create(userId, ymd(from), ymd(to), documentNo));
        return true;
    }

    /**
     * 이 사용자들 가운데 취소하지 않은 기간이 오늘(한국 날짜)을 포함하는 사람. 기간의 날짜와 근거는 돌려주지 않는다. 판정한 날을 함께
     * 돌려주어 {@link #endToday} 가 같은 날인지 대조하게 한다 — 화면의 시계로 정하면 시계가 어긋난 PC 에서 다른 날의 기간을 끝낸다.
     */
    public AbsentTodayDto absentToday(List<String> userIds) {
        SecurityUtil.assertPermission("ABSENCE_READ");
        String today = UserAbsencePeriod.todayYmd();
        if (userIds == null || userIds.isEmpty()) {
            return new AbsentTodayDto(today, List.of());
        }
        if (userIds.size() > MAX_USERS) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "한 번에 조회할 수 있는 사용자는 최대 " + MAX_USERS + "명입니다.");
        }
        return new AbsentTodayDto(today, periodRepository.findUserIdsAbsentOn(userIds, today));
    }

    /**
     * 오늘을 포함한 이 사용자의 기간을 모두, 남은 날까지 끝낸다(예정보다 일찍 나온 경우). 하나만 끝내면 겹친 다른 기간 때문에 부재로
     * 남는다. 관리자가 적은 부재와 오늘을 포함하지 않은 기간은 그대로다.
     *
     * <p>기간보다 사용자 행을 먼저 잠근다. 계정 삭제가 사용자 행 다음에 기간을 한꺼번에 지우므로, 기간부터 잠그면 서로 기다릴 수 있다.
     *
     * @param seenYmd {@link #absentToday} 가 알려 준 날. 오늘과 다르면 거절한다 — 자정을 넘겨 누르면 읽을 때와 다른 기간을 거둔다
     */
    @Transactional
    public void endToday(String userId, String seenYmd) {
        SecurityUtil.assertPermission("ABSENCE_UPDATE");
        userRepository.findByEsntlIdForUpdate(Objects.requireNonNull(userId));
        String today = UserAbsencePeriod.todayYmd();
        if (!today.equals(seenYmd)) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION, "날짜가 바뀌었습니다. 오늘의 부재를 다시 확인한 뒤 끝내 주세요.");
        }
        List<UserAbsencePeriod> periods = periodRepository.findOnForUpdate(userId, today);
        if (periods.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE, "끝낼 부재 기간이 없습니다. 화면을 새로고침해 주세요.");
        }
        periods.forEach(period -> period.cancel(ServiceTime.now()));
        sensitiveAudit.recordMutation("USER_ABSENCE_PERIOD_END", userId);
    }

    /** 이 문서로 더한 기간이 취소되지 않았고 오늘이나 그 뒤까지 남았는가. 문서를 볼 수 있는지는 부르는 업무가 먼저 본다. */
    public boolean remains(String documentNo) {
        return periodRepository.findByBssDocNo(documentNo).filter(UserAbsencePeriod::remains).isPresent();
    }

    /** 이 문서로 더한 본인의 부재 표시를 거둔다. 본인의 문서인지는 부르는 업무가 먼저 보고, 여기서도 기간의 주인을 다시 본다. */
    @Transactional(propagation = Propagation.MANDATORY)
    public void withdraw(String userId, String documentNo) {
        SecurityUtil.assertOwnerByEsntlId(userId);
        UserAbsencePeriod period = periodRepository.findByBssDocNoForUpdate(documentNo)
                .filter(found -> found.getUserId().equals(userId) && found.remains())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.INVALID_STATE, "거둘 부재 표시가 없습니다. 화면을 새로고침해 주세요."));
        period.cancel(ServiceTime.now());
        sensitiveAudit.recordMutation("USER_ABSENCE_PERIOD_WITHDRAW", documentNo);
    }

    private static String ymd(LocalDate date) {
        return Objects.requireNonNull(date).format(DateTimeFormatter.BASIC_ISO_DATE);
    }
}
