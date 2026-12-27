package nuri.business.service.log;

import com.querydsl.core.types.Predicate;
import nuri.business.domain.log.SensitiveAuditLog;
import nuri.business.domain.log.SensitiveAuditLogRepository;
import nuri.business.security.authorization.PermissionCodes;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;
import tools.jackson.databind.json.JsonMapper;

import java.math.BigInteger;
import java.time.LocalDateTime;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;

/** 감사 원장 열람(2026-10-01 결정 19). */
class SensitiveAuditQueryServiceTest {

    private final SensitiveAuditLogRepository repository = mock(SensitiveAuditLogRepository.class);
    private final SensitiveAuditQueryService service =
            new SensitiveAuditQueryService(repository, JsonMapper.builder().build());

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private static void signIn(String... permissions) {
        CustomUserDetails principal = CustomUserDetails.builder().userId("auditor").esntlId("AUDITOR").userNm("감사자")
                .password("x").enabled(true).lockAt("N").permissions(List.of(permissions))
                .authorizationVersion(PermissionCodes.CATALOG_VERSION).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private static SensitiveAuditLog row(String snapshot) {
        SensitiveAuditLog row = SensitiveAuditLog.create("req-1", "COMMITTED", "ADMIN_PASSWORD_RESET", snapshot,
                "admin", LocalDateTime.of(2026, 10, 1, 9, 0));
        ReflectionTestUtils.setField(row, "logSn", BigInteger.valueOf(7));
        return row;
    }

    @Test
    @DisplayName("ADT_LOG_READ 가 없으면 원장을 읽지 못한다 — 다른 관리 권한으로 넓어지지 않는다")
    void requiresDedicatedPermission() {
        signIn("SYS_LOG_READ", "PRIVACY_READ");
        assertThatThrownBy(() -> service.search(null, null, null, null, null, 0, 20, Sort.unsorted())).isInstanceOf(BusinessException.class);
        verifyNoInteractions(repository);
    }

    @Test
    @DisplayName("원장 행은 대상·접속 IP·결과 상태를 풀어 싣고, 읽지 못하는 내용은 빈 값으로 둔다")
    void projectsSnapshotFields() {
        signIn("ADT_LOG_READ");
        Page<SensitiveAuditLog> page = new PageImpl<>(List.of(
                row("{\"version\":1,\"actorEsntlId\":\"A\",\"clientIp\":\"10.0.0.1\",\"targetId\":\"USR_1\",\"description\":\"민감 작업\",\"httpStatus\":200}"),
                row("not-json")));
        given(repository.findAll(any(Predicate.class), any(Pageable.class))).willReturn(page);

        var entries = service.search("admin", "ADMIN_PASSWORD_RESET", null, "2026-10-01", "2026-10-01", 0, 20, Sort.unsorted()).getContent();

        assertThat(entries.get(0).targetId()).isEqualTo("USR_1");
        assertThat(entries.get(0).clientIp()).isEqualTo("10.0.0.1");
        assertThat(entries.get(0).httpStatus()).isEqualTo(200);
        assertThat(entries.get(0).id()).isEqualTo("7");
        assertThat(entries.get(1).targetId()).isNull();
        assertThat(entries.get(1).operation()).isEqualTo("ADMIN_PASSWORD_RESET");
    }

    @Test
    @DisplayName("기간은 시작·종료를 함께 주어야 하고 역순이면 400 이다 — 조용히 전체를 보여 주지 않는다")
    void rejectsHalfOrReversedPeriods() {
        signIn("ADT_LOG_READ");
        assertThatThrownBy(() -> service.search(null, null, null, "2026-10-01", null, 0, 20, Sort.unsorted())).isInstanceOf(BusinessException.class);
        assertThatThrownBy(() -> service.search(null, null, null, "2026-10-02", "2026-10-01", 0, 20, Sort.unsorted())).isInstanceOf(BusinessException.class);
        assertThatThrownBy(() -> service.search(null, null, null, "bad-date", "2026-10-01", 0, 20, Sort.unsorted()))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("fromDate")
                .hasMessageNotContaining("searchKeywordFrom");
        assertThatThrownBy(() -> service.search(null, null, null, "2026-10-01", "bad-date", 0, 20, Sort.unsorted()))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("toDate")
                .hasMessageNotContaining("searchKeywordTo");
        assertThatThrownBy(() -> service.search(null, null, null, null, null, 0, 101, Sort.unsorted())).isInstanceOf(BusinessException.class);
        verifyNoInteractions(repository);
    }

    @Test
    @DisplayName("[2026-10-20] 내보내기는 목록과 같은 조건으로 세고, 상한 판정을 지난 뒤에만 전량을 최신순으로 읽는다")
    void exportCountsBeforeReadingWithTheListCondition() {
        signIn("ADT_LOG_READ");
        given(repository.count(any(Predicate.class))).willReturn(2L);
        given(repository.findAll(any(Predicate.class), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(row("{\"version\":1,\"description\":\"민감 작업\"}"))));
        var judged = new java.util.ArrayList<Integer>();

        var rows = service.exportEntries("admin", "ADMIN_PASSWORD_RESET", "COMMITTED", "2026-10-01", "2026-10-01",
                SensitiveAuditQueryService.DEFAULT_MAX_EXPORT_ROWS, judged::add);

        assertThat(judged).containsExactly(2, 1);
        assertThat(rows).singleElement().satisfies(entry -> {
            assertThat(entry.operation()).isEqualTo("ADMIN_PASSWORD_RESET");
            assertThat(entry.description()).isEqualTo("민감 작업");
        });
        // 목록과 같은 조건 — 행위자·작업 이름·단계·기간이 모두 실린 술어로 세고 페이지 상한으로 읽는다.
        var counted = org.mockito.ArgumentCaptor.forClass(Predicate.class);
        org.mockito.Mockito.verify(repository).count(counted.capture());
        assertThat(counted.getValue().toString()).contains("frstRgtrId").contains("jobNm").contains("prcsSttsNm").contains("adtDt");
        var pageable = org.mockito.ArgumentCaptor.forClass(Pageable.class);
        org.mockito.Mockito.verify(repository).findAll(any(Predicate.class), pageable.capture());
        assertThat(pageable.getValue().getPageSize()).isEqualTo(SensitiveAuditQueryService.DEFAULT_MAX_EXPORT_ROWS + 1);
        assertThat(pageable.getValue().getSort().getOrderFor("logSn")).isNotNull()
                .satisfies(order -> assertThat(order.isDescending()).isTrue());
    }

    @Test
    @DisplayName("내보내기 TOCTOU - count 가 상한 이하라도 조회 시점에 상한을 초과하면 페이지 상한+1 만 읽고 거부한다")
    void exportRejectsToctouGrowthAfterInitialCount() {
        signIn("ADT_LOG_READ");
        given(repository.count(any(Predicate.class))).willReturn(2L);
        given(repository.findAll(any(Predicate.class), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(
                        row("{\"version\":1}"), row("{\"version\":1}"), row("{\"version\":1}"))));

        assertThatThrownBy(() -> service.exportEntries(null, null, null, null, null, 2, total -> {
            if (total > 2) throw new BusinessException(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        })).isInstanceOf(BusinessException.class);
        var pageable = org.mockito.ArgumentCaptor.forClass(Pageable.class);
        org.mockito.Mockito.verify(repository).findAll(any(Predicate.class), pageable.capture());
        assertThat(pageable.getValue().getPageSize()).isEqualTo(3);
    }

    @Test
    @DisplayName("[2026-10-20] 상한을 넘으면 전량을 읽지 않는다 — 상한 판정이 실패하면 조회 없이 끝난다")
    void exportOverCapNeverReadsRows() {
        signIn("ADT_LOG_READ");
        given(repository.count(any(Predicate.class))).willReturn(100_001L);

        assertThatThrownBy(() -> service.exportEntries(null, null, null, null, null,
                SensitiveAuditQueryService.DEFAULT_MAX_EXPORT_ROWS, total -> {
            if (total > 100_000) throw new BusinessException(nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);
        })).isInstanceOf(BusinessException.class);
        org.mockito.Mockito.verify(repository, org.mockito.Mockito.never())
                .findAll(any(Predicate.class), any(Pageable.class));
    }

    @Test
    @DisplayName("[2026-10-20] 내보내기·작업 종류도 ADT_LOG_READ 하나다 — 다른 로그 권한으로 넓어지지 않고, 잘못된 조건은 목록과 같이 400 이다")
    void exportAndOperationsShareTheDedicatedPermission() {
        signIn("SYS_LOG_READ", "PRIVACY_EXPORT");
        assertThatThrownBy(() -> service.exportEntries(null, null, null, null, null,
                SensitiveAuditQueryService.DEFAULT_MAX_EXPORT_ROWS, total -> { })).isInstanceOf(BusinessException.class);
        assertThatThrownBy(service::operations).isInstanceOf(BusinessException.class);
        verifyNoInteractions(repository);

        signIn("ADT_LOG_READ");
        assertThatThrownBy(() -> service.exportEntries(null, null, null, "2026-10-01", null,
                SensitiveAuditQueryService.DEFAULT_MAX_EXPORT_ROWS, total -> { }))
                .isInstanceOf(BusinessException.class);
        assertThatThrownBy(() -> service.exportEntries("a".repeat(21), null, null, null, null,
                SensitiveAuditQueryService.DEFAULT_MAX_EXPORT_ROWS, total -> { }))
                .isInstanceOf(BusinessException.class);
        verifyNoInteractions(repository);
    }

    @Test
    @DisplayName("[2026-10-20] 작업 종류는 원장에 남은 작업 이름을 그대로 돌려준다")
    void operationsComeFromTheLedger() {
        signIn("ADT_LOG_READ");
        given(repository.findDistinctOperations()).willReturn(List.of("ADMIN_PASSWORD_RESET", "AuditJournalApiController#getAuditJournal"));

        assertThat(service.operations()).containsExactly("ADMIN_PASSWORD_RESET", "AuditJournalApiController#getAuditJournal");
    }

    @Test
    @DisplayName("허용된 단계는 목록·내보내기 술어에 반영되고 허용 목록 밖의 단계는 400 으로 거부한다")
    void validatesAndAppliesStageFilter() {
        signIn("ADT_LOG_READ");
        given(repository.findAll(any(Predicate.class), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(row("{\"version\":1}"))));
        given(repository.count(any(Predicate.class))).willReturn(1L);

        service.search(null, null, "  PREPARED  ", null, null, 0, 20, Sort.unsorted());
        var searchPredicate = org.mockito.ArgumentCaptor.forClass(Predicate.class);
        org.mockito.Mockito.verify(repository).findAll(searchPredicate.capture(), any(Pageable.class));
        assertThat(searchPredicate.getValue().toString()).contains("prcsSttsNm = PREPARED");

        service.exportEntries(null, null, "FAILED", null, null,
                SensitiveAuditQueryService.DEFAULT_MAX_EXPORT_ROWS, total -> { });
        var exportPredicate = org.mockito.ArgumentCaptor.forClass(Predicate.class);
        org.mockito.Mockito.verify(repository).count(exportPredicate.capture());
        assertThat(exportPredicate.getValue().toString()).contains("prcsSttsNm = FAILED");

        org.mockito.Mockito.clearInvocations(repository);
        assertThatThrownBy(() -> service.search(null, null, "UNKNOWN", null, null, 0, 20, Sort.unsorted()))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("처리 단계");
        assertThatThrownBy(() -> service.search(null, null, "committed", null, null, 0, 20, Sort.unsorted()))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("처리 단계");
        assertThatThrownBy(() -> service.exportEntries(null, null, "UNKNOWN", null, null,
                SensitiveAuditQueryService.DEFAULT_MAX_EXPORT_ROWS, total -> { }))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("처리 단계");
        verifyNoInteractions(repository);
    }

    @Test
    @DisplayName("일시 정렬에는 같은 방향의 logSn 동률 보조키를 붙이고, 비정렬은 logSn 내림차순을 사용한다")
    void resolvesDeterministicSortOrders() {
        signIn("ADT_LOG_READ");
        given(repository.findAll(any(Predicate.class), any(Pageable.class)))
                .willReturn(new PageImpl<>(List.of(row("{\"version\":1}"))));

        service.search(null, null, null, null, null, 0, 20, Sort.by(Sort.Direction.ASC, "adtDt"));
        service.search(null, null, null, null, null, 0, 20, Sort.by(Sort.Direction.ASC, "logSn"));
        service.search(null, null, null, null, null, 0, 20, Sort.unsorted());

        var pageables = org.mockito.ArgumentCaptor.forClass(Pageable.class);
        org.mockito.Mockito.verify(repository, org.mockito.Mockito.times(3)).findAll(any(Predicate.class), pageables.capture());
        assertThat(pageables.getAllValues().get(0).getSort().toList()).containsExactly(
                Sort.Order.asc("adtDt"), Sort.Order.asc("logSn"));
        assertThat(pageables.getAllValues().get(1).getSort().toList()).containsExactly(Sort.Order.asc("logSn"));
        assertThat(pageables.getAllValues().get(2).getSort().toList()).containsExactly(Sort.Order.desc("logSn"));
    }
}
