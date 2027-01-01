package nuri.business.service.promotion.popup;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.foundation.core.exception.BusinessException;
import nuri.business.domain.promotion.popup.Popup;
import nuri.business.domain.promotion.popup.PopupDomainRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.promotion.popup.dto.PopupDto;
import nuri.business.service.promotion.popup.dto.PopupSaveRequest;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.SafeUrls;
import nuri.foundation.core.util.ServiceTime;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class PopupService {

    private static final String INTERNAL_FILE_PREFIX = "/api/v1/files/";
    private static final Pattern CANONICAL_FILE_URL =
            Pattern.compile("\\A/api/v1/files/([1-9][0-9]*)\\z");
    private static final Pattern LEGACY_FILE_URL =
            Pattern.compile("\\A/api/v1/files/download\\?fileId=([1-9][0-9]*)\\z");
    private static final Pattern SIZE_PATTERN = Pattern.compile(PopupSaveRequest.SIZE_PATTERN);
    private static final Comparator<Popup> ACTIVE_POPUP_ORDER = Comparator
            .comparing(Popup::getNtceBgnde, Comparator.nullsLast(Comparator.reverseOrder()))
            .thenComparing(Popup::getPopupSn, Comparator.nullsLast(Comparator.reverseOrder()));

    /**
     * 관리 목록의 순서 — 게시 시작일이 늦은 팝업이 먼저이고, 같은 날이면 일련번호로 가른다. 정렬 없는 쪽 나누기는
     * 쪽 사이 순서가 정해지지 않아 같은 팝업이 두 쪽에 나오거나 빠질 수 있다. 시작일이 없는 팝업은 뒤에 둔다 —
     * 위치를 적지 않으면 PostgreSQL 의 내림차순은 빈 값을 맨 앞에 놓는다.
     */
    private static final Sort LIST_ORDER =
            Sort.by(Sort.Order.desc("ntceBgnde").nullsLast(), Sort.Order.desc("popupSn"));

    static final Set<String> POSTING_STATES = Set.of("LIVE", "SCHEDULED", "ENDED", "OFF", "NO_PERIOD");

    private final PopupDomainRepository popupRepository;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;

    public Page<PopupDto> getPopupList(String keyword, Pageable pageable) {
        return getPopupList(keyword, null, pageable);
    }

    public Page<PopupDto> getPopupList(String keyword, String postingState, Pageable pageable) {
        Pageable ordered = PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(),
                pageable.getSort().and(LIST_ORDER));
        String normalizedState = normalizePostingState(postingState);
        String trimmed = (keyword == null || keyword.isBlank()) ? null : keyword.trim();
        if (trimmed == null && normalizedState == null) {
            return popupRepository.findAll(ordered).map(PopupDto::from);
        }
        String pattern = trimmed == null ? null : "%" + escapeLike(trimmed.toLowerCase(Locale.ROOT)) + "%";
        return popupRepository.searchPopups(pattern, normalizedState, LocalDate.now(ServiceTime.clock()), ordered)
                .map(PopupDto::from);
    }

    private static String normalizePostingState(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String normalized = value.trim().toUpperCase(Locale.ROOT);
        if (!POSTING_STATES.contains(normalized)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "알 수 없는 팝업 게시 상태입니다: " + value);
        }
        return normalized;
    }

    private static String escapeLike(String raw) {
        return raw.replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }

    /**
     * 오늘 게시 중인 팝업 — 게시 시작일이 늦은 것부터, 같은 날이면 나중에 만든 것부터다. 화면은 이 순서대로 하나씩 보인다. 조회에
     * 순서가 없으면 DB 가 돌려주는 순서가 행을 고칠 때마다 바뀌어, 같은 팝업들의 차례가 접속할 때마다 달라질 수 있다.
     */
    public List<PopupDto> getActivePopups() {
        return popupRepository.findActivePopups(LocalDate.now(ServiceTime.clock())).stream()
                .sorted(ACTIVE_POPUP_ORDER)
                .map(PopupDto::from)
                .collect(Collectors.toList());
    }

    /** 관리 화면의 단건 조회 — 게시 여부·기간과 관계없이 돌려준다. 사용자 화면은 {@link #getPublishedPopup} 을 쓴다. */
    public PopupDto getPopup(Long popupSn) {
        return PopupDto.from(findPopup(popupSn));
    }

    private Popup findPopup(Long popupSn) {
        return popupRepository.findById(Objects.requireNonNull(popupSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    /**
     * 사용자 화면의 단건 조회 — 오늘 게시 중인 팝업만 돌려준다. 게시하지 않았거나 기간 밖이면 없는 것과 같은 404 다.
     *
     * <p>판정은 활성 목록과 같은 {@link Popup#isPublishedOn} 이다. 관리용 {@link #getPopup} 을 쓰면 번호만 알면 게시를 끈
     * 팝업이나 아직 시작하지 않은·끝난 팝업도 읽힌다.
     */
    public PopupDto getPublishedPopup(Long popupSn) {
        LocalDate today = LocalDate.now(ServiceTime.clock());
        return popupRepository.findById(Objects.requireNonNull(popupSn))
                .filter(popup -> popup.isPublishedOn(today))
                .map(PopupDto::from)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    @Transactional
    public Long createPopup(String userId, PopupDto dto) {
        SecurityUtil.assertPermission("POPUP_CREATE");
        validateDimensions(dto);
        assertSameOriginImagePath(dto.getFileUrl());
        Long atchFileSn = parseRequestedAttachmentId(dto.getFileUrl());
        NoticePeriod period = noticePeriod(dto);
        if (atchFileSn != null) {
            attachmentAssignmentPolicy.assertAssignable(atchFileSn);
            attachmentAssignmentPolicy.lockAssignable(null, atchFileSn);
        }
        Popup popup = Popup.builder()
                .popupTtlNm(dto.getPopupTtlNm())
                .fileUrl(dto.getFileUrl())
                .popupWdthPstn(dto.getPopupWdthPstn())
                .popupVrtcPstn(dto.getPopupVrtcPstn())
                .popupVrtcSz(dto.getPopupVrtcSz())
                .popupWdthSz(dto.getPopupWdthSz())
                .ntceBgnde(period.begin())
                .ntceEndde(period.end())
                .stopvewSetupYn(dto.getStopvewSetupYn())
                .ntceYn(dto.getNtceYn())
                .build();
        popup.setFrstRgtrId(userId);
        Popup saved = popupRepository.save(Objects.requireNonNull(popup));
        return saved.getPopupSn();
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void updatePopup(Long popupSn, String userId, PopupDto dto) {
        SecurityUtil.assertPermission("POPUP_UPDATE");
        Runnable action = () -> {
            Popup popup = findPopup(popupSn);
            // 화면이 읽은 버전과 다르면 다른 사람이 먼저 고친 것이다 — 덮지 않고 409 로 알린다.
            EntityVersions.assertCurrent(dto.getVersion(), popup.getVersion());
            validateDimensions(dto);
            NoticePeriod period = noticePeriod(dto);
            if (!Objects.equals(popup.getFileUrl(), dto.getFileUrl())) {
                assertSameOriginImagePath(dto.getFileUrl());
            }

            Long requestedAtchFileSn = parseRequestedAttachmentId(dto.getFileUrl());
            Long currentAtchFileSn = parsePersistedAttachmentId(popup.getFileUrl());
            if (requestedAtchFileSn != null && !Objects.equals(currentAtchFileSn, requestedAtchFileSn)) {
                attachmentAssignmentPolicy.assertAssignable(requestedAtchFileSn);
                attachmentAssignmentPolicy.lockAssignable(currentAtchFileSn, requestedAtchFileSn);
            }

            popup.update(dto.getPopupTtlNm(), dto.getFileUrl(), dto.getPopupWdthPstn(),
                    dto.getPopupVrtcPstn(),
                    dto.getPopupVrtcSz(), dto.getPopupWdthSz(),
                    period.begin(),
                    period.end(),
                    dto.getStopvewSetupYn(), dto.getNtceYn());
            popup.setLastMdfrId(userId);
            if (currentAtchFileSn != null && !Objects.equals(currentAtchFileSn, requestedAtchFileSn)) {
                popupRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(currentAtchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                Popup existing = findPopup(popupSn);
                Long current = parsePersistedAttachmentId(existing.getFileUrl());
                Long requested = parseRequestedAttachmentId(dto.getFileUrl());
                return current != null && !Objects.equals(current, requested) ? current : null;
            }, action);
            return;
        }
        action.run();
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void deletePopup(Long popupSn, Integer version) {
        SecurityUtil.assertPermission("POPUP_DELETE");
        Runnable action = () -> {
            Popup popup = findPopup(popupSn);
            EntityVersions.assertCurrent(version, popup.getVersion());
            Long atchFileSn = parsePersistedAttachmentId(popup.getFileUrl());
            popupRepository.delete(popup);
            if (atchFileSn != null) {
                popupRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(atchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(
                    () -> parsePersistedAttachmentId(findPopup(popupSn).getFileUrl()), action);
            return;
        }
        action.run();
    }

    private static void validateDimensions(PopupDto dto) {
        if ((dto.getPopupWdthSz() != null && !SIZE_PATTERN.matcher(dto.getPopupWdthSz()).matches())
                || (dto.getPopupVrtcSz() != null && !SIZE_PATTERN.matcher(dto.getPopupVrtcSz()).matches())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, PopupSaveRequest.SIZE_MESSAGE);
        }
    }

    private record NoticePeriod(LocalDate begin, LocalDate end) {
    }

    /**
     * 게시 기간 — 시작일·종료일을 읽고 순서를 확인한다. 화면 폼만 확인하면 API 를 직접 부를 때 종료일이 시작일보다 앞선
     * 팝업이 저장되고, 그 팝업은 어느 날에도 뜨지 않는다({@code findActivePopups} 는 오늘이 두 날짜 사이인 행만 고른다).
     * 둘 중 하나가 비면 순서를 볼 수 없어 그대로 둔다.
     */
    private static NoticePeriod noticePeriod(PopupDto dto) {
        LocalDate begin = noticeDate(dto.getNtceBgnde());
        LocalDate end = noticeDate(dto.getNtceEndde());
        if (begin != null && end != null && end.isBefore(begin)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "게시 종료일은 시작일보다 빠를 수 없습니다.");
        }
        return new NoticePeriod(begin, end);
    }

    /**
     * 게시 일자(YYYY-MM-DD). 형식이 아니거나 없는 날짜면 500 이 아닌 400 이다. 화면은 같은 규칙을 미리 검사하므로 이 경로는
     * API 를 직접 부를 때 닿는다.
     */
    private static LocalDate noticeDate(String value) {
        if (value == null) {
            return null;
        }
        try {
            return LocalDate.parse(value);
        } catch (DateTimeParseException e) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "유효한 게시 일자(YYYY-MM-DD)를 입력하세요.");
        }
    }

    /**
     * 프런트 팝업 표시(CSP {@code img-src 'self'}·{@code safePopupImageSrc})와 같은 출처 경로 경계를 맞춘다.
     * 외부 URL 은 등록돼도 화면에서 차단되므로 저장 단계에서 거부한다.
     */
    private static void assertSameOriginImagePath(String fileUrl) {
        if (!SafeUrls.isSameOriginPath(fileUrl)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "이미지 주소는 /로 시작하는 사이트 안 경로여야 합니다.");
        }
    }

    /**
     * 요청 URL이 파일 API를 가리키면 첨부 ID를 반환한다. 파일 API prefix를 사용하면서 두 정식
     * 형식 중 어느 것에도 정확히 일치하지 않는 값은 일반 URL로 흘려보내지 않고 거부한다.
     */
    private static Long parseRequestedAttachmentId(String fileUrl) {
        if (fileUrl == null) {
            return null;
        }
        Long atchFileSn = matchAttachmentId(fileUrl);
        if (atchFileSn != null) {
            return atchFileSn;
        }
        if (fileUrl.startsWith(INTERNAL_FILE_PREFIX)) {
            throw new BusinessException(
                    CommonErrorCode.INVALID_INPUT_VALUE,
                    "Invalid internal attachment URL");
        }
        return null;
    }

    /** 기존 저장값은 비교에만 사용한다. 과거의 비정식 값이 있더라도 정식 URL로 교정할 수 있어야 한다. */
    private static Long parsePersistedAttachmentId(String fileUrl) {
        if (fileUrl == null) {
            return null;
        }
        try {
            return matchAttachmentId(fileUrl);
        } catch (BusinessException malformedPersistedUrl) {
            return null;
        }
    }

    private static Long matchAttachmentId(String fileUrl) {
        Matcher canonical = CANONICAL_FILE_URL.matcher(fileUrl);
        if (canonical.matches()) {
            return parseAttachmentId(canonical.group(1));
        }
        Matcher legacy = LEGACY_FILE_URL.matcher(fileUrl);
        if (legacy.matches()) {
            return parseAttachmentId(legacy.group(1));
        }
        return null;
    }

    private static Long parseAttachmentId(String rawId) {
        try {
            long atchFileSn = Long.parseLong(rawId);
            if (atchFileSn <= 0 || !rawId.equals(Long.toString(atchFileSn))) {
                throw new NumberFormatException("non-canonical attachment ID");
            }
            return atchFileSn;
        } catch (NumberFormatException overflow) {
            throw new BusinessException(
                    CommonErrorCode.INVALID_INPUT_VALUE,
                    "Invalid internal attachment URL");
        }
    }
}
