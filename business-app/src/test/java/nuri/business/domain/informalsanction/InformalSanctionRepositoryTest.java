package nuri.business.domain.informalsanction;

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

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

@DataJpaTest
@Import({JpaConfig.class, LoginUserAuditorAware.class})
@ActiveProfiles("test")
@TestPropertySource(properties = "spring.main.allow-bean-definition-overriding=true")
@DisplayName("InformalSanctionRepository 대리결재 질의 테스트")
class InformalSanctionRepositoryTest {

    @TestConfiguration
    static class TestConfig {
        @Bean
        public JPAQueryFactory jpaQueryFactory(EntityManager em) {
            return new JPAQueryFactory(em);
        }
    }

    @Autowired
    private InformalSanctionRepository sanctionRepository;

    @Autowired
    private InformalSanctionDetailRepository detailRepository;

    @Autowired
    private EntityManager entityManager;

    @Test
    @DisplayName("🔐 통합 검색은 네 목록에 있는 문서만 찾는다 — 상세를 열 수 있어도 아직 차례가 아닌 결재자에게는 나오지 않는다")
    void searchListedFindsOnlyDocumentsOnTheFourLists() {
        document("상신한 예산 문서", "drafter", "first", "second");
        InformalSanction decided = document("처리한 예산 문서", "drafter", "first", "second");
        InformalSanctionDetail line = detailRepository.findRevision(decided.getIfmlAtrzSn(), BigDecimal.ONE).stream()
                .filter(detail -> detail.getId().getUserId().equals("first")).findFirst().orElseThrow();
        line.decide(true, "승인", LocalDateTime.of(2026, 11, 16, 10, 0));
        detailRepository.saveAndFlush(line);
        InformalSanction referred = document("참조된 예산 문서", "drafter", "other", "another");
        entityManager.persist(InformalSanctionReference.designate(referred, "watcher", "drafter", "drafter",
                LocalDateTime.of(2026, 11, 16, 10, 0)));
        entityManager.flush();

        assertThat(search("drafter", "예산")).containsExactlyInAnyOrder("상신한 예산 문서", "처리한 예산 문서", "참조된 예산 문서");
        assertThat(search("first", "예산")).as("내 차례와 내가 처리한 문서").containsExactlyInAnyOrder("상신한 예산 문서", "처리한 예산 문서");
        assertThat(search("second", "예산")).as("아직 차례가 오지 않은 결재자").isEmpty();
        assertThat(search("watcher", "예산")).containsExactly("참조된 예산 문서");
        assertThat(search("stranger", "예산")).isEmpty();
        assertThat(search("sub", "예산", "first")).as("오늘 결재를 맡긴 사람의 차례인 문서").containsExactly("상신한 예산 문서");
        assertThat(search("sub", "예산")).as("맡긴 기간이 끝난 뒤").isEmpty();
        assertThat(search("drafter", String.valueOf(referred.getIfmlAtrzSn()))).contains("참조된 예산 문서");
    }

    @Test
    @DisplayName("🔐 이전 차수에만 참여한 결재자는 그 차수의 제목으로 찾고, 볼 수 없는 지금 제목에 걸린 문서가 자리를 차지하지 않는다")
    void searchListedMatchesTheTitleThatThePersonSees() {
        InformalSanction visible = document("오래된 채용 문서", "drafter", "first", "second");
        for (int i = 0; i < 10; i++) {
            InformalSanction resubmitted = document("새 채용 제목 " + i, "drafter", "other", "another");
            InformalSanctionDetail earlier = InformalSanctionDetail.create(new InformalSanctionDetailId(
                    resubmitted.getIfmlAtrzSn(), BigDecimal.ZERO, BigDecimal.ONE, "first"), ApprovalStageKind.APPROVAL, true);
            earlier.decide(false, "반려", LocalDateTime.of(2026, 11, 16, 10, 0));
            detailRepository.saveAndFlush(earlier);
            // 그때의 제목은 차수 이력에 있다.
            entityManager.persist(InformalSanctionHistory.create(InformalSanction.builder().ifmlAtrzSn(resubmitted.getIfmlAtrzSn())
                    .taskSeCd("TASK").aplcntId("drafter").reqYmd("20261115").aprvYn("R").docTtl("감사 제목 " + i).docCn("본문")
                    .atrzCycl(BigDecimal.ZERO).build()));
        }
        entityManager.flush();

        assertThat(search("first", "채용")).containsExactly("오래된 채용 문서");
        assertThat(search("first", "감사")).as("그때의 제목").hasSize(10);
        assertThat(search("other", "감사")).as("지금 차수만 보는 결재자").isEmpty();
        assertThat(search("other", "채용")).as("지금 차수의 결재자").hasSize(10);
        assertThat(sanctionRepository.searchListed("first", List.of(""), List.of("C", "R"), "%%", org.springframework.data.domain.Limit.of(20)))
                .as("번호로는 찾는다").extracting(InformalSanction::getIfmlAtrzSn).contains(visible.getIfmlAtrzSn()).hasSize(11);
    }

    private List<String> search(String userId, String keyword, String... delegators) {
        return sanctionRepository.searchListed(userId, delegators.length == 0 ? List.of("") : List.of(delegators), List.of("C", "R"),
                "%" + keyword + "%", org.springframework.data.domain.Limit.of(10)).stream().map(InformalSanction::getDocTtl).toList();
    }

    /** 첫 결재자의 차례이고 다음 결재자는 기다리는 문서. */
    private InformalSanction document(String title, String drafter, String current, String waiting) {
        InformalSanction saved = sanctionRepository.saveAndFlush(InformalSanction.builder().taskSeCd("TASK").aplcntId(drafter)
                .reqYmd("20261116").aprvrId(current).aprvYn("A").docTtl(title).docCn("본문").atrzCycl(BigDecimal.ONE).build());
        detailRepository.save(InformalSanctionDetail.create(new InformalSanctionDetailId(
                saved.getIfmlAtrzSn(), BigDecimal.ONE, BigDecimal.ONE, current), ApprovalStageKind.APPROVAL, true));
        detailRepository.save(InformalSanctionDetail.create(new InformalSanctionDetailId(
                saved.getIfmlAtrzSn(), BigDecimal.ONE, BigDecimal.valueOf(2), waiting), ApprovalStageKind.APPROVAL, false));
        detailRepository.flush();
        return saved;
    }

    @Test
    @DisplayName("[Top 1b] 같은 차수에서 이미 대리결재자로 결정한 문서는 위임자 대기함·대기 건수에서 제외된다")
    void findAndCountPendingWithSubstitution_excludeDocumentAlreadySubstituteApprovedInSameCycle() {
        InformalSanction alreadySubstituted = sanctionRepository.saveAndFlush(InformalSanction.builder()
                .taskSeCd("TASK")
                .aplcntId("drafter")
                .reqYmd("20261116")
                .aprvrId("second")
                .aprvYn("A")
                .docTtl("이미 대리결재한 문서")
                .docCn("본문")
                .atrzCycl(BigDecimal.ONE)
                .build());

        InformalSanctionDetail firstSubLine = InformalSanctionDetail.create(
                new InformalSanctionDetailId(alreadySubstituted.getIfmlAtrzSn(), BigDecimal.ONE, BigDecimal.ONE, "first"),
                ApprovalStageKind.APPROVAL, true);
        firstSubLine.decideAsSubstitute("sub", true, "1차 대리 승인", LocalDateTime.of(2026, 11, 16, 10, 0));
        detailRepository.save(firstSubLine);
        detailRepository.save(InformalSanctionDetail.create(
                new InformalSanctionDetailId(alreadySubstituted.getIfmlAtrzSn(), BigDecimal.ONE, BigDecimal.valueOf(2), "second"),
                ApprovalStageKind.APPROVAL, true));

        InformalSanction eligible = sanctionRepository.saveAndFlush(InformalSanction.builder()
                .taskSeCd("TASK")
                .aplcntId("drafter")
                .reqYmd("20261116")
                .aprvrId("second")
                .aprvYn("A")
                .docTtl("대리결재 가능한 위임 문서")
                .docCn("본문")
                .atrzCycl(BigDecimal.ONE)
                .build());

        InformalSanctionDetail otherApproved = InformalSanctionDetail.create(
                new InformalSanctionDetailId(eligible.getIfmlAtrzSn(), BigDecimal.ONE, BigDecimal.ONE, "other"),
                ApprovalStageKind.APPROVAL, true);
        otherApproved.decide(true, "정상 승인", LocalDateTime.of(2026, 11, 16, 10, 5));
        detailRepository.save(otherApproved);
        detailRepository.save(InformalSanctionDetail.create(
                new InformalSanctionDetailId(eligible.getIfmlAtrzSn(), BigDecimal.ONE, BigDecimal.valueOf(2), "second"),
                ApprovalStageKind.APPROVAL, true));
        detailRepository.flush();

        Page<InformalSanction> page = sanctionRepository.findPendingWithSubstitution(
                "sub", List.of("first", "second"), null, null, null, null, PageRequest.of(0, 10));
        long count = sanctionRepository.countPendingWithSubstitution("sub", List.of("first", "second"));

        assertThat(page.getContent())
                .extracting(InformalSanction::getIfmlAtrzSn)
                .containsExactly(eligible.getIfmlAtrzSn());
        assertThat(count).isEqualTo(1L);
    }
}
