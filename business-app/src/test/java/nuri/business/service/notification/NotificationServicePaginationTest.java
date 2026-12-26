package nuri.business.service.notification;

import nuri.business.domain.notification.Notification;
import nuri.business.domain.notification.NotificationRepository;
import nuri.business.service.notification.dto.NotificationDto;
import nuri.business.support.BusinessIntegrationTestSupport;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;
import java.util.Comparator;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

@Transactional
class NotificationServicePaginationTest extends BusinessIntegrationTestSupport {

    @Autowired
    private NotificationService notificationService;
    @Autowired
    private NotificationRepository notificationRepository;
    @Autowired
    private jakarta.persistence.EntityManager entityManager;
    @MockitoBean
    private SimpMessagingTemplate messagingTemplate;

    @BeforeEach
    void setUp() {
        for (int i = 1; i <= 25; i++) {
            Notification notification = Notification.builder()
                    .notiTtlNm("Test Notification " + i)
                    .notiCn("Content " + i)
                    .rcvrId("testUser")
                    .readYn(i % 5 == 0 ? "Y" : "N")
                    .build();
            notificationRepository.save(notification);
        }
        entityManager.flush();
        entityManager.clear();
    }

    @Test
    @DisplayName("수신자 알림 목록의 첫 페이지와 전체 페이지 수를 반환한다")
    void getNotificationList_WithPagination() {
        Pageable pageable = PageRequest.of(0, 10);
        Page<NotificationDto> result = notificationService.getNotificationList("testUser", null, null, null, pageable);
        assertThat(result.getTotalElements()).isEqualTo(25);
        assertThat(result.getTotalPages()).isEqualTo(3);
        assertThat(result.getNumber()).isEqualTo(0);
        assertThat(result.getContent()).hasSize(10);
    }

    @Test
    @DisplayName("수신자 알림 목록의 두 번째 페이지를 반환한다")
    void getNotificationList_SecondPage() {
        Pageable pageable = PageRequest.of(1, 10);
        Page<NotificationDto> result = notificationService.getNotificationList("testUser", null, null, null, pageable);
        assertThat(result.getNumber()).isEqualTo(1);
        assertThat(result.getContent()).hasSize(10);
        assertThat(result.getTotalPages()).isEqualTo(3);
    }

    @Test
    @DisplayName("Get unread notifications count")
    void getUnreadCount() {
        long unreadCount = notificationService.getUnreadCount("testUser");
        assertThat(unreadCount).isEqualTo(20);
    }

    @Test
    @DisplayName("알림 목록은 등록일시가 같아도 일련번호 역순으로 결정적으로 정렬한다")
    void getNotificationList_breaksCreatedAtTiesByNewestId() {
        entityManager.createNativeQuery("""
                UPDATE tb_user_noti
                   SET crt_dt = TIMESTAMP '2026-09-03 00:00:00'
                 WHERE rcvr_id = 'testUser'
                """).executeUpdate();
        entityManager.clear();

        List<Long> ids = notificationService
                .getNotificationList("testUser", null, null, null, PageRequest.of(0, 25))
                .getContent().stream()
                .map(NotificationDto::getNotiSn)
                .toList();

        assertThat(ids).hasSize(25)
                .isSortedAccordingTo(Comparator.reverseOrder());

        List<Long> oldestFirstIds = notificationService
                .getNotificationList("testUser", null, null, null, true, PageRequest.of(0, 25))
                .getContent().stream()
                .map(NotificationDto::getNotiSn)
                .toList();

        assertThat(oldestFirstIds).hasSize(25)
                .isSortedAccordingTo(Comparator.naturalOrder());

        // 가장 큰 일련번호 행만 더 과거 시각으로 내려 crtDt 와 notiSn 순서가 반대일 때도 crtDt 를 우선함을 고정한다.
        Long newestId = ids.getFirst();
        entityManager.createNativeQuery("""
                UPDATE tb_user_noti
                   SET crt_dt = TIMESTAMP '2026-09-01 00:00:00'
                 WHERE noti_sn = :id
                """).setParameter("id", newestId).executeUpdate();
        // 타 사용자 알림은 오래된순 조회에서도 섞이지 않아야 한다.
        notificationRepository.save(Notification.builder()
                .notiTtlNm("Other Oldest").notiCn("Other").rcvrId("otherUser").readYn("N").build());
        entityManager.flush();
        entityManager.clear();
        entityManager.createNativeQuery("""
                UPDATE tb_user_noti
                   SET crt_dt = TIMESTAMP '2026-08-01 00:00:00'
                 WHERE rcvr_id = 'otherUser'
                """).executeUpdate();
        entityManager.clear();

        List<Long> descByCrtDt = notificationService
                .getNotificationList("testUser", null, null, null, false, PageRequest.of(0, 50))
                .getContent().stream().map(NotificationDto::getNotiSn).toList();
        assertThat(descByCrtDt).hasSize(25).endsWith(newestId);

        List<Long> ascByCrtDt = notificationService
                .getNotificationList("testUser", null, null, null, true, PageRequest.of(0, 50))
                .getContent().stream().map(NotificationDto::getNotiSn).toList();
        assertThat(ascByCrtDt).hasSize(25).startsWith(newestId);
    }

    @Test
    @DisplayName("검색어의 % 와 _ 는 와일드카드가 아니라 리터럴 문자로만 일치하고 대소문자를 무시하며 타인을 제외한다")
    void getNotificationList_matchesLikeMetaCharactersLiterally() {
        notificationRepository.save(Notification.builder()
                .notiTtlNm("진행률 100% 달성").notiCn("정상 처리").rcvrId("testUser").readYn("N").build());
        notificationRepository.save(Notification.builder()
                .notiTtlNm("타인 100% 알림").notiCn("타인 본문").rcvrId("otherUser").readYn("N").build());
        notificationRepository.save(Notification.builder()
                .notiTtlNm("안내").notiCn("코드 A_B 확인").rcvrId("testUser").readYn("N").build());
        notificationRepository.save(Notification.builder()
                .notiTtlNm("코드 AXB 일반").notiCn("진행률 1000").rcvrId("testUser").readYn("N").build());
        entityManager.flush();
        entityManager.clear();

        List<String> percentHits = notificationService
                .getNotificationList("testUser", "%", null, null, PageRequest.of(0, 50))
                .getContent().stream().map(NotificationDto::getNotiTtlNm).toList();
        assertThat(percentHits).containsExactly("진행률 100% 달성");

        List<String> underscoreHits = notificationService
                .getNotificationList("testUser", "_", null, null, PageRequest.of(0, 50))
                .getContent().stream().map(NotificationDto::getNotiCn).toList();
        assertThat(underscoreHits).containsExactly("코드 A_B 확인");

        List<String> caseInsensitiveHits = notificationService
                .getNotificationList("testUser", "test notification 10", null, null, PageRequest.of(0, 50))
                .getContent().stream().map(NotificationDto::getNotiTtlNm).toList();
        assertThat(caseInsensitiveHits).containsExactly("Test Notification 10");
    }

    @Test
    @DisplayName("[DIP B4 P2] 읽음 조건 N 은 서버에서 읽지 않은 알림만 페이지로 준다")
    void getNotificationList_filtersUnreadOnServer() {
        Page<NotificationDto> unread = notificationService.getNotificationList("testUser", null, "N", null, PageRequest.of(0, 10));
        assertThat(unread.getTotalElements()).isEqualTo(20);
        assertThat(unread.getContent()).allMatch(dto -> "N".equals(dto.getReadYn()));

        Page<NotificationDto> read = notificationService.getNotificationList("testUser", null, "Y", null, PageRequest.of(0, 10));
        assertThat(read.getTotalElements()).isEqualTo(5);
    }

    @Test
    @DisplayName("[DIP B4 P2] 모두 읽음은 받은 사람의 미읽음 전부를 옮기고 다른 사람의 알림은 건드리지 않는다")
    void markAllAsRead_updatesOnlyReceiversUnread() {
        notificationRepository.save(Notification.builder()
                .notiTtlNm("Other").notiCn("Other").rcvrId("otherUser").readYn("N").build());
        entityManager.flush();
        entityManager.clear();

        int updated = notificationService.markAllAsRead("testUser");

        assertThat(updated).isEqualTo(20);
        assertThat(notificationService.getUnreadCount("testUser")).isZero();
        assertThat(notificationService.getUnreadCount("otherUser")).isEqualTo(1);
        // 다시 불러도 옮길 것이 없다 — 이미 읽은 알림을 세지 않는다.
        assertThat(notificationService.markAllAsRead("testUser")).isZero();
    }
}
