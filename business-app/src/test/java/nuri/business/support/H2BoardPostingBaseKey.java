package nuri.business.support;

import java.sql.Timestamp;
import java.time.format.DateTimeFormatter;

/**
 * H2 시험 DB 의 {@code fn_bbs_pst_base_ymd} — PostgreSQL 함수(V2_167)와 같은 값을 돌려준다(schema-h2.sql 의 CREATE ALIAS).
 * 시작일이 작성일자(yyyyMMdd)보다 사전순으로 뒤면 시작일, 아니면 작성일자이고, 작성일시가 없으면 빈 문자열이다.
 *
 * <p>게시판 폴더가 아니라 공용 시험 지원 패키지에 둔다. test 프로필이 기능과 무관하게 초기화에 쓰는 schema-h2.sql 이 이 클래스를 이름 문자열로 가리키는데,
 * 생성기는 문자열을 의존으로 보지 않는다 — 게시판 폴더에 두면 게시판을 뺀 구성에서 클래스만 지워져 스키마 스크립트가 실패한다.
 * 그래서 게시판 타입을 import 하지 않는다.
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
