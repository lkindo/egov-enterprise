package nuri.api.config;

import org.springframework.beans.factory.InitializingBean;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import lombok.extern.slf4j.Slf4j;
import nuri.business.service.file.UploadContentScanner;

/**
 * 운영(prod)에서 업로드 악성코드 검사 여부를 배포자가 고르게 한다.
 *
 * <p>검사기({@link UploadContentScanner}) 빈이 없으면 업로드는 확장자 허용 목록과 파일 머리 대조만 거친다 — 그 목록에는 매크로를
 * 담을 수 있는 오피스 문서와 압축 파일도 있다. 이 상태로 아무도 고르지 않은 채 배포되지 않도록, 검사기를 등록하지 않았으면
 * {@value #ALLOW_UNSCANNED_KEY}{@code =true}(환경변수 {@code FILE_UPLOAD_ALLOW_UNSCANNED})를 명시해야 기동한다. 명시하면 기동할 때
 * 경고를 한 번 남긴다. 연동 방법은 docs/04-operations/upload-malware-scanning.md.
 */
@Slf4j
@Component
@Profile("prod & !test")
public class UploadContentScanGuard implements InitializingBean {

    static final String ALLOW_UNSCANNED_KEY = "file.upload.allow-unscanned";

    private final ObjectProvider<UploadContentScanner> scanners;
    private final boolean allowUnscanned;

    public UploadContentScanGuard(ObjectProvider<UploadContentScanner> scanners,
            @Value("${" + ALLOW_UNSCANNED_KEY + ":false}") boolean allowUnscanned) {
        this.scanners = scanners;
        this.allowUnscanned = allowUnscanned;
    }

    @Override
    public void afterPropertiesSet() {
        if (scanners.stream().findAny().isPresent()) {
            return;
        }
        if (!allowUnscanned) {
            throw new IllegalStateException("No UploadContentScanner bean is registered. Register a malware scanner bean, or set "
                    + ALLOW_UNSCANNED_KEY + "=true (FILE_UPLOAD_ALLOW_UNSCANNED) to accept uploads checked only by extension and "
                    + "file signature. See docs/04-operations/upload-malware-scanning.md.");
        }
        log.warn("업로드 악성코드 검사기가 없습니다 — {}=true 로 명시해 확장자·파일 머리 대조만 거친 업로드를 받습니다.",
                ALLOW_UNSCANNED_KEY);
    }
}
