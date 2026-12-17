package nuri.apiserver.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import nuri.business.security.authorization.PermissionPolicy;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

/**
 * 웹 서버 없이 띄우는 프로필(예: {@code rrno-reencrypt} 의 {@code web-application-type: none})도 같은 컴포넌트 스캔으로
 * {@link OpenApiConfig} 를 읽는다. 그 컨텍스트에는 MVC 의 요청 매핑 빈이 없으므로, 이 설정의 빈은 그것을 필수로 받으면 안 된다.
 */
class OpenApiConfigNonWebContextTest {

    @Test
    @DisplayName("요청 매핑 빈이 없는 비웹 컨텍스트에서도 OpenAPI 설정이 기동을 막지 않는다")
    void startsWithoutServletHandlerMapping() {
        new ApplicationContextRunner()
                .withBean(PermissionPolicy.class, () -> mock(PermissionPolicy.class))
                .withUserConfiguration(OpenApiConfig.class)
                .run(context -> assertThat(context).hasNotFailed().hasBean("multiPathOperationIdCustomizer"));
    }
}
