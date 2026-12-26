package nuri.business.service.reservation;

import java.util.Locale;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.reservation.ReservationResource;
import nuri.business.domain.reservation.ReservationResourceRepository;
import nuri.business.domain.reservation.ReservationResourceType;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.reservation.dto.ReservationResourceDto;
import nuri.business.service.reservation.dto.ReservationResourceRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/** 예약 자원의 관리. 지난 예약이 가리키므로 지우는 기능은 두지 않는다. */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class ReservationResourceService {

    private final ReservationResourceRepository resourceRepository;

    public Page<ReservationResourceDto> getResources(ReservationResourceType rsrcSeCd, String useYn, String keyword, Pageable pageable) {
        SecurityUtil.assertPermission("RSRC_READ");
        String typeFilter = rsrcSeCd == null ? "ALL" : rsrcSeCd.name();
        String useYnFilter = normalizeUseYn(useYn);
        return resourceRepository.search(typeFilter, useYnFilter, namePattern(keyword), Objects.requireNonNull(pageable))
                .map(ReservationResourceDto::from);
    }

    private static String normalizeUseYn(String useYn) {
        if (!StringUtils.hasText(useYn)) {
            return "ALL";
        }
        String trimmed = useYn.trim();
        if ("Y".equals(trimmed) || "N".equals(trimmed)) {
            return trimmed;
        }
        throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "사용 여부는 Y 또는 N만 지정할 수 있습니다.");
    }

    @Transactional
    public Long createResource(ReservationResourceRequest request) {
        SecurityUtil.assertPermission("RSRC_CREATE");
        assertNameFree(request.rsrcSeCd(), request.rsrcNm().trim(), null);
        return resourceRepository.save(ReservationResource.register(ReservationResourceType.valueOf(request.rsrcSeCd()),
                request.rsrcNm().trim(), blankToNull(request.rsrcPstnNm()), request.actcNope(), blankToNull(request.rsrcExpln()),
                "Y".equals(request.useYn()))).getRsrcSn();
    }

    /** 예약과 같은 행을 잠근다. 사용 안 함으로 바꾸는 사이 들어온 예약은 먼저 끝나거나 거절된다. */
    @Transactional
    public void updateResource(Long rsrcSn, ReservationResourceRequest request) {
        SecurityUtil.assertPermission("RSRC_UPDATE");
        ReservationResource resource = resourceRepository.findByIdForUpdate(Objects.requireNonNull(rsrcSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        EntityVersions.assertCurrent(request.version(), resource.getVersion());
        if (!resource.getRsrcSeCd().equals(request.rsrcSeCd())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "구분은 바꿀 수 없습니다. 다른 자원이면 새로 등록해 주세요.");
        }
        assertNameFree(request.rsrcSeCd(), request.rsrcNm().trim(), rsrcSn);
        resource.change(request.rsrcNm().trim(), blankToNull(request.rsrcPstnNm()),
                request.actcNope(), blankToNull(request.rsrcExpln()), "Y".equals(request.useYn()));
    }

    /** 한 자원이 두 번 등록되면 같은 시간에 두 예약이 확정된다. 동시에 등록한 것은 DB 의 고유 제약이 막는다. */
    private void assertNameFree(String type, String name, Long exceptSn) {
        if (resourceRepository.findByRsrcSeCdAndRsrcNm(type, name).filter(found -> !found.getRsrcSn().equals(exceptSn)).isPresent()) {
            throw new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE, "같은 이름의 자원이 있습니다. 사용 안 함이면 다시 사용으로 바꿔 주세요.");
        }
    }

    private static String blankToNull(String value) {
        return StringUtils.hasText(value) ? value.trim() : null;
    }

    /** 검색어를 글자 그대로 찾는 LIKE 식. 검색어가 없으면 모두 맞는다(이름은 비지 않는다). */
    private static String namePattern(String keyword) {
        String text = keyword == null ? "" : keyword.trim().toLowerCase(Locale.ROOT);
        return "%" + text.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
    }
}
