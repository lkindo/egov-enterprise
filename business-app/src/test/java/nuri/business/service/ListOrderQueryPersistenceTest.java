package nuri.business.service;

import nuri.business.domain.event.EventInfoRepository;
import nuri.business.domain.event.ExternalHrRepository;
import nuri.business.domain.promotion.banner.BannerRepository;
import nuri.business.domain.promotion.popup.PopupDomainRepository;
import nuri.business.domain.reward.RewardManageRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.event.ExternalHrService;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.promotion.banner.BannerService;
import nuri.business.service.promotion.banner.dto.BannerMapper;
import nuri.business.service.promotion.popup.PopupService;
import nuri.business.service.reward.RewardManageService;
import nuri.business.support.PersistenceTestSupport;
import nuri.foundation.core.audit.SensitiveAuditPort;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.Mockito.mock;

/**
 * 서비스가 붙이는 정렬이 실제 질의에서 통하는지 본다. 모의 저장소 시험은 넘긴 정렬 값만 보므로, 속성 이름이 엔티티와
 * 맞지 않으면 운영에서만 500 이 난다. 질의를 실행하기만 해도 이름이 틀리면 붉다 — 순서 값 자체는 각 서비스의 단위
 * 시험이 본다.
 */
@DisplayName("배너·팝업·외부 인력·포상 목록의 정렬 속성")
class ListOrderQueryPersistenceTest extends PersistenceTestSupport {

    private static final Pageable FIRST_PAGE = PageRequest.of(0, 10);

    @Autowired
    private BannerRepository bannerRepository;

    @Autowired
    private PopupDomainRepository popupRepository;

    @Autowired
    private ExternalHrRepository externalHrRepository;

    @Autowired
    private RewardManageRepository rewardManageRepository;

    @Test
    @DisplayName("배너와 팝업 목록은 전체 조회와 이름 검색 모두 서비스의 순서로 질의된다")
    void bannerAndPopupListsQueryWithTheirOrder() {
        BannerService banners = new BannerService(
                bannerRepository, mock(BannerMapper.class), mock(AttachmentAssignmentPolicy.class));
        PopupService popups = new PopupService(popupRepository, mock(AttachmentAssignmentPolicy.class));

        assertThatCode(() -> {
            banners.getBannerList(null, FIRST_PAGE);
            banners.getBannerList("없는 배너", FIRST_PAGE);
            popups.getPopupList(null, FIRST_PAGE);
            popups.getPopupList("없는 팝업", FIRST_PAGE);
        }).doesNotThrowAnyException();
    }

    @Test
    @DisplayName("외부 인력과 포상 목록은 모든 검색 갈래가 고유키를 붙인 순서로 질의된다")
    void externalHrAndRewardListsQueryWithTheirTieBreaker() {
        ExternalHrService externalHrs = new ExternalHrService(
                externalHrRepository, mock(EventInfoRepository.class), mock(SensitiveAuditPort.class));
        RewardManageService rewards = new RewardManageService(
                rewardManageRepository, mock(AttachmentAssignmentPolicy.class), mock(UserRepository.class));

        assertThatCode(() -> {
            externalHrs.getExternalHrList(null, null, FIRST_PAGE);
            externalHrs.getExternalHrList(1L, null, FIRST_PAGE);
            externalHrs.getExternalHrList(null, "없는 사람", FIRST_PAGE);
            externalHrs.getExternalHrList(1L, "없는 사람", FIRST_PAGE);
            rewards.getRewardList(null, FIRST_PAGE);
            rewards.getRewardList("없는 포상", FIRST_PAGE);
        }).doesNotThrowAnyException();
    }
}
