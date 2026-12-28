package nuri.business.service.community;

import lombok.RequiredArgsConstructor;
import nuri.business.domain.community.CommunityMemberStatus;
import nuri.business.domain.community.CommunityRepository;
import nuri.business.domain.community.CommunityUserId;
import nuri.business.domain.community.CommunityUserRepository;
import nuri.foundation.core.community.CommunityBoardAccessPort;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * 커뮤니티 귀속 게시판 접근 판정의 커뮤니티 쪽 구현.
 *
 * <p>판정 규칙은 하나다 — {@code tb_cmnty_user_map} 에 그 사용자의 행이 있고 상태가
 * {@link CommunityMemberStatus#APPROVED} 여야 한다. 가입 신청({@code A})은 회원이 아니다.
 * 상태 어휘는 {@link CommunityMemberStatus} 가 정본이며 어휘 밖 코드는 회원이 아니다.
 */
@Component
@RequiredArgsConstructor
public class CommunityBoardAccessAdapter implements CommunityBoardAccessPort {

    private final CommunityUserRepository communityUserRepository;
    private final CommunityRepository communityRepository;

    @Override
    @Transactional(readOnly = true)
    public boolean isApprovedMember(Long cmntySn, String esntlId) {
        if (cmntySn == null || esntlId == null || esntlId.isBlank()) {
            return false;
        }
        if (!communityRepository.findById(cmntySn)
                .map(community -> "Y".equals(community.getUseYn()) && "REGC01".equals(community.getRegSeCd()))
                .orElse(false)) {
            return false;
        }
        return communityUserRepository.findById(new CommunityUserId(cmntySn, esntlId))
                .map(member -> CommunityMemberStatus.APPROVED.matches(member.getMbrSttsCd()))
                .orElse(false);
    }

    @Override
    @Transactional(readOnly = true)
    public boolean exists(Long cmntySn) {
        return cmntySn != null && communityRepository.existsById(cmntySn);
    }

    /**
     * [2026-10-26 ADR-0043 결정 3] 게시판 운영 화면에 귀속 커뮤니티의 이름과 이용 가능 여부를 알린다. 이용 가능은 이용자 상세
     * ({@code CommunityService#getActiveCommunity})와 같은 판정이다 — 사용 중이고 정식 등록({@code REGC01})이어야 한다.
     * 없는 커뮤니티는 비운다(호출부가 확인 불가로 다룬다).
     */
    @Override
    @Transactional(readOnly = true)
    public java.util.Optional<CommunitySummary> summary(Long cmntySn) {
        if (cmntySn == null) {
            return java.util.Optional.empty();
        }
        return communityRepository.findById(cmntySn).map(CommunityBoardAccessAdapter::toSummary);
    }

    @Override
    @Transactional(readOnly = true)
    public java.util.Map<Long, CommunitySummary> summaries(java.util.Set<Long> ids) {
        var result = new java.util.HashMap<Long, CommunitySummary>();
        communityRepository.findAllById(ids).forEach(community ->
                result.put(community.getCmntySn(), toSummary(community)));
        return result;
    }

    private static CommunitySummary toSummary(nuri.business.domain.community.Community community) {
        return new CommunitySummary(community.getCmntyNm(),
                "Y".equals(community.getUseYn()) && "REGC01".equals(community.getRegSeCd()));
    }

    @Override
    @Transactional(readOnly = true)
    public java.util.Set<Long> accessibleCommunityIds(String esntlId) {
        if (esntlId == null || esntlId.isBlank()) {
            return java.util.Set.of();
        }
        return java.util.Set.copyOf(communityUserRepository.findAccessibleCommunityIds(esntlId));
    }
}
