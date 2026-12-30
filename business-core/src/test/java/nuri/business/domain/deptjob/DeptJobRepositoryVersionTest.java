package nuri.business.domain.deptjob;

import com.querydsl.jpa.impl.JPAQueryFactory;
import jakarta.persistence.EntityManager;
import nuri.business.domain.config.JpaConfig;
import nuri.business.security.audit.LoginUserAuditorAware;
import nuri.foundation.core.util.LikePatterns;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.data.jpa.test.autoconfigure.DataJpaTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;

import java.time.LocalDateTime;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * [2026-10-18 V2_133] 부서 업무의 낙관적 잠금 버전이 저장과 벌크 담당자 해제에서 오르는지 본다.
 *
 * <p>벌크 UPDATE 는 {@code @Version} 을 올리지 않는다. 사용자를 지울 때 담당자를 비우는 {@code releasePicByPicIdIn} 이
 * 버전을 그대로 두면, 그 전에 업무를 연 화면이 바뀐 담당자를 모른 채 옛 버전으로 저장해도 409 가 나지 않는다.
 */
@DataJpaTest
@Import({JpaConfig.class, LoginUserAuditorAware.class})
@ActiveProfiles("test")
@TestPropertySource(properties = "spring.main.allow-bean-definition-overriding=true")
@DisplayName("DeptJobRepository — 낙관적 잠금 버전")
class DeptJobRepositoryVersionTest {

    @TestConfiguration
    static class TestConfig {
        @Bean
        JPAQueryFactory jpaQueryFactory(EntityManager entityManager) {
            return new JPAQueryFactory(entityManager);
        }
    }

    @Autowired private DeptJobRepository deptJobRepository;
    @Autowired private DeptJobBoxRepository deptJobBoxRepository;
    @Autowired private DeptJobCommentRepository deptJobCommentRepository;
    @Autowired private nuri.business.domain.user.repository.UserRepository userRepository;
    @Autowired private EntityManager entityManager;

    @Test
    @DisplayName("새 업무는 버전 0 으로 시작하고, 내용을 고쳐 저장하면 1 이 된다")
    void versionStartsAtZeroAndRisesOnEveryFlush() {
        DeptJob saved = deptJobRepository.saveAndFlush(DeptJob.builder().deptTaskNm("점검").picId("ESNTL_A").build());
        assertThat(saved.getVersion()).isZero();

        saved.update(null, "점검(수정)", null, "ESNTL_A", "2", null);
        deptJobRepository.flush();

        assertThat(saved.getVersion()).isOne();
    }

    @Test
    @DisplayName("사용자 삭제의 벌크 담당자 해제는 그 업무의 버전을 올리고, 다른 담당자의 업무는 그대로 둔다")
    void bulkAssigneeReleaseBumpsVersion() {
        DeptJob released = deptJobRepository.saveAndFlush(DeptJob.builder().deptTaskNm("떠난 담당자").picId("ESNTL_GONE").build());
        DeptJob kept = deptJobRepository.saveAndFlush(DeptJob.builder().deptTaskNm("남는 담당자").picId("ESNTL_STAY").build());
        entityManager.clear();

        int affected = deptJobRepository.releasePicByPicIdIn(List.of("ESNTL_GONE"));

        assertThat(affected).isOne();
        DeptJob afterRelease = deptJobRepository.findById(released.getDeptTaskSn()).orElseThrow();
        assertThat(afterRelease.getPicId()).isNull();
        assertThat(afterRelease.getVersion()).as("담당자가 바뀐 업무의 옛 화면 저장은 409 가 되어야 한다").isOne();
        assertThat(deptJobRepository.findById(kept.getDeptTaskSn()).orElseThrow().getVersion()).isZero();
    }

    private static final LocalDateTime START = LocalDateTime.of(2026, 12, 31, 0, 0);

    private int mark(DeptJob job, String picId, LocalDateTime now) {
        return mark(job, picId, job.getDdlnYmd(), now);
    }

    /** {@code picId}·{@code ddlnYmd} 는 후보를 고를 때 본 값이다. */
    private int mark(DeptJob job, String picId, String ddlnYmd, LocalDateTime now) {
        return deptJobRepository.markReminded(
                new DeptJobRepository.ReminderCandidate(job.getDeptTaskSn(), picId, "SYSTEM", ddlnYmd), START, now);
    }

    private DeptJob reload(DeptJob job) {
        entityManager.clear();
        return deptJobRepository.findById(job.getDeptTaskSn()).orElseThrow();
    }

    @Test
    @DisplayName("마감 알림 표시는 하루에 한 번만 되고 버전·수정일시를 올리지 않으며, 업무 저장이 표시를 지우지 않는다")
    void reminderMarkIsOncePerDayAndInvisibleToEditors() {
        DeptJob job = deptJobRepository.saveAndFlush(
                DeptJob.builder().deptTaskNm("점검").picId("ESNTL_A").ddlnYmd("20261231").build());
        LocalDateTime modifiedAt = reload(job).getMdfcnDt();

        assertThat(mark(job, "ESNTL_A", START.plusHours(9))).isOne();
        assertThat(mark(job, "ESNTL_A", START.plusHours(10))).isZero();

        DeptJob marked = reload(job);
        assertThat(marked.getNotiDt()).isEqualTo(START.plusHours(9));
        assertThat(marked.getVersion()).as("알림이 간 뒤에도 열어 둔 수정 화면의 저장이 통과해야 한다").isZero();
        assertThat(marked.getMdfcnDt()).isEqualTo(modifiedAt);

        marked.update(null, "점검(수정)", null, "ESNTL_A", null, null);
        deptJobRepository.flush();
        assertThat(reload(job).getNotiDt()).isEqualTo(START.plusHours(9));
    }

    @Test
    @DisplayName("완료·다른 마감일·다른 담당자·공석 여부가 다르면 표시하지 않고, 전날 표시한 업무는 다시 표시한다")
    void reminderMarkRechecksEveryCondition() {
        DeptJob job = deptJobRepository.saveAndFlush(
                DeptJob.builder().deptTaskNm("점검").picId("ESNTL_A").ddlnYmd("20270101").build());
        assertThat(mark(job, "ESNTL_B", START.plusHours(9))).isZero();
        assertThat(mark(job, null, START.plusHours(9))).isZero();

        DeptJob vacant = deptJobRepository.saveAndFlush(
                DeptJob.builder().deptTaskNm("공석").ddlnYmd("20261231").build());
        assertThat(mark(vacant, null, "20270101", START.plusHours(9)))
                .as("내일 마감으로 고른 뒤 오늘로 당긴 공석 업무").isZero();
        assertThat(mark(vacant, null, START.plusHours(9))).isOne();

        assertThat(mark(job, "ESNTL_A", "20261231", START.plusHours(9)))
                .as("오늘 마감으로 고른 뒤 내일로 미룬 업무").isZero();

        assertThat(mark(job, "ESNTL_A", START.minusHours(3))).isOne();
        assertThat(mark(job, "ESNTL_A", START.plusHours(9))).as("하루 전 알림을 받은 업무도 당일에 다시 받는다").isOne();

        DeptJob done = deptJobRepository.saveAndFlush(
                DeptJob.builder().deptTaskNm("완료").picId("ESNTL_A").ddlnYmd("20261231").build());
        done.changeStatus(DeptJobStatus.DONE, START);
        deptJobRepository.flush();
        assertThat(mark(done, "ESNTL_A", START.plusHours(9))).isZero();
    }

    @Test
    @DisplayName("마감 알림 후보는 오늘·내일 마감인 미완료 업무만 번호 순으로 이어 읽는다")
    void reminderCandidatesAreFilteredAndPaged() {
        DeptJob today = deptJobRepository.save(DeptJob.builder().deptTaskNm("오늘").picId("ESNTL_A").ddlnYmd("20261231").build());
        DeptJob tomorrow = deptJobRepository.save(DeptJob.builder().deptTaskNm("내일").ddlnYmd("20270101").build());
        deptJobRepository.save(DeptJob.builder().deptTaskNm("어제").picId("ESNTL_A").ddlnYmd("20261230").build());
        deptJobRepository.save(DeptJob.builder().deptTaskNm("마감 없음").picId("ESNTL_A").build());
        DeptJob done = deptJobRepository.save(DeptJob.builder().deptTaskNm("완료").picId("ESNTL_A").ddlnYmd("20261231").build());
        done.changeStatus(DeptJobStatus.DONE, START);
        DeptJob sent = deptJobRepository.saveAndFlush(
                DeptJob.builder().deptTaskNm("보냄").picId("ESNTL_A").ddlnYmd("20261231").build());
        mark(sent, "ESNTL_A", START.plusHours(9));

        var first = deptJobRepository.findReminderCandidates("20261231", "20270101", START, 0L, Limit.of(1));
        assertThat(first).extracting(DeptJobRepository.ReminderCandidate::deptTaskSn).containsExactly(today.getDeptTaskSn());
        var rest = deptJobRepository.findReminderCandidates("20261231", "20270101", START, today.getDeptTaskSn(), Limit.of(10));
        assertThat(rest).extracting(DeptJobRepository.ReminderCandidate::deptTaskSn).containsExactly(tomorrow.getDeptTaskSn());
        assertThat(rest.getFirst().picId()).isNull();
        assertThat(rest.getFirst().ddlnYmd()).isEqualTo("20270101");
        assertThat(rest.getFirst().frstRgtrId()).isEqualTo("SYSTEM");
    }

    @Test
    @DisplayName("댓글은 최근 것부터 읽고, 계정을 지울 때 그 사람이 쓴 댓글만 쓴 사람을 비우며 고친 사람과 시각을 남긴다")
    void commentsAreNewestFirstAndReleasedByAuthor() {
        DeptJob job = deptJobRepository.saveAndFlush(DeptJob.builder().deptTaskNm("점검").picId("ESNTL_A").build());
        Long sn = job.getDeptTaskSn();
        DeptJobComment first = deptJobCommentRepository.saveAndFlush(DeptJobComment.create(sn, "먼저", "ESNTL_GONE"));
        DeptJobComment second = deptJobCommentRepository.saveAndFlush(DeptJobComment.create(sn, "나중", "ESNTL_STAY"));

        assertThat(deptJobCommentRepository.findByDeptTaskSnOrderByDeptTaskCmntSnDesc(sn, PageRequest.of(0, 20)).getContent())
                .extracting(DeptJobComment::getCmntCn).containsExactly("나중", "먼저");
        assertThat(deptJobCommentRepository.findByDeptTaskCmntSnAndDeptTaskSn(first.getDeptTaskCmntSn(), sn + 1)).isEmpty();
        assertThat(deptJobCommentRepository.releaseAuthorByEsntlIdIn(List.of("ESNTL_GONE"), "admin", START)).isOne();

        DeptJobComment released = deptJobCommentRepository.findById(first.getDeptTaskCmntSn()).orElseThrow();
        assertThat(released.getUserInsdIdntfr()).isNull();
        assertThat(released.getCmntCn()).isEqualTo("먼저");
        assertThat(released.getLastMdfrId()).isEqualTo("admin");
        assertThat(released.getMdfcnDt()).isEqualTo(START);
        assertThat(deptJobCommentRepository.findById(second.getDeptTaskCmntSn()).orElseThrow().getUserInsdIdntfr())
                .isEqualTo("ESNTL_STAY");
        assertThat(reload(job).getVersion()).as("댓글을 달아도 업무의 버전은 오르지 않는다").isZero();
    }

    @Test
    @DisplayName("부서 업무함 검색은 세 조회 모두 % 와 _ 를 글자로 찾는다")
    void deptJobBoxSearchTreatsPatternCharactersLiterally() {
        userRepository.saveAndFlush(nuri.business.domain.user.entity.User.builder()
                .esntlId("USR_LIKE").userId("like_user").pswd("x").userNm("검색").ognzId("DEPT_LIKE").build());
        for (String name : List.of("할인 10%", "할인 100건", "a_b", "acb")) {
            deptJobBoxRepository.saveAndFlush(DeptJobBox.builder().deptTaskBoxNm(name).deptId("DEPT_LIKE").sortOrdr(1L).build());
        }
        entityManager.clear();

        PageRequest page = PageRequest.of(0, 10);
        for (String[] expected : new String[][]{{"10%", "할인 10%"}, {"a_b", "a_b"}}) {
            String keyword = LikePatterns.literal(expected[0]);
            assertThat(deptJobBoxRepository.findByKeyword(keyword, page)).extracting(DeptJobBox::getDeptTaskBoxNm).containsExactly(expected[1]);
            assertThat(deptJobBoxRepository.findByDeptIdAndKeyword("DEPT_LIKE", keyword, page))
                    .extracting(DeptJobBox::getDeptTaskBoxNm).containsExactly(expected[1]);
            assertThat(deptJobBoxRepository.findAccessibleByUserAndKeyword("USR_LIKE", keyword, page))
                    .extracting(DeptJobBox::getDeptTaskBoxNm).containsExactly(expected[1]);
        }
    }

    @Test
    @DisplayName("부서 업무함 단일 쿼리 JPQL은 현재 사용자 소속 부서만 격리하고 검색어·동순위 PK 정렬을 보장한다")
    void deptJobBoxQueriesIsolateDepartmentAndOrderDeterministically() {
        userRepository.saveAndFlush(nuri.business.domain.user.entity.User.builder()
                .esntlId("USR_DEPT1").userId("dept1_user").pswd("x").userNm("부서1").ognzId("DEPT1").build());
        userRepository.saveAndFlush(nuri.business.domain.user.entity.User.builder()
                .esntlId("USR_NODEPT").userId("nodept_user").pswd("x").userNm("무소속").ognzId(null).build());
        userRepository.saveAndFlush(nuri.business.domain.user.entity.User.builder()
                .esntlId("USR_BLANK").userId("blank_user").pswd("x").userNm("공백소속").ognzId("").build());
        userRepository.saveAndFlush(nuri.business.domain.user.entity.User.builder()
                .esntlId("USR_SPACES").userId("spaces_user").pswd("x").userNm("공백문자소속").ognzId("   ").build());
        userRepository.saveAndFlush(nuri.business.domain.user.entity.User.builder()
                .esntlId("USR_TAB").userId("tab_user").pswd("x").userNm("탭소속").ognzId("\t").build());
        userRepository.saveAndFlush(nuri.business.domain.user.entity.User.builder()
                .esntlId("USR_VTAB").userId("vtab_user").pswd("x").userNm("수직탭").ognzId("\u000B").build());
        userRepository.saveAndFlush(nuri.business.domain.user.entity.User.builder()
                .esntlId("USR_FF").userId("ff_user").pswd("x").userNm("폼피드").ognzId("\u000C").build());
        userRepository.saveAndFlush(nuri.business.domain.user.entity.User.builder()
                .esntlId("USR_EMSPACE").userId("emspace_user").pswd("x").userNm("전각엠공백").ognzId("\u2003").build());
        userRepository.saveAndFlush(nuri.business.domain.user.entity.User.builder()
                .esntlId("USR_IDEO").userId("ideo_user").pswd("x").userNm("전각공백").ognzId("\u3000").build());
        userRepository.saveAndFlush(nuri.business.domain.user.entity.User.builder()
                .esntlId("USR_PADDED").userId("padded_user").pswd("x").userNm("여백소속").ognzId(" DEPT1 ").build());

        deptJobBoxRepository.saveAndFlush(DeptJobBox.builder().deptTaskBoxNm("예산 점검 2").deptId("DEPT1").sortOrdr(2L).build());
        deptJobBoxRepository.saveAndFlush(DeptJobBox.builder().deptTaskBoxNm("예산 점검 1A").deptId("DEPT1").sortOrdr(1L).build());
        deptJobBoxRepository.saveAndFlush(DeptJobBox.builder().deptTaskBoxNm("예산 점검 1B").deptId("DEPT1").sortOrdr(1L).build());
        deptJobBoxRepository.saveAndFlush(DeptJobBox.builder().deptTaskBoxNm("인사 점검").deptId("DEPT1").sortOrdr(1L).build());
        Long dept2BoxSn = deptJobBoxRepository.saveAndFlush(
                DeptJobBox.builder().deptTaskBoxNm("예산 점검 타부서").deptId("DEPT2").sortOrdr(1L).build())
                .getDeptTaskBoxSn();
        Long nullDeptBoxSn = deptJobBoxRepository.saveAndFlush(
                DeptJobBox.builder().deptTaskBoxNm("예산 점검 공통").deptId(null).sortOrdr(1L).build())
                .getDeptTaskBoxSn();
        Long blankDeptBoxSn = deptJobBoxRepository.saveAndFlush(
                DeptJobBox.builder().deptTaskBoxNm("예산 점검 공백부서").deptId("").sortOrdr(1L).build())
                .getDeptTaskBoxSn();
        Long spacesDeptBoxSn = deptJobBoxRepository.saveAndFlush(
                DeptJobBox.builder().deptTaskBoxNm("예산 점검 스페이스부서").deptId("   ").sortOrdr(1L).build())
                .getDeptTaskBoxSn();
        Long tabDeptBoxSn = deptJobBoxRepository.saveAndFlush(
                DeptJobBox.builder().deptTaskBoxNm("예산 점검 탭부서").deptId("\t").sortOrdr(1L).build())
                .getDeptTaskBoxSn();
        Long vtabDeptBoxSn = deptJobBoxRepository.saveAndFlush(
                DeptJobBox.builder().deptTaskBoxNm("예산 점검 수직탭부서").deptId("\u000B").sortOrdr(1L).build())
                .getDeptTaskBoxSn();
        Long ffDeptBoxSn = deptJobBoxRepository.saveAndFlush(
                DeptJobBox.builder().deptTaskBoxNm("예산 점검 폼피드부서").deptId("\u000C").sortOrdr(1L).build())
                .getDeptTaskBoxSn();
        Long emSpaceDeptBoxSn = deptJobBoxRepository.saveAndFlush(
                DeptJobBox.builder().deptTaskBoxNm("예산 점검 엠공백부서").deptId("\u2003").sortOrdr(1L).build())
                .getDeptTaskBoxSn();
        Long ideoDeptBoxSn = deptJobBoxRepository.saveAndFlush(
                DeptJobBox.builder().deptTaskBoxNm("예산 점검 전각부서").deptId("\u3000").sortOrdr(1L).build())
                .getDeptTaskBoxSn();
        Long paddedDeptBoxSn = deptJobBoxRepository.saveAndFlush(
                DeptJobBox.builder().deptTaskBoxNm("예산 점검 여백부서").deptId(" DEPT1 ").sortOrdr(1L).build())
                .getDeptTaskBoxSn();
        entityManager.clear();

        Page<DeptJobBox> keywordPage = deptJobBoxRepository.findAccessibleByUserAndKeyword(
                "USR_DEPT1", "예산", PageRequest.of(0, 10));
        assertThat(keywordPage.getTotalElements()).isEqualTo(3);
        assertThat(keywordPage.getContent()).extracting(DeptJobBox::getDeptTaskBoxNm)
                .containsExactly("예산 점검 1A", "예산 점검 1B", "예산 점검 2");
        Long dept1BoxSn = keywordPage.getContent().getFirst().getDeptTaskBoxSn();

        Page<DeptJobBox> blankKeywordPage = deptJobBoxRepository.findAccessibleByUserAndKeyword(
                "USR_DEPT1", "", PageRequest.of(0, 10));
        assertThat(blankKeywordPage.getTotalElements()).isEqualTo(4);
        assertThat(blankKeywordPage.getContent()).extracting(DeptJobBox::getDeptId).containsOnly("DEPT1");

        Page<DeptJobBox> nullKeywordPage = deptJobBoxRepository.findAccessibleByUserAndKeyword(
                "USR_DEPT1", null, PageRequest.of(0, 10));
        assertThat(nullKeywordPage.getTotalElements()).isEqualTo(4);
        assertThat(nullKeywordPage.getContent()).extracting(DeptJobBox::getDeptId).containsOnly("DEPT1");

        Page<DeptJobBox> ownDeptPage = deptJobBoxRepository.findAccessibleByUserAndDeptId(
                "USR_DEPT1", "DEPT1", PageRequest.of(0, 10));
        assertThat(ownDeptPage.getTotalElements()).isEqualTo(4);
        assertThat(ownDeptPage.getContent()).extracting(DeptJobBox::getDeptTaskBoxNm)
                .containsExactly("예산 점검 1A", "예산 점검 1B", "인사 점검", "예산 점검 2");

        assertThat(deptJobBoxRepository.findAccessibleByUserAndDeptId(
                "USR_DEPT1", "DEPT2", PageRequest.of(0, 10)).getTotalElements()).isZero();
        assertThat(deptJobBoxRepository.findAccessibleByUserAndKeyword(
                "USR_NODEPT", "예산", PageRequest.of(0, 10)).getTotalElements()).isZero();
        assertThat(deptJobBoxRepository.findAccessibleByUserAndKeyword(
                "USR_PADDED", "예산", PageRequest.of(0, 10)).getContent())
                .extracting(DeptJobBox::getDeptTaskBoxSn)
                .containsExactly(paddedDeptBoxSn);

        for (Object[] blankCase : new Object[][] {
                {"USR_BLANK", "", blankDeptBoxSn},
                {"USR_SPACES", "   ", spacesDeptBoxSn},
                {"USR_TAB", "\t", tabDeptBoxSn},
                {"USR_VTAB", "\u000B", vtabDeptBoxSn},
                {"USR_FF", "\u000C", ffDeptBoxSn},
                {"USR_EMSPACE", "\u2003", emSpaceDeptBoxSn},
                {"USR_IDEO", "\u3000", ideoDeptBoxSn}
        }) {
            String blankUser = (String) blankCase[0];
            String blankDept = (String) blankCase[1];
            Long blankBox = (Long) blankCase[2];
            assertThat(deptJobBoxRepository.findAccessibleByUserAndKeyword(blankUser, "예산", PageRequest.of(0, 10))
                    .getTotalElements()).isZero();
            assertThat(deptJobBoxRepository.findAccessibleByUserAndKeyword(blankUser, "예산", PageRequest.of(1, 10))
                    .getTotalElements()).isZero();
            assertThat(deptJobBoxRepository.findAccessibleByUserAndDeptId(blankUser, blankDept, PageRequest.of(0, 10))
                    .getTotalElements()).isZero();
            assertThat(deptJobBoxRepository.findAccessibleByIdAndUser(blankBox, blankUser)).isEmpty();
        }

        assertThat(deptJobBoxRepository.findAccessibleByIdAndUser(dept1BoxSn, "USR_DEPT1")).isPresent();
        assertThat(deptJobBoxRepository.findAccessibleByIdAndUser(dept2BoxSn, "USR_DEPT1")).isEmpty();
        assertThat(deptJobBoxRepository.findAccessibleByIdAndUser(nullDeptBoxSn, "USR_DEPT1")).isEmpty();
        assertThat(deptJobBoxRepository.findAccessibleByIdAndUser(dept1BoxSn, "USR_PADDED")).isEmpty();
        assertThat(deptJobBoxRepository.findAccessibleByIdAndUser(paddedDeptBoxSn, "USR_PADDED")).isPresent();
        assertThat(deptJobBoxRepository.findAccessibleByIdAndUser(dept1BoxSn, "USR_NODEPT")).isEmpty();

        Page<DeptJobBox> outOfRangeDept1 = deptJobBoxRepository.findAccessibleByUserAndKeyword(
                "USR_DEPT1", "예산", PageRequest.of(1, 10));
        assertThat(outOfRangeDept1.getContent()).isEmpty();
        assertThat(outOfRangeDept1.getTotalElements()).isEqualTo(3);

        // 부서 스냅샷 조회 직후 사용자가 공백 부서로 이동하더라도 내용·건수 모두 fail-closed 를 유지한다.
        userRepository.findById("USR_DEPT1").orElseThrow().updateOrgnztId("\u3000");
        userRepository.flush();
        entityManager.clear();
        assertThat(deptJobBoxRepository.findSameDeptByUserAndDeptIdAndKeyword(
                "USR_DEPT1", "DEPT1", "예산", PageRequest.of(1, 10)).getTotalElements()).isZero();
        assertThat(deptJobBoxRepository.findAccessibleByUserAndKeyword(
                "USR_DEPT1", "예산", PageRequest.of(1, 10)).getTotalElements()).isZero();
    }
}
