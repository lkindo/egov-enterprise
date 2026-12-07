package nuri.api.interceptor;

import jakarta.servlet.ServletOutputStream;
import jakarta.servlet.WriteListener;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import java.io.IOException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class SensitiveAuditResponseFilterTest {

    private final SensitiveAuditResponseFilter filter = new SensitiveAuditResponseFilter();

    @Test
    @DisplayName("컨텍스트 경로 아래의 API 요청도 출력 실패를 기록한다")
    void recordsOutputFailureForApiUnderContextPath() {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/app/api/v1/admin/system/users/status");
        request.setContextPath("/app");

        assertThatThrownBy(() -> filter.doFilter(request, failingResponse(),
                (req, res) -> res.getOutputStream().write(1)))
                .isInstanceOf(IOException.class);

        assertThat(request.getAttribute(SensitiveAuditResponseFilter.OUTPUT_FAILED)).isEqualTo(Boolean.TRUE);
    }

    @Test
    @DisplayName("컨텍스트 경로가 없을 때의 API 요청도 그대로 감싼다")
    void recordsOutputFailureForApiAtRoot() {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/v1/admin/system/users/status");

        assertThatThrownBy(() -> filter.doFilter(request, failingResponse(),
                (req, res) -> res.getOutputStream().write(1)))
                .isInstanceOf(IOException.class);

        assertThat(request.getAttribute(SensitiveAuditResponseFilter.OUTPUT_FAILED)).isEqualTo(Boolean.TRUE);
    }

    @Test
    @DisplayName("API 가 아닌 경로는 감싸지 않는다(컨텍스트 경로 아래에서 /api 로 시작하는 다른 이름 포함)")
    void leavesNonApiPathsAlone() throws Exception {
        MockHttpServletRequest page = new MockHttpServletRequest("GET", "/app/apidocs/index.html");
        page.setContextPath("/app");
        MockHttpServletRequest contextNamedApi = new MockHttpServletRequest("GET", "/api/health");
        contextNamedApi.setContextPath("/api");

        assertThat(filter.shouldNotFilter(page)).isTrue();
        assertThat(filter.shouldNotFilter(contextNamedApi)).isTrue();
    }

    private static MockHttpServletResponse failingResponse() {
        return new MockHttpServletResponse() {
            @Override
            public ServletOutputStream getOutputStream() {
                return new ServletOutputStream() {
                    @Override public boolean isReady() { return true; }
                    @Override public void setWriteListener(WriteListener listener) { }
                    @Override public void write(int b) throws IOException { throw new IOException("client gone"); }
                };
            }
        };
    }
}
