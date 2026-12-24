package nuri.business.service.informalsanction.dto;

import java.time.LocalDateTime;
import java.util.List;

/** {@code atchFileSn}: 그 차수에 올린 첨부 묶음(없으면 null). {@code form}: 그 차수에 올린 입력 양식(없으면 null). */
public record ApprovalRevisionDto(int atrzCycl, String docTtl, String docCn, String aprvYn,
                                  String reqYmd, LocalDateTime atrzDt, List<ApprovalStageDto> stages,
                                  Long atchFileSn, ApprovalFormDto form) {

    /** 첨부도 입력 양식도 없는 차수. */
    public ApprovalRevisionDto(int atrzCycl, String docTtl, String docCn, String aprvYn,
                               String reqYmd, LocalDateTime atrzDt, List<ApprovalStageDto> stages) {
        this(atrzCycl, docTtl, docCn, aprvYn, reqYmd, atrzDt, stages, null, null);
    }
}
