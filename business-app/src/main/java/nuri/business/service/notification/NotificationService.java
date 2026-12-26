package nuri.business.service.notification;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.foundation.core.exception.BusinessException;
import nuri.business.domain.notification.Notification;
import nuri.business.domain.notification.NotificationRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.notification.dto.NotificationDispatchRequest;
import nuri.business.service.notification.dto.NotificationDto;
import nuri.business.service.notification.dto.NotificationMapper;
import nuri.business.service.user.UserContactService;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkPort;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.annotation.Propagation;
import tools.jackson.databind.ObjectMapper;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Optional;
import java.util.regex.Pattern;

@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class NotificationService {

    private final NotificationRepository notificationRepository;
    private final NotificationMapper notificationMapper;
    private final NotificationTopics topics;
    /** 관리자 발송의 수신자 존재 확인 — 코어 사용자 도메인만 esntlId 를 해석할 수 있다(메일·문자 수신자 해석과 같은 축). */
    private final UserContactService userContactService;
    private final DurableWorkPort durableWork;
    private final ObjectMapper objectMapper;

    /**
     * 받은 알림 목록. {@code readYn} 은 비우면 전체, {@code N} 이면 읽지 않은 알림, {@code Y} 면 읽은 알림이다.
     * {@code category} 는 비우면 모든 분류다. 그 밖의 값은 조건을 조용히 버리지 않고 거부한다 — 버리면 거른 목록이 전체를 보인다.
     */
    public Page<NotificationDto> getNotificationList(String userId, String keyword, String readYn, String category, Pageable pageable) {
        return getNotificationList(userId, keyword, readYn, category, false, pageable);
    }

    /** 받은 알림 목록(정렬 방향 선택). {@code oldestFirst} 가 참이면 {@code crtDt ASC, notiSn ASC} 로 조회한다. */
    public Page<NotificationDto> getNotificationList(
            String userId, String keyword, String readYn, String category, boolean oldestFirst, Pageable pageable) {
        requireUserId(userId);
        String readFilter = normalizeReadFilter(readYn);
        String keywordPattern = hasText(keyword)
                ? "%" + escapeLike(keyword.trim().toLowerCase(Locale.ROOT)) + "%"
                : null;
        boolean anyCategory = !hasText(category);
        List<String> kinds = anyCategory ? List.of() : topics.codesIn(category.trim())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "모르는 알림 분류입니다."));
        log.debug("Fetching notification list (keywordPresent={}, readFilter={}, categoryPresent={}, oldestFirst={})",
                keywordPattern != null, readFilter, !anyCategory, oldestFirst);
        Page<Notification> page = oldestFirst
                ? notificationRepository.searchNotificationsByReceiverOldestFirst(
                        userId, keywordPattern, readFilter, anyCategory, kinds, pageable)
                : notificationRepository.searchNotificationsByReceiver(
                        userId, keywordPattern, readFilter, anyCategory, kinds, pageable);
        return page.map(notificationMapper::toDto);
    }

    private static String escapeLike(String raw) {
        return raw.replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }

    /** 받은 값을 돌려주지 않고 상수를 돌려준다 — 요청 문자열이 조회 조건과 로그로 흘러가지 않게 한다. */
    private static String normalizeReadFilter(String readYn) {
        if (!hasText(readYn)) return null;
        return switch (readYn.trim()) {
            case "Y" -> "Y";
            case "N" -> "N";
            default -> throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "읽음 조건은 Y 또는 N 이어야 합니다.");
        };
    }

    public NotificationDto getNotification(Long notiSn, String userId) {
        requireUserId(userId);
        log.debug("Fetching notification details: ID={}", notiSn);
        return findOwnedNotification(notiSn, userId)
                .map(notificationMapper::toDto)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    @Transactional
    public Long createNotification(String userId, NotificationDto dto) {
        requireUserId(userId);
        requireInternalLink(dto.getLinkUrl());
        return createForEvent(new NotificationRequestedEvent(DirectNotificationTopics.SENT, userId,
                dto.getNotiTtlNm(), dto.getNotiCn(), dto.getLinkUrl()));
    }

    /**
     * 알림과 전달 의도를 저장한다. 받는 사람이 껐는지는 업무의 요청을 받는 쪽({@code NotificationRequestListener})이 먼저 본다. 전달 의도의
     * 지문에는 종류를 넣지 않는다 — 넣으면 종류가 없던 때에 저장한 의도를 다시 요청할 때 다른 요청으로 보고 거부한다.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public Long createForEvent(NotificationRequestedEvent event) {
        requireUserId(event.receiverEsntlId());
        String fingerprint = NotificationDeliveryIntent.fingerprint(event);
        DurableWork work = durableWork.enqueueOnce(NotificationDeliveryIntent.key(event), NotificationDeliveryWorkHandler.TYPE, () -> {
            Notification saved = notificationRepository.save(Notification.builder()
                    .notiTtlNm(event.title()).notiCn(event.content()).rcvrId(event.receiverEsntlId())
                    .linkUrl(event.linkUrl()).notiSeCd(event.topic().code()).build());
            return objectMapper.writeValueAsString(new NotificationDeliveryIntent(saved.getNotiSn(), event.receiverEsntlId(), fingerprint));
        });
        NotificationDeliveryIntent intent = objectMapper.readValue(work.payload(), NotificationDeliveryIntent.class);
        if (!fingerprint.equals(intent.fingerprint()) || !event.receiverEsntlId().equals(intent.receiver())) {
            throw new IllegalStateException("An existing notification event cannot change its request");
        }
        return intent.notificationId();
    }

    /**
     * 관리자 알림 발송 — 선택한 사용자마다 같은 제목·내용의 알림을 만든다.
     *
     * <p>수신자는 esntlId 로 받고 코어 사용자 도메인({@link UserContactService})이 존재를 확인한다 — 하나라도 없으면
     * RESOURCE_NOT_FOUND 로 <b>전체를 거부</b>한다(부분 발송 금지, 메일·문자와 같은 규칙). 생성은 개인 알림과 같은
     * 경로({@link #createNotification})를 지나므로 알림·의도 원자 저장과 worker 개인 큐 전달 규칙도 같다.
     * 컨트롤러 operation binding({@code NOTI_DISPATCH})과 별개로 서비스에서 같은 권한을 다시 확인한다(백엔드 헌법 제8조).
     *
     * @return 만든 알림 수(중복 수신자는 한 번만)
     */
    @Transactional
    public int dispatchToUsers(NotificationDispatchRequest request) {
        SecurityUtil.assertPermission("NOTI_DISPATCH");
        Objects.requireNonNull(request, "발송 요청은 null 일 수 없습니다");
        requireInternalLink(request.getLinkUrl());
        List<String> esntlIds = request.getRecipients().stream()
                .map(NotificationDispatchRequest.Recipient::getEsntlId)
                .toList();
        List<UserContactService.UserContact> recipients = userContactService.resolve(esntlIds).stream()
                .sorted(Comparator.comparing(UserContactService.UserContact::esntlId))
                .toList();
        for (UserContactService.UserContact recipient : recipients) {
            NotificationDto dto = NotificationDto.builder()
                    .notiTtlNm(request.getNotiTtlNm())
                    .notiCn(request.getNotiCn())
                    .linkUrl(request.getLinkUrl())
                    .build();
            createNotification(recipient.esntlId(), dto);
        }
        log.info("Dispatched {} notification(s) by administrator", recipients.size());
        return recipients.size();
    }

    private static final Pattern MALFORMED_PERCENT_ESCAPE =
            Pattern.compile("%(?![0-9a-fA-F]{2})");
    private static final Pattern ENCODED_CONTROL_CHARACTER =
            Pattern.compile("%(?:25)*(?:0[0-9a-f]|1[0-9a-f]|7f)", Pattern.CASE_INSENSITIVE);
    private static final Pattern ENCODED_PATH_SEPARATOR_OR_DOT =
            Pattern.compile("%(?:25)*(?:2e|2f|5c)", Pattern.CASE_INSENSITIVE);

    /**
     * 알림 링크는 이 앱 안의 경로만 받는다 — 외부 주소·스킴·백슬래시·점 세그먼트는 저장 전에 거부한다(화면 use-notifications 도
     * 내부 경로가 아니면 링크를 버린다). 비어 있으면 링크가 없는 알림이다.
     */
    static void requireInternalLink(String link) {
        if (!hasText(link)) {
            return;
        }
        // 화면의 경로 경계(frontend/src/lib/navigation/internal-route.ts normalizeInternalRoute)와 같은 규칙이다 — 서버가 받은
        //   링크를 화면이 버리면 알림의 링크가 소리 없이 사라진다. 다만 서버는 앱 절대 경로(/로 시작)만 받는다(옛 .do 상대 경로는 받지 않는다).
        String path = link.split("[?#]", 2)[0];
        boolean internal = link.equals(link.strip()) && link.indexOf('\\') < 0
                && link.chars().noneMatch(Character::isISOControl)
                && !MALFORMED_PERCENT_ESCAPE.matcher(link).find()
                && !ENCODED_CONTROL_CHARACTER.matcher(link).find()
                && path.startsWith("/") && !path.contains("//")
                && !ENCODED_PATH_SEPARATOR_OR_DOT.matcher(path).find()
                && Arrays.stream(path.split("/", -1)).noneMatch(segment -> segment.equals(".") || segment.equals(".."));
        if (!internal) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "알림 링크는 이 앱 안의 경로(/로 시작)만 쓸 수 있습니다.");
        }
    }

    @Transactional
    public void deleteNotification(Long notiSn, String userId) {
        requireUserId(userId);
        log.info("Deleting notification ID: {}", notiSn);
        Notification owned = findOwnedNotification(notiSn, userId)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        notificationRepository.delete(owned);
    }

    public long getUnreadCount(String userId) {
        return notificationRepository.countByRcvrIdAndReadYn(userId, "N");
    }

    /**
     * 받은 알림을 모두 읽음으로 옮기고 옮긴 건수를 돌려준다. 대상은 로그인한 사람의 알림뿐이다(STRICT_SELF).
     */
    @Transactional
    public int markAllAsRead(String userId) {
        requireUserId(userId);
        int updated = notificationRepository.markAllAsReadByReceiver(userId);
        log.info("Marked {} notifications as read", updated);
        return updated;
    }

    @Transactional
    public void markAsRead(Long notiSn, String userId) {
        requireUserId(userId);
        log.info("Marking notification ID: {} as read", notiSn);
        Notification owned = findOwnedNotification(notiSn, userId)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        owned.markAsRead();
    }

    private Optional<Notification> findOwnedNotification(Long notiSn, String userId) {
        return notificationRepository.findByNotiSnAndRcvrId(Objects.requireNonNull(notiSn), userId);
    }

    private static void requireUserId(String userId) {
        if (!hasText(userId)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }
}
