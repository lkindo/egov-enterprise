package nuri.business.domain.meeting;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;
import java.util.Objects;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import nuri.foundation.domain.common.BaseEntity;

/** 안건 하나. 저장할 때마다 순서대로 다시 적으므로 순서가 곧 번호다. */
@Entity
@Table(name = "tb_mtg_agnd")
@IdClass(MeetingAgendaId.class)
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class MeetingAgenda extends BaseEntity {

    @Id
    @Column(name = "mtg_sn")
    private Long mtgSn;

    @Id
    @Column(name = "sort_seq")
    private Integer sortSeq;

    @Column(nullable = false, length = 300)
    private String agndNm;

    /** 논의와 결정. 회의 전에는 비어 있다. */
    @Column(length = 4000)
    private String agndCn;

    public static MeetingAgenda of(Long mtgSn, int order, String name, String content) {
        MeetingAgenda agenda = new MeetingAgenda();
        agenda.mtgSn = Objects.requireNonNull(mtgSn, "mtgSn");
        agenda.sortSeq = order;
        agenda.write(name, content);
        return agenda;
    }

    public void write(String name, String content) {
        this.agndNm = Objects.requireNonNull(name, "name");
        this.agndCn = content;
    }
}
