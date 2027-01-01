package nuri.business.domain.event;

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
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 사용자 행사 목록이 무엇을 싣는가. 신청을 받는 행사와, 내가 신청한 끝나지 않은 행사다 — 뒤쪽은 마감일과 무관하다.
 */
@DataJpaTest
@Import({JpaConfig.class, LoginUserAuditorAware.class})
@ActiveProfiles("test")
@TestPropertySource(properties = "spring.main.allow-bean-definition-overriding=true")
@DisplayName("사용자 행사 목록 조회 계약")
class EventInfoRepositoryTest {

    private static final String TODAY = "20261206";
    private static final LocalDateTime APPLIED_AT = LocalDateTime.of(2026, 12, 1, 9, 0);

    @TestConfiguration
    static class TestConfig {
        @Bean
        JPAQueryFactory jpaQueryFactory(EntityManager entityManager) {
            return new JPAQueryFactory(entityManager);
        }
    }

    @Autowired
    private EventInfoRepository eventInfoRepository;

    @Autowired
    private EventApplicationRepository applicationRepository;

    private final List<Long> created = new ArrayList<>();

    private EventInfo event(String name, String content, String endYmd, String deadlineYmd) {
        EventInfo saved = eventInfoRepository.saveAndFlush(EventInfo.builder().evntNm(name).evntCn(content)
                .evntBgngYmd("20261201").evntEndYmd(endYmd).aplyDdlnYmd(deadlineYmd).build());
        created.add(saved.getEvntSn());
        return saved;
    }

    private EventInfo event(String name, String endYmd, String deadlineYmd) {
        return event(name, null, endYmd, deadlineYmd);
    }

    private List<String> openSpecFor(String applicant, String keyword, String scope) {
        return eventInfoRepository.findAll(
                        EventInfoSpecs.openEvents(TODAY, applicant, keyword, scope),
                        PageRequest.of(0, 100, Sort.by("evntSn")))
                .getContent().stream().filter(event -> created.contains(event.getEvntSn())).map(EventInfo::getEvntNm).toList();
    }

    private List<String> adminSpecFor(String searchWrd, String status) {
        return eventInfoRepository.findAll(
                        EventInfoSpecs.adminEvents(searchWrd, status, TODAY),
                        PageRequest.of(0, 100, Sort.by("evntSn")))
                .getContent().stream().filter(event -> created.contains(event.getEvntSn())).map(EventInfo::getEvntNm).toList();
    }

    private void apply(EventInfo event, String applicant) {
        applicationRepository.saveAndFlush(EventApplication.apply(event.getEvntSn(), applicant, APPLIED_AT));
    }

    /** 이 시험이 만든 행사만 본다 — 같은 DB 를 쓰는 다른 시험의 행사에 기대지 않는다. */
    private List<String> listedFor(String applicant) {
        return eventInfoRepository.findOpenForApplication(TODAY, applicant, PageRequest.of(0, 100, Sort.by("evntSn")))
                .getContent().stream().filter(event -> created.contains(event.getEvntSn())).map(EventInfo::getEvntNm).toList();
    }

    @Test
    @DisplayName("담당자가 마감일을 비워도 내가 신청한 끝나지 않은 행사는 남는다 — 사라지면 본인 취소와 처리 결과 확인을 못 한다")
    void keepsMyApplicationsAfterTheDeadlineIsCleared() {
        event("받는 중", "20261231", TODAY);
        apply(event("마감 뒤 내 신청", "20261231", "20261205"), "ME");
        apply(event("마감일을 비운 내 신청", "20261231", null), "ME");
        apply(event("마감일을 비운 끝난 행사", "20261205", null), "ME");
        event("신청을 받은 적 없는 행사", "20261231", null);
        // 종료일은 API 가 빈 문자열도 받고, 서비스는 빈 값을 '정하지 않음'으로 본다 — 목록도 같아야 한다.
        apply(event("종료일이 빈 문자열인 내 신청", "", null), "ME");

        assertThat(listedFor("ME")).containsExactly("받는 중", "마감 뒤 내 신청", "마감일을 비운 내 신청",
                "종료일이 빈 문자열인 내 신청");
        assertThat(listedFor("STRANGER")).as("남의 신청은 마감 지난·마감일 없는 행사를 내 목록에 올리지 않는다")
                .containsExactly("받는 중");
    }

    @Test
    @DisplayName("사용자 행사 Specification — OPEN/MINE/검색어·와일드카드·손상 날짜를 실제 SQL 로 실행하고 종료일 기준 JPQL 과 일치시킨다")
    void openEventsSpecFiltersOpenMineKeywordWildcardAndCorruptedDates() {
        event("받는 중", "Alpha Workshop", "20261231", TODAY);
        event("마감 지난 행사", "Alpha Closed", "20261231", "20261205");
        event("손상 마감일 0231", "desc", "20261231", "20270231");
        event("손상 마감일 하이픈", "desc", "20261231", "2026-05-");
        apply(event("마감일 없는 내 신청", "desc", "20261231", null), "ME");
        apply(event("종료일 null 내 신청", "desc", null, null), "ME");
        apply(event("종료일 빈값 내 신청", "desc", "", null), "ME");
        apply(event("손상 종료일 내 신청", "desc", "20270231", null), "ME");
        apply(event("종료된 내 신청", "desc", "20261205", null), "ME");
        apply(event("남의 신청", "desc", "20261231", null), "STRANGER");
        event("특수 제목 100%_a\\b", "일반 내용", "20261231", TODAY);
        event("일반 제목", "상세 100%_a\\b", "20261231", TODAY);
        event("가짜 매칭 100XXaXb", "일반", "20261231", TODAY);

        assertThat(openSpecFor("ME", null, "OPEN"))
                .containsExactly("받는 중", "특수 제목 100%_a\\b", "일반 제목", "가짜 매칭 100XXaXb");
        assertThat(openSpecFor("ME", null, "MINE"))
                .containsExactly("마감일 없는 내 신청", "종료일 null 내 신청", "종료일 빈값 내 신청", "손상 종료일 내 신청");
        assertThat(openSpecFor("STRANGER", null, "MINE")).containsExactly("남의 신청");
        // 손상 종료일('20270231')도 기본 JPQL 과 MINE Specification 이 동일하게 포함한다.
        assertThat(listedFor("ME")).contains("손상 종료일 내 신청");
        assertThat(openSpecFor("ME", "alpha workshop", null)).containsExactly("받는 중");
        assertThat(openSpecFor("ME", "100%_a\\b", null)).containsExactly("특수 제목 100%_a\\b", "일반 제목");
    }

    @Test
    @DisplayName("관리자 행사 Specification — RECRUITING/CLOSED/OFFLINE 상태와 와일드카드 이스케이프를 실제 SQL 로 검증한다")
    void adminEventsSpecFiltersStatusAndEscapesWildcards() {
        event("접수중 정상", "내용", "20261231", TODAY);
        event("접수마감 정상", "내용", "20261231", "20261205");
        event("손상 미래 마감일", "내용", "20261231", "20270231");
        event("손상 과거 마감일", "내용", "20261231", "20250231");
        event("손상 하이픈 마감일", "내용", "20261231", "2026-05-");
        event("오프라인 null", "내용", "20261231", null);
        event("오프라인 빈값", "내용", "20261231", "");
        event("오프라인 공백", "내용", "20261231", "   ");
        event("이스케이프 100%_a\\b", "본문", "20261231", TODAY);
        event("일반 본문", "이스케이프 100%_a\\b", "20261231", TODAY);
        event("오탐 100ZZaZb", "일반", "20261231", TODAY);
        event("Alpha Mixed", "Beta Content", "20261231", TODAY);

        assertThat(adminSpecFor(null, "RECRUITING"))
                .containsExactly("접수중 정상", "이스케이프 100%_a\\b", "일반 본문", "오탐 100ZZaZb", "Alpha Mixed");
        assertThat(adminSpecFor(null, "CLOSED")).containsExactly("접수마감 정상");
        assertThat(adminSpecFor(null, "OFFLINE")).containsExactly("오프라인 null", "오프라인 빈값", "오프라인 공백");
        assertThat(adminSpecFor("100%_a\\b", "RECRUITING"))
                .containsExactly("이스케이프 100%_a\\b", "일반 본문");
        assertThat(adminSpecFor("alpha mixed", "RECRUITING")).containsExactly("Alpha Mixed");
        assertThat(adminSpecFor("alpha mixed", null)).containsExactly("Alpha Mixed");
        assertThat(adminSpecFor("BETA CONTENT", "RECRUITING")).containsExactly("Alpha Mixed");
    }
}
