package nuri.business.service.file;

import nuri.business.domain.file.FileMaster;
import nuri.business.support.AuthorizationTestPrincipal;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThatExceptionOfType;
import static org.assertj.core.api.Assertions.assertThatCode;

/**
 * 메모보고를 선택하지 않은 구성에서도 공통 첨부 정책은 권한 없는 열람과 지시 후 추가를 거부해야 한다.
 * 열람 허용은 메모보고 기능을 포함한 구성에서 실제 조회 권한과 참조원으로 검증한다.
 */
@DisplayName("메모보고 첨부의 열람 거부와 지시 후 추가 제한")
class MemoReportAttachmentReachabilityTest {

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
                new JdbcAttachmentReferenceResolver(jdbc, List.of(() -> List.of(AttachmentSource.MEMO_REPORT)));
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
    void recipientWithoutMemoReadPermissionIsDenied() {
        authenticateAs("recipient-login", "recipient-esntl", "CUSTOM");
        assertThatExceptionOfType(BusinessException.class)
                .isThrownBy(() -> policy.assertReadable(attachment()))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
    }

    @Test
    void instructionFreezesTheEntireGroupForTheUploader() {
        authenticateAs("uploader-login", "uploader-esntl", "USER");
        JdbcTemplate jdbc = new JdbcTemplate(source);
        assertThatCode(() -> policy.assertAppendable(attachment())).doesNotThrowAnyException();
        jdbc.update("UPDATE tb_memo_rpt_info SET drctn_mttr = ?", "  ");
        assertThatCode(() -> policy.assertAppendable(attachment())).doesNotThrowAnyException();
        jdbc.update("INSERT INTO tb_memo_rpt_info VALUES (2, ?, 'writer', 'writer-id', 'reader-id', '확인')",
                ATCH_FILE_SN);
        assertThatExceptionOfType(BusinessException.class)
                .isThrownBy(() -> policy.assertAppendable(attachment()))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
    }

    @Test
    void memoLookupFailureAlsoBlocksAppending() {
        authenticateAs("uploader-login", "uploader-esntl", "USER");
        new JdbcTemplate(source).execute("DROP TABLE tb_memo_rpt_info");
        assertThatExceptionOfType(BusinessException.class)
                .isThrownBy(() -> policy.assertAppendable(attachment()));
    }

    @Test
    @DisplayName("🔒 수신자도 작성자도 아닌 사람은 열지 못하고, 관리자도 개인 귀속 첨부를 우회하지 못한다")
    void strangerAndAdminAreDenied() {
        authenticateAs("stranger-login", "stranger-esntl", "USER");
        assertThatExceptionOfType(BusinessException.class)
                .as("수신자도 작성자도 아닌 사람이 메모 첨부를 열었다")
                .isThrownBy(() -> policy.assertReadable(attachment()))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);

        authenticateAs("admin-login", "admin-esntl", "ADMIN");
        assertThatExceptionOfType(BusinessException.class)
                .as("관리자가 개인 귀속 메모 첨부를 우회해 열었다")
                .isThrownBy(() -> policy.assertReadable(attachment()))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
    }

    @Test
    @DisplayName("수신자 판정은 esntlId 축이다 — 로그인 ID 가 수신자 esntlId 와 같아도 근거가 되지 못한다")
    void recipientAxisIsEsntlId() {
        authenticateAs("recipient-esntl", "another-esntl", "USER");

        assertThatExceptionOfType(BusinessException.class)
                .as("로그인 ID 가 수신자 esntlId 와 같다는 이유로 메모 첨부가 열렸다")
                .isThrownBy(() -> policy.assertReadable(attachment()))
                .hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
    }
}
