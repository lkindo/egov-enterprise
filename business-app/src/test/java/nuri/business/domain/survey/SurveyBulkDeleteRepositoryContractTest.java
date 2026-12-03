package nuri.business.domain.survey;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

import java.lang.reflect.Method;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 설문 도메인 파생 deleteBy* 벌크 전환 및 @Modifying(flushAutomatically = true) 계약 검증.
 */
class SurveyBulkDeleteRepositoryContractTest {

    @Test
    @DisplayName("설문·투표 삭제 메서드는 모두 벌크 @Modifying(flushAutomatically=true) + @Query 로 선언되고 clearAutomatically 는 생략한다")
    void derivedBulkDeletesDeclareModifyingFlushAndQueryWithoutClearingParentContext() throws Exception {
        List<Method> targets = List.of(
                OnlinePollResultRepository.class.getMethod("deleteByPollSn", Long.class),
                SurveyResultRepository.class.getMethod("deleteBySrvySn", Long.class),
                SurveyResultRepository.class.getMethod("deleteBySrvyQstnSn", Long.class),
                SurveyResultRepository.class.getMethod("deleteBySrvyArtclSn", Long.class),
                SurveyArticleRepository.class.getMethod("deleteBySrvySn", Long.class),
                SurveyArticleRepository.class.getMethod("deleteBySrvyQstnSn", Long.class),
                SurveyQuestionRepository.class.getMethod("deleteBySrvySn", Long.class),
                SurveyRespondentRepository.class.getMethod("deleteBySrvySn", Long.class)
        );
        for (Method method : targets) {
            Modifying modifying = method.getAnnotation(Modifying.class);
            Query query = method.getAnnotation(Query.class);
            assertThat(modifying)
                    .as("%s.%s must declare @Modifying", method.getDeclaringClass().getSimpleName(), method.getName())
                    .isNotNull();
            assertThat(modifying.flushAutomatically())
                    .as("%s.%s must set flushAutomatically = true", method.getDeclaringClass().getSimpleName(), method.getName())
                    .isTrue();
            assertThat(modifying.clearAutomatically())
                    .as("%s.%s preserves locked parent entities by omitting clearAutomatically",
                            method.getDeclaringClass().getSimpleName(), method.getName())
                    .isFalse();
            assertThat(query)
                    .as("%s.%s must declare JPQL DELETE @Query", method.getDeclaringClass().getSimpleName(), method.getName())
                    .isNotNull();
            assertThat(query.value().trim().toUpperCase()).startsWith("DELETE ");
        }
    }
}
