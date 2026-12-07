package nuri.business.service.user.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.media.Schema;
import lombok.Builder;
import org.jspecify.annotations.NonNull;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import jakarta.validation.constraints.Pattern;
import java.time.LocalDateTime;
import java.util.Objects;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.auth.UserAuthority;

/**
 * 사용자 관리 DTO (Record 버전)
 */
@Builder(toBuilder = true)
@JsonInclude(JsonInclude.Include.NON_NULL)
public record UserDto(
    @NonNull
    @NotBlank(message = "사용자 ID 는 필수입니다")
    @Size(min = 4, max = 20, message = "사용자 ID 는 4-20 자입니다")
    @Pattern(regexp = "^[a-zA-Z0-9_]+$", message = "사용자 ID 는 영문, 숫자, 밑줄만 가능합니다")
    String userId,

    @NonNull
    @NotBlank(message = "사용자명은 필수입니다")
    @Pattern(regexp = "^[a-zA-Z0-9가-힣\\s]{2,50}$", message = "사용자명은 2~50자의 영문, 숫자, 한글만 가능합니다")
    String userNm,

    String esntlId,

    // [보안] 비밀번호 계열 필드는 요청(write)으로만 수용하고 응답(read)에는 절대 직렬화하지 않는다.
    // UserDto 가 request/response 겸용이라 응답 쪽에 값이 담기더라도 WRITE_ONLY 로 응답 노출을 원천 차단한다
    // (from() 은 이 세 필드를 싣지 않는다).
    //
    // 아래 세 제약은 **등록 경로에만** 적용한다(UserValidationGroups.OnCreate). 비밀번호는 등록만 받는다 —
    //   UserService.updateUser 는 비밀번호를 읽지 않고, 비밀번호 변경은 전용 경로의 책임이다.
    //   상세 근거와 새 등록 엔드포인트 추가 시 주의사항은 UserValidationGroups 참조.
    @JsonProperty(access = JsonProperty.Access.WRITE_ONLY)
    @NotBlank(message = "비밀번호는 필수입니다", groups = UserValidationGroups.OnCreate.class)
    // 공용 규칙(PasswordPolicy) — 가입·본인 변경·관리자 초기화와 같은 규칙을 쓴다.
    @Size(min = nuri.business.service.user.PasswordPolicy.MIN_LENGTH, max = nuri.business.service.user.PasswordPolicy.MAX_LENGTH, message = nuri.business.service.user.PasswordPolicy.LENGTH_MESSAGE, groups = UserValidationGroups.OnCreate.class)
    @Pattern(regexp = nuri.business.service.user.PasswordPolicy.PATTERN, message = nuri.business.service.user.PasswordPolicy.PATTERN_MESSAGE, groups = UserValidationGroups.OnCreate.class)
    String pswd,

    @JsonProperty(access = JsonProperty.Access.WRITE_ONLY)
    @Size(max = 300, message = "비밀번호 힌트는 최대 300 자입니다")
    String pswdHint,

    @JsonProperty(access = JsonProperty.Access.WRITE_ONLY)
    @Size(max = 100, message = "비밀번호 정답은 최대 100 자입니다")
    String pswdCrans,
    
    @Size(max = 50, message = "권한명은 최대 50 자입니다")
    String role,

    @Size(max = 20, message = "사번은 최대 20 자입니다")
    String emplNo,

    @Size(max = 12, message = "성별 코드는 최대 12 자입니다")
    String gndrCd,

    @Size(max = 8, message = "생년월일은 8자입니다")
    String brthYmd,

    @Size(max = 4, message = "지역번호는 최대 4 자입니다")
    String areaNo,

    @Size(max = 4, message = "전화번호 중간자리는 최대 4 자입니다")
    String middleTelno,

    @Size(max = 4, message = "전화번호 끝자리는 최대 4 자입니다")
    String endTelno,

    @Size(max = 20, message = "회원 유형 코드는 최대 20 자입니다")
    String mbrTypeCd,

    @Size(max = 11, message = "팩스 번호는 최대 11 자입니다")
    String faxNo,

    @Size(max = 12, message = "기관 코드는 최대 12 자입니다")
    String pstinstCd,

    @Size(max = 20, message = "조직 ID 는 최대 20 자입니다")
    String ognzId,

    @Size(max = 20, message = "그룹 ID 는 최대 20 자입니다")
    String groupId,

    @Size(max = 200, message = "주소는 최대 200 자입니다")
    String homeAddr,

    @Size(max = 200, message = "상세주소는 최대 200 자입니다")
    String daddr,

    @Size(max = 5, message = "우편번호는 5자입니다")
    String zip,

    @Size(max = 20, message = "사무실 전화번호는 최대 20 자입니다")
    String officeTelno,

    @Size(max = 11, message = "휴대폰 번호는 최대 11 자입니다")
    String mblTelno,

    // 정규식 앞의 `^$|` 는 **빈 문자열을 허용**한다. emlAddr 은 선택 필드인데(@NotBlank 가 없다) Bean Validation 의
    //   @Pattern 은 **null 은 건너뛰지만 빈 문자열("")은 검사하고**, 폼은 미입력을 null 이 아니라 "" 로 보낸다.
    //   선택 필드의 형식 제약은 "값이 있으면 형식을 지켜라" 여야 한다. 값이 없는 것을 형식 위반으로
    //   판정하면 그 필드는 사실상 필수가 된다 — @NotBlank 를 붙이지 않은 의도와 정면으로 어긋난다.
    @Size(max = 50, message = "이메일은 최대 50 자입니다")
    @Pattern(regexp = "^$|^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$", message = "이메일 형식이 올바르지 않습니다")
    String emlAddr,

    @Size(max = 300, message = "직함은 최대 300 자입니다")
    String ofcpsNm,

    @Size(max = 100, message = "DN 정보는 최대 100 자입니다")
    String certDnVl,

    @Size(max = 10, message = "사용자 구분은 최대 10 자입니다")
    String userSe,

    @Size(max = 12, message = "사용자 상태 코드는 최대 12 자입니다")
    String userSttsCd,
    
    String lckYn,

    LocalDateTime crtDt,
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(accessMode = Schema.AccessMode.READ_ONLY, requiredMode = Schema.RequiredMode.REQUIRED) java.util.List<String> groups,
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(accessMode = Schema.AccessMode.READ_ONLY, requiredMode = Schema.RequiredMode.REQUIRED) java.util.List<String> permissions,
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(accessMode = Schema.AccessMode.READ_ONLY, requiredMode = Schema.RequiredMode.REQUIRED) String authorizationVersion,
    /**
     * 본인이 비밀번호를 바꿔야 하는가 — 관리자가 초기화한 임시 비밀번호(V2_118)이거나 로그인 정책의 사용 기간이 지났다. 상세 조회만 채운다.
     */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(accessMode = Schema.AccessMode.READ_ONLY) Boolean passwordChangeRequired,
    /** 바꿔야 하는 이유가 사용 기간이 지난 것인가(임시 비밀번호가 아니다). 상세 조회만 채운다. */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(accessMode = Schema.AccessMode.READ_ONLY) Boolean passwordExpired,
    /** 인증앱 추가 인증을 쓰고 있는가. 상세 조회만 채우며, 복구 승인 대상인지 화면이 판단한다. */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @Schema(accessMode = Schema.AccessMode.READ_ONLY) Boolean mfaEnabled,
    /**
     * 프로필 편집 버전(V2_156). 상세·내 프로필 조회가 채우고, 프로필 수정 요청이 읽은 값을 그대로 돌려보낸다 — 다르면 409,
     * 없으면 400. 등록에서는 무시한다. 목록 행은 채우지 않는다(수정 폼은 상세를 읽은 뒤 연다).
     */
    @Schema(description = "프로필 편집 버전(V2_156). 조회한 값을 프로필 수정 요청에 그대로 돌려보낸다 — 다르면 409, 없으면 400.")
    @jakarta.validation.constraints.Min(0)
    Integer version
) {
    public UserDto withAuthorization(nuri.business.security.authorization.AuthorizationSnapshotService.Snapshot snapshot) {
        return toBuilder().groups(snapshot.groups()).permissions(snapshot.permissions())
                .authorizationVersion(snapshot.authorizationVersion())
                .role(snapshot.groups().stream().findFirst().orElse(null)).build();
    }

    /**
     * 관리자 사용자 목록용 — 휴대전화(010****5678)·이메일(ho***@example.com)을 가린다.
     *
     * <p>목록 한 번에 한 쪽 분량 사람들의 연락처 원문이 나가고, 개인정보 접근 기록은 그 목록 전체에 정보주체를 남길 수 없다.
     * 원문은 사람마다 상세 조회에서만 나간다(그 조회는 정보주체를 기록한다). 값이 없으면 비운 채 둔다 — 화면의 '미등록' 표시를
     * 지킨다. 가린 값은 '*' 를 담아, 목록 값을 그대로 다시 저장하려 하면 수정 요청 검증이 거부한다(UserProfileUpdateRequest).
     */
    public UserDto withMaskedContacts() {
        return toBuilder()
                .mblTelno(mblTelno == null || mblTelno.isBlank() ? mblTelno : nuri.foundation.core.util.PiiMaskUtil.phone(mblTelno))
                .emlAddr(emlAddr == null || emlAddr.isBlank() ? emlAddr : nuri.foundation.core.util.PiiMaskUtil.email(emlAddr))
                .build();
    }

    public UserDto(
        String userId,
        String userNm,
        String esntlId,
        String role,
        String emplNo,
        String officeTelno,
        String mblTelno,
        String emlAddr,
        String ofcpsNm,
        String ognzId,
        String userSttsCd,
        String lckYn,
        LocalDateTime crtDt
    ) {
        this(
            userId,
            userNm,
            esntlId,
            null, // pswd
            null, // pswdHint
            null, // pswdCrans
            role,
            emplNo,
            null, // gndrCd
            null, // brthYmd
            null, // areaNo
            null, // middleTelno
            null, // endTelno
            null, // mbrTypeCd
            null, // faxNo
            null, // pstinstCd
            ognzId,
            null, // groupId
            null, // homeAddr
            null, // daddr
            null, // zip
            officeTelno,
            mblTelno,
            emlAddr,
            ofcpsNm,
            null, // certDnVl
            null, // userSe
            userSttsCd,
            lckYn,
            crtDt,
            java.util.List.of(), java.util.List.of(), null, null, null, null,
            null // version — 목록 행은 편집 버전을 싣지 않는다
        );
    }

    /**
     * 엔티티에서 만드는 응답·조회용 DTO 다. 비밀번호 해시·힌트·힌트 정답은 싣지 않는다 — 이 세 필드는 가입·수정 요청으로만
     * 들어오며(JSON 쓰기 전용), 응답 쪽에 담아 두면 직렬화 설정·로그·{@code toString} 이 바뀔 때 그대로 새어 나간다.
     */
    public static UserDto from(User user) {
        if (user == null)
            return null;
        return UserDto.builder()
                .userId(Objects.requireNonNull(user.getUserId()))
                .userNm(Objects.requireNonNull(user.getUserNm()))
                .esntlId(user.getEsntlId())
                .role(user.getRole() != null ? user.getRole().name() : null)
                .emplNo(user.getEmplNo())
                .gndrCd(user.getGndrCd())
                .brthYmd(user.getBrthYmd())
                .areaNo(user.getAreaNo())
                .middleTelno(user.getMiddleTelno())
                .endTelno(user.getEndTelno())
                .faxNo(user.getFaxNo())
                .pstinstCd(user.getPstinstCd())
                .ognzId(user.getOgnzId())
                .groupId(user.getGroupId())
                .homeAddr(user.getHomeAddr())
                .daddr(user.getDaddr())
                .zip(user.getZip())
                .officeTelno(user.getOfficeTelno())
                .mblTelno(user.getMblTelno())
                .emlAddr(user.getEmlAddr())
                .ofcpsNm(user.getOfcpsNm())
                .certDnVl(user.getCertDnVl())
                .userSttsCd(user.getUserSttsCd())
                .lckYn(user.getLckYn())
                .crtDt(user.getCrtDt())
                .version(user.getEditVersion())
                .build();
    }

    public static UserDto from(User user, UserAuthority authority) {
        if (user == null) return null;
        UserDto dto = from(user);
        String roleVal = authority != null ? authority.getAuthrtId() : null;
        String userSeVal = authority != null ? authority.getMbrTypeCd() : "USR";

        return UserDto.builder()
                .userId(dto.userId())
                .userNm(dto.userNm())
                .esntlId(dto.esntlId())
                .role(roleVal)
                .emplNo(dto.emplNo())
                .gndrCd(dto.gndrCd())
                .brthYmd(dto.brthYmd())
                .areaNo(dto.areaNo())
                .middleTelno(dto.middleTelno())
                .endTelno(dto.endTelno())
                .faxNo(dto.faxNo())
                .pstinstCd(dto.pstinstCd())
                .ognzId(dto.ognzId())
                .groupId(dto.groupId())
                .homeAddr(dto.homeAddr())
                .daddr(dto.daddr())
                .zip(dto.zip())
                .officeTelno(dto.officeTelno())
                .mblTelno(dto.mblTelno())
                .emlAddr(dto.emlAddr())
                .ofcpsNm(dto.ofcpsNm())
                .certDnVl(dto.certDnVl())
                .userSe(userSeVal)
                .userSttsCd(dto.userSttsCd())
                .lckYn(dto.lckYn())
                .crtDt(dto.crtDt())
                .build();
    }
}
