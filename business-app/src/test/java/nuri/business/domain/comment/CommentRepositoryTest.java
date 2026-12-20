package nuri.business.domain.comment;

import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import nuri.business.domain.config.JpaConfig;
import nuri.business.security.audit.LoginUserAuditorAware;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.data.jpa.test.autoconfigure.DataJpaTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 댓글 목록 조회가 <b>논리 삭제된 댓글을 제외하는가</b>를 고정한다.
 *
 * <p><b>[왜 필요한가 — 2026-08-12]</b> `CommentService.deleteComment` 는 물리 삭제가 아니라
 * {@code useYn = "N"} 을 세우는 <b>논리 삭제</b>다. 그런데 상세 화면이 쓰는 목록 쿼리
 * {@code findByBbsIdAndPstSn} 에는 {@code useYn} 조건이 <b>없었다</b>. 그래서 사용자가 댓글을
 * 삭제해도 <b>목록에서 사라지지 않았다</b> — 버튼은 눌리고 서버는 200 을 주는데 화면은 그대로다.
 *
 * <p>같은 저장소가 이미 {@code countByBbsIdAndPstSnAndUseYn(..., "Y")} 로 <b>개수는 살아 있는 것만</b>
 * 세고 있었다(`BoardEventListener`). 즉 "목록은 삭제된 것을 포함하고 개수는 제외하는" 비대칭이
 * 존재했다 — {@code useYn='Y'} 가 '살아 있는 댓글'이라는 규약임은 저장소 자신이 증명한다.
 *
 * <p>E2E(`03-board-community` 댓글 생명주기)가 이 결함을 처음 드러냈지만, 그 신호는 느리고
 * 간헐적이다. 같은 불변식을 여기서 <b>결정적으로</b> 고정한다.
 */
@DataJpaTest
@Import({JpaConfig.class, LoginUserAuditorAware.class})
@ActiveProfiles("test")
@TestPropertySource(properties = "spring.main.allow-bean-definition-overriding=true")
@DisplayName("CommentRepository 테스트")
class CommentRepositoryTest {

    @TestConfiguration
    static class TestConfig {
        @Bean
        public JPAQueryFactory jpaQueryFactory(EntityManager em) {
            return new JPAQueryFactory(em);
        }
    }

    @Autowired
    private CommentRepository commentRepository;

    @Autowired
    private EntityManager entityManager;

    private static final String BBS_ID = "BBSMSTR_TEST00000001";
    private static final Long PST_SN = 1L;

    private Comment save(String content) {
        return commentRepository.save(Comment.builder()
                .bbsId(BBS_ID)
                .pstSn(PST_SN)
                .wrterId("tester")
                .wrterNm("Tester")
                .ansCn(content)
                .useYn("Y")
                .build());
    }

    @Test
    @DisplayName("논리 삭제된 댓글은 목록에서 제외된다")
    void excludesSoftDeletedComment() {
        save("살아있는 댓글");
        Comment removed = save("삭제된 댓글");
        removed.delete();
        commentRepository.saveAndFlush(removed);

        Page<Comment> page = commentRepository.findByBbsIdAndPstSn(BBS_ID, PST_SN, PageRequest.of(0, 10));

        assertThat(page.getContent())
                .extracting(Comment::getAnsCn)
                .as("삭제한 댓글이 목록에 그대로 남아 있다 — 사용자에게는 '삭제가 안 되는' 것으로 보인다")
                .containsExactly("살아있는 댓글");
    }

    @Test
    @DisplayName("관리자 전체 목록도 논리 삭제된 댓글을 제외하고 게시판을 가리지 않는다 (DIP I6 ⑥)")
    void moderationListIncludesAllBoardsButExcludesDeleted() {
        save("이 게시판");
        commentRepository.save(Comment.builder().bbsId("BBSMSTR_OTHER0000001").pstSn(2L)
                .wrterId("tester").wrterNm("Tester").ansCn("다른 게시판").useYn("Y").build());
        Comment removed = save("삭제된 댓글");
        removed.delete();
        commentRepository.saveAndFlush(removed);

        Page<Comment> all = commentRepository.findByUseYn("Y", PageRequest.of(0, 10));
        Page<Comment> oneBoard = commentRepository.findByBbsIdAndUseYn(BBS_ID, "Y", PageRequest.of(0, 10));
        Page<Comment> onePost = commentRepository.findByPstSnAndUseYn(2L, "Y", PageRequest.of(0, 10));

        assertThat(all.getContent()).extracting(Comment::getAnsCn).containsExactlyInAnyOrder("이 게시판", "다른 게시판");
        assertThat(oneBoard.getContent()).extracting(Comment::getAnsCn).containsExactly("이 게시판");
        assertThat(onePost.getContent()).extracting(Comment::getAnsCn).containsExactly("다른 게시판");
    }

    @Test
    @DisplayName("살아 있는 댓글은 그대로 조회된다 — 필터가 과해져 전부 감추면 그것대로 결함이다")
    void keepsLiveComments() {
        save("첫 번째");
        save("두 번째");

        Page<Comment> page = commentRepository.findByBbsIdAndPstSn(BBS_ID, PST_SN, PageRequest.of(0, 10));

        assertThat(page.getContent())
                .extracting(Comment::getAnsCn)
                .containsExactlyInAnyOrder("첫 번째", "두 번째");
    }

    @Test
    @DisplayName("번호 뒤부터 읽기는 커서 앞의 삭제에 밀리지 않고, 지운 댓글·다른 글의 댓글을 빼며, 전체 수는 커서 뒤에 남은 수다")
    void readsAfterCursorRegardlessOfEarlierDeletion() {
        Comment first = save("1");
        Comment cursor = save("2");
        Comment third = save("3");
        Comment removedAfter = save("4");
        save("5");
        save("6");
        commentRepository.save(Comment.builder().bbsId(BBS_ID).pstSn(PST_SN + 1).wrterId("tester")
                .wrterNm("Tester").ansCn("다른 글").useYn("Y").build());
        // 커서 앞 댓글이 지워져도 커서 뒤의 다음 댓글은 그대로 '3' 이다 — 쪽 번호로 읽었다면 한 행씩 당겨진다.
        first.delete();
        removedAfter.delete();
        commentRepository.saveAndFlush(first);
        commentRepository.saveAndFlush(removedAfter);
        org.springframework.data.domain.Sort byNumber =
                org.springframework.data.domain.Sort.by(org.springframework.data.domain.Sort.Direction.ASC, "ansSn");

        Page<Comment> slice = commentRepository.findByBbsIdAndPstSnAfter(
                BBS_ID, PST_SN, cursor.getAnsSn(), PageRequest.of(0, 2, byNumber));

        assertThat(slice.getContent()).extracting(Comment::getAnsCn).containsExactly("3", "5");
        assertThat(slice.getTotalElements()).isEqualTo(3);
        assertThat(slice.getContent().get(0).getAnsSn()).isEqualTo(third.getAnsSn());
    }

    @Test
    @DisplayName("[Top 1c] 관리자 가시성 질의는 비밀글·게시기간 밖·비활성 게시판·허용되지 않은 커뮤니티 댓글을 거른다")
    void visibleModerationQueries_filterSecretOutOfPeriodInactiveAndCommunityComments() {
        String today = "20261116";
        nuri.business.domain.board.BoardMaster openBoard = persistBoard("BBSMSTR_VIS_OPEN", "Y", null);
        nuri.business.domain.board.BoardMaster inactiveBoard = persistBoard("BBSMSTR_VIS_DEAD", "N", null);
        nuri.business.domain.board.BoardMaster memberBoard = persistBoard("BBSMSTR_CMTY_OK", "Y", 101L);
        nuri.business.domain.board.BoardMaster otherCmtyBoard = persistBoard("BBSMSTR_CMTY_OTHER", "Y", 102L);

        var publicPost = persistPost(openBoard.getBbsId(), "author1", "N", null, null, "Y");
        var secretPost = persistPost(openBoard.getBbsId(), "author1", "Y", null, null, "Y");
        var scheduledPost = persistPost(openBoard.getBbsId(), "author1", "N", "20261120", "20261201", "Y");
        var endedPost = persistPost(openBoard.getBbsId(), "author1", "N", "20260101", "20261101", "Y");
        var deletedPost = persistPost(openBoard.getBbsId(), "author1", "N", null, null, "N");
        var inactiveBoardPost = persistPost(inactiveBoard.getBbsId(), "author1", "N", null, null, "Y");
        var cmtyPost = persistPost(memberBoard.getBbsId(), "author1", "N", "", "", "Y");
        var otherCmtyPost = persistPost(otherCmtyBoard.getBbsId(), "author1", "N", null, null, "Y");

        saveForPost(publicPost, "공개글 댓글");
        saveForPost(secretPost, "비밀글 댓글");
        saveForPost(scheduledPost, "예약글 댓글");
        saveForPost(endedPost, "종료글 댓글");
        saveForPost(deletedPost, "삭제글 댓글");
        saveForPost(inactiveBoardPost, "비활성게시판 댓글");
        saveForPost(cmtyPost, "가입커뮤니티 댓글");
        saveForPost(otherCmtyPost, "타커뮤니티 댓글");
        entityManager.flush();

        Page<Comment> publicOnly = commentRepository.findVisiblePublicForModeration(
                "outsider", today, PageRequest.of(0, 20));
        assertThat(publicOnly.getContent()).extracting(Comment::getAnsCn)
                .containsExactly("공개글 댓글");
        assertThat(commentRepository.findVisiblePublicForModerationByBbsId(
                        memberBoard.getBbsId(), "author1", today, PageRequest.of(0, 20)).getContent())
                .isEmpty();
        assertThat(commentRepository.findVisiblePublicForModerationByPstSn(
                        publicPost.getPstSn(), "outsider", today, PageRequest.of(0, 20)).getContent())
                .extracting(Comment::getAnsCn).containsExactly("공개글 댓글");
        assertThat(commentRepository.findVisiblePublicForModerationByBbsIdAndPstSn(
                        openBoard.getBbsId(), secretPost.getPstSn(), "author1", today, PageRequest.of(0, 20)).getContent())
                .extracting(Comment::getAnsCn).containsExactly("비밀글 댓글");

        java.util.Set<Long> allowedCommunities = java.util.Set.of(101L);
        Page<Comment> approvedMember = commentRepository.findVisibleForModeration(
                "viewer-member", today, allowedCommunities, PageRequest.of(0, 20));
        assertThat(approvedMember.getContent()).extracting(Comment::getAnsCn)
                .containsExactlyInAnyOrder("공개글 댓글", "가입커뮤니티 댓글");

        Page<Comment> authorViewer = commentRepository.findVisibleForModeration(
                "author1", today, java.util.Set.of(999L), PageRequest.of(0, 20));
        assertThat(authorViewer.getContent()).extracting(Comment::getAnsCn)
                .containsExactlyInAnyOrder("공개글 댓글", "비밀글 댓글", "예약글 댓글", "종료글 댓글");

        assertThat(commentRepository.findVisibleForModerationByBbsId(
                        memberBoard.getBbsId(), "viewer-member", today, allowedCommunities, PageRequest.of(0, 20)).getContent())
                .extracting(Comment::getAnsCn).containsExactly("가입커뮤니티 댓글");
        assertThat(commentRepository.findVisibleForModerationByPstSn(
                        secretPost.getPstSn(), "outsider", today, allowedCommunities, PageRequest.of(0, 20)).getContent())
                .isEmpty();
        assertThat(commentRepository.findVisibleForModerationByBbsIdAndPstSn(
                        openBoard.getBbsId(), secretPost.getPstSn(), "author1", today, allowedCommunities, PageRequest.of(0, 20)).getContent())
                .extracting(Comment::getAnsCn).containsExactly("비밀글 댓글");

        // 관리자 단건 삭제 잠금 조회(findVisiblePublicForModerationUpdate / findVisibleForModerationUpdate)도 동일한 열람 경계를 강제한다.
        Comment secretComment = commentRepository.findVisibleForModerationByBbsIdAndPstSn(
                openBoard.getBbsId(), secretPost.getPstSn(), "author1", today, allowedCommunities, PageRequest.of(0, 20))
                .getContent().get(0);
        Comment communityComment = commentRepository.findVisibleForModerationByBbsId(
                memberBoard.getBbsId(), "viewer-member", today, allowedCommunities, PageRequest.of(0, 20))
                .getContent().get(0);
        Comment publicComment = commentRepository.findVisiblePublicForModerationByBbsId(
                openBoard.getBbsId(), "outsider", today, PageRequest.of(0, 20))
                .getContent().get(0);

        assertThat(commentRepository.findVisiblePublicForModerationUpdate(secretComment.getAnsSn(), "outsider", today))
                .isEmpty();
        assertThat(commentRepository.findVisiblePublicForModerationUpdate(secretComment.getAnsSn(), "author1", today))
                .isPresent();
        assertThat(commentRepository.findVisiblePublicForModerationUpdate(communityComment.getAnsSn(), "viewer-member", today))
                .isEmpty();
        assertThat(commentRepository.findVisiblePublicForModerationUpdate(publicComment.getAnsSn(), "outsider", today))
                .isPresent();

        assertThat(commentRepository.findVisibleForModerationUpdate(
                communityComment.getAnsSn(), "viewer-member", today, allowedCommunities)).isPresent();
        assertThat(commentRepository.findVisibleForModerationUpdate(
                communityComment.getAnsSn(), "outsider", today, java.util.Set.of(999L))).isEmpty();
        assertThat(commentRepository.findVisibleForModerationUpdate(
                secretComment.getAnsSn(), "outsider", today, allowedCommunities)).isEmpty();
    }

    private nuri.business.domain.board.BoardMaster persistBoard(String bbsId, String useYn, Long cmntySn) {
        nuri.business.domain.board.BoardMaster master = nuri.business.domain.board.BoardMaster.builder()
                .bbsId(bbsId)
                .bbsTtl("테스트 게시판 " + bbsId)
                .bbsTypeCd("BBST01")
                .bbsAtrbCd("BBSA03")
                .useYn(useYn)
                .cmntySn(cmntySn)
                .build();
        entityManager.persist(master);
        return master;
    }

    private nuri.business.domain.board.Board persistPost(
            String bbsId, String userId, String scrtYn, String bgngYmd, String endYmd, String useYn) {
        nuri.business.domain.board.Board post = nuri.business.domain.board.Board.builder()
                .bbsId(bbsId)
                .pstTtl("게시글")
                .pstCn("내용")
                .userId(userId)
                .scrtYn(scrtYn)
                .pstBgngYmd(bgngYmd)
                .pstEndYmd(endYmd)
                .useYn(useYn)
                .build();
        entityManager.persist(post);
        entityManager.flush();
        return post;
    }

    private Comment saveForPost(nuri.business.domain.board.Board post, String content) {
        return commentRepository.save(Comment.builder()
                .bbsId(post.getBbsId())
                .pstSn(post.getPstSn())
                .wrterId("commenter")
                .wrterNm("Commenter")
                .ansCn(content)
                .useYn("Y")
                .build());
    }
}
