package nuri.business.domain.board;

import java.sql.Timestamp;
import java.time.format.DateTimeFormatter;

/**
 * H2 시험 DB 의 {@code fn_bbs_pst_base_ymd} — PostgreSQL 함수(V2_167)와 같은 값을 돌려준다(schema-h2.sql 의 CREATE ALIAS).
 * 시작일이 작성일자(yyyyMMdd)보다 사전순으로 뒤면 시작일, 아니면 작성일자이고, 작성일시가 없으면 빈 문자열이다.
 */
public final class H2BoardPostingBaseKey {

    private static final DateTimeFormatter YMD = DateTimeFormatter.BASIC_ISO_DATE;

    private H2BoardPostingBaseKey() {
    }

    public static String of(Timestamp crtDt, String pstBgngYmd) {
        String created = crtDt == null ? null : crtDt.toLocalDateTime().format(YMD);
        String base = pstBgngYmd != null && created != null && pstBgngYmd.compareTo(created) > 0 ? pstBgngYmd : created;
        return base == null ? "" : base;
    }
}
