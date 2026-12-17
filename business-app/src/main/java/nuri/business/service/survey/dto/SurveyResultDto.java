package nuri.business.service.survey.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import lombok.Builder;
import nuri.business.domain.survey.SurveyResult;

import java.time.LocalDateTime;

/**
 * 설문 응답(`tb_srvy_rslt`) 1건 — 조회 전용.
 *
 * <p>이 테이블은 <b>(설문 × 문항 × 항목)</b> 단위의 개별 응답 레코드다. 응답자 신상은 여기에
 * 없고 별도 테이블({@code tb_srvy_rspdnt})에 있으며, <b>두 테이블은
 * ID 로 연결돼 있지 않다</b> — 이쪽은 {@code rspnsNm}(이름 문자열)만 갖는다(물리 스키마 실측 2026-08-05).
 * 그래서 "이 응답이 누구 것인가" 는 감사 컬럼 {@code frstRgtrId} 로만 확정된다.
 *
 * <p>그 응답자 명부에는 관리 표면을 두지 않는다(PD-SRVY-001) — 성명·성별·생년월일·전화번호를 담는데 결과와 ID 로
 * 연결되지 않고 행을 만드는 경로도 없다. 엔티티·리포지토리는 설문 템플릿 변경 가드가 {@code existsBySrvySn} 을 써서 남긴다.
 * 테이블 자체의 처분은 파괴적 DB 변경이라 별도 승인 경계다.
 */
@Builder
public record SurveyResultDto(
        /** 응답 일련번호 (PK) */
        Long srvyRspnsSn,
        /** 설문 일련번호 */
        Long srvySn,
        /** 설문 제목 — 여러 설문의 응답이 한 목록에 섞이므로 어느 설문의 응답인지 알려 준다. 설문이 지워졌으면 없다. */
        @Schema(nullable = true, types = {"string", "null"})
        String srvyTtl,
        /** 설문 템플릿 일련번호 */
        Long srvyTmpltSn,
        /** 문항 일련번호 */
        Long srvyQstnSn,
        /** 항목 일련번호 */
        Long srvyArtclSn,
        /**
         * 고른 항목의 내용 — 글 답이 없는 선택 응답에서 같은 설문·문항의 항목을 확인했을 때만 싣는다. '기타' 답이 어느 항목의
         * 글인지 알리는 칸이다. 응답 내용 칸은 기타 답이 있는 행을 항목 내용으로 채우지 않는다 — 저장된 글 답과 섞이지 않게 한다.
         */
        @Schema(nullable = true, types = {"string", "null"})
        String artclCn,
        /** 응답 내용 (주관식 답변 또는 선택 항목 내용) */
        @Schema(nullable = true, types = {"string", "null"})
        String rspdntAnsCn,
        /** 응답자명 */
        @Schema(nullable = true, types = {"string", "null"})
        String rspnsNm,
        /** 기타 답변 */
        @Schema(nullable = true, types = {"string", "null"})
        String etcAnsCn,
        /** 제출자 ID (감사 컬럼 @CreatedBy) */
        @Schema(nullable = true, types = {"string", "null"})
        String frstRgtrId,
        /** 제출 일시 */
        @Schema(nullable = true, types = {"string", "null"})
        LocalDateTime crtDt
) {

    /** 엔티티 → DTO. 조회 전용이라 역방향은 두지 않는다. */
    public static SurveyResultDto from(SurveyResult entity) {
        return from(entity, entity.getRspdntAnsCn(), null, null);
    }

    /** 저장된 답변은 바꾸지 않고, 조회 계층이 확인한 선택 항목 내용과 설문 제목을 표시할 수 있다. */
    public static SurveyResultDto from(SurveyResult entity, String answerContent, String articleContent, String surveyTitle) {
        return SurveyResultDto.builder()
                .srvyRspnsSn(entity.getSrvyRspnsSn())
                .srvySn(entity.getSrvySn())
                .srvyTtl(surveyTitle)
                .srvyTmpltSn(entity.getSrvyTmpltSn())
                .srvyQstnSn(entity.getSrvyQstnSn())
                .srvyArtclSn(entity.getSrvyArtclSn())
                .artclCn(articleContent)
                .rspdntAnsCn(answerContent)
                .rspnsNm(entity.getRspnsNm())
                .etcAnsCn(entity.getEtcAnsCn())
                .frstRgtrId(entity.getFrstRgtrId())
                .crtDt(entity.getCrtDt())
                .build();
    }
}
