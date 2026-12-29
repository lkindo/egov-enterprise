package nuri.business.service.file;

import nuri.business.domain.file.FileDetailRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * 사람당 첨부 저장 한도(ADR-0064). 그 사람이 올려 아직 남아 있는 첨부 크기의 합에 이번에 올리는 크기를 더해 한도를 넘으면 거부한다.
 *
 * <p>센다: 첨부 마스터의 등록자(감사 컬럼 {@code frst_rgtr_id} = loginId)가 그 사람인 묶음의 상세 크기
 * ({@link FileDetailRepository#sumFileSizeByUploader}). 자기 한도를 따로 세는 업무의 첨부({@code PersonalQuotaExemption})는 뺀다. 첨부를 지우면 그만큼 다시 쓸 수 있다. 관리자도 같은 한도를 받는다 — 기관이
 * {@code file.upload.user-quota-mb} 로 값을 정하고, 0 이하이면 한도를 두지 않는다.
 *
 * <p>두 번 본다. {@link #precheck} 는 저장소에 쓰기 전에 잠금 없이 보고, 이미 넘는 요청이 파일을 디스크에 남기지 않게 한다.
 * {@link #reserve} 는 상세 행을 쓰는 트랜잭션 안에서 그 사람의 사용자 행을 잠근 뒤 다시 본다 — 같은 사람이 동시에 올린 요청들이 서로의
 * 미커밋 행을 보지 못해 함께 한도를 넘는 일을 막는다. 잠금을 기다린 뒤의 합이 앞 요청의 커밋을 보는 것은 READ COMMITTED(앱 기본)가
 * 문장마다 새로 읽기 때문이다. 잠금은 첨부 마스터 잠금 뒤에 잡는다(모든 업로드 경로가 같은 순서). 잠글 사용자 행이 없으면(삭제된 계정)
 * 줄을 세울 수 없으니 거부한다.
 *
 * <p>로그인 주체가 없는 업로드는 세지 않는다 — 감사 값이 {@code SYSTEM} 이라 누구의 몫으로도 남지 않고, 업로드 API 는 인증된 요청만
 * 받는다.
 */
@Component
public class AttachmentQuota {

    private static final long BYTES_PER_MEGABYTE = 1024L * 1024;
    private static final AttachmentQuota DISABLED = new AttachmentQuota(null, null, 0L);

    private final FileDetailRepository fileDetailRepository;
    private final UserRepository userRepository;
    private final long limitBytes;

    @Autowired
    public AttachmentQuota(FileDetailRepository fileDetailRepository, UserRepository userRepository,
            @Value("${file.upload.user-quota-mb:100}") long limitMegabytes) {
        this.fileDetailRepository = fileDetailRepository;
        this.userRepository = userRepository;
        this.limitBytes = Math.multiplyExact(Math.max(limitMegabytes, 0L), BYTES_PER_MEGABYTE);
    }

    /** 한도를 두지 않는다 — 스프링 밖에서 직접 만든 {@code FileService} 의 기본값이다. */
    static AttachmentQuota disabled() {
        return DISABLED;
    }

    long limitBytes() {
        return limitBytes;
    }

    /** 독립 업로드에서는 다음 쓰기 전에 선조회 연결을 반납한다. 한도는 {@link #reserve} 가 잠금 아래 다시 판정한다. */
    @Transactional(readOnly = true)
    public void precheck(long incomingBytes) {
        String loginId = currentLoginId();
        if (loginId == null || incomingBytes <= 0) {
            return;
        }
        assertWithinLimit(fileDetailRepository.sumFileSizeByUploader(loginId), incomingBytes);
    }

    /**
     * 상세 행을 쓰는 트랜잭션 안에서 부른다. 사용자 행을 잠가 같은 사람의 업로드를 한 줄로 세운 뒤, 커밋된 합으로 다시 판정한다.
     * 잠금은 그 트랜잭션이 끝날 때 풀린다.
     */
    public void reserve(long incomingBytes) {
        String loginId = currentLoginId();
        if (loginId == null || incomingBytes <= 0) {
            return;
        }
        if (userRepository.findByUserIdForUpdate(loginId).isEmpty()) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
        assertWithinLimit(fileDetailRepository.sumFileSizeByUploader(loginId), incomingBytes);
    }

    private String currentLoginId() {
        if (limitBytes <= 0) {
            return null;
        }
        return SecurityUtil.getCurrentLoginId().orElse(null);
    }

    private void assertWithinLimit(long usedBytes, long incomingBytes) {
        if (usedBytes > limitBytes - incomingBytes) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "첨부는 한 사람이 모두 합쳐 " + megabytes(limitBytes) + "MB 까지 올릴 수 있습니다(지금 " + megabytes(usedBytes)
                            + "MB 사용). 쓰지 않는 첨부를 지운 뒤 다시 올려 주세요.");
        }
    }

    private static String megabytes(long bytes) {
        long whole = bytes / BYTES_PER_MEGABYTE;
        long tenths = (bytes % BYTES_PER_MEGABYTE) * 10 / BYTES_PER_MEGABYTE;
        return tenths == 0 ? Long.toString(whole) : whole + "." + tenths;
    }
}
