package nuri.api.schema;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.UUID;
import nuri.business.service.help.chat.HelpChatService;
import nuri.business.service.help.chat.dto.HelpChatRequest;
import nuri.business.service.help.chat.dto.HelpChatResponse;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.ratelimit.JdbcUserRateLimitStore;
import nuri.foundation.core.ratelimit.UserRateLimitStore;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;

/**
 * Real PostgreSQL verification that {@link HelpChatService#ask} ({@code Propagation.NOT_SUPPORTED})
 * writes and enforces quota through {@link JdbcUserRateLimitStore} without a read-only tx conflict.
 */
@Tag("schema-validation")
@SpringBootTest(properties = {
        "nuri.durable-work.enabled=false",
        "nuri.rate-limit.store=database",
        "nuri.help.chat.rate-limit.requests-per-hour=2",
        "nuri.help.chat.llm.api-key="
})
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class HelpChatRateLimitIntegrationTest {

    private static final String HELP_CHAT_NAMESPACE = "help_chat";

    @Autowired private HelpChatService helpChatService;
    @Autowired private UserRateLimitStore rateLimitStore;
    @Autowired private JdbcTemplate jdbcTemplate;

    private String actorKey;

    @BeforeEach
    void setUp() {
        actorKey = "hc-rl-" + UUID.randomUUID();
        CustomUserDetails user = CustomUserDetails.builder()
                .userId(actorKey)
                .esntlId(actorKey)
                .enabled(true)
                .permissions(List.of())
                .groups(List.of("ROLE_USER"))
                .build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(
                        user, null, List.of(new SimpleGrantedAuthority("ROLE_USER"))));
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
        jdbcTemplate.update(
                "DELETE FROM tb_sys_rate_lmt WHERE mng_no = ?",
                JdbcUserRateLimitStore.storageKey(actorKey, 50));
    }

    @Test
    void enforcesDatabaseRateLimitAcrossHelpChatAskWithoutReadOnlyTxConflict() {
        assertThat(rateLimitStore).isInstanceOf(JdbcUserRateLimitStore.class);

        HelpChatRequest request = new HelpChatRequest("비밀번호 변경 방법", "/my-info", null);
        HelpChatResponse first = helpChatService.ask(request);
        HelpChatResponse second = helpChatService.ask(request);

        assertThat(first.mode()).isEqualTo("RETRIEVAL_ONLY");
        assertThat(first.citations()).isNotEmpty();
        assertThat(second.mode()).isEqualTo("RETRIEVAL_ONLY");
        assertThat(second.citations()).isNotEmpty();

        String nsKey = JdbcUserRateLimitStore.storageKey(HELP_CHAT_NAMESPACE, 100);
        String actorStorageKey = JdbcUserRateLimitStore.storageKey(actorKey, 50);
        Long count = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM tb_sys_rate_lmt WHERE se_nm = ? AND mng_no = ?",
                Long.class,
                nsKey,
                actorStorageKey);
        assertThat(count).isEqualTo(2L);

        assertThatThrownBy(() -> helpChatService.ask(request))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.TOO_MANY_REQUESTS);

        Long countAfterRejection = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM tb_sys_rate_lmt WHERE se_nm = ? AND mng_no = ?",
                Long.class,
                nsKey,
                actorStorageKey);
        assertThat(countAfterRejection).isEqualTo(2L);
    }
}
