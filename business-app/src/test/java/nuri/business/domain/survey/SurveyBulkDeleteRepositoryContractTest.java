package nuri.business.domain.survey;

import nuri.business.domain.addressbook.AddressBookRepository;
import nuri.business.domain.auth.RefreshTokenRepository;
import nuri.business.domain.comment.CommentRepository;
import nuri.business.domain.community.CommunityUserRepository;
import nuri.business.domain.deptjob.DeptJobRepository;
import nuri.business.domain.log.UserLogRepository;
import nuri.business.domain.notification.NotificationRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

import java.lang.reflect.Method;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 파생 deleteBy* 벌크 전환 및 @Modifying(flushAutomatically = true) 계약 검증.
 */
class SurveyBulkDeleteRepositoryContractTest {

    @Test
    @DisplayName("설문·투표·커뮤니티 멤버 삭제 메서드는 모두 벌크 @Modifying(flushAutomatically=true) + @Query 로 선언되고 clearAutomatically 는 생략한다")
    void derivedBulkDeletesDeclareModifyingFlushAndQueryWithoutClearingParentContext() throws Exception {
        List<Method> targets = List.of(
                CommunityUserRepository.class.getMethod("deleteByIdUserIdIn", List.class),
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

    @Test
    @DisplayName("기존 @Modifying 벌크 쿼리도 flushAutomatically = true 를 보장한다")
    void existingBulkModifyingMethodsFlushAutomatically() throws Exception {
        List<Method> targets = List.of(
                RefreshTokenRepository.class.getMethod("deleteAllByEsntlIdIn", List.class),
                RefreshTokenRepository.class.getMethod("deleteIfCurrent", String.class, String.class),
                DeptJobRepository.class.getMethod("releasePicByPicIdIn", List.class),
                UserLogRepository.class.getMethod("deleteByDmndUserIdIn", List.class),
                AddressBookRepository.class.getMethod("deleteByWrterIdIn", List.class),
                CommentRepository.class.getMethod("reassignWriterByWrterIdIn", List.class, String.class),
                NotificationRepository.class.getMethod("deleteByRcvrIdIn", List.class),
                NotificationRepository.class.getMethod("deleteExpiredReadByIds", List.class, java.time.LocalDateTime.class)
        );
        for (Method method : targets) {
            Modifying modifying = method.getAnnotation(Modifying.class);
            assertThat(modifying)
                    .as("%s.%s must declare @Modifying", method.getDeclaringClass().getSimpleName(), method.getName())
                    .isNotNull();
            assertThat(modifying.flushAutomatically())
                    .as("%s.%s must set flushAutomatically = true", method.getDeclaringClass().getSimpleName(), method.getName())
                    .isTrue();
        }
    }
}
