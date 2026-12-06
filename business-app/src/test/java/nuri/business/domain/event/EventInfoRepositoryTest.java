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

    private EventInfo event(String name, String endYmd, String deadlineYmd) {
        EventInfo saved = eventInfoRepository.saveAndFlush(EventInfo.builder().evntNm(name).evntBgngYmd("20261201")
                .evntEndYmd(endYmd).aplyDdlnYmd(deadlineYmd).build());
        created.add(saved.getEvntSn());
        return saved;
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
}
