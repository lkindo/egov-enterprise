package nuri.api.schema;

import static java.util.Map.entry;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Collectors;
import nuri.business.service.notification.NotificationService;
import nuri.business.service.notification.NotificationSettingService;
import nuri.business.service.notification.NotificationTopics;
import nuri.business.service.notification.dto.NotificationDto;
import nuri.business.service.notification.dto.NotificationSettingItemDto;
import nuri.business.service.notification.dto.NotificationSettingRequest;
import nuri.foundation.core.event.NotificationRequestedEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.notification.NotificationTopic;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 수신 설정이 실제 PostgreSQL 에서 지키는 것(ADR-0075). 업무 관리는 모든 구성에 있으므로 그 종류로 본다 — 선택 기능의 종류를 쓰면 그 기능을
 * 뺀 구성에서 이 시험이 함께 사라진다.
 */
@Tag("schema-validation")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class NotificationSettingIntegrationTest {

    /** 끌 수 있는 종류. */
    private static final String COMMENT = "JOB_COMMENT";
    /** 끌 수 없는 종류. */
    private static final String CHANGE = "JOB_CHANGE";
    private static final LocalDateTime PAST = LocalDateTime.of(2026, 1, 1, 9, 0);
    /** 원본이 선언하는 모든 종류와 끌 수 있는지(ADR-0075 2절). 등록된 것만 대조하므로 기능을 뺀 구성에서도 쓴다. */
    private static final Map<String, Boolean> DECLINABLE = Map.ofEntries(
            entry("APRV_TODO", false), entry("APRV_RESULT", false), entry("APRV_REF", true),
            entry("JOB_CHANGE", false), entry("JOB_DEADLINE", false), entry("JOB_COMMENT", true),
            entry("SCHDL_CHANGE", false), entry("SCHDL_ANSWER", false), entry("SCHDL_REMIND", true),
            entry("RSVT_CHANGE", false),
            entry("RPT_ARRIVED", true), entry("RPT_OPINION", true), entry("RPT_REMOVED", false),
            entry("MEMO_ARRIVED", false), entry("MEMO_ORDER", false),
            entry("NOTE_ARRIVED", true), entry("BBS_COMMENT", true),
            entry("CMNTY_APPLY", false), entry("CMNTY_RESULT", false), entry("EVNT_RESULT", false),
            entry("MAIL_FAILED", false), entry("SMS_FAILED", false), entry("DIRECT_SENT", false));

    @Autowired NotificationSettingService settings;
    @Autowired NotificationService notifications;
    @Autowired NotificationTopics topics;
    @Autowired ApplicationEventPublisher events;
    @Autowired PlatformTransactionManager manager;
    @Autowired JdbcTemplate jdbc;
    private TransactionTemplate transaction;
    private String receiver;
    private String other;

    @BeforeEach
    void prepare() {
        transaction = new TransactionTemplate(manager);
        receiver = createUser();
        other = createUser();
        authenticate(receiver);
    }

    @AfterEach
    void cleanupOnlyOwnRows() {
        SecurityContextHolder.clearContext();
        for (String user : List.of(receiver, other)) {
            jdbc.update(VendorTestSql.sql(jdbc, "DELETE FROM tb_sys_job WHERE job_se_nm='NOTIFICATION_DELIVERY' AND job_cn::jsonb->>'receiver'=?"), user);
            jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id=?", user);
            jdbc.update("DELETE FROM tb_user_noti_stng WHERE rcvr_id=?", user);
            jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", user);
        }
    }

    @Test
    @DisplayName("놓치면 안 되는 종류가 끌 수 있는 종류로 바뀌지 않는다")
    void declaredKindsKeepTheirPolicy() {
        Map<String, Boolean> registered = topics.providers().stream().flatMap(provider -> provider.topics().stream())
                .filter(topic -> DECLINABLE.containsKey(topic.code()))
                .collect(Collectors.toMap(NotificationTopic::code, NotificationTopic::declinable));

        assertThat(registered).containsKeys("JOB_CHANGE", "JOB_DEADLINE", "JOB_COMMENT", "DIRECT_SENT");
        assertThat(DECLINABLE).containsAllEntriesOf(registered);
    }

    @Test
    @DisplayName("끈 종류는 그 사람에게만 알림도 전달 작업도 만들지 않고, 다시 켜면 그 뒤의 알림부터 온다")
    void declinedKindLeavesNeitherInboxNorIntent() {
        settings.change(receiver, new NotificationSettingRequest(COMMENT, false));

        publish(COMMENT, receiver, "꺼 둔 동안의 댓글");
        publish(CHANGE, receiver, "배정");
        publish(COMMENT, other, "남의 댓글");

        assertThat(titles(receiver)).containsExactly("배정");
        assertThat(intents(receiver)).isEqualTo(1);
        assertThat(titles(other)).containsExactly("남의 댓글");
        assertThat(received(COMMENT)).isFalse();

        settings.change(receiver, new NotificationSettingRequest(COMMENT, true));
        publish(COMMENT, receiver, "켠 뒤의 댓글");

        assertThat(titles(receiver)).containsExactlyInAnyOrder("배정", "켠 뒤의 댓글");
        assertThat(received(COMMENT)).isTrue();
        assertThat(settingRows(receiver)).isEqualTo(1);
    }

    @Test
    @DisplayName("끌 수 없는 종류는 끄기를 거절하고, 저장된 거부가 있어도 보낸다")
    void alwaysKindIgnoresStoredRefusal() {
        assertThatThrownBy(() -> settings.change(receiver, new NotificationSettingRequest(CHANGE, false)))
                .isInstanceOf(BusinessException.class).hasMessageContaining("끌 수 없습니다");
        assertThat(settingRows(receiver)).isZero();

        // 끌 수 있던 때에 꺼 둔 행이 남아 있는 경우다.
        jdbc.update("INSERT INTO tb_user_noti_stng(rcvr_id,noti_se_cd,rcptn_rjt_yn,crt_dt,mdfcn_dt) "
                + "VALUES (?,?,'Y',?,?)", receiver, CHANGE, PAST, PAST);
        publish(CHANGE, receiver, "배정");

        assertThat(titles(receiver)).containsExactly("배정");
        assertThat(received(CHANGE)).isTrue();
    }

    @Test
    @DisplayName("이 구성에 없는 종류의 설정은 저장하지 않는다")
    void unknownKindIsRejected() {
        assertThatThrownBy(() -> settings.change(receiver, new NotificationSettingRequest("NO_SUCH_KIND", false)))
                .isInstanceOf(BusinessException.class);
        assertThat(settingRows(receiver)).isZero();
    }

    @Test
    @DisplayName("두 화면에서 처음 끄는 요청이 겹쳐도 둘 다 성공하고 한 행만 남는다")
    void concurrentFirstChangesKeepOneRow() throws Exception {
        AtomicInteger holder = new AtomicInteger();
        CountDownLatch saved = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        try (var executor = Executors.newFixedThreadPool(2)) {
            var first = executor.submit(() -> transaction.executeWithoutResult(status -> {
                holder.set(VendorTestSql.sessionId(jdbc));
                settings.change(receiver, new NotificationSettingRequest(COMMENT, false));
                saved.countDown();
                await(release);
            }));
            try {
                assertThat(saved.await(15, TimeUnit.SECONDS)).isTrue();
                var second = executor.submit(() -> settings.change(receiver, new NotificationSettingRequest(COMMENT, false)));
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                while (!VendorTestSql.waitsOn(jdbc, "%", holder.get(), "tb_user_info")) {
                    assertThat(second.isDone()).as("사용자 행을 기다리지 않고 끝났다").isFalse();
                    assertThat(System.nanoTime()).as("사용자 행을 기다리는 세션이 보이지 않는다").isLessThan(deadline);
                    Thread.sleep(20);
                }
                release.countDown();
                second.get(20, TimeUnit.SECONDS);
            } finally {
                release.countDown();
            }
            first.get(20, TimeUnit.SECONDS);
        }
        assertThat(settingRows(receiver)).isEqualTo(1);
    }

    @Test
    @DisplayName("계정을 삭제하면 수신 설정도 함께 지워지고 남의 설정은 남는다")
    void deletingTheAccountRemovesItsSettings() {
        settings.change(receiver, new NotificationSettingRequest(COMMENT, false));
        settings.change(other, new NotificationSettingRequest(COMMENT, false));

        jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", receiver);

        assertThat(settingRows(receiver)).isZero();
        assertThat(settingRows(other)).isEqualTo(1);
    }

    @Test
    @DisplayName("분류로 거른 목록은 그 분류의 종류만 담고, 종류가 없던 때의 알림은 분류 없이 전체에만 보인다")
    void categoryFilterUsesStoredKinds() {
        publish(COMMENT, receiver, "댓글");
        publish(CHANGE, receiver, "배정");
        jdbc.update("INSERT INTO tb_user_noti(rcvr_id,noti_ttl_nm,read_yn,crt_dt) VALUES (?,'옛 알림','N',?)", receiver, PAST);

        List<NotificationDto> all = list(null);
        assertThat(all).extracting(NotificationDto::getNotiTtlNm).containsExactlyInAnyOrder("댓글", "배정", "옛 알림");
        assertThat(all).filteredOn(dto -> dto.getNotiTtlNm().equals("댓글")).singleElement().satisfies(dto -> {
            assertThat(dto.getNotiSeCd()).isEqualTo(COMMENT);
            assertThat(dto.getNotiSeNm()).isEqualTo("업무의 댓글");
            assertThat(dto.getCategoryNm()).isEqualTo("업무");
        });
        assertThat(all).filteredOn(dto -> dto.getNotiTtlNm().equals("옛 알림")).singleElement().satisfies(dto -> {
            assertThat(dto.getNotiSeCd()).isNull();
            assertThat(dto.getCategoryNm()).isNull();
        });
        assertThat(list("DEPT_JOB")).extracting(NotificationDto::getNotiTtlNm).containsExactlyInAnyOrder("댓글", "배정");
        assertThat(list("DIRECT")).isEmpty();
        assertThatThrownBy(() -> list("NO_SUCH")).isInstanceOf(BusinessException.class);
    }

    private List<NotificationDto> list(String category) {
        return notifications.getNotificationList(receiver, null, null, category, PageRequest.of(0, 20)).getContent();
    }

    private void publish(String kind, String to, String title) {
        transaction.executeWithoutResult(status -> events.publishEvent(new NotificationRequestedEvent(
                topics.find(kind).orElseThrow(), to, title, "본문", null)));
    }

    private boolean received(String kind) {
        return settings.getSettings(receiver).stream().flatMap(group -> group.items().stream())
                .filter(item -> item.notiSeCd().equals(kind)).map(NotificationSettingItemDto::received).findFirst().orElseThrow();
    }

    private List<String> titles(String user) {
        return jdbc.queryForList("SELECT noti_ttl_nm FROM tb_user_noti WHERE rcvr_id=? ORDER BY noti_sn", String.class, user);
    }

    private int intents(String user) {
        return jdbc.queryForObject(VendorTestSql.sql(jdbc, "SELECT count(*) FROM tb_sys_job WHERE job_se_nm='NOTIFICATION_DELIVERY' AND job_cn::jsonb->>'receiver'=?"),
                Integer.class, user);
    }

    private int settingRows(String user) {
        return jdbc.queryForObject("SELECT count(*) FROM tb_user_noti_stng WHERE rcvr_id=?", Integer.class, user);
    }

    private String createUser() {
        String id = "NS" + UUID.randomUUID().toString().replace("-", "").substring(0, 14);
        jdbc.update("INSERT INTO tb_user_info(esntl_id,user_id,pswd,user_nm,user_stts_cd,lck_yn,sbscrb_ymd) "
                + "VALUES (?,?,'test-fixture-only',?,'P','N','20261225')", id, id, id);
        return id;
    }

    private static void authenticate(String user) {
        var principal = CustomUserDetails.builder().userId(user).esntlId(user).enabled(true).permissions(List.of()).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20, TimeUnit.SECONDS)) {
                throw new IllegalStateException("fixture release timeout");
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(interrupted);
        }
    }
}
