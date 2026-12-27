package nuri.business.service.event;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.business.security.util.SecurityUtil;
 
import nuri.foundation.core.exception.BusinessException;
import nuri.business.domain.event.EventApplicationRepository;
import nuri.business.domain.event.EventInfo;
import nuri.business.domain.event.EventInfoRepository;
import nuri.business.domain.event.EventInfoSpecs;
import nuri.business.domain.event.ExternalHrRepository;
import nuri.business.service.event.dto.EventInfoDto;
import nuri.business.service.event.dto.EventInfoMapper;
import nuri.foundation.core.util.EntityVersions;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.core.validation.Ymd;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
 
@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class EventInfoService {
 
    private final EventInfoRepository eventInfoRepository;
    private final ExternalHrRepository externalHrRepository;
    private final EventInfoMapper eventInfoMapper;
    private final EventApplicationRepository eventApplicationRepository;

    private static final Set<String> ADMIN_EVENT_STATUSES = Set.of("RECRUITING", "CLOSED", "OFFLINE");

    public Page<EventInfoDto> getEventList(String searchWrd, Pageable pageable) {
        return getEventList(searchWrd, null, pageable);
    }

    public Page<EventInfoDto> getEventList(String searchWrd, String status, Pageable pageable) {
        log.debug("Fetching event list");
        Pageable raw = Objects.requireNonNull(pageable);
        Pageable ordered = raw.getSort().isSorted() ? raw
                : PageRequest.of(raw.getPageNumber(), raw.getPageSize(), Sort.by(Sort.Direction.DESC, "evntSn"));
        String normalizedStatus = normalizeAdminEventStatus(status);
        boolean hasKeyword = searchWrd != null && !searchWrd.trim().isEmpty();
        Page<EventInfo> page;
        if (normalizedStatus == null && !EventInfoSpecs.hasLikeWildcard(searchWrd)) {
            page = !hasKeyword
                    ? eventInfoRepository.findAll(ordered)
                    : eventInfoRepository.findBySearchWrd(searchWrd, ordered);
        } else {
            String today = LocalDate.now(ServiceTime.clock()).format(DateTimeFormatter.BASIC_ISO_DATE);
            page = eventInfoRepository.findAll(
                    buildAdminEventSpec(hasKeyword ? searchWrd : null, normalizedStatus, today), ordered);
        }
        List<Long> ids = page.getContent().stream()
                .map(EventInfo::getEvntSn)
                .filter(Objects::nonNull)
                .toList();
        java.util.Map<Long, Long> seatCounts = new java.util.HashMap<>();
        if (!ids.isEmpty()) {
            List<Object[]> rows = eventApplicationRepository.countSeatsByEvent(ids);
            if (rows != null) {
                for (Object[] row : rows) {
                    if (row != null && row.length >= 2 && row[0] instanceof Long id && row[1] instanceof Number cnt) {
                        seatCounts.put(id, cnt.longValue());
                    }
                }
            }
        }
        return page.map(entity -> {
            EventInfoDto dto = eventInfoMapper.toDto(entity);
            dto.setSeatsTaken(seatCounts.getOrDefault(entity.getEvntSn(), 0L));
            return dto;
        });
    }

    private static String normalizeAdminEventStatus(String status) {
        if (status == null || status.isBlank()) {
            return null;
        }
        String normalized = status.trim().toUpperCase(Locale.ROOT);
        if (!ADMIN_EVENT_STATUSES.contains(normalized)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "상태 조건은 RECRUITING, CLOSED, OFFLINE 중 하나여야 합니다.");
        }
        return normalized;
    }

    static Specification<EventInfo> buildAdminEventSpec(String searchWrd, String status, String today) {
        return EventInfoSpecs.adminEvents(searchWrd, status, today);
    }
 
    public EventInfoDto getEvent(Long evntSn) {
        log.debug("Fetching event details for serial number: {}", evntSn);
        EventInfo eventInfo = eventInfoRepository.findById(Objects.requireNonNull(evntSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        EventInfoDto dto = eventInfoMapper.toDto(eventInfo);
        dto.setSeatsTaken(eventApplicationRepository.countSeats(evntSn));
        return dto;
    }
 
    @Transactional
    public Long createEvent(String userId, EventInfoDto dto) {
        SecurityUtil.assertPermission("EVENT_CREATE");
        log.info("Creating new event");

        NormalizedEventDates dates = normalizeEventDates(dto, null, null, false);

        EventInfo eventInfo = EventInfo.builder()
                .bizYr(dto.getBizYr())
                .evntNm(dto.getEvntNm())
                .evntCn(dto.getEvntCn())
                .evntBgngYmd(dates.bgngYmd())
                .evntEndYmd(dates.endYmd())
                .evntUseCnt(dto.getEvntUseCnt())
                .picNm(dto.getPicNm())
                .prepMttr(dto.getPrepMttr())
                .evntTypeCd(dto.getEvntTypeCd())
                .pscpNope(dto.getPscpNope())
                .aplyDdlnYmd(dates.deadlineYmd())
                .build();

        EventInfo saved = eventInfoRepository.save(Objects.requireNonNull(eventInfo));
        log.info("Event created successfully: {}", saved.getEvntSn());
        return saved.getEvntSn();
    }
 
    @Transactional
    public void updateEvent(Long evntSn, String userId, EventInfoDto dto) {
        SecurityUtil.assertPermission("EVENT_UPDATE");
        log.info("Updating event serial number: {}", evntSn);
        EventInfo eventInfo = lockEvent(evntSn);
        assertUpdateOwnerOrAll(eventInfo);
        EntityVersions.assertCurrent(dto.getVersion(), eventInfo.getVersion());
        // [V2_152] 정원을 이미 자리를 차지한 신청 수보다 작게 줄이지 않는다 — 줄이면 화면의 남은 자리가 음수가 되고
        //   누구를 떨어뜨릴지 정할 규칙이 없다. 행 잠금(findByIdForUpdate) 뒤라 동시 신청과 맞물리지 않는다.
        if (dto.getPscpNope() != null) {
            long seats = eventApplicationRepository.countSeats(evntSn);
            if (seats > dto.getPscpNope()) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "이미 신청한 인원(" + seats + "명)보다 신청 정원을 작게 줄일 수 없습니다. 신청을 먼저 반려하세요.");
            }
        }

        NormalizedEventDates dates = normalizeEventDates(dto, eventInfo.getEvntBgngYmd(), eventInfo.getAplyDdlnYmd(), true);

        eventInfo.update(
                dto.getBizYr(),
                dto.getEvntNm(),
                dto.getEvntCn(),
                dates.bgngYmd(),
                dates.endYmd(),
                dto.getEvntUseCnt(),
                dto.getPicNm(),
                dto.getPrepMttr(),
                dto.getEvntTypeCd(),
                dto.getPscpNope(),
                dates.deadlineYmd());
        log.info("Event updated successfully: {}", evntSn);
    }

    private record NormalizedEventDates(String bgngYmd, String endYmd, String deadlineYmd) {
    }

    private static NormalizedEventDates normalizeEventDates(
            EventInfoDto dto, String previousBegin, String previousDeadline, boolean isUpdate) {
        String bgngYmd = normalizeYmd(dto.getEvntBgngYmd());
        String endYmd = normalizeYmd(dto.getEvntEndYmd());
        assertOrderedDates(bgngYmd, endYmd);
        String deadlineYmd = applicationDeadline(
                dto.getAplyDdlnYmd(), bgngYmd, endYmd, previousBegin, previousDeadline, isUpdate);
        return new NormalizedEventDates(bgngYmd, endYmd, deadlineYmd);
    }

    /**
     * 행사 일자(YYYYMMDD)를 검증한 뒤 물리 컬럼 표준(YYYYMMDD, varchar(8))으로 정규화한다.
     */
    private static String normalizeYmd(String ymd) {
        return Ymd.compact(ymd);
    }

    /** 행사 시작일은 종료일보다 늦을 수 없다(400). */
    private static void assertOrderedDates(String bgngYmd, String endYmd) {
        if (hasText(bgngYmd) && hasText(endYmd) && bgngYmd.compareTo(endYmd) > 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "행사 시작일은 종료일보다 늦을 수 없습니다.");
        }
    }

    /**
     * 신청 마감일(V2_152)을 정해야 신청을 받는다(비우면 받지 않는다).
     * 종료일 초과는 항상 거부하고, 과거 마감일 검증은 등록하거나 마감일을 바꿀 때만 적용해
     * 마감이 지난 행사도 마감일을 유지한 채 행사 시작일·종료일을 연기할 수 있다.
     * 등록하거나 시작일·마감일을 바꾸는 경우 행사 시작일 초과는 거부한다(마감일 ≤ 시작일 ≤ 종료일).
     * 예전 규칙으로 저장된 행(시작일 &lt; 마감일 ≤ 종료일)은 날짜를 건드리지 않으면 계속 수정할 수 있다.
     */
    private static String applicationDeadline(
            String rawDeadline, String begin, String end, String previousBegin, String previousDeadline, boolean isUpdate) {
        String deadline = normalizeYmd(rawDeadline);
        if (!hasText(deadline)) {
            return null;
        }
        if (hasText(end) && deadline.compareTo(end) > 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "신청 마감일은 행사 종료일보다 늦을 수 없습니다.");
        }
        boolean deadlineChanged = !isUpdate || !deadline.equals(safeCompact(previousDeadline));
        boolean beginChanged = !isUpdate || !Objects.equals(begin, safeCompact(previousBegin));
        boolean dateChanged = deadlineChanged || beginChanged;
        String today = LocalDate.now(ServiceTime.clock()).format(DateTimeFormatter.BASIC_ISO_DATE);
        if (deadlineChanged && deadline.compareTo(today) < 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "신청 마감일은 오늘 이후로 지정해 주세요.");
        }
        if (dateChanged && hasText(begin) && deadline.compareTo(begin) > 0) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "신청 마감일은 행사 시작일보다 늦을 수 없습니다.");
        }
        return deadline;
    }

    /** 저장소에 남아 있는 과거 비정규 날짜 때문에 입력 형식 오류(400)가 새지 않도록 비교 시 원문으로 폴백한다. */
    private static String safeCompact(String raw) {
        try {
            return Ymd.compact(raw);
        } catch (BusinessException invalidStoredDate) {
            return raw;
        }
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    private EventInfo lockEvent(Long evntSn) {
        return eventInfoRepository.findByIdForUpdate(Objects.requireNonNull(evntSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    @Transactional
    public void deleteEvent(Long evntSn, Integer version) {
        SecurityUtil.assertPermission("EVENT_DELETE");
        log.warn("Deleting event serial number: {}", evntSn);
        // 신청·취소·승인(EventApplicationService)과 같은 행 잠금 뒤에 센다. 잠그지 않고 세면, 센 뒤 커밋 전에 들어온 신청이
        //   아래 삭제와 함께 CASCADE 로 지워진다 — 신청자는 접수됐다는 응답을 받고도 기록이 사라진다.
        EventInfo eventInfo = lockEvent(evntSn);
        assertDeleteOwnerOrAll(eventInfo);
        EntityVersions.assertCurrent(version, eventInfo.getVersion());
        // 외부인사 명단은 자동 삭제하지 않는다. FK 위반 대신 남은 인원을 알려 정리할 수 있게 한다.
        long externalHrCount = externalHrRepository.countByEvntSn(evntSn);
        if (externalHrCount > 0) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE,
                    "외부인사 " + externalHrCount + "명이 등록된 행사는 삭제할 수 없습니다. 외부인사를 먼저 삭제하세요.");
        }
        // [V2_152] 자리를 차지한 신청(승인 대기·승인)이 있으면 지우지 않는다 — 신청 행은 행사와 함께 지워지므로(ON DELETE CASCADE)
        //   신청자가 모르게 사라진다. 반려·취소만 남은 행사는 지운다.
        long seats = eventApplicationRepository.countSeats(evntSn);
        if (seats > 0) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE,
                    "참가 신청 " + seats + "건이 있는 행사는 삭제할 수 없습니다. 신청을 먼저 반려하세요.");
        }
        eventInfoRepository.delete(Objects.requireNonNull(eventInfo));
        log.info("Event deleted successfully: {}", evntSn);
    }

    private static void assertUpdateOwnerOrAll(EventInfo eventInfo) {
        SecurityUtil.assertOwnerOrPermission(eventInfo.getFrstRgtrId(), "EVENT_UPDATE_ALL");
    }

    private static void assertDeleteOwnerOrAll(EventInfo eventInfo) {
        SecurityUtil.assertOwnerOrPermission(eventInfo.getFrstRgtrId(), "EVENT_DELETE_ALL");
    }
}
