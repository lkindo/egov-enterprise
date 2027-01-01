package nuri.api.schema;

import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import nuri.business.domain.comment.exception.CommentErrorCode;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.comment.CommentService;
import nuri.business.service.comment.dto.CommentDto;
import nuri.business.service.user.event.UserDeletionEvent;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.security.service.CustomUserDetails;
import org.springframework.context.ApplicationEventPublisher;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import javax.sql.DataSource;
import java.sql.Connection;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.awaitility.Awaitility.await;
import static org.junit.jupiter.api.Assertions.assertAll;

/** Actual PostgreSQL lock waiting must not let a stale comment update undo a committed deletion. */
@Tag("schema-validation")
@SpringBootTest
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class CommentUpdateDeleteConcurrencyIntegrationTest {
    private static final String BOARD_ID = "BBSMSTR_AAAAAAAAAAAA";
    private static final String USER_ID = "USRCNFRM_00000000001";

    @Autowired private CommentService service;
    @Autowired private UserRepository userRepository;
    @Autowired private ApplicationEventPublisher eventPublisher;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private DataSource dataSource;
    @Autowired private PlatformTransactionManager transactionManager;
    @PersistenceContext private EntityManager entityManager;

    private Long post;
    private Long comment;
    private String loginId;

    @BeforeEach
    void createOwnPostAndComment() {
        loginId = jdbc.queryForObject("SELECT user_id FROM tb_user_info WHERE esntl_id=?", String.class, USER_ID);
        post = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_bbs_item (bbs_id, pst_ttl, pst_cn, use_yn, user_id, cmnt_cnt)
                VALUES (?, ?, 'comment race fixture', 'Y', ?, 1)
                """, "pst_sn", BOARD_ID, "comment-race-" + UUID.randomUUID(), USER_ID);
        comment = VendorTestSql.insertKey(jdbc, """
                INSERT INTO tb_bbs_comment (ans_sn, pst_sn, bbs_id, wrter_id, wrter_nm, ans_cn, use_yn, frst_rgtr_id)
                VALUES (nextval('sq_answer_no'), ?, ?, ?, '경합 검증', 'before deletion', 'Y', ?)
                """, "ans_sn", post, BOARD_ID, USER_ID, loginId);
    }

    @AfterEach
    void removeOnlyOwnFixture() {
        SecurityContextHolder.clearContext();
        if (comment != null) jdbc.update("DELETE FROM tb_bbs_comment WHERE ans_sn=?", comment);
        if (post != null) jdbc.update("DELETE FROM tb_bbs_item WHERE pst_sn=?", post);
    }

    @Test
    void updateWaitingForDeletionCannotReactivateTheComment() throws Exception {
        var deletionApplied = new CountDownLatch(1);
        var releaseDeletion = new CountDownLatch(1);
        var deletingPid = new AtomicInteger();
        String application = "comment-update-contender-" + UUID.randomUUID();

        // The observer has its own connection; both workers retain their transactional connections.
        try (Connection observer = dataSource.getConnection(); var executor = Executors.newFixedThreadPool(2)) {
            var deleting = executor.submit(() -> {
                authenticateOwner();
                try {
                    transaction().executeWithoutResult(status -> {
                        deletingPid.set(VendorTestSql.sessionId(jdbc));
                        service.deleteComment(comment);
                        entityManager.flush();
                        deletionApplied.countDown();
                        awaitRelease(releaseDeletion);
                    });
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });
            Future<Throwable> updating;
            try {
                boolean ready = deletionApplied.await(15, TimeUnit.SECONDS);
                if (!ready && deleting.isDone()) deleting.get(1, TimeUnit.SECONDS);
                assertThat(ready).as("deletion is flushed while its transaction still holds the comment lock").isTrue();

                updating = executor.submit(() -> {
                    authenticateOwner();
                    try {
                        return catchThrowable(() -> transaction().executeWithoutResult(status -> {
                            VendorTestSql.nameSession(jdbc, application);
                            VendorTestSql.boundLockWait(jdbc, "20s");
                            service.updateComment(comment, "late update after deletion");
                        }));
                    } finally {
                        SecurityContextHolder.clearContext();
                    }
                });
                assertWaitingOnComment(observer, application, deletingPid.get(), updating);
            } finally {
                releaseDeletion.countDown();
            }
            deleting.get(20, TimeUnit.SECONDS);
            Throwable updateFailure = updating.get(20, TimeUnit.SECONDS);

            String useYn = jdbc.queryForObject("SELECT use_yn FROM tb_bbs_comment WHERE ans_sn=?", String.class, comment);
            Integer count = jdbc.queryForObject("SELECT cmnt_cnt FROM tb_bbs_item WHERE pst_sn=?", Integer.class, post);
            assertAll(
                    () -> assertThat(updateFailure).isInstanceOfSatisfying(BusinessException.class,
                            rejected -> assertThat(rejected.getErrorCode()).isEqualTo(CommentErrorCode.COMMENT_NOT_FOUND)),
                    () -> assertThat(useYn).as("the committed deletion remains effective").isEqualTo("N"),
                    () -> assertThat(count).as("the deleted comment stays excluded from the post count").isZero());
        }
    }

    @Test
    void commentCreateWaitsForAuthorDeletionBeforeTouchingPostOrNotification() throws Exception {
        String prefix = "CD" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        String author = prefix + "A";
        String commenter = prefix + "Z";
        Long authorPost = null;
        Long createdComment = null;
        boolean hasNotificationTable = VendorTestSql.tableExists(jdbc, "tb_user_noti");
        try {
            jdbc.update("""
                    INSERT INTO tb_user_info (esntl_id, user_id, pswd, user_nm, user_stts_cd, lck_yn)
                    VALUES (?, ?, 'unused-fixture-password', '작성자', 'P', 'N'),
                           (?, ?, 'unused-fixture-password', '댓글자', 'P', 'N')
                    """, author, author.toLowerCase(), commenter, commenter.toLowerCase());
            authorPost = VendorTestSql.insertKey(jdbc, """
                    INSERT INTO tb_bbs_item (bbs_id, pst_ttl, pst_cn, use_yn, user_id, cmnt_cnt)
                    VALUES (?, ?, 'delete race fixture', 'Y', ?, 0)
                    """, "pst_sn", BOARD_ID, "comment-delete-race-" + UUID.randomUUID(), author);
            final Long targetPost = authorPost;
            var authorLocked = new CountDownLatch(1);
            var releaseDeletion = new CountDownLatch(1);
            var deletingPid = new AtomicInteger();
            String application = "cmnt-create-del-" + UUID.randomUUID();

            try (Connection observer = dataSource.getConnection(); var executor = Executors.newFixedThreadPool(2)) {
                var deleting = executor.submit(() -> {
                    authenticateOwner();
                    try {
                        transaction().executeWithoutResult(status -> {
                            deletingPid.set(VendorTestSql.sessionId(jdbc));
                            userRepository.lockForDeletion(author);
                            authorLocked.countDown();
                            awaitRelease(releaseDeletion);
                            eventPublisher.publishEvent(new UserDeletionEvent(List.of(author)));
                            jdbc.update("DELETE FROM tb_user_info WHERE esntl_id=?", author);
                        });
                    } finally {
                        SecurityContextHolder.clearContext();
                    }
                });
                Future<Long> creating;
                try {
                    boolean ready = authorLocked.await(15, TimeUnit.SECONDS);
                    if (!ready && deleting.isDone()) deleting.get(1, TimeUnit.SECONDS);
                    assertThat(ready).as("author deletion holds tb_user_info row lock").isTrue();

                    creating = executor.submit(() -> {
                        var principal = CustomUserDetails.builder().userId(commenter.toLowerCase()).esntlId(commenter)
                                .userNm("댓글자").enabled(true).permissions(List.of("COMMENT_CREATE")).build();
                        SecurityContextHolder.getContext().setAuthentication(
                                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
                        try {
                            return transaction().execute(status -> {
                                VendorTestSql.nameSession(jdbc, application);
                                VendorTestSql.boundLockWait(jdbc, "20s");
                                return service.createComment(commenter, "댓글자", CommentDto.builder()
                                        .bbsId(BOARD_ID).pstSn(targetPost).ansCn("concurrent comment").build());
                            });
                        } finally {
                            SecurityContextHolder.clearContext();
                        }
                    });
                    var observing = VendorTestSql.on(observer);
                    await().pollDelay(Duration.ZERO).pollInterval(Duration.ofMillis(20)).atMost(Duration.ofSeconds(15))
                            .until(() -> {
                                if (VendorTestSql.waitsOn(observing, application, deletingPid.get(), "tb_user_info")) return true;
                                if (creating.isDone()) {
                                    throw new AssertionError("Comment create completed before waiting on author row lock: created=" + creating.get());
                                }
                                return false;
                            });
                } finally {
                    releaseDeletion.countDown();
                }
                deleting.get(20, TimeUnit.SECONDS);
                createdComment = creating.get(20, TimeUnit.SECONDS);
            }

            assertThat(createdComment).isNotNull();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_info WHERE esntl_id=?", Integer.class, author)).isZero();
            assertThat(jdbc.queryForObject("SELECT cmnt_cnt FROM tb_bbs_item WHERE pst_sn=?", Integer.class, authorPost)).isEqualTo(1);
            if (hasNotificationTable) {
                assertThat(jdbc.queryForObject("SELECT count(*) FROM tb_user_noti WHERE rcvr_id=?", Integer.class, author)).isZero();
            }
        } finally {
            SecurityContextHolder.clearContext();
            if (createdComment != null) jdbc.update("DELETE FROM tb_bbs_comment WHERE ans_sn=?", createdComment);
            if (authorPost != null) {
                jdbc.update("DELETE FROM tb_bbs_comment WHERE pst_sn=?", authorPost);
                jdbc.update("DELETE FROM tb_bbs_item WHERE pst_sn=?", authorPost);
            }
            if (hasNotificationTable) {
                jdbc.update(VendorTestSql.sql(jdbc, "DELETE FROM tb_sys_job WHERE job_se_nm='NOTIFICATION_DELIVERY' AND job_cn::jsonb->>'receiver' IN (?, ?)"), author, commenter);
                jdbc.update("DELETE FROM tb_user_noti WHERE rcvr_id IN (?, ?)", author, commenter);
            }
            jdbc.update("DELETE FROM tb_user_info WHERE esntl_id IN (?, ?)", author, commenter);
        }
    }

    private void assertWaitingOnComment(Connection observer, String application, int blockerPid,
            Future<Throwable> updating) throws Exception {
        {
            var observing = VendorTestSql.on(observer);
            // Both the old UPDATE and the corrected SELECT FOR UPDATE must wait on this actual row lock.
            await().pollDelay(Duration.ZERO).pollInterval(Duration.ofMillis(20)).atMost(Duration.ofSeconds(15))
                    .until(() -> {
                        if (VendorTestSql.waitsOn(observing, application, blockerPid, "tb_bbs_comment")) return true;
                        if (updating.isDone()) {
                            throw new AssertionError("Update completed before waiting on the deleting transaction", updating.get());
                        }
                        return false;
                    });
        }
    }

    private TransactionTemplate transaction() {
        var transaction = new TransactionTemplate(transactionManager);
        transaction.setTimeout(30);
        return transaction;
    }

    private void authenticateOwner() {
        var principal = CustomUserDetails.builder().userId(loginId).esntlId(USER_ID).enabled(true)
                .permissions(List.of("COMMENT_UPDATE", "COMMENT_DELETE")).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private static void awaitRelease(CountDownLatch release) {
        try {
            assertThat(release.await(25, TimeUnit.SECONDS)).as("release follows observed PostgreSQL lock waiting").isTrue();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new AssertionError(interrupted);
        }
    }
}
