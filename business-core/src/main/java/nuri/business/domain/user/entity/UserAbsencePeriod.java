package nuri.business.domain.user.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.core.util.ServiceTime;
import nuri.foundation.domain.common.BaseEntity;

/**
 * 부재 기간 — 승인된 휴가처럼 다른 업무가 확정한 부재다.
 *
 * <p>{@link UserAbsence}(사람마다 한 행, 관리자가 적는 부재와 대리결재)와 따로 둔다. 그 행에 휴가를 적으면 관리자가 정한 기간과
 * 대리결재자를 덮고, 한 사람의 두 번째 휴가를 담지 못한다. 휴가 종류와 사유는 두지 않는다 — 이 표를 보는 사람은 부재인지만 안다.
 * 날짜는 한국 날짜(yyyyMMdd)이며 양 끝을 포함한다. 취소는 지우지 않고 취소일시를 적는다.
 */
@Entity
@Table(name = "tb_user_absn_prd", uniqueConstraints = @UniqueConstraint(name = "uk_tb_user_absn_prd_bss_doc_no", columnNames = "bss_doc_no"))
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class UserAbsencePeriod extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "absn_prd_sn")
    private Long absnPrdSn;

    /** 부재인 사용자(esntlId). */
    @Column(length = 20, nullable = false, updatable = false)
    private String userId;

    @Column(length = 8, nullable = false, updatable = false)
    private String absnBgngYmd;

    @Column(length = 8, nullable = false, updatable = false)
    private String absnEndYmd;

    /** 이 기간을 확정한 문서. 유일하므로 한 문서가 두 번 더해지지 않는다. */
    @Column(length = 100, nullable = false, updatable = false)
    private String bssDocNo;

    private LocalDateTime rtrcnDt;

    public static UserAbsencePeriod create(String userId, String absnBgngYmd, String absnEndYmd, String bssDocNo) {
        if (Objects.requireNonNull(absnBgngYmd).compareTo(Objects.requireNonNull(absnEndYmd)) > 0) {
            throw new IllegalArgumentException("부재 종료일은 시작일과 같거나 그 뒤여야 한다");
        }
        UserAbsencePeriod period = new UserAbsencePeriod();
        period.userId = Objects.requireNonNull(userId);
        period.absnBgngYmd = absnBgngYmd;
        period.absnEndYmd = absnEndYmd;
        period.bssDocNo = Objects.requireNonNull(bssDocNo);
        return period;
    }

    /** 부재 판정에 쓰는 오늘(한국 날짜, yyyyMMdd). 같은 형식의 글이라 사전순 비교가 날짜 비교와 같다. */
    public static String todayYmd() {
        return LocalDate.now(ServiceTime.clock()).format(DateTimeFormatter.BASIC_ISO_DATE);
    }

    /** 취소되지 않았고 오늘이나 그 뒤까지 남았는가. */
    public boolean remains() {
        return rtrcnDt == null && absnEndYmd.compareTo(todayYmd()) >= 0;
    }

    public boolean isCancelled() {
        return rtrcnDt != null;
    }

    public void cancel(LocalDateTime at) {
        this.rtrcnDt = Objects.requireNonNull(at);
    }
}
