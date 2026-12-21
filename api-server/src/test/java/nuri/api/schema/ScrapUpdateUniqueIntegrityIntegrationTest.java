package nuri.api.schema;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.UUID;
import nuri.business.domain.scrap.Scrap;
import nuri.business.domain.scrap.ScrapRepository;
import nuri.business.service.scrap.ScrapService;
import nuri.business.service.scrap.dto.ScrapDto;
import nuri.business.service.scrap.dto.ScrapMapper;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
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
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;

/** Real PostgreSQL verification of ScrapService.updateScrap against uk_tb_bbs_scrap_frst_rgtr_id_scrap_url. */
@Tag("schema-validation")
@SpringBootTest(properties = "nuri.durable-work.enabled=false")
@Import(AuthorizationSchemaRehearsalTestConfiguration.class)
@ActiveProfiles({"test", "tc"})
class ScrapUpdateUniqueIntegrityIntegrationTest {

    @Autowired private ScrapService scrapService;
    @Autowired private ScrapRepository scrapRepository;
    @Autowired private ScrapMapper scrapMapper;
    @Autowired private JdbcTemplate jdbcTemplate;

    private String owner;
    private String suffix;

    @BeforeEach
    void setUp() {
        suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        owner = "scrp_" + suffix;
        CustomUserDetails principal = CustomUserDetails.builder()
                .userId(owner).esntlId("ESNTL_" + owner).userNm("Scrap Owner").password("x")
                .groups(List.of("ROLE_USER")).permissions(List.of("SCRAP_CREATE", "SCRAP_UPDATE", "SCRAP_READ"))
                .enabled(true).lockAt("N")
                .authorizationVersion(nuri.business.security.authorization.PermissionCodes.CATALOG_VERSION)
                .build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
        jdbcTemplate.update("DELETE FROM tb_bbs_scrap WHERE frst_rgtr_id = ?", owner);
    }

    @Test
    void updateIntoInactiveSameUrlFlushesDeleteBeforeUpdateAndRejectsUseYnN() {
        String urlA = "https://a-" + suffix + ".example.com";
        String urlB = "https://b-" + suffix + ".example.com";
        Long activeId = scrapService.createScrap(owner, ScrapDto.builder()
                .scrapNm("활성 A").scrapUrl(urlA).useYn("Y").build());
        Long inactiveId = scrapService.createScrap(owner, ScrapDto.builder()
                .scrapNm("비가시 B").scrapUrl(urlB).useYn("Y").build());
        jdbcTemplate.update("UPDATE tb_bbs_scrap SET use_yn = 'N' WHERE scrap_sn = ?", inactiveId);

        Scrap current = scrapRepository.findById(activeId).orElseThrow();
        String token = scrapMapper.toDto(current).getEditToken();

        assertThatThrownBy(() -> scrapService.updateScrap(activeId, owner, ScrapDto.builder()
                .editToken(token).scrapNm("삭제 우회").scrapUrl(urlA).useYn("N").build()))
                .isInstanceOf(BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.INVALID_INPUT_VALUE);

        scrapService.updateScrap(activeId, owner, ScrapDto.builder()
                .editToken(token).scrapNm("변경된 B").scrapUrl(urlB).useYn("Y").build());

        assertThat(scrapRepository.findById(inactiveId)).isEmpty();
        Scrap updated = scrapRepository.findById(activeId).orElseThrow();
        assertThat(updated.getScrapUrl()).isEqualTo(urlB);
        assertThat(updated.getUseYn()).isEqualTo("Y");
    }

    @Test
    void conditionalDeleteDoesNotRemoveRevivedActiveRowAndConcurrentRacePreservesData() throws Exception {
        String urlA = "https://race-a-" + suffix + ".example.com";
        String urlB = "https://race-b-" + suffix + ".example.com";
        Long activeId = scrapService.createScrap(owner, ScrapDto.builder()
                .scrapNm("활성 A").scrapUrl(urlA).useYn("Y").build());
        Long revivedId = scrapService.createScrap(owner, ScrapDto.builder()
                .scrapNm("복원 대상 B").scrapUrl(urlB).useYn("Y").build());
        // 다른 트랜잭션에서 복원되어 use_yn='Y' 인 행은 조건부 삭제가 0건을 돌려주고 보존한다.
        int deletedActive = new org.springframework.transaction.support.TransactionTemplate(txManager)
                .execute(s -> scrapRepository.deleteInactiveByIdAndOwnerAndUrl(revivedId, owner, urlB));
        assertThat(deletedActive).isZero();
        assertThat(scrapRepository.findById(revivedId)).isPresent();
        assertThat(scrapRepository.findById(revivedId).orElseThrow().getUseYn()).isEqualTo("Y");

        // 동시 POST 복원 vs PUT 수정 경합: 비활성 B가 어느 한쪽에서 사라지더라도 B URL의 활성 행이 둘 다 증발하지 않는다.
        jdbcTemplate.update("UPDATE tb_bbs_scrap SET use_yn = 'N' WHERE scrap_sn = ?", revivedId);
        Scrap current = scrapRepository.findById(activeId).orElseThrow();
        String token = scrapMapper.toDto(current).getEditToken();
        var auth = SecurityContextHolder.getContext().getAuthentication();
        var gate = new java.util.concurrent.CountDownLatch(1);
        var ready = new java.util.concurrent.CountDownLatch(2);
        try (var pool = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var putTask = pool.submit(() -> {
                SecurityContextHolder.getContext().setAuthentication(auth);
                try {
                    ready.countDown();
                    gate.await(10, java.util.concurrent.TimeUnit.SECONDS);
                    scrapService.updateScrap(activeId, owner, ScrapDto.builder()
                            .editToken(token).scrapNm("PUT 이동").scrapUrl(urlB).useYn("Y").build());
                    return "put-ok:" + activeId;
                } catch (BusinessException ex) {
                    return "put-" + ex.getErrorCode().getCode();
                } catch (org.springframework.dao.ConcurrencyFailureException ex) {
                    // HTTP 계층(GlobalExceptionHandler)에서 409 CONCURRENT_MODIFICATION 으로 변환되는 정상 경합 패배.
                    return "put-conflict";
                } catch (org.springframework.dao.DataIntegrityViolationException ex) {
                    return "put-dup";
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });
            var postTask = pool.submit(() -> {
                SecurityContextHolder.getContext().setAuthentication(auth);
                try {
                    ready.countDown();
                    gate.await(10, java.util.concurrent.TimeUnit.SECONDS);
                    Long createdId = scrapService.createScrap(owner, ScrapDto.builder()
                            .scrapNm("POST 복원").scrapUrl(urlB).useYn("Y").build());
                    return "post-ok:" + createdId;
                } catch (BusinessException ex) {
                    return "post-" + ex.getErrorCode().getCode();
                } catch (org.springframework.dao.ConcurrencyFailureException ex) {
                    // putTask 가 비활성 행을 먼저 삭제한 직후 flush 하면 OptimisticLocking(0행 갱신) 예외가 발생한다.
                    // HTTP 계층(GlobalExceptionHandler)에서는 409 CONCURRENT_MODIFICATION 으로 변환되는 정상 경합 패배다.
                    return "post-conflict";
                } catch (org.springframework.dao.DataIntegrityViolationException ex) {
                    return "post-dup";
                } finally {
                    SecurityContextHolder.clearContext();
                }
            });
            assertThat(ready.await(10, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            gate.countDown();
            String r1 = putTask.get(30, java.util.concurrent.TimeUnit.SECONDS);
            String r2 = postTask.get(30, java.util.concurrent.TimeUnit.SECONDS);
            List<String> winners = List.of(r1, r2).stream()
                    .filter(r -> r.startsWith("put-ok:") || r.startsWith("post-ok:"))
                    .toList();
            assertThat(winners).as("결과=%s,%s", r1, r2).hasSize(1);
            String winner = winners.getFirst();
            List<Scrap> afterRace = scrapRepository.findByFrstRgtrIdAndScrapUrlOrderByScrapSnAsc(owner, urlB);
            assertThat(afterRace).hasSize(1);
            assertThat(afterRace.getFirst().getUseYn()).isEqualTo("Y");
            if (winner.startsWith("put-ok:")) {
                assertThat(afterRace.getFirst().getScrapSn()).isEqualTo(activeId);
            } else {
                assertThat(afterRace.getFirst().getScrapSn()).isEqualTo(revivedId);
                assertThat(winner).isEqualTo("post-ok:" + revivedId);
            }
        }
    }

    @Autowired private org.springframework.transaction.PlatformTransactionManager txManager;
}
