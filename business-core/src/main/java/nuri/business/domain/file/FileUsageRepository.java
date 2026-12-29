package nuri.business.domain.file;

import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;

/** 한 사람이 올려 아직 남아 있는 첨부. {@link PersonalQuotaExemption} 이 가리키는 첨부는 세지 않는다. */
public interface FileUsageRepository {

    interface UsageRow {
        Long getMasterId();
        String getUploaderId();
        UUID getDetailId();
        String getOriginalName();
        Long getSizeBytes();
    }

    Page<UsageRow> findUsageByUploader(String uploaderId, Pageable pageable);

    /**
     * 첨부 크기의 합(바이트) — 사람당 저장 한도({@code AttachmentQuota})가 센다.
     *
     * <p>업로더는 첨부 <b>마스터</b>의 등록자(감사 컬럼 loginId)로 본다. 묶음에 파일을 더하는 것은 원 업로더만 할 수 있어 앱이 만든
     * 상세는 모두 마스터 등록자의 것이고, 이관한 첨부는 마스터 등록자만 확인된 loginId 로 채운다(상세 등록자는 빌 수 있다 —
     * legacy-non-data-migration-guide). {@code ix_tb_file_master_frst_rgtr_id}(V2_159)로 묶음을 찾고 상세는
     * {@code uk_tb_file_detail_sn} 으로 잇는다.
     */
    long sumFileSizeByUploader(String uploaderId);
}
