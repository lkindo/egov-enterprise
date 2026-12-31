package nuri.business.domain.file;

import jakarta.persistence.EntityManager;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;

public class FileUsageRepositoryImpl implements FileUsageRepository {

    private final EntityManager entityManager;
    private final String counted;

    public FileUsageRepositoryImpl(EntityManager entityManager, ObjectProvider<PersonalQuotaExemption> exemptions) {
        this.entityManager = entityManager;
        this.counted = " FROM FileDetail fd JOIN fd.fileMaster fm WHERE fm.frstRgtrId = :uploaderId" + exemptions.stream()
                .map(exemption -> " AND NOT EXISTS (SELECT 1 FROM " + exemption.reference().getName() + " x WHERE x.atchFileSn = fm.atchFileSn)")
                .collect(Collectors.joining());
    }

    /** 목록 한 줄. */
    public record Usage(Long getMasterId, String getUploaderId, UUID getDetailId, String getOriginalName, Long getSizeBytes) implements UsageRow {
    }

    @Override
    public Page<UsageRow> findUsageByUploader(String uploaderId, Pageable pageable) {
        long offset = pageable.getOffset();
        if (offset < 0 || offset > Integer.MAX_VALUE) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "조회 가능한 페이지 범위를 초과했습니다.");
        }
        List<UsageRow> rows = List.copyOf(entityManager.createQuery("SELECT new nuri.business.domain.file.FileUsageRepositoryImpl$Usage(fm.atchFileSn, fm.frstRgtrId, "
                        + "fd.id, fd.orgnlFileNm, fd.fileSz)" + counted + " ORDER BY fm.atchFileSn DESC, fd.atchFileSeq ASC", Usage.class)
                .setParameter("uploaderId", uploaderId)
                .setFirstResult((int) offset).setMaxResults(pageable.getPageSize()).getResultList());
        return new PageImpl<>(rows, pageable, single("SELECT count(fd)", uploaderId));
    }

    @Override
    public long sumFileSizeByUploader(String uploaderId) {
        return single("SELECT COALESCE(SUM(fd.fileSz), 0)", uploaderId);
    }

    private long single(String select, String uploaderId) {
        return entityManager.createQuery(select + counted, Number.class).setParameter("uploaderId", uploaderId).getSingleResult().longValue();
    }
}
