package nuri.business.service.file;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentMatchers;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;

import java.sql.ResultSet;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.function.Function;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * 🔒 참조원 조회 SQL 조립 검증 — {@link JdbcAttachmentReferenceResolver}.
 *
 * <p>[왜 SQL 을 검증하나] 이 클래스는 첨부 인가의 <b>사실 수집기</b>다. 여기서 조립하는 술어와
 * 파라미터 바인딩이 어긋나면 판정 자체가 틀리는데, 그 오류는 <b>조용하다</b> — SQL 은 여전히
 * 실행되고 결과만 달라진다. 특히 파라미터 순서는 SELECT 절의 {@code ?} 가 WHERE 절보다 앞서기
 * 때문에 직관과 반대라, 실수하면 "남의 loginId 로 소유권을 판정" 하는 형태가 될 수 있다.
 *
 * <p>실 DB 없이 검증한다 — {@link JdbcTemplate} 을 목으로 두고 조립된 SQL 문자열과 바인딩
 * 파라미터를 그대로 포착한다. DB 를 띄워야만 도는 검증은 결국 돌지 않는다.
 */
@DisplayName("JdbcAttachmentReferenceResolver — 참조원 조회 SQL 조립")
class JdbcAttachmentReferenceResolverTest {

    private static final Long ATCH_FILE_SN = 101L;
    private static final String LOGIN_ID = "webmaster";
    private static final String ESNTL_ID = "USR_0000000000000001";

    private record SourceCounts(long refCnt, long sharedCnt, long ownerCnt, long readerCnt) {
        private static final SourceCounts NONE = new SourceCounts(0, 0, 0);

        SourceCounts(long refCnt, long sharedCnt, long ownerCnt) {
            this(refCnt, sharedCnt, ownerCnt, 0);
        }
    }

    /** 조립된 SQL 과 파라미터를 포착하면서, 지정한 카운트를 돌려주는 목 JdbcTemplate. */
    private static final class CapturingJdbc {
        final JdbcTemplate template = mock(JdbcTemplate.class);
        final List<String> sqls = new ArrayList<>();
        final List<Object[]> params = new ArrayList<>();
        LocalDate popupStart = LocalDate.of(2000, 1, 1);
        LocalDate popupEnd = LocalDate.of(2999, 12, 31);

        CapturingJdbc(long refCnt, long sharedCnt, long ownerCnt) {
            this(source -> new SourceCounts(refCnt, sharedCnt, ownerCnt));
        }

        CapturingJdbc(Function<AttachmentSource, SourceCounts> countsBySource) {
            when(template.query(anyString(),ArgumentMatchers.<RowMapper<Object>>any(),any(Object[].class)))
                    .thenAnswer(invocation -> {
                        sqls.add(invocation.getArgument(0));
                        Object[] all=invocation.getArguments();
                        params.add(java.util.Arrays.copyOfRange(all,2,all.length));
                        AttachmentSource source = sourceForSql(invocation.getArgument(0));
                        var counts=countsBySource.apply(source);
                        if (counts.refCnt()==0) return List.of();
                        ResultSet rs=mock(ResultSet.class);
                        when(rs.getString("frst_rgtr_id")).thenReturn(counts.ownerCnt()>0?LOGIN_ID:"other");
                        when(rs.getString("user_id")).thenReturn(counts.ownerCnt()>0?ESNTL_ID:"other-id");
                        when(rs.getString("scrt_yn")).thenReturn(counts.sharedCnt()>0?"N":"Y");
                        when(rs.getString("master_id")).thenReturn("BOARD");
                        when(rs.getString("post_use_yn")).thenReturn("Y");
                        when(rs.getString("master_use_yn")).thenReturn("Y");
                        when(rs.getString("schdl_se_cd")).thenReturn(counts.sharedCnt()>0?"1":"2");
                        when(rs.getString("schdl_dept_id")).thenReturn("DEPT1");
                        when(rs.getString("ognz_id")).thenReturn("DEPT1");
                        when(rs.getBoolean("published")).thenReturn(counts.sharedCnt()>0);
                        when(rs.getString("pic_id")).thenReturn(counts.ownerCnt()>0?ESNTL_ID:"other-id");
                        // [V2_151] 약식결재 문서·차수 이력·임시저장: 기안자(esntlId)가 소유, 결재선·참조·대결은 열람 전용 당사자다.
                        when(rs.getString("aplcnt_id")).thenReturn(counts.ownerCnt()>0?ESNTL_ID:"other-id");
                        when(rs.getInt("line_flag")).thenReturn(counts.readerCnt()>0?1:0);
                        when(rs.getString("dept_id")).thenReturn(counts.sharedCnt()>0?"DEPT1":"DEPT2");
                        when(rs.getString("rflt_yn")).thenReturn(counts.sharedCnt()>0?"Y":"N");
                        when(rs.getString("ntce_yn")).thenReturn(counts.sharedCnt()>0?"Y":"N");
                when(rs.getObject("ntce_bgnde", LocalDate.class)).thenReturn(popupStart);
                when(rs.getObject("ntce_endde", LocalDate.class)).thenReturn(popupEnd);
                        RowMapper<?> mapper=invocation.getArgument(1);
                        return List.of(mapper.mapRow(rs,0));
                    });
            when(template.queryForObject(anyString(), ArgumentMatchers.<RowMapper<Object>>any(), any(Object[].class)))
                    .thenAnswer(invocation -> {
                        sqls.add(invocation.getArgument(0));
                        AttachmentSource source = sourceForSql(invocation.getArgument(0));
                        SourceCounts counts = countsBySource.apply(source);
                        RowMapper<?> mapper = invocation.getArgument(1);
                        // Mockito 는 varargs 를 위치 인자로 평탄화한다 — getArgument(2) 는 배열이 아니라
                        // 첫 번째 가변인자다. 개수가 참조원마다 다르므로 원본 배열에서 잘라 낸다.
                        Object[] all = invocation.getArguments();
                        params.add(java.util.Arrays.copyOfRange(all, 2, all.length));
                        ResultSet rs = mock(ResultSet.class);
                        when(rs.getLong("ref_cnt")).thenReturn(counts.refCnt());
                        when(rs.getLong("shared_cnt")).thenReturn(counts.sharedCnt());
                        when(rs.getLong("owner_cnt")).thenReturn(counts.ownerCnt());
                        when(rs.getLong("reader_cnt")).thenReturn(counts.readerCnt());
                        return mapper.mapRow(rs, 1);
                    });
        }

        JdbcAttachmentReferenceResolver resolver() {
            return JdbcAttachmentReferenceResolverTest.resolver(template);
        }

        String sqlFor(AttachmentSource source) {
            return sqls.stream().filter(s -> s.contains(" FROM " + source.table() + " ")).findFirst()
                    .orElseThrow(() -> new AssertionError("해당 참조원 조회가 발생하지 않았다: " + source));
        }

        Object[] paramsFor(AttachmentSource source) {
            for (int i = 0; i < sqls.size(); i++) {
                if (sqls.get(i).contains(" FROM " + source.table() + " ")) {
                    return params.get(i);
                }
            }
            throw new AssertionError("해당 참조원 조회가 발생하지 않았다: " + source);
        }
    }

    @Test
    @DisplayName("파생 로그(DERIVED)는 조회조차 하지 않는다 — 접근권을 만들지 않으므로 비용도 들이지 않는다")
    void derivedSourceIsNeverQueried() {
        CapturingJdbc jdbc = new CapturingJdbc(0, 0, 0);

        jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(jdbc.sqls)
                .as("DERIVED 참조원을 조회하면 '다운로드 이력이 곧 열람 권한' 이라는 잘못된 축이 생긴다")
                .noneMatch(sql -> sql.contains(AttachmentSource.DATA_USE_STATS.table()));
        // 나머지 참조원은 전부 조회된다.
        assertThat(jdbc.sqls).hasSize(AttachmentSource.values().length - 1);
    }

    @Test
    @DisplayName("파라미터는 SELECT 절(소유 술어) → WHERE 절(atchFileSn) 순으로 바인딩된다")
    void ownerParametersAreBoundBeforeTheAttachmentId() {
        CapturingJdbc jdbc = new CapturingJdbc(0, 0, 0);

        jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        // BOARD는 원본 행을 읽고 커뮤니티 및 두 소유 축을 Java에서 비교한다.
        assertThat(jdbc.paramsFor(AttachmentSource.BOARD))
                .as("순서가 어긋나면 남의 식별자로 소유권을 판정하게 된다")
                .containsExactly(ATCH_FILE_SN);
        assertThat(jdbc.paramsFor(AttachmentSource.SCHEDULE)).containsExactly(LOGIN_ID, ESNTL_ID, ATCH_FILE_SN);

        // NOTE: esntlId 2개(발신·수신 EXISTS) + atchFileSn. 등록자 축은 사본을 지워도 남아 쓰지 않는다.
        assertThat(jdbc.paramsFor(AttachmentSource.NOTE))
                .containsExactly(ESNTL_ID, ESNTL_ID, ATCH_FILE_SN);

        // 두 축이 모두 있으면 OR 로 이어야 한다. 구분자가 빠지면 SQL 이 깨지고,
        // AND 로 바뀌면 '작성자이면서 동시에 esntlId 소유자' 라는 성립 불가 조건이 된다.
        assertThat(jdbc.sqlFor(AttachmentSource.BOARD))
                .contains("b.frst_rgtr_id,b.user_id", "m.cmnty_sn");
    }

    @Test
    @DisplayName("쪽지 참조 술어는 BIGINT 현대화 후 note_sn 연결을 사용한다")
    void noteOwnershipPredicateUsesModernizedForeignKey() {
        CapturingJdbc jdbc = new CapturingJdbc(0, 0, 0);

        jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(jdbc.sqlFor(AttachmentSource.NOTE))
                .contains("s.note_sn = tb_note_info.note_sn")
                .contains("r.note_sn = tb_note_info.note_sn")
                .doesNotContain("note_id");
    }

    @Test
    @DisplayName("공유 술어가 없는 개인 귀속 참조원은 SELECT 절에서 항상 거짓으로 조립된다")
    void personalSourcesCompileSharedPredicateToFalse() {
        CapturingJdbc jdbc = new CapturingJdbc(0, 0, 0);

        jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(jdbc.sqlFor(AttachmentSource.NOTE))
                .as("개인 귀속인데 공유 술어가 참이 되면 첨부가 전체 공개된다")
                .contains("WHEN 1 = 0 THEN 1");
        assertThat(jdbc.sqlFor(AttachmentSource.BOARD))
                .contains("scrt_yn");
    }

    @Test
    @DisplayName("인증 축이 없으면 소유 술어를 조립하지 않는다 — 바인딩 개수 불일치로 SQL 이 깨지지 않도록")
    void missingIdentityAxesProduceNoOwnerPredicate() {
        CapturingJdbc jdbc = new CapturingJdbc(0, 0, 0);

        jdbc.resolver().resolve(ATCH_FILE_SN, null, null);

        assertThat(jdbc.paramsFor(AttachmentSource.BOARD)).containsExactly(ATCH_FILE_SN);
        assertThat(jdbc.sqlFor(AttachmentSource.NOTE)).doesNotContain("tb_note_sndng");
        // 소유 술어가 비면 항상-거짓으로 채워야 한다. 비운 채로 두면 SQL 문법이 깨지고,
        // 참으로 채우면 미인증자에게 소유 근거가 서 버린다.
        assertThat(jdbc.sqlFor(AttachmentSource.NOTE))
                .contains("WHEN 1 = 0 THEN 1 ELSE 0 END AS owner_flag");
    }

    @Test
    @DisplayName("소유 근거가 하나라도 있으면 ownerGrant 로 집계된다")
    void ownerHitIsAggregated() {
        // 부서 업무의 담당자는 소유이면서 열람 대상이므로 소유만 세는 참조원으로 본다.
        AttachmentReferenceResolver.Grants grants = new CapturingJdbc(source -> source == AttachmentSource.DIARY
                ? new SourceCounts(1, 0, 1) : SourceCounts.NONE).resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(grants.ownerGrant()).isTrue();
        assertThat(grants.sharedGrant()).isFalse();
    }

    @Test
    @DisplayName("공유 근거가 하나라도 있으면 sharedGrant 로 집계된다")
    void sharedHitIsAggregated() {
        AttachmentReferenceResolver.Grants grants =
                new CapturingJdbc(1, 1, 0).resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(grants.sharedGrant()).isTrue();
        assertThat(grants.ownerGrant()).isFalse();
    }

    @Test
    @DisplayName("개인 귀속 참조원에 행이 있으면 personalReference 가 선다 — 관리자 우회 차단 근거")
    void personalReferenceIsFlaggedWhenRowsExist() {
        AttachmentReferenceResolver.Grants grants =
                new CapturingJdbc(1, 0, 0).resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(grants.personalReference()).isTrue();
    }

    @Test
    @DisplayName("공유 참조의 소유 근거는 개인 귀속 소유 근거로 승격되지 않는다")
    void sharedOwnerIsNotAggregatedAsPersonalOwner() {
        CapturingJdbc jdbc = new CapturingJdbc(source -> {
            if (source == AttachmentSource.BOARD) {
                return new SourceCounts(1, 1, 1);
            }
            if (source == AttachmentSource.NOTE) {
                return new SourceCounts(1, 0, 0);
            }
            return SourceCounts.NONE;
        });

        AttachmentReferenceResolver.Grants grants =
                jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(grants.ownerGrant()).isTrue();
        assertThat(grants.personalReference()).isTrue();
        assertThat(grants.personalOwnerGrant()).isFalse();
    }

    @Test
    @DisplayName("개인 귀속 참조의 당사자는 personalOwnerGrant 로 따로 집계된다")
    void personalOwnerIsAggregatedSeparately() {
        CapturingJdbc jdbc = new CapturingJdbc(source -> source == AttachmentSource.NOTE
                ? new SourceCounts(1, 0, 1)
                : SourceCounts.NONE);

        AttachmentReferenceResolver.Grants grants =
                jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(grants.ownerGrant()).isTrue();
        assertThat(grants.personalReference()).isTrue();
        assertThat(grants.personalOwnerGrant()).isTrue();
    }

    @Test
    @DisplayName("🔒 메모보고 수신자 술어는 esntlId 로 소유 술어 뒤·atchFileSn 앞에 바인딩되고, 열람 전용 근거로만 집계된다")
    void memoReportRecipientIsReadOnlyParty() {
        CapturingJdbc jdbc = new CapturingJdbc(source -> source == AttachmentSource.MEMO_REPORT
                ? new SourceCounts(1, 0, 0, 1)
                : SourceCounts.NONE);

        AttachmentReferenceResolver.Grants grants =
                jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(jdbc.sqlFor(AttachmentSource.MEMO_REPORT))
                .contains("CASE WHEN (rptr_id = ?) THEN 1 ELSE 0 END AS reader_flag");
        assertThat(jdbc.paramsFor(AttachmentSource.MEMO_REPORT))
                .as("수신자 판정이 loginId 나 atchFileSn 으로 바인딩되면 남의 메모 첨부가 열리거나 수신자가 잠긴다")
                .containsExactly(LOGIN_ID, ESNTL_ID, ATCH_FILE_SN);
        assertThat(grants.personalReference()).isTrue();
        assertThat(grants.personalReaderGrant()).as("메모 수신자에게 열람 근거가 서지 않았다").isTrue();
        assertThat(grants.personalOwnerGrant()).as("수신자가 소유자(삭제 근거)로 승격됐다").isFalse();
        assertThat(grants.ownerGrant()).isFalse();
    }

    @Test
    @DisplayName("열람 전용 당사자 술어는 받는 사람이 있는 두 보고, 창구 담당자가 여는 업무 요청, 참석자가 여는 회의록, 대상이 여는 문서함에만 있다 — 다른 참조원의 SELECT 절은 항상 거짓이고 바인딩을 늘리지 않는다")
    void readerPredicateIsOnlyOnSourcesWithReaders() {
        assertThat(java.util.Arrays.stream(AttachmentSource.values())
                .filter(source -> source.readerByEsntlIdPredicate() != null))
                .containsExactly(AttachmentSource.WORK_REPORT, AttachmentSource.WORK_REQUEST, AttachmentSource.MEETING,
                        AttachmentSource.DOCUMENT, AttachmentSource.MEMO_REPORT);
        CapturingJdbc jdbc = new CapturingJdbc(0, 0, 0);
        jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);
        assertThat(jdbc.sqlFor(AttachmentSource.DIARY))
                .contains("CASE WHEN 1 = 0 THEN 1 ELSE 0 END AS reader_flag");
        assertThat(jdbc.paramsFor(AttachmentSource.DIARY)).containsExactly(LOGIN_ID, ATCH_FILE_SN);
        // 받는 사람은 내부 번호로 찾는다. 로그인 ID 로 찾으면 받은 사람이 첨부를 열지 못한다.
        assertThat(jdbc.sqlFor(AttachmentSource.WORK_REPORT)).contains("r.rptp_sn = tb_rpt_info.rptp_sn AND r.rcvr_id = ?");
        assertThat(jdbc.paramsFor(AttachmentSource.WORK_REPORT)).containsExactly(LOGIN_ID, ESNTL_ID, ATCH_FILE_SN);
        // 지금 창구의 담당자만 연다. 요청의 창구와 맞추지 않으면 다른 창구의 담당자에게도 열린다.
        assertThat(jdbc.sqlFor(AttachmentSource.WORK_REQUEST)).contains("p.dmnd_cnter_sn = tb_task_dmnd_info.dmnd_cnter_sn AND p.pic_id = ?");
        assertThat(jdbc.paramsFor(AttachmentSource.WORK_REQUEST)).containsExactly(ESNTL_ID, ESNTL_ID, ATCH_FILE_SN);
        // 그 회의의 참석자만 연다.
        assertThat(jdbc.sqlFor(AttachmentSource.MEETING)).contains("a.mtg_sn = tb_mtg_info.mtg_sn AND a.user_insd_idntfr = ?");
        assertThat(jdbc.paramsFor(AttachmentSource.MEETING)).containsExactly(ESNTL_ID, ESNTL_ID, ATCH_FILE_SN);
        // 문서함의 대상만 열고, 휴지통에 있으면 아무도 열지 못한다. 올린 사람이라는 이유로는 열리지 않는다.
        assertThat(jdbc.sqlFor(AttachmentSource.DOCUMENT)).contains("d.kpng_doc_sn = tb_kpng_doc_ver.kpng_doc_sn AND d.del_dt IS NULL");
        assertThat(jdbc.paramsFor(AttachmentSource.DOCUMENT)).containsExactly(ESNTL_ID, ATCH_FILE_SN);
    }

    @Test
    @DisplayName("esntlId 가 없는 주체에는 수신자 술어를 조립하지 않는다 — 바인딩 개수 불일치를 만들지 않는다")
    void memoRecipientPredicateNeedsEsntlId() {
        CapturingJdbc jdbc = new CapturingJdbc(0, 0, 0);
        jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, null);
        assertThat(jdbc.sqlFor(AttachmentSource.MEMO_REPORT))
                .contains("CASE WHEN 1 = 0 THEN 1 ELSE 0 END AS reader_flag");
        assertThat(jdbc.paramsFor(AttachmentSource.MEMO_REPORT)).containsExactly(LOGIN_ID, ATCH_FILE_SN);
    }

    @Test
    @DisplayName("참조 행이 하나도 없으면 어떤 근거도 서지 않는다 — 고아 첨부")
    void noRowsMeansNoGrants() {
        AttachmentReferenceResolver.Grants grants =
                new CapturingJdbc(0, 0, 0).resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(grants.sharedGrant()).isFalse();
        assertThat(grants.ownerGrant()).isFalse();
        assertThat(grants.personalOwnerGrant()).isFalse();
        assertThat(grants.personalReference())
                .as("참조가 없으면 관리자 우회를 막을 이유도 없다")
                .isFalse();
        assertThat(grants.resolutionFailed()).isFalse();
        assertThat(grants.referenced()).as("판정 결과의 참조 여부도 referenced(Long) 와 같이 거짓이다").isFalse();
    }

    @Test
    @DisplayName("참조 여부 — 참조 행이 없으면 지워도 되고, 한 참조원이라도 행이 있으면 지우지 않는다(ADR-0042)")
    void referencedReportsAnySourceRow() {
        assertThat(new CapturingJdbc(0, 0, 0).resolver().referenced(ATCH_FILE_SN)).isFalse();
        // 근거 판정도 같은 조회에서 참조 여부를 싣는다 — 근거가 하나도 서지 않는 참조(남의 비공개 행)도 참조다.
        assertThat(new CapturingJdbc(source -> source == AttachmentSource.CMS_PAGE
                ? new SourceCounts(1, 0, 0) : SourceCounts.NONE).resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID).referenced())
                .isTrue();
        assertThat(new CapturingJdbc(source -> source == AttachmentSource.BOARD
                ? new SourceCounts(1, 0, 0) : SourceCounts.NONE).resolver().referenced(ATCH_FILE_SN)).isTrue();
        assertThat(new CapturingJdbc(source -> source == AttachmentSource.CMS_PAGE
                ? new SourceCounts(1, 0, 0) : SourceCounts.NONE).resolver().referenced(ATCH_FILE_SN)).isTrue();
    }

    @Test
    @DisplayName("🚨 참조 여부 조회 실패는 '참조 있음' 이다 — 모르는 첨부를 지우지 않는다")
    void referencedTreatsQueryFailureAsReferenced() {
        JdbcTemplate template = mock(JdbcTemplate.class);
        when(template.queryForObject(anyString(), ArgumentMatchers.<RowMapper<Object>>any(), any(Object[].class)))
                .thenThrow(new QueryTimeoutException("db down"));

        assertThat(resolver(template).referenced(ATCH_FILE_SN)).isTrue();
    }

    @Test
    @DisplayName("🚨 조회 실패는 fail-closed 다 — 근거를 만들지 않고 관리자 우회까지 막는다")
    void queryFailureIsFailClosed() {
        JdbcTemplate template = mock(JdbcTemplate.class);
        when(template.queryForObject(anyString(), ArgumentMatchers.<RowMapper<Object>>any(), any(Object[].class)))
                .thenThrow(new QueryTimeoutException("db down"));

        AttachmentReferenceResolver.Grants grants =
                resolver(template).resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(grants.sharedGrant()).isFalse();
        assertThat(grants.ownerGrant()).isFalse();
        assertThat(grants.personalReference()).isFalse();
        assertThat(grants.resolutionFailed())
                .as("인가 판정에서 '모르는 것' 은 허용이 아니다 — 별도 실패 신호로 전부 닫는다")
                .isTrue();
        assertThat(grants.referenced()).as("판정하지 못한 참조원은 가리키는 것으로 본다 — 업로더의 미첨부 창이 열리지 않는다").isTrue();
    }

    @Test
    @DisplayName("한 참조원 실패는 다른 참조원에서 먼저 확인한 소유·공유 근거를 무효화할 신호로 남는다")
    void anySourceFailureIsRememberedAlongsideKnownGrants() {
        CapturingJdbc jdbc = new CapturingJdbc(source -> {
            if (source == AttachmentSource.BOARD) {
                return new SourceCounts(1, 1, 1);
            }
            if (source == AttachmentSource.NOTE) {
                throw new QueryTimeoutException("note lookup timed out");
            }
            return SourceCounts.NONE;
        });

        AttachmentReferenceResolver.Grants grants =
                jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(grants.sharedGrant()).isTrue();
        assertThat(grants.ownerGrant()).isTrue();
        assertThat(grants.resolutionFailed()).isTrue();
    }

    @Test
    @DisplayName("조회 실패는 예외로 전파되지 않는다 — 한 참조원의 장애가 전체 조회를 죽이지 않는다")
    void queryFailureDoesNotPropagate() {
        JdbcTemplate template = mock(JdbcTemplate.class);
        when(template.queryForObject(anyString(), ArgumentMatchers.<RowMapper<Object>>any(), any(Object[].class)))
                .thenThrow(new QueryTimeoutException("db down"));

        AttachmentReferenceResolver.Grants grants =
                resolver(template).resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(grants).isNotNull();
    }

    @Test
    @DisplayName("조회 SQL 은 참조원 테이블을 atch_file_sn 로 좁힌다 — 전수 스캔·오조회 방지")
    void queryNarrowsByAttachmentId() {
        CapturingJdbc jdbc = new CapturingJdbc(0, 0, 0);

        jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        for (String sql : jdbc.sqls) {
            if (!sql.contains("FROM tb_bbs_item ") && !sql.contains("FROM tb_schdl_info ")
                    && !sql.contains("FROM tb_cms_conts_file ") && !sql.contains("FROM tb_dept_task_info ")
                    && !sql.contains("FROM tb_popup_info ") && !sql.contains("FROM tb_bnr_info ")
                    && !sql.contains("FROM tb_ifml_atrz_info ") && !sql.contains("FROM tb_ifml_atrz_hstry ")
                    && !sql.contains("FROM tb_ifml_atrz_tmpr_strg ")) {
                assertThat(sql).contains("COUNT(*) AS ref_cnt");
            }
        }
        assertThat(jdbc.sqlFor(AttachmentSource.BOARD)).contains("WHERE b.atch_file_sn=?");
        assertThat(jdbc.sqlFor(AttachmentSource.DEPT_TASK)).contains("WHERE t.atch_file_sn = ?");
        assertThat(jdbc.sqlFor(AttachmentSource.BANNER)).contains("WHERE atch_file_sn = ?");
        assertThat(jdbc.sqlFor(AttachmentSource.SCHEDULE))
                .contains("u.user_id = ?", "a.user_insd_idntfr = ?", "WHERE s.atch_file_sn = ?");
        assertThat(jdbc.sqlFor(AttachmentSource.CMS_PAGE)).contains("WHERE f.atch_file_sn = ?");
        assertThat(jdbc.sqlFor(AttachmentSource.APPROVAL)).contains("WHERE s.atch_file_sn = ?");
        assertThat(jdbc.sqlFor(AttachmentSource.APPROVAL_REVISION)).contains("WHERE h.atch_file_sn = ?");
        assertThat(jdbc.sqlFor(AttachmentSource.APPROVAL_DRAFT)).contains("WHERE atch_file_sn = ?");
        // 팝업만 연결 방식이 다르다 — URL 문자열 정확 일치.
        assertThat(jdbc.sqlFor(AttachmentSource.POPUP))
                .contains("WHERE (file_url = ? OR file_url = ?)");
    }

    @Test
    @DisplayName("🚨 팝업은 저장 형태로 완성한 URL 을 바인딩한다 — SQL 의 || 는 MySQL·MariaDB 에서 논리 OR 이다")
    void popupBindsAttachmentIdForEachLinkagePlaceholder() {
        CapturingJdbc jdbc = new CapturingJdbc(0, 0, 0);

        jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        // 연결 URL 2개여야 한다. 첨부 번호를 그대로 넘기면 file_url 과 같은 값이 없다.
        assertThat(jdbc.paramsFor(AttachmentSource.POPUP))
                .containsExactly("/api/v1/files/" + ATCH_FILE_SN, "/api/v1/files/download?fileId=" + ATCH_FILE_SN);
        assertThat(jdbc.sqlFor(AttachmentSource.POPUP)).doesNotContain("||");
    }

    @Test
    @DisplayName("DataAccessException 계열 전반을 fail-closed 로 흡수한다")
    void anyDataAccessExceptionIsAbsorbed() {
        JdbcTemplate template = mock(JdbcTemplate.class);
        when(template.queryForObject(anyString(), ArgumentMatchers.<RowMapper<Object>>any(), any(Object[].class)))
                .thenThrow(new BadTable("relation does not exist"));

        AttachmentReferenceResolver.Grants grants =
                resolver(template).resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(grants.resolutionFailed()).isTrue();
    }

    @Test
    @DisplayName("참조원 contributor가 없으면 fail-fast 한다 — 빈 projection 오구성을 숨기지 않는다")
    void rejectsEmptyContributors() {
        assertThatThrownBy(() -> new JdbcAttachmentReferenceResolver(mock(JdbcTemplate.class), List.of()))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("하나도 등록되지 않았다");
    }

    @Test
    @DisplayName("같은 물리 테이블을 둘이 등록하면 fail-fast 한다 — 인가 집계의 중복 실행을 막는다")
    void rejectsDuplicateTables() {
        AttachmentSourceContributor first = () -> List.of(AttachmentSource.BOARD);
        AttachmentSourceContributor second = () -> List.of(AttachmentSource.BOARD);

        assertThatThrownBy(() -> new JdbcAttachmentReferenceResolver(
                mock(JdbcTemplate.class), List.of(first, second)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("중복 등록");
    }

    @Test
    void scheduleRestrictionRequiresAReferenceAndDisappearsWhenScheduleIsNotInstalled() {
        CapturingJdbc jdbc = new CapturingJdbc(source -> source == AttachmentSource.SCHEDULE
                ? new SourceCounts(1, 0, 0) : SourceCounts.NONE);
        assertThat(jdbc.resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID).readDenied()).isTrue();

        JdbcAttachmentReferenceResolver withoutSchedule = new JdbcAttachmentReferenceResolver(jdbc.template,
                List.of(() -> List.of(AttachmentSource.BANNER)));
        jdbc.sqls.clear();
        assertThat(withoutSchedule.resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID).readDenied()).isFalse();
        assertThat(jdbc.sqls).noneMatch(sql -> sql.contains("tb_schdl_info"));
        assertThat(new CapturingJdbc(0, 0, 0).resolver()
                .resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID).readDenied()).isFalse();
    }

    @Test
    @DisplayName("🔐 부서 업무 첨부는 본문과 같다 — 무관한 사용자는 근거가 없고, 담당자는 소유 근거를 얻는다")
    void deptTaskFollowsBodyAccess() {
        AttachmentReferenceResolver.Grants stranger = new CapturingJdbc(source -> source == AttachmentSource.DEPT_TASK
                ? new SourceCounts(1, 0, 0) : SourceCounts.NONE).resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);
        assertThat(stranger.sharedGrant()).as("다른 부서 사용자에게 공유 근거가 생겼다").isFalse();
        assertThat(stranger.ownerGrant()).isFalse();

        AttachmentReferenceResolver.Grants sameDepartment = new CapturingJdbc(source -> source == AttachmentSource.DEPT_TASK
                ? new SourceCounts(1, 1, 0) : SourceCounts.NONE).resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);
        assertThat(sameDepartment.sharedGrant()).isTrue();
        assertThat(sameDepartment.ownerGrant()).as("같은 부서는 열람만 한다").isFalse();

        AttachmentReferenceResolver.Grants assignee = new CapturingJdbc(source -> source == AttachmentSource.DEPT_TASK
                ? new SourceCounts(1, 0, 1) : SourceCounts.NONE).resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);
        assertThat(assignee.ownerGrant()).isTrue();
        assertThat(assignee.readDenied()).as("관리자 우회를 막는 근거가 아니다").isFalse();
    }

    @Test
    @DisplayName("팝업 첨부는 서울 기준 시작일과 종료일을 포함하고 한쪽 날짜라도 없으면 공유하지 않는다")
    void popupRequiresBothDatesAndIncludesBoundaryDays() {
        var jdbc = new CapturingJdbc(source -> source == AttachmentSource.POPUP
                ? new SourceCounts(1, 1, 0) : SourceCounts.NONE);
        var resolver = jdbc.resolver();
        resolver.useClock(Clock.fixed(Instant.parse("2026-11-30T15:00:00Z"), ZoneOffset.UTC));
        LocalDate today = LocalDate.of(2026, 12, 1);
        jdbc.popupStart = jdbc.popupEnd = today;
        assertThat(resolver.resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID).sharedGrant()).isTrue();
        jdbc.popupStart = null;
        assertThat(resolver.resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID).sharedGrant()).isFalse();
        jdbc.popupStart = today;
        jdbc.popupEnd = null;
        assertThat(resolver.resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID).sharedGrant()).isFalse();
        jdbc.popupStart = jdbc.popupEnd = today.minusDays(1);
        assertThat(resolver.resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID).sharedGrant()).isFalse();
        jdbc.popupStart = jdbc.popupEnd = today.plusDays(1);
        assertThat(resolver.resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID).sharedGrant()).isFalse();
    }

    @Test
    @DisplayName("🔐 팝업·배너 첨부는 게시·반영된 것만 공유된다 — 초안은 등록자의 소유 근거로만 열린다")
    void popupAndBannerShareOnlyPublishedRows() {
        for (AttachmentSource source : List.of(AttachmentSource.POPUP, AttachmentSource.BANNER)) {
            AttachmentReferenceResolver.Grants draft = new CapturingJdbc(candidate -> candidate == source
                    ? new SourceCounts(1, 0, 0) : SourceCounts.NONE).resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);
            assertThat(draft.sharedGrant()).as("%s 초안이 공유됐다", source).isFalse();

            AttachmentReferenceResolver.Grants published = new CapturingJdbc(candidate -> candidate == source
                    ? new SourceCounts(1, 1, 0) : SourceCounts.NONE).resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);
            assertThat(published.sharedGrant()).as("%s 게시본이 공유되지 않는다", source).isTrue();

            AttachmentReferenceResolver.Grants registrar = new CapturingJdbc(candidate -> candidate == source
                    ? new SourceCounts(1, 0, 1) : SourceCounts.NONE).resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);
            assertThat(registrar.ownerGrant()).as("%s 등록자", source).isTrue();
        }
    }

    /**
     * 권한을 보지 않는 CMS 단언만 둔다. 관리 열람 권한(CMS_ADMIN_READ)에 기대는 단언은 콘텐츠 페이지 기능 소유라 그 기능과 함께 빠지는
     * business-app 의 {@code CmsAttachmentAdminReadTest} 에 있다(T2 2026-10-23~).
     */
    @Test
    @DisplayName("콘텐츠 페이지 이미지는 현재 게시본이 쓰면 공유 근거이고, 소유 근거·개인 귀속·열람 거부를 만들지 않는다(ADR-0039)")
    void cmsImageInCurrentRevisionIsShared() {
        AttachmentReferenceResolver.Grants grants = new CapturingJdbc(source -> source == AttachmentSource.CMS_PAGE
                ? new SourceCounts(1, 1, 0) : SourceCounts.NONE).resolver().resolve(ATCH_FILE_SN, LOGIN_ID, ESNTL_ID);

        assertThat(grants.sharedGrant()).isTrue();
        assertThat(grants.ownerGrant()).isFalse();
        assertThat(grants.personalReference()).isFalse();
        // 같은 파일을 다른 곳에도 쓴 업로더가 콘텐츠 페이지 때문에 자기 파일을 못 여는 일이 없어야 한다.
        assertThat(grants.readDenied()).isFalse();
    }

    /** 테이블 부재처럼 스키마 계열 실패를 흉내내는 최소 예외. */
    private static final class BadTable extends DataAccessException {
        BadTable(String msg) {
            super(msg);
        }
    }

    private static JdbcAttachmentReferenceResolver resolver(JdbcTemplate template) {
        AttachmentSourceContributor allSources = () -> Arrays.asList(AttachmentSource.values());
        return new JdbcAttachmentReferenceResolver(template, List.of(allSources));
    }

    private static AttachmentSource sourceForSql(String sql) {
        return Arrays.stream(AttachmentSource.values())
                .filter(source -> sql.contains(" FROM " + source.table() + " "))
                .findFirst()
                .orElseThrow(() -> new AssertionError("등록되지 않은 참조원 SQL: " + sql));
    }
}
