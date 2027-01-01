package nuri.business.service.reward;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.exception.BusinessException;

import nuri.business.domain.reward.RewardManage;
import nuri.business.domain.reward.RewardManageRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.reward.dto.RewardManageDto;
import nuri.business.service.user.dto.UserSearchDto;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.util.Collection;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.Function;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class RewardManageService {

    /** 사용 중 계정의 상태 코드 — 담당자 검색(UserRepositoryImpl#searchAssignableUsers)과 결재자 판정이 쓰는 같은 값이다. */
    static final String ACTIVE_USER_STATUS = "P";
    static final String AWARDEE_REQUIRED = "수상자를 선택해 주세요.";
    static final String AWARDEE_NOT_FOUND = "수상자 계정을 찾을 수 없습니다. 사용자 검색으로 수상자를 다시 선택해 주세요.";
    static final String AWARDEE_INACTIVE = "수상자가 사용 중인 계정이 아닙니다. 사용 중인 사용자를 수상자로 선택해 주세요.";

    /** 받은 정렬(기본은 등록일) 뒤에 붙이는 고유키. 등록일이 같은 행이 쪽 경계에서 두 쪽에 나오거나 빠지지 않게 한다. */
    private static final Sort UNIQUE_TIE_BREAKER = Sort.by(Sort.Direction.DESC, "rwrdSn");

    private final RewardManageRepository rewardManageRepository;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    private final UserRepository userRepository;

    /**
     * 포상 목록 조회(페이징). 포상명(name)이 주어지면 부분일치 검색한다.
     * 목록 응답은 컨트롤러에서 {@code PageResponse.of(...)} 로 표준화된다.
     *
     * <p>수상자 이름·부서를 함께 싣는다. 한 페이지의 수상자를 한 번에 조회한다(행마다 조회하지 않는다). 계정이 지워졌으면
     * 이름 없이 식별자만 남는다.</p>
     */
    public Page<RewardManageDto> getRewardList(String name, Pageable pageable) {
        Pageable page = PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(),
                pageable.getSort().and(UNIQUE_TIE_BREAKER));
        Page<RewardManage> rewards = name == null || name.trim().isEmpty()
                ? rewardManageRepository.findAll(page)
                : rewardManageRepository.findByRwrdNmContainingIgnoreCase(name, page);
        Map<String, UserSearchDto> awardees = awardeeProfiles(
                rewards.getContent().stream().map(RewardManage::getRwrdUserId).toList());
        return rewards.map(reward -> convertToDto(reward, profileOf(awardees, reward.getRwrdUserId())));
    }

    private static final java.util.regex.Pattern STORAGE_DATE =
            java.util.regex.Pattern.compile(nuri.foundation.core.validation.Ymd.OPTIONAL_PATTERN);

    private static String normalizeAndValidateDate(String value) {
        if (value == null || value.isEmpty()) {
            return null;
        }
        if (!STORAGE_DATE.matcher(value).matches()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "유효하지 않은 날짜 형식입니다: " + value);
        }
        return value;
    }

    private static void validateOptionalFields(RewardManageDto dto) {
        if (dto.getRwardCode() != null && dto.getRwardCode().isBlank()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "포상 구분을 선택해 주세요.");
        }
    }

    private static String requireRewardName(String value) {
        if (value == null || value.isBlank()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "포상 명칭을 입력해 주세요.");
        }
        return value.trim();
    }

    /**
     * 포상 등록.
     *
     * <p>감사 필드는 <b>서버가 소유한다</b>. 승인 필드(승인자·승인 여부·승인 일시·반려 사유·연결 결재)는 승인 절차가
     * 제품에 없어 API 에 두지 않고, 앱은 그 물리 컬럼에 쓰지 않는다 — 쓰면 아무도 승인할 수 없는 대기 상태가 생긴다.</p>
     *
     * <p>수상자는 있는 사용 중 계정이어야 한다 — 없는 사람에게 포상이 기록되지 않게 한다.</p>
     */
    @Transactional
    public RewardManageDto createReward(RewardManageDto dto) {
        SecurityUtil.assertPermission("REWARD_CREATE");
        UserSearchDto awardee = requireAssignableAwardee(dto.getRwardwnrId());
        validateOptionalFields(dto);
        String rewardName = requireRewardName(dto.getRwardNm());
        String rewardDate = normalizeAndValidateDate(dto.getRwardDe());
        Long atchFileSn = dto.getAtchFileSn();
        if (atchFileSn != null) {
            attachmentAssignmentPolicy.assertAssignable(atchFileSn);
            attachmentAssignmentPolicy.lockAssignable(null, atchFileSn);
        }
        RewardManage reward = RewardManage.builder()
                .rwrdUserId(dto.getRwardwnrId())
                .rwrdCd(dto.getRwardCode())
                .rwrdYmd(rewardDate)
                .rwrdNm(rewardName)
                .cntrbCn(dto.getPblenCn())
                .atchFileSn(atchFileSn)
                .build();
        return convertToDto(rewardManageRepository.save(reward), awardee);
    }

    /**
     * 포상 수정 — 화면이 편집하는 필드와 첨부파일을 갱신한다.
     *
     * <p>수상자를 바꾸면 새 수상자가 있는 사용 중 계정이어야 한다. 수상자를 그대로 두는 수정은 계정 상태를 보지
     * 않는다 — 포상은 받은 당시의 기록이라, 수상자가 그 뒤 퇴직(사용 중지)했다고 공적 내용의 오타조차 고칠 수 없게 하지 않는다
     * (첨부도 바뀐 것만 다시 검사한다).</p>
     *
     * <p>수정 권한에 더해 그 기록의 등록자이거나 수정 대행 권한({@code REWARD_UPDATE_ALL})이 있어야 한다.</p>
     */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public RewardManageDto updateReward(Long rwrdSn, RewardManageDto dto) {
        SecurityUtil.assertPermission("REWARD_UPDATE");
        java.util.function.Supplier<RewardManageDto> action = () -> {
            RewardManage reward = findRequired(rwrdSn);
            assertUpdateOwnerOrAll(reward);
            // 화면이 읽은 버전과 다르면 다른 사람이 먼저 고친 것이다 — 덮지 않고 409 로 알린다.
            nuri.foundation.core.util.EntityVersions.assertCurrent(dto.getVersion(), reward.getVersion());
            UserSearchDto awardee = Objects.equals(reward.getRwrdUserId(), dto.getRwardwnrId())
                    ? awardeeProfile(reward.getRwrdUserId())
                    : requireAssignableAwardee(dto.getRwardwnrId());
            validateOptionalFields(dto);
            String rewardName = requireRewardName(dto.getRwardNm());
            String rewardDate = normalizeAndValidateDate(dto.getRwardDe());
            Long previousAtchFileSn = reward.getAtchFileSn();
            Long atchFileSn = dto.getAtchFileSn();
            boolean clearAttachment = Boolean.TRUE.equals(dto.getClearAttachment());
            if (clearAttachment && atchFileSn != null) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "첨부파일 교체와 해제를 동시에 요청할 수 없습니다.");
            }
            if (atchFileSn != null && !Objects.equals(previousAtchFileSn, atchFileSn)) {
                attachmentAssignmentPolicy.assertAssignable(atchFileSn);
                attachmentAssignmentPolicy.lockAssignable(previousAtchFileSn, atchFileSn);
            } else if (clearAttachment && previousAtchFileSn != null) {
                attachmentAssignmentPolicy.lockForRelease(previousAtchFileSn);
            }
            Long nextAtchFileSn = clearAttachment ? null : (atchFileSn != null ? atchFileSn : previousAtchFileSn);
            reward.update(dto.getRwardwnrId(), dto.getRwardCode(), rewardDate, rewardName, dto.getPblenCn(),
                    nextAtchFileSn);
            // 올라간 버전을 응답에 싣는다 — @Version 은 flush 때 오르므로 먼저 내보낸다(결재 임시저장 선례).
            rewardManageRepository.flush();
            if (previousAtchFileSn != null && !Objects.equals(previousAtchFileSn, reward.getAtchFileSn())) {
                attachmentAssignmentPolicy.releaseIfUnreferenced(previousAtchFileSn);
            }
            return convertToDto(reward, awardee);
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            return attachmentAssignmentPolicy.callWithPreparedDiscard(() -> {
                RewardManage existing = findRequired(rwrdSn);
                assertUpdateOwnerOrAll(existing);
                Long previous = existing.getAtchFileSn();
                boolean clear = Boolean.TRUE.equals(dto.getClearAttachment());
                Long requested = dto.getAtchFileSn();
                return previous != null && (clear || (requested != null && !Objects.equals(previous, requested)))
                        ? previous : null;
            }, action);
        }
        return action.get();
    }

    /**
     * 포상 삭제. 없는 대상은 RESOURCE_NOT_FOUND. 삭제 권한에 더해 그 기록의 등록자이거나 삭제 대행 권한
     * ({@code REWARD_DELETE_ALL})이 있어야 한다.
     */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void deleteReward(Long rwrdSn, Integer version) {
        SecurityUtil.assertPermission("REWARD_DELETE");
        Runnable action = () -> {
            RewardManage entity = findRequired(rwrdSn);
            assertDeleteOwnerOrAll(entity);
            nuri.foundation.core.util.EntityVersions.assertCurrent(version, entity.getVersion());
            Long atchFileSn = entity.getAtchFileSn();
            if (atchFileSn != null) {
                attachmentAssignmentPolicy.lockForRelease(atchFileSn);
            }
            rewardManageRepository.delete(entity);
            if (atchFileSn != null) {
                rewardManageRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(atchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                RewardManage existing = findRequired(rwrdSn);
                assertDeleteOwnerOrAll(existing);
                return existing.getAtchFileSn();
            }, action);
            return;
        }
        action.run();
    }

    private RewardManage findRequired(Long rwrdSn) {
        return rewardManageRepository.findById(Objects.requireNonNull(rwrdSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    // 등록자는 감사 컬럼의 로그인 아이디다. 등록자가 비어 있는 기록은 대행 권한 보유자만 고치고 지운다.
    private static void assertUpdateOwnerOrAll(RewardManage reward) {
        SecurityUtil.assertOwnerOrPermission(reward.getFrstRgtrId(), "REWARD_UPDATE_ALL");
    }

    private static void assertDeleteOwnerOrAll(RewardManage reward) {
        SecurityUtil.assertOwnerOrPermission(reward.getFrstRgtrId(), "REWARD_DELETE_ALL");
    }

    /**
     * 수상자로 지정할 수 있는 계정인가 — 있고 사용 중(P)이어야 한다. 아니면 400 과 다음 행동을 적은 문구로 거부한다.
     * 거부 문구에는 이름을 싣지 않는다 — 식별자만으로 사용 중이 아닌 계정의 이름을 알아내는 경로가 되지 않게 한다(결재자 판정과 같다).
     */
    private UserSearchDto requireAssignableAwardee(String awardeeId) {
        if (!StringUtils.hasText(awardeeId)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, AWARDEE_REQUIRED);
        }
        String status = userRepository.findById(awardeeId)
                .map(user -> user.getUserSttsCd() == null ? "" : user.getUserSttsCd())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, AWARDEE_NOT_FOUND));
        if (!ACTIVE_USER_STATUS.equals(status)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, AWARDEE_INACTIVE);
        }
        return awardeeProfile(awardeeId);
    }

    /** 수상자 한 명의 이름·부서. 식별자가 비었거나 계정이 지워졌으면 null 이다. */
    private UserSearchDto awardeeProfile(String awardeeId) {
        return profileOf(awardeeProfiles(Collections.singletonList(awardeeId)), awardeeId);
    }

    private static UserSearchDto profileOf(Map<String, UserSearchDto> profiles, String awardeeId) {
        return awardeeId == null ? null : profiles.get(awardeeId);
    }

    /** 수상자 식별자 → 이름·부서. 빈 식별자는 묻지 않고, 지워진 계정은 결과에 없다. */
    private Map<String, UserSearchDto> awardeeProfiles(Collection<String> awardeeIds) {
        List<String> ids = awardeeIds.stream().filter(StringUtils::hasText).distinct().toList();
        if (ids.isEmpty()) {
            return Map.of();
        }
        return userRepository.findProfilesByEsntlIds(ids).stream()
                .collect(Collectors.toMap(UserSearchDto::esntlId, Function.identity(), (first, second) -> first));
    }

    private RewardManageDto convertToDto(RewardManage reward, UserSearchDto awardee) {
        return RewardManageDto.builder()
                .rwrdSn(reward.getRwrdSn())
                .rwardwnrId(reward.getRwrdUserId())
                .rwardwnrNm(awardee == null ? null : awardee.userNm())
                .rwardwnrDeptNm(awardee == null ? null : awardee.deptNm())
                .rwardCode(reward.getRwrdCd())
                .rwardDe(reward.getRwrdYmd())
                .rwardNm(reward.getRwrdNm())
                .pblenCn(reward.getCntrbCn())
                .atchFileSn(reward.getAtchFileSn())
                .frstRgtrId(reward.getFrstRgtrId())
                .crtDt(reward.getCrtDt())
                .lastMdfrId(reward.getLastMdfrId())
                .mdfcnDt(reward.getMdfcnDt())
                .version(reward.getVersion())
                .build();
    }
}
