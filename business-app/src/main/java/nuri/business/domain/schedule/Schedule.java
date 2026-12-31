package nuri.business.domain.schedule;

import nuri.foundation.domain.common.BaseEntity;
import jakarta.persistence.*;
import lombok.*;

import java.io.Serializable;
import java.time.LocalDateTime;

/**
 * 일정 엔티티 (tb_schdl_info)
 *
 * <p>[Phase 5.2 규범] 클래스 레벨 Lombok 생성자/빌더를 제거하고 빌더는 정적 팩토리
 * {@link #create}에 @Builder 배치. 기존 package 호출부 호환은 명시적 package-private 생성자가 유지한다.
 */
@Entity
@Table(name = "tb_schdl_info")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class Schedule extends BaseEntity implements Serializable {
    private static final long serialVersionUID = 1L;

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long schdlSn;

    /** 낙관적 잠금 버전(V2_133). 화면이 읽은 값과 다르면 다른 사람이 먼저 고친 것이다(서비스가 409 로 거부한다). */
    @Version
    private Integer version;

    @Column(length = 12)
    private String schdlSeCd;

    /** 소유구분코드. 공유 범위가 넓어져도 주관은 바뀌지 않는다. */
    @Column(length = 1, updatable = false)
    private String psnSeCd;

    public static final String PERSONAL = "1";
    public static final String DEPARTMENT = "2";
    public static final String COMPANY = "3";

    public boolean isOfficial() {
        return psnSeCd != null && !PERSONAL.equals(psnSeCd);
    }

    public void designateOrganizer(String ownership) {
        if (schdlSn != null || psnSeCd != null) {
            throw new IllegalStateException("등록한 일정의 주관을 바꿀 수 없습니다.");
        }
        psnSeCd = ownership;
    }

    @Column(length = 300, nullable = false)
    private String schdlNm;

    @Column(length = 4000)
    private String schdlCn;

    @Column(length = 12)
    private String reptSeCd;

    @Column(length = 8)
    private String schdlBgngYmd;

    @Column(length = 8)
    private String schdlEndYmd;

    /** 시작·종료 시각(HHmm). 둘 다 비면 종일이고, {@link #changeTimes} 로만 바꾼다. */
    @Column(length = 4)
    private String schdlBgngHm;

    @Column(length = 4)
    private String schdlEndHm;

    /** 미리 알림을 보낼 때({@link ScheduleReminder}). 비면 보내지 않는다. */
    @Column(length = 12)
    private String bfhdNotiSeCd;

    /**
     * 미리 알림을 보낼 시각. 보내면 예약 실행이 비우므로 값이 있으면 아직 보내지 않은 것이다. 일정을 고치는 쪽은 행을 잠그며 다시 읽은
     * 뒤({@link ScheduleRepositoryCustom#refreshForUpdate})에만 저장한다 — 잠그기 전에 읽은 값을 쓰면 보낸 알림을 되살린다.
     */
    private LocalDateTime notiPrnmntDt;

    /** 같은 반복의 첫 회차 번호(V2_177). 첫 회차도 자기 번호를 가지며, 한 번짜리 일정은 비어 있다. 첫 회차가 지워져도 남는다. */
    private Long reptSchdlSn;

    @Transient
    private String schdlIpAddr;

    @Column(length = 20)
    private String schdlPicId;

    // [V2_13] varchar(30)→20 정렬: 파일 마스터 PK(atch_file_sn varchar(20))와 도메인 일치 (기존 값 0건 실측)
    private Long atchFileSn;

    // Additional fields used in service
    @Column(length = 20)
    private String schdlDeptId;
    @Column(length = 12)
    private String schdlKndCd;
    @Column(length = 100)
    private String schdlPlcNm;
    @Column(length = 12)
    private String schdlImprtCd;

    Schedule(Long schdlSn, String schdlSeCd, String schdlNm, String schdlCn, String reptSeCd,
            String schdlBgngYmd, String schdlEndYmd, String schdlIpAddr, String schdlPicId, Long atchFileSn,
            String schdlDeptId, String schdlKndCd, String schdlPlcNm, String schdlImprtCd) {
        this.schdlSn = schdlSn;
        this.schdlSeCd = schdlSeCd;
        this.schdlNm = schdlNm;
        this.schdlCn = schdlCn;
        this.reptSeCd = reptSeCd;
        this.schdlBgngYmd = schdlBgngYmd;
        this.schdlEndYmd = schdlEndYmd;
        this.schdlIpAddr = schdlIpAddr;
        this.schdlPicId = schdlPicId;
        this.atchFileSn = atchFileSn;
        this.schdlDeptId = schdlDeptId;
        this.schdlKndCd = schdlKndCd;
        this.schdlPlcNm = schdlPlcNm;
        this.schdlImprtCd = schdlImprtCd;
    }

    /**
     * 일정 생성 정적 팩토리(빌더 진입점). {@code Schedule.builder()...build()} 호출부는 그대로 동작한다.
     */
    @Builder
    public static Schedule create(Long schdlSn, String schdlSeCd, String schdlNm, String schdlCn, String reptSeCd,
            String schdlBgngYmd, String schdlEndYmd, String schdlIpAddr, String schdlPicId, Long atchFileSn,
            String schdlDeptId, String schdlKndCd, String schdlPlcNm, String schdlImprtCd) {
        return new Schedule(schdlSn, schdlSeCd, schdlNm, schdlCn, reptSeCd, schdlBgngYmd, schdlEndYmd, schdlIpAddr,
                schdlPicId, atchFileSn, schdlDeptId, schdlKndCd, schdlPlcNm, schdlImprtCd);
    }

    public void update(String schdlNm, String schdlCn, String schdlSeCd, String schdlBgngYmd, String schdlEndYmd,
                       String reptSeCd, String schdlPicId, Long atchFileSn) {
        this.schdlNm = schdlNm;
        this.schdlCn = schdlCn;
        this.schdlSeCd = schdlSeCd;
        this.schdlBgngYmd = schdlBgngYmd;
        this.schdlEndYmd = schdlEndYmd;
        this.reptSeCd = reptSeCd;
        this.schdlPicId = schdlPicId;
        this.atchFileSn = atchFileSn;
    }

    /** 일정의 기간. 시작일을 알 수 없는 옛 일정은 null 이다. */
    public SchedulePeriod period() {
        return SchedulePeriod.of(schdlBgngYmd, schdlBgngHm, schdlEndYmd, schdlEndHm);
    }

    /** 시작·종료 시각을 정한다. 둘 다 null 이면 종일이다. */
    public void changeTimes(String schdlBgngHm, String schdlEndHm) {
        this.schdlBgngHm = schdlBgngHm;
        this.schdlEndHm = schdlEndHm;
    }

    /** 미리 알림을 보낼 때와 다음에 보낼 시각을 정한다. 보낼 시각이 null 이면 보내지 않는다. */
    public void changeReminder(String bfhdNotiSeCd, LocalDateTime notiPrnmntDt) {
        this.bfhdNotiSeCd = bfhdNotiSeCd;
        this.notiPrnmntDt = notiPrnmntDt;
    }

    /** 반복의 회차로 묶는다. 등록할 때 한 번만 부른다. */
    public void joinRepeat(Long firstSchdlSn) {
        this.reptSchdlSn = firstSchdlSn;
    }

    /** 참석자만 바뀐 저장도 버전을 올린다. 올리지 않으면 동시에 고친 두 사람 중 나중 저장이 앞의 참석자 변경을 덮는다. */
    public void markAttendeesChanged(LocalDateTime at) {
        setMdfcnDt(at);
    }

    /** 공유 대상 부서를 정한다. 소유자의 부서로만 부른다 — 수정자의 부서가 아니다. */
    public void shareWithDepartment(String schdlDeptId) {
        this.schdlDeptId = schdlDeptId;
    }

    public void updateAll(String schdlNm, String schdlCn, String schdlSeCd, String schdlKndCd, String schdlBgngYmd, String schdlEndYmd,
                       String schdlPlcNm, String schdlImprtCd, String schdlPicId, String reptSeCd) {
        updateAll(schdlNm, schdlCn, schdlSeCd, schdlKndCd, schdlBgngYmd, schdlEndYmd,
                schdlPlcNm, schdlImprtCd, schdlPicId, reptSeCd, this.atchFileSn);
    }

    public void updateAll(String schdlNm, String schdlCn, String schdlSeCd, String schdlKndCd, String schdlBgngYmd, String schdlEndYmd,
                       String schdlPlcNm, String schdlImprtCd, String schdlPicId, String reptSeCd, Long atchFileSn) {
        this.schdlNm = schdlNm;
        this.schdlCn = schdlCn;
        this.schdlSeCd = schdlSeCd;
        this.schdlKndCd = schdlKndCd;
        this.schdlBgngYmd = schdlBgngYmd;
        this.schdlEndYmd = schdlEndYmd;
        this.schdlPlcNm = schdlPlcNm;
        this.schdlImprtCd = schdlImprtCd;
        this.schdlPicId = schdlPicId;
        this.reptSeCd = reptSeCd;
        this.atchFileSn = atchFileSn;
    }
}
