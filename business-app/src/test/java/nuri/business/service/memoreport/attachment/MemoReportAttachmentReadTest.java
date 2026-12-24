package nuri.business.service.memoreport.attachment;

import nuri.business.domain.file.FileMaster;
import nuri.business.service.file.AttachmentSource;
import nuri.business.service.file.FileAccessPolicy;
import nuri.business.service.file.JdbcAttachmentReferenceResolver;
import nuri.business.support.AuthorizationTestPrincipal;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThatExceptionOfType;
import static org.assertj.core.api.Assertions.assertThatCode;

/**
 * 메모보고를 선택한 구성의 권한 원장과 첨부 참조원을 함께 검증한다.
 * 작성자와 수신자의 열람 권한은 다른 업무에 대한 권한으로 대신할 수 없다.
 */
@DisplayName("메모보고 첨부의 본문 조회 권한과 당사자 확인")
class MemoReportAttachmentReadTest {

    private static final long ATCH_FILE_SN = 101L;

    private SingleConnectionDataSource source;
    private FileAccessPolicy policy;

    @BeforeEach
    void createDatabase() {
        source = new SingleConnectionDataSource("jdbc:h2:mem:memo-file-" + java.util.UUID.randomUUID(), "sa", "", true);
        JdbcTemplate jdbc = new JdbcTemplate(source);
        jdbc.execute("CREATE TABLE tb_memo_rpt_info(memo_rpt_sn BIGINT, atch_file_sn BIGINT, frst_rgtr_id VARCHAR(20),"
                + " user_id VARCHAR(20), rptr_id VARCHAR(20), drctn_mttr VARCHAR(2000))");
        jdbc.update("INSERT INTO tb_memo_rpt_info VALUES (1, ?, 'author-login', 'author-esntl', 'recipient-esntl', NULL)",
                ATCH_FILE_SN);
        JdbcAttachmentReferenceResolver resolver =
                new JdbcAttachmentReferenceResolver(jdbc, List.of(new MemoReportAttachmentSourceContributor()));
        policy = new FileAccessPolicy(resolver);
    }

    @AfterEach
    void closeDatabase() {
        source.destroy();
        SecurityContextHolder.clearContext();
    }

    private static void authenticateAs(String loginId, String esntlId, String group) {
        SecurityContextHolder.getContext().setAuthentication(
                AuthorizationTestPrincipal.authentication(loginId, esntlId, group));
    }

    /** 첨부는 작성자가 아닌 다른 사람이 올렸다고 둔다 — 업로더 조기 허용이 판정을 가리지 않게. */
    private static FileMaster attachment() {
        FileMaster master = new FileMaster(ATCH_FILE_SN);
        master.setFrstRgtrId("uploader-login");
        return master;
    }

    @Test
    void personalPartyAndReadPermissionMustBelongToTheSameSource() {
        JdbcTemplate jdbc = new JdbcTemplate(source);
        jdbc.execute("CREATE TABLE tb_rpt_info(rptp_sn BIGINT, atch_file_sn BIGINT, frst_rgtr_id VARCHAR(20))");
        jdbc.execute("CREATE TABLE tb_rpt_rcvr(rcvr_sn BIGINT, rptp_sn BIGINT, rcvr_id VARCHAR(20))");
        jdbc.update("INSERT INTO tb_rpt_info VALUES (3, ?, 'other-author')", ATCH_FILE_SN);
        var both = new FileAccessPolicy(new JdbcAttachmentReferenceResolver(jdbc,
                List.of(new MemoReportAttachmentSourceContributor(), () -> List.of(AttachmentSource.WORK_REPORT))));
        var recipient = AuthorizationTestPrincipal.principal("recipient-login", "recipient-esntl", "CUSTOM");
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(
                recipient, null, List.of(new SimpleGrantedAuthority("WORK_RPT_READ"))));
        assertThatExceptionOfType(BusinessException.class)
                .isThrownBy(() -> both.assertReadable(attachment()))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(
                recipient, null, List.of(new SimpleGrantedAuthority("MEMO_RPT_READ"))));
        assertThatCode(() -> both.assertReadable(attachment())).doesNotThrowAnyException();
    }

    @Test
    @DisplayName("🔒 수신자는 받은 메모의 첨부를 열지만 지우지 못한다")
    void recipientReadsButCannotDelete() {
        authenticateAs("recipient-login", "recipient-esntl", "USER");

        assertThatCode(() -> policy.assertReadable(attachment()))
                .as("메모보고 수신자가 받은 보고의 첨부를 열지 못한다")
                .doesNotThrowAnyException();
        assertThatExceptionOfType(BusinessException.class)
                .as("수신자가 작성자의 메모 첨부를 지웠다")
                .isThrownBy(() -> policy.assertDeletable(attachment()))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
    }

    @Test
    @DisplayName("🔒 작성자는 자기 메모의 첨부를 열지만 개별 삭제로 지우지 못한다 — 지시가 달린 뒤 첨부를 뺄 수 없다(ADR-0048)")
    void authorReadsButCannotDeleteThroughFileApi() {
        authenticateAs("author-login", "author-esntl", "USER");

        assertThatCode(() -> policy.assertReadable(attachment())).doesNotThrowAnyException();
        assertThatExceptionOfType(BusinessException.class)
                .isThrownBy(() -> policy.assertDeletable(attachment()))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
    }
}
