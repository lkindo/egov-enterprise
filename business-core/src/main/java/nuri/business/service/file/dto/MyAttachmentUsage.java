package nuri.business.service.file.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import nuri.foundation.core.response.PageResponse;

import java.util.UUID;

/** 본인 첨부 전체의 사용량. 업무에 귀속된 파일은 크기만 공개한다. */
@Schema(name = "PageResponseAttachmentUsage")
@lombok.Getter
public final class MyAttachmentUsage extends PageResponse<MyAttachmentUsage.UsageItem> {
    @Schema(requiredMode = Schema.RequiredMode.REQUIRED)
    private final long usedBytes;
    @Schema(requiredMode = Schema.RequiredMode.REQUIRED, description = "0이면 한도 없음")
    private final long limitBytes;

    public MyAttachmentUsage(long usedBytes, long limitBytes, @Schema(hidden = true) PageResponse<UsageItem> files) {
        super(files.getList(), files.getTotal(), files.getPage(), files.getSize(), files.getTotalPage());
        this.usedBytes = usedBytes;
        this.limitBytes = limitBytes;
    }

    public record UsageItem(UUID detailId, String originalName,
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED) long sizeBytes) {}
}
