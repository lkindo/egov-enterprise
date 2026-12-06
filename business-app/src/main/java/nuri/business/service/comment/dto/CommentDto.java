package nuri.business.service.comment.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.annotation.JsonIgnore;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.*;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@NoArgsConstructor(onConstructor_ = @com.fasterxml.jackson.annotation.JsonCreator)
// ConstructorProperties must not turn response-only primitive flags into JSON creator inputs.
@AllArgsConstructor(onConstructor_ = @com.fasterxml.jackson.annotation.JsonCreator(mode = com.fasterxml.jackson.annotation.JsonCreator.Mode.DISABLED))
@Builder
public class CommentDto {
    private Long ansSn;
    private Long pstSn;
    @Size(max = 20)
    private String bbsId;

    /**
     * 작성자 식별자는 내부 처리에만 사용하며 일반 응답과 요청에서 숨긴다.
     * 표시명은 응답 전용이다.
     *
     * <p>둘 다 서버가 인증 주체에서 채운다(게시글과 같은 규칙). 클라이언트가 남의 이름으로 댓글을 다는 위조 경로를 열지 않도록
     * 요청 수용 자체를 막는다.
     */
    @Schema(hidden = true)
    @JsonIgnore
    private String wrterId;
    @Schema(nullable = true, types = {"string", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private String wrterNm;

    /**
     * 등록자 로그인 ID — 서버의 소유권 판정에만 사용하며 JSON과 OpenAPI에서 숨긴다.
     *
     * <p>서버 가드와 같은 loginId 축에서 editable/deletable을 계산한다.
     * 과거 wrterId(esntlId)가 NULL인 댓글도 등록자 값으로 판정하며 UI에는 계산 결과만 제공한다.
     */
    @Schema(hidden = true)
    @JsonIgnore
    private String frstRgtrId;

    @Schema(accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private boolean editable;
    @Schema(accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private boolean deletable;

    // 익명 댓글 비밀번호(pswd)는 받지 않는다 — 쓰는 경로가 없는 값이 평문으로 저장되지 않게 요청에 실려 와도 읽지 않고 버린다
    //   (만족도와 같은 규칙, ADR-0011).
    // [GAP-CONTRACT-001] 물리 컬럼 4000 을 입력에서 보호한다(만족도 본문과 같은 규칙).
    @Size(max = 4000)
    private String ansCn;
    @Schema(nullable = true, types = {"string", "null"}, accessMode = Schema.AccessMode.READ_ONLY)
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private String crtDt;
}
