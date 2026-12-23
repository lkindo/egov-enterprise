package nuri.business.domain;

import nuri.business.domain.auth.RefreshTokenRepository;
import nuri.business.domain.deptjob.DeptJobCommentRepository;
import nuri.business.domain.deptjob.DeptJobRepository;
import nuri.business.domain.log.UserLogRepository;
import nuri.business.domain.user.repository.UserRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.jpa.repository.Modifying;

import java.lang.reflect.Method;
import java.time.LocalDateTime;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * core 도메인 @Modifying 벌크 쿼리의 flushAutomatically = true 계약 검증.
 */
class CoreBulkModifyingContractTest {

    @Test
    @DisplayName("core @Modifying 벌크 쿼리는 모두 flushAutomatically = true 를 보장한다")
    void coreBulkModifyingMethodsFlushAutomatically() throws Exception {
        List<Method> targets = List.of(
                RefreshTokenRepository.class.getMethod("deleteAllByEsntlIdIn", List.class),
                RefreshTokenRepository.class.getMethod("deleteIfCurrent", String.class, String.class),
                DeptJobRepository.class.getMethod("releasePicByPicIdIn", List.class),
                DeptJobRepository.class.getMethod("markRemindedForAssignee", Long.class, String.class, String.class,
                        String.class, LocalDateTime.class, LocalDateTime.class),
                DeptJobRepository.class.getMethod("markRemindedWithoutAssignee", Long.class, String.class, String.class,
                        LocalDateTime.class, LocalDateTime.class),
                DeptJobCommentRepository.class.getMethod("releaseAuthorByEsntlIdIn", List.class, String.class,
                        LocalDateTime.class),
                UserLogRepository.class.getMethod("deleteByDmndUserIdIn", List.class),
                UserRepository.class.getMethod("clearGroupIdByGroupIdIn", List.class)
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
