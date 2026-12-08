package nuri.performance;

import nuri.api.controller.UserApiController;
import nuri.api.interceptor.OperationalAuditInterceptor;
import nuri.foundation.core.exception.GlobalExceptionHandler;
import nuri.business.service.user.UserService;
import nuri.business.service.user.dto.UserDto;
import nuri.business.service.user.dto.UserResponse;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/**
 * 컨트롤러 동시 호출 스모크(Standalone MockMvc) — 부하 시험이 아니다.
 *
 * <p>서비스는 목이고 DB·보안 체인·실제 네트워크가 없어 성능 회귀를 잡지 못한다. 여러 스레드가 같은 컨트롤러를 동시에 불러도
 * 응답 계약이 깨지지 않는지만 본다. 실제 부하·응답 시간 측정은 주간 k6 워크플로(.github/workflows/load-test.yml)와
 * 데이터 규모 실측(docs/04-operations/data-volume-measurements.md)이 맡는다.
 */
@org.junit.jupiter.api.DisplayName("컨트롤러 동시 호출 스모크(목 서비스 — 부하 시험 아님)")
class LoadTest {

  private MockMvc mockMvc;
  private UserService userService;
  private OperationalAuditInterceptor operationalAuditInterceptor;
  private ExecutorService executorService;
  private UserDto defaultUser;

  @BeforeEach
  void setUp() throws Exception {
    userService = mock(UserService.class);
    operationalAuditInterceptor = mock(OperationalAuditInterceptor.class);
    when(operationalAuditInterceptor.preHandle(any(), any(), any())).thenReturn(true);

    mockMvc = MockMvcBuilders.standaloneSetup(new UserApiController(userService))
        .addInterceptors(operationalAuditInterceptor)
        .setControllerAdvice(new GlobalExceptionHandler())
        .build();

    executorService = Executors.newFixedThreadPool(20);
    defaultUser = UserDto.builder()
        .userId("perfUser")
        .userNm("성능테스트사용자")
        .esntlId("USR001")
        .build();

    when(userService.getUserById(anyString())).thenReturn(defaultUser);

    Page<UserDto> page = new PageImpl<>(
        List.of(defaultUser), PageRequest.of(0, 10), 1
    );
    when(userService.getPagedUserList(any(), any(), any())).thenReturn(page);
    when(userService.signup(any())).thenReturn(new UserResponse("newUser", "신규사용자", "USER"));

  }

  @AfterEach
  void tearDown() {
    if (executorService != null && !executorService.isShutdown()) {
      executorService.shutdown();
    }
  }

  @Test
  @DisplayName("사용자 목록 조회 부하 테스트 - 100 동시 요청")
  void loadTest_getUserList_100ConcurrentRequests() throws Exception {
    int numberOfRequests = 100;
    CountDownLatch latch = new CountDownLatch(numberOfRequests);
    List<Future<Boolean>> futures = new ArrayList<>();

    for (int i = 0; i < numberOfRequests; i++) {
      Future<Boolean> future = executorService.submit(() -> {
        try {
          mockMvc.perform(get("/api/v1/users/me")
              .contentType(MediaType.APPLICATION_JSON))
              .andExpect(status().isOk())
              .andExpect(jsonPath("$.success").value(true));
          return true;
        } catch (Exception e) {
          return false;
        } finally {
          latch.countDown();
        }
      });
      futures.add(future);
    }

    latch.await(30, TimeUnit.SECONDS);


    long successfulRequests = futures.stream()
        .map(f -> { try { return f.get(1, TimeUnit.SECONDS); } catch (Exception e) { return false; } })
        .filter(b -> b)
        .count();

    assertThat(successfulRequests).isGreaterThanOrEqualTo((long) (numberOfRequests * 0.95));
  }

  @Test
  @DisplayName("사용자 회원가입 부하 테스트 - 50 동시 요청")
  void loadTest_userSignup_50ConcurrentRequests() throws Exception {
    int numberOfRequests = 50;
    CountDownLatch latch = new CountDownLatch(numberOfRequests);
    List<Future<Boolean>> futures = new ArrayList<>();

    for (int i = 0; i < numberOfRequests; i++) {
      final int requestId = i;
      Future<Boolean> future = executorService.submit(() -> {
        try {
          String requestBody = """
              {
                "userId": "loadTestUser%d",
                "pswd": "Password123!",
                "userNm": "부하테스트 사용자 %d",
                "pswdHint": "hint",
                "pswdCrans": "answer",
                "role": "USER"
              }
              """.formatted(requestId, requestId);

          mockMvc.perform(post("/api/v1/users/signup")
              .contentType(MediaType.APPLICATION_JSON)
              .content(requestBody))
              .andExpect(status().isCreated())
              .andExpect(jsonPath("$.success").value(true));
          return true;
        } catch (Exception e) {
          return false;
        } finally {
          latch.countDown();
        }
      });
      futures.add(future);
    }

    latch.await(30, TimeUnit.SECONDS);
    long successfulRequests = futures.stream().map(f -> {
      try { return f.get(1, TimeUnit.SECONDS); } catch (Exception e) { return false; }
    }).filter(b -> b).count();

    assertThat(successfulRequests).isGreaterThanOrEqualTo((long) (numberOfRequests * 0.90));
  }
}
