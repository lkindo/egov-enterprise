package nuri.business.service.promotion.banner;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.foundation.core.exception.BusinessException;
import nuri.business.domain.promotion.banner.Banner;
import nuri.business.domain.promotion.banner.BannerRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.promotion.banner.dto.BannerDto;
import nuri.business.service.promotion.banner.dto.BannerMapper;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.SafeUrls;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class BannerService {

    /**
     * 관리 목록의 순서 — 화면에 반영되는 순서(정렬 순서)와 같고, 순서가 같은 배너는 일련번호로 가른다. 정렬 없는
     * 쪽 나누기는 쪽 사이 순서가 정해지지 않아 같은 배너가 두 쪽에 나오거나 빠질 수 있다.
     */
    private static final Sort LIST_ORDER = Sort.by(Sort.Order.asc("sortOrdr"), Sort.Order.asc("bnrSn"));

    private final BannerRepository bannerRepository;
    private final BannerMapper bannerMapper;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;

    public Page<BannerDto> getBannerList(String keyword, Pageable pageable) {
        return getBannerList(keyword, null, pageable);
    }

    public Page<BannerDto> getBannerList(String keyword, String rfltYn, Pageable pageable) {
        Pageable ordered = PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(),
                pageable.getSort().and(LIST_ORDER));
        String normalizedRfltYn = normalizeRfltYn(rfltYn);
        String trimmed = (keyword == null || keyword.isBlank()) ? null : keyword.trim();
        if (trimmed == null && normalizedRfltYn == null) {
            return bannerRepository.findAll(ordered).map(bannerMapper::toDto);
        }
        String pattern = trimmed == null ? null : "%" + escapeLike(trimmed.toLowerCase(Locale.ROOT)) + "%";
        return bannerRepository.searchBanners(pattern, normalizedRfltYn, ordered)
                .map(bannerMapper::toDto);
    }

    private static String normalizeRfltYn(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String normalized = value.trim().toUpperCase(Locale.ROOT);
        if (!"Y".equals(normalized) && !"N".equals(normalized)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "게시 상태는 Y 또는 N이어야 합니다.");
        }
        return normalized;
    }

    private static String escapeLike(String raw) {
        return raw.replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }

    public BannerDto getBanner(Long bnrSn) {
        return bannerMapper.toDto(findBanner(bnrSn));
    }

    private Banner findBanner(Long bnrSn) {
        return bannerRepository.findById(Objects.requireNonNull(bnrSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    @Transactional
    public Long insertBanner(BannerDto dto) {
        SecurityUtil.assertPermission("BANNER_CREATE");
        assertLinkable(dto.getLinkUrl());
        Long atchFileSn = dto.getAtchFileSn();
        if (atchFileSn != null) {
            attachmentAssignmentPolicy.assertAssignable(atchFileSn);
            attachmentAssignmentPolicy.lockAssignable(null, atchFileSn);
        }
        Banner entity = Banner.builder()
                .bnrNm(dto.getBnrNm())
                .linkUrl(dto.getLinkUrl())
                .bnrImgNm(dto.getBnrImgNm())
                .bnrExpln(dto.getBnrExpln())
                .sortOrdr(dto.getSortOrdr())
                .rfltYn(dto.getRfltYn())
                .atchFileSn(atchFileSn)
                .build();
        return bannerRepository.save(Objects.requireNonNull(entity)).getBnrSn();
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void updateBanner(BannerDto dto) {
        SecurityUtil.assertPermission("BANNER_UPDATE");
        Runnable action = () -> {
            Banner entity = findBanner(dto.getBnrSn());
            // 화면이 읽은 버전과 다르면 다른 사람이 먼저 고친 것이다 — 덮지 않고 409 로 알린다.
            EntityVersions.assertCurrent(dto.getVersion(), entity.getVersion());
            if (!Objects.equals(entity.getLinkUrl(), dto.getLinkUrl())) {
                assertLinkable(dto.getLinkUrl());
            }
            Long previousAtchFileSn = entity.getAtchFileSn();
            Long atchFileSn = dto.getAtchFileSn();
            if (atchFileSn != null && !Objects.equals(previousAtchFileSn, atchFileSn)) {
                attachmentAssignmentPolicy.assertAssignable(atchFileSn);
                attachmentAssignmentPolicy.lockAssignable(previousAtchFileSn, atchFileSn);
            }
            entity.update(dto.getBnrNm(), dto.getLinkUrl(), dto.getBnrImgNm(),
                    dto.getBnrExpln(), dto.getSortOrdr(), dto.getRfltYn(), atchFileSn);
            if (previousAtchFileSn != null && !Objects.equals(previousAtchFileSn, entity.getAtchFileSn())) {
                bannerRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(previousAtchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                Banner existing = findBanner(dto.getBnrSn());
                Long previous = existing.getAtchFileSn();
                return previous != null && !Objects.equals(previous, dto.getAtchFileSn()) ? previous : null;
            }, action);
            return;
        }
        action.run();
    }

    /**
     * 배너 삭제. 없는 배너는 404 다 — 종전의 {@code deleteById} 는 없는 ID 를 조용히 넘겨(Spring Data 3+)
     * 200 으로 성공처럼 보였다. 팝업 삭제({@code PopupService#deletePopup})와 같은 규칙이다.
     */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void deleteBanner(Long bnrSn, Integer version) {
        SecurityUtil.assertPermission("BANNER_DELETE");
        Runnable action = () -> {
            Banner entity = findBanner(bnrSn);
            EntityVersions.assertCurrent(version, entity.getVersion());
            Long atchFileSn = entity.getAtchFileSn();
            bannerRepository.delete(entity);
            if (atchFileSn != null) {
                bannerRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(atchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> findBanner(bnrSn).getAtchFileSn(), action);
            return;
        }
        action.run();
    }

    private static void assertLinkable(String linkUrl) {
        if (!SafeUrls.isLinkable(linkUrl)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "링크 주소는 /로 시작하는 사이트 안 경로이거나 http(s) 주소여야 합니다.");
        }
    }

    public List<BannerDto> getReflectedBanners() {
        return bannerRepository.findByRfltYnOrderBySortOrdrAscBnrSnAsc("Y").stream()
                .map(bannerMapper::toDto)
                .collect(Collectors.toList());
    }
}
