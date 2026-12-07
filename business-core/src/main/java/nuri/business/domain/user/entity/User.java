package nuri.business.domain.user.entity;

import nuri.foundation.domain.common.BaseEntity;
import jakarta.persistence.*;
import lombok.*;
import org.jspecify.annotations.NonNull;
import java.io.Serializable;
import java.math.BigInteger;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.Objects;

/**
 * 통합 사용자 정보 엔티티
 * 테이블: TB_USER_INFO
 */
@Entity
@Table(name = "tb_user_info")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class User extends BaseEntity implements Serializable {
    private static final long serialVersionUID = 1L;
    private static final BigInteger MAX_CURRENT_PASSWORD_FAILURES = BigInteger.valueOf(Integer.MAX_VALUE);

    @Id
    @Column(name = "esntl_id", length = 20)
    @NonNull
    private String esntlId;

    @Column(nullable = false, length = 20, unique = true)
    @NonNull
    private String userId;

    @Column(nullable = false, length = 12)
    private String userTypeCd = "EMP";

    @Column(nullable = false, length = 100)
    @NonNull
    private String userNm;

    @Column(nullable = false, length = 256)
    @NonNull
    private String pswd;

    @Column(length = 300)
    private String pswdHint;

    @Column(length = 300)
    private String pswdCrans;

    private LocalDateTime chgPswdLastDt;

    private Integer chgPwdCnt;

    /**
     * 관리자가 초기화해 알려 준 임시 비밀번호인가(V2_118). 'Y' 면 본인이 비밀번호를 바꾸기 전까지
     * 비밀번호 변경 밖의 기능을 쓸 수 없다. 관리자도 아는 비밀번호가 계정에 계속 남지 않게 한다.
     */
    @Column(name = "tmpr_pswd_yn", nullable = false, length = 1)
    private String tmprPswdYn = "N";

    @Column(length = 1)
    private String lckYn = "N";

    private Integer lckCnt;

    /** 인증된 세션의 현재 비밀번호 불일치 횟수. 기존 행의 NULL은 0회다. */
    @Getter(AccessLevel.NONE)
    @Column(name = "pswd_fail_nmtm", precision = 10, scale = 0)
    private BigInteger pswdFailNmtm;

    private LocalDateTime lckLastPnttm;

    /**
     * 최종로그아웃일시(V2_131). 이 시각 전에 발급된 access token 은 거부된다(JwtTokenProvider).
     *
     * <p>읽기 전용 매핑이다 — 쓰기는 {@code UserRepository#recordLogout} 의 원자적 UPDATE 만 한다. 엔티티 저장은 모든 컬럼을
     * 다시 쓰므로(동적 UPDATE 아님), 쓰기 가능하게 두면 로그아웃과 겹친 다른 저장(로그인 실패 횟수·관리자 수정)이 읽어 둔 옛
     * 값으로 로그아웃 시각을 덮어 무효화가 사라진다.
     */
    @Column(name = "last_lgt_dt", insertable = false, updatable = false)
    private LocalDateTime lastLgtDt;

    /**
     * 세션차수(V2_153). 토큰은 발급 때의 값을 담고, 이 값이 늘면 그 전에 발급된 access·refresh token 이 모두 거부된다
     * (JwtTokenProvider). 읽기 전용 매핑이다 — 쓰기는 {@code UserRepository#advanceSessionCycle} 의 원자적 UPDATE 만 한다.
     * 로그아웃 시각과 같은 이유다: 엔티티 저장은 모든 컬럼을 다시 쓰므로, 쓰기 가능하게 두면 겹친 저장이 읽어 둔 옛 차수로 무효화를
     * 되돌린다. 새 행은 DB 기본값(0)을 받는다.
     */
    @Getter(AccessLevel.NONE)
    @Column(name = "ssn_cycl", precision = 7, scale = 0, nullable = false, insertable = false, updatable = false)
    @org.hibernate.annotations.ColumnDefault("0")
    private java.math.BigInteger ssnCycl;

    /** 세션차수. 아직 DB 에서 다시 읽지 않은 새 행이면 기본값 0 이다. */
    public int getSessionCycle() {
        return ssnCycl == null ? 0 : ssnCycl.intValueExact();
    }

    @Column(length = 32)
    private String otpSecret;

    @Column(length = 100)
    private String certDnVl;

    // ■ 개인 정보
    @Column(name = "user_enrrno", length = 256)
    @Convert(converter = nuri.business.domain.common.RrnoEncryptionConverter.class)
    private String rrno;

    @Column(length = 12)
    private String gndrCd;

    @Column(length = 8)
    private String brthYmd;

    @Column(length = 320)
    private String emlAddr;

    @Column(length = 11)
    private String mblTelno;

    // ■ 주소 정보
    @Column(length = 5)
    private String zip;

    @Column(length = 200)
    private String homeAddr;

    @Column(length = 200)
    private String daddr;

    @Column(length = 4)
    private String areaNo;

    @Column(length = 4)
    private String middleTelno;

    @Column(length = 4)
    private String endTelno;

    @Column(length = 20)
    private String faxNo;

    @Column(length = 20)
    private String officeTelno;

    // ■ 조직 및 권한
    // 길이는 그룹 PK(group_id varchar(20))와 같은 도메인이다(V2_13).
    @Column(name = "group_id", length = 20)
    private String groupId;

    @Column(name = "ognz_id", length = 20)
    private String ognzId;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "group_id", referencedColumnName = "group_id", insertable = false, updatable = false,
        foreignKey = @ForeignKey(ConstraintMode.NO_CONSTRAINT))
    private nuri.business.domain.group.GroupManage groupManage;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "ognz_id", referencedColumnName = "ognz_id", insertable = false, updatable = false,
        foreignKey = @ForeignKey(ConstraintMode.NO_CONSTRAINT))
    private nuri.business.domain.organization.OrganizationManage organizationManage;

    @Column(length = 12)
    private String pstinstCd;

    @Column(length = 20)
    private String emplNo;

    @Column(length = 300)
    private String ofcpsNm;

    @Enumerated(EnumType.STRING)
    @Column(length = 50)
    private Role role = Role.USER;

    // ■ 기업 전용 (nullable)
    @Column(length = 10)
    private String bizrNo;

    @Column(length = 13)
    private String jurirNo;

    @Column(length = 300)
    private String cmpnyNm;

    @Column(length = 100)
    private String rprsvNm;

    @Column(length = 12)
    private String indutyCd;

    @Column(length = 12)
    private String entSeCd;

    // ■ 상태 및 감사
    @Column(length = 12)
    private String userSttsCd = "P";

    /**
     * 프로필 편집 버전(V2_156). JPA {@code @Version} 이 아니다 — 이 표는 로그인 실패 횟수·잠금·세션차수 같은 보안 상태를 자주 쓰므로
     * 모든 쓰기에 버전 대조를 걸면 로그인과 관리 작업이 서로 충돌한다. 프로필을 고치는 경로(UserService.updateUser)만 읽은 버전을
     * 대조하고 {@link #markProfileEdited()} 로 올린다. 소속을 바꾸는 부서 일괄 이동도 올린다.
     */
    // 기본값을 매핑에도 둔다 — 시험의 H2 스키마는 엔티티에서 만들어져, 없으면 기존 원시 INSERT(시험 고정물)가 NOT NULL 에 걸린다.
    //   PostgreSQL 은 V2_156 의 DEFAULT 0 이 같은 역할을 한다.
    @Column(name = "version", nullable = false)
    @org.hibernate.annotations.ColumnDefault("0")
    private Integer editVersion = 0;

    @Column(updatable = false, length = 8)
    private String sbscrbYmd;

    /**
     * 프로필 칸을 바꾼다. 이름은 {@code null} 이면 두고, 나머지 칸은 받은 값을 그대로 쓴다({@code null} 이면 지운다) — 보내지 않은
     * 칸을 둘지 지울지는 호출부가 정한다(UserService.updateUser 의 부분 수정 규칙). 비밀번호 힌트·주민번호·역할 같은 칸은 이 경로로
     * 바꾸지 않는다.
     */
    public void updateProfile(@NonNull ProfileChange change) {
        Objects.requireNonNull(change, "change");
        if (change.getUserNm() != null)
            this.userNm = change.getUserNm();
        this.emplNo = change.getEmplNo();
        this.areaNo = change.getAreaNo();
        this.middleTelno = change.getMiddleTelno();
        this.endTelno = change.getEndTelno();
        this.faxNo = change.getFaxNo();
        this.homeAddr = change.getHomeAddr();
        this.daddr = change.getDaddr();
        this.zip = change.getZip();
        this.officeTelno = change.getOfficeTelno();
        this.mblTelno = change.getMblTelno();
        this.emlAddr = change.getEmlAddr();
        this.ofcpsNm = change.getOfcpsNm();
        this.groupId = change.getGroupId();
        this.ognzId = change.getOgnzId();
        this.pstinstCd = change.getPstinstCd();
    }

    /**
     * {@link #updateProfile} 에 넘기는 프로필 칸. 칸 이름이 붙는 빌더로만 만든다 — 같은 String 칸이 열여섯 개라(연락처 셋·주소 셋이
     * 나란히 있다) 위치 인자로 넘기면 순서가 뒤바뀌어도 컴파일이 통과한다.
     */
    @Getter
    @Builder
    @AllArgsConstructor(access = AccessLevel.PRIVATE)
    public static final class ProfileChange {
        private final String userNm;
        private final String emplNo;
        private final String areaNo;
        private final String middleTelno;
        private final String endTelno;
        private final String faxNo;
        private final String homeAddr;
        private final String daddr;
        private final String zip;
        private final String officeTelno;
        private final String mblTelno;
        private final String emlAddr;
        private final String ofcpsNm;
        private final String groupId;
        private final String ognzId;
        private final String pstinstCd;
    }

    public void updatePassword(String pswd) {
        this.pswd = Objects.requireNonNull(pswd);
        this.chgPswdLastDt = LocalDateTime.now();
        this.tmprPswdYn = "N";
        clearCurrentPasswordFailures();
    }

    /** 관리자가 정한 비밀번호로 바꾸고, 본인이 다시 바꿔야 하는 임시 비밀번호로 표시한다. */
    public void issueTemporaryPassword(String pswd) {
        updatePassword(pswd);
        this.tmprPswdYn = "Y";
    }

    public boolean isTemporaryPassword() {
        return "Y".equals(tmprPswdYn);
    }

    /**
     * 같은 비밀번호를 새 해시 방식으로만 다시 저장한다 — 자격 변경 시각은 그대로 둔다.
     *
     * <p>{@code chgPswdLastDt} 는 이전에 발급된 access token 을 끊는 기준이다. 로그인 중의 해시
     * 업그레이드(레거시 SHA-256 → BCrypt, cost 상향)는 사용자가 비밀번호를 바꾼 것이 아니므로 이 시각을 바꾸면
     * 그 사용자의 다른 기기 세션이 이유 없이 끊긴다.
     */
    public void rehashPassword(String pswd) {
        this.pswd = Objects.requireNonNull(pswd);
    }

    public void unlockAccount() {
        this.lckYn = "N";
        this.lckCnt = 0;
        this.lckLastPnttm = null;
    }



    public void incrementLockCount() {
        if (this.lckCnt == null) {
            this.lckCnt = 1;
        } else {
            this.lckCnt++;
        }
    }

    public int incrementCurrentPasswordFailures() {
        BigInteger count = pswdFailNmtm == null ? BigInteger.ZERO : pswdFailNmtm;
        pswdFailNmtm = count.add(BigInteger.ONE).min(MAX_CURRENT_PASSWORD_FAILURES);
        return pswdFailNmtm.intValueExact();
    }

    public void clearCurrentPasswordFailures() {
        pswdFailNmtm = null;
    }

    public void updateStatus(String status) {
        this.userSttsCd = status;
    }

    public void updateOrgnztId(String ognzId) {
        this.ognzId = ognzId;
        markProfileEdited();
    }

    /** 프로필 편집 버전을 올린다 — 이 행을 읽고 프로필 수정 폼을 연 다른 사람의 저장은 409 가 된다. */
    public void markProfileEdited() {
        this.editVersion = editVersion == null ? 1 : editVersion + 1;
    }

    private User(String esntlId, String userId, String userTypeCd, String userNm, String pswd,
            String pswdHint, String pswdCrans, LocalDateTime chgPswdLastDt, Integer chgPwdCnt,
            String lckYn, Integer lckCnt, LocalDateTime lckLastPnttm, String otpSecret, String certDnVl,
            String rrno, String gndrCd, String brthYmd, String emlAddr, String mblTelno,
            String zip, String homeAddr, String daddr, String areaNo, String middleTelno, String endTelno,
            String faxNo, String officeTelno, String groupId, String ognzId, String pstinstCd,
            String emplNo, String ofcpsNm, Role role, String bizrNo, String jurirNo,
            String cmpnyNm, String rprsvNm, String indutyCd, String entSeCd, String userSttsCd, String sbscrbYmd) {
        this.esntlId = esntlId;
        this.userId = userId;
        this.userTypeCd = userTypeCd == null ? "EMP" : userTypeCd;
        this.userNm = userNm;
        this.pswd = pswd;
        this.pswdHint = pswdHint;
        this.pswdCrans = pswdCrans;
        this.chgPswdLastDt = chgPswdLastDt;
        this.chgPwdCnt = chgPwdCnt;
        this.lckYn = lckYn == null ? "N" : lckYn;
        this.lckCnt = lckCnt;
        this.lckLastPnttm = lckLastPnttm;
        this.otpSecret = otpSecret;
        this.certDnVl = certDnVl;
        this.rrno = rrno;
        this.gndrCd = gndrCd;
        this.brthYmd = brthYmd;
        this.emlAddr = emlAddr;
        this.mblTelno = mblTelno;
        this.zip = zip;
        this.homeAddr = homeAddr;
        this.daddr = daddr;
        this.areaNo = areaNo;
        this.middleTelno = middleTelno;
        this.endTelno = endTelno;
        this.faxNo = faxNo;
        this.officeTelno = officeTelno;
        this.groupId = groupId;
        this.ognzId = ognzId;
        this.pstinstCd = pstinstCd;
        this.emplNo = emplNo;
        this.ofcpsNm = ofcpsNm;
        this.role = role == null ? Role.USER : role;
        this.bizrNo = bizrNo;
        this.jurirNo = jurirNo;
        this.cmpnyNm = cmpnyNm;
        this.rprsvNm = rprsvNm;
        this.indutyCd = indutyCd;
        this.entSeCd = entSeCd;
        this.userSttsCd = userSttsCd == null ? "P" : userSttsCd;
        this.sbscrbYmd = sbscrbYmd;
    }

    @Builder
    public static User create(String esntlId, String userId, String userTypeCd, String userNm, String pswd,
            String pswdHint, String pswdCrans, LocalDateTime chgPswdLastDt, Integer chgPwdCnt,
            String lckYn, Integer lckCnt, LocalDateTime lckLastPnttm, String otpSecret, String certDnVl,
            String rrno, String gndrCd, String brthYmd, String emlAddr, String mblTelno,
            String zip, String homeAddr, String daddr, String areaNo, String middleTelno, String endTelno,
            String faxNo, String officeTelno, String groupId, String ognzId, String pstinstCd,
            String emplNo, String ofcpsNm, Role role, String bizrNo, String jurirNo,
            String cmpnyNm, String rprsvNm, String indutyCd, String entSeCd, String userSttsCd, String sbscrbYmd) {
        return new User(esntlId, userId, userTypeCd, userNm, pswd, pswdHint, pswdCrans, chgPswdLastDt, chgPwdCnt,
                lckYn, lckCnt, lckLastPnttm, otpSecret, certDnVl, rrno, gndrCd, brthYmd, emlAddr, mblTelno,
                zip, homeAddr, daddr, areaNo, middleTelno, endTelno, faxNo, officeTelno, groupId, ognzId, pstinstCd,
                emplNo, ofcpsNm, role, bizrNo, jurirNo, cmpnyNm, rprsvNm, indutyCd, entSeCd, userSttsCd, sbscrbYmd);
    }

    /**
     * 계정을 잠근다. <b>잠금 시각(lckLastPnttm)을 반드시 함께 기록</b>한다.
     *
     * <p>시각 없이 {@code lckYn} 만 세우면 자동 해제의 기준 시점이 없어 <b>영구 잠금</b>이 되고,
     * 사용자는 관리자 개입 없이는 복구할 수 없다.
     */
    public void lockAccount() {
        this.lckYn = "Y";
        this.lckLastPnttm = LocalDateTime.now();
    }

    /** 현재 잠금 상태 여부. */
    public boolean isLocked() {
        return "Y".equalsIgnoreCase(this.lckYn);
    }

    /**
     * 잠금 유효기간이 지났는지 여부(자동 해제 판정용). 경계값(정확히 lockDuration 경과)은 만료로 본다.
     *
     * <p><b>[결정] lckLastPnttm 이 null 이면 '만료'로 간주한다.</b> 잠금 시각을 남기지 않던 시절에
     * 잠긴 레거시 행이나 DB 에서 직접 {@code lck_yn='Y'} 로 세팅된 행을 <b>영구 잠금으로 방치하지
     * 않기 위한</b> 의도적 선택이다. 자동 해제되어도 인증은 그대로 비밀번호 검증을 거치므로
     * 공격자가 얻는 것은 '실패 카운터 재시작'뿐이며 인증 우회는 성립하지 않는다.
     * (관리자에 의한 영구 정지가 제품 요구로 생기면 lckYn 이 아니라 userSttsCd 로 표현할 것.)
     */
    public boolean hasLockExpired(Duration lockDuration) {
        if (this.lckLastPnttm == null) {
            return true;
        }
        return !this.lckLastPnttm.plus(lockDuration).isAfter(LocalDateTime.now());
    }

    // loginId(user_id) 는 불변이라 바꾸는 메서드를 두지 않는다 — 가변 자연키는 fk_tb_login_policy_tb_user_info(user_id
    //   UNIQUE 대상) 등 loginId 로 거는 참조를 깨뜨린다. 변경이 필요해지면 Expand-and-Contract + 참조 재키잉으로 설계한다.
}

