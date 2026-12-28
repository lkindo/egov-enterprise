package nuri.business.domain.board;

import org.jspecify.annotations.NonNull;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import nuri.foundation.core.stats.StatsTimestamp;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

@Repository
public interface BoardRepository extends JpaRepository<Board, Long>, BoardRepositoryCustom {
        @Override
        @NonNull
        Optional<Board> findById(@NonNull Long id);

        @Override
        @Transactional
        void deleteById(@NonNull Long id);

        /**
         * 게시판 내 최대 정렬순번. 숨김 행 조건을 두지 않아 <b>제약이 보는 것과 동일한 집합</b>을 본다 — 유니크 제약
         * {@code uk_tb_bbs_item_thread_pos = UNIQUE(bbs_id, sort_ordr, ans_sn)} 는 숨김(use_yn='N') 행도 점유한다. 숨김 행을 빼고
         * 세면 상위 순번 글이 숨김 처리됐을 때 MAX 가 낮게 나와, 새 글(MAX + 1)이 이미 점유된 순번을 받고
         * <b>duplicate key → 409</b> 로 등록이 영구 실패한다.
         */
        @Query(value = "SELECT COALESCE(MAX(sort_ordr), 0) FROM tb_bbs_item WHERE bbs_id = :bbsId",
                        nativeQuery = true)
        Long findMaxSortOrdr(@Param("bbsId") String bbsId);

        /**
         * 논리 삭제하지 않은 게시글 수({@code use_yn} 일치). 통계의 '전체 등록 건수' 가 쓴다 — 일자별 등록 건수
         * ({@link #countPostsByDate})와 같은 조건이라, 같은 화면의 두 수치가 삭제한 글 수만큼 어긋나지 않는다.
         */
        long countByUseYn(String useYn);

        /**
         * 날짜별 게시글 등록 건수.
         *
         * <p>⚠ {@code use_yn = 'Y'} 를 <b>명시</b>한다. {@code Board} 의 삭제는 논리 삭제
         * ({@code delete()} 가 useYn 을 'N' 으로 바꾼다)이고, 논리 삭제는 질의의 조건으로만 가린다.
         * 빠뜨리면 <b>지운 글이 통계를 부풀린다.</b>
         */
        default List<Object[]> countPostsByDate(String fromDate, String toDate) {
                return countPostsPerDay(StatsTimestamp.parse(fromDate), StatsTimestamp.parse(toDate));
        }

        /** 일자 형식은 Hibernate 가 벤더 함수로 만든다. */
        @Query("""
                        SELECT format(b.crtDt as 'yyyy-MM-dd') AS statsDate, COUNT(b) AS cnt
                        FROM Board b
                        WHERE b.useYn = 'Y'
                          AND b.crtDt >= :fromDate AND b.crtDt < :toDate
                        GROUP BY format(b.crtDt as 'yyyy-MM-dd')
                        ORDER BY statsDate DESC
                        """)
        List<Object[]> countPostsPerDay(
                        @Param("fromDate") LocalDateTime fromDate,
                        @Param("toDate") LocalDateTime toDate);

        /**
         * 반개방 구간 [fromDate, toDate) 안의 게시글 수. {@link #countPostsByDate} 와 같은 조건이되 날짜별로
         * 묶지 않는다 — 실시간 대시보드가 오늘 건수 하나만 필요해서다.
         */
        default long countPostsBetween(String fromDate, String toDate) {
                return countPostsInRange(StatsTimestamp.parse(fromDate), StatsTimestamp.parse(toDate));
        }

        @Query("""
                        SELECT COUNT(b)
                        FROM Board b
                        WHERE b.useYn = 'Y'
                          AND b.crtDt >= :fromDate AND b.crtDt < :toDate
                        """)
        long countPostsInRange(
                        @Param("fromDate") LocalDateTime fromDate,
                        @Param("toDate") LocalDateTime toDate);

        /**
         * 영구 삭제를 막아야 하는 게시글 보유 게시판 ID를 조회한다. 단건 판정도 이 질의 하나를 쓴다(ADR-0040 A0).
         *
         * <p>물리 FK가 보는 전체 행과 같은 집합을 봐야 하므로 숨김 행 조건을 두지 않는다.
         * 숨김 게시글도 남아 있으면 마스터 물리 삭제는 안전하지 않다.
         */
        @Query(value = "SELECT DISTINCT bbs_id FROM tb_bbs_item WHERE bbs_id IN (:bbsIds)", nativeQuery = true)
        List<String> findBbsIdsHavingAnyArticles(@Param("bbsIds") List<String> bbsIds);

        /**
         * 좋아요 수 원자 증가. 엔티티를 읽어 필드를 올리는 read-modify-write 는 동시 요청에서 증가분을 잃는다.
         *
         * <p>아래 {@link #increaseInqCntAtomic} 처럼 SET 절이 {@code like_cnt} 만 갱신한다 — {@code version} 컬럼을
         * 건드리지 않아 편집자의 낙관적 락을 오염시키지 않는다.
         * {@code clearAutomatically} 로 1차 캐시의 스테일 엔티티를 비워, 갱신 후 재조회가 실제 값을 읽게 한다.
         *
         * <p><b>{@code use_yn = 'Y'} 조건이 있는 이유.</b> 논리 삭제는 질의의 조건으로만 가린다. 조건이 없으면
         * <b>숨김 처리된 글에도 좋아요가 올라가고</b> "없는 글이면 404" 계약이 조용히 깨진다. 조건을 쿼리에 두면
         * {@code affected == 0} 이 그대로 404 판정 재료가 되어 원자성과 계약이 <b>한 번의 왕복</b>으로 함께 성립한다.
         * (조회수 {@link #increaseInqCntAtomic} 는 숨김 글 집계가 무해하므로 조건을 두지 않는다 —
         * 두 메서드의 차이는 의도한 것이다.)
         */
        @Transactional
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query(value = "UPDATE tb_bbs_item SET like_cnt = COALESCE(like_cnt, 0) + 1 "
                        + "WHERE pst_sn = :pstSn AND use_yn = 'Y'",
                        nativeQuery = true)
        int incrementLikeCntAtomic(@Param("pstSn") Long pstSn);

        /**
         * 추천 수 원자 감소 — 추천 취소에서 이력 행을 실제로 지웠을 때만 부른다(ADR-0040 결정 6, {@code BoardService#cancelLike}).
         *
         * <p>증가({@link #incrementLikeCntAtomic})와 같은 이유로 네이티브다 — {@code version} 을 건드리지 않아 편집 중인 작성자가
         * 409 를 받지 않는다. {@code use_yn} 조건은 두지 않는다 — 이력과 짝을 이루는 감소라, 글이 그 사이 논리 삭제돼도 되돌린다
         * (댓글 수 {@link #adjustCmntCntAtomic} 의 감소 규칙과 같다). {@code GREATEST(..., 0)} 은 이중 방어다 — 감소는 이력 DELETE
         * 영향 수로 한 번만 일어나지만, 어긋난 옛 값이 있어도 음수가 되지 않는다.
         */
        @Transactional
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query(value = "UPDATE tb_bbs_item SET like_cnt = GREATEST(COALESCE(like_cnt, 0) - 1, 0) WHERE pst_sn = :pstSn",
                        nativeQuery = true)
        int decrementLikeCntAtomic(@Param("pstSn") Long pstSn);

        /**
         * 게시판에서 기준일(yyyyMMdd)에 고정 중인 글 수 — 상단 고정 상한 판정의 재료다(ADR-0040 결정 5).
         *
         * <p>목록 정렬의 고정 판정({@code BoardPredicate.pinActiveOn})과 같은 조건이다: 고정 표시가 Y 이고 종료일이 기준일과 같거나
         * 뒤다. 비밀글·게시 기간 밖의 글로는 거르지 않는다 — 누구에게 보이든 고정 칸을 차지하므로, 보이는 고정 글 수가 늘 센 수
         * 이하다. 논리 삭제는 질의의 조건으로만 가리므로 {@code use_yn = 'Y'} 를 명시한다(지운 글은 세지 않는다).
         * 호출부가 게시판 마스터 행을 잠근 뒤 부른다 — 같은 게시판의 동시 고정이 이 집계를 직렬로 본다.
         */
        @Query(value = """
                        SELECT COUNT(*)
                        FROM tb_bbs_item
                        WHERE bbs_id = :bbsId
                          AND use_yn = 'Y'
                          AND upend_fix_yn = 'Y'
                          AND upend_fix_end_ymd >= :today
                        """, nativeQuery = true)
        long countActivePins(@Param("bbsId") String bbsId, @Param("today") String today);

        /**
         * 상단 고정·해제를 한 문장으로 쓴다(ADR-0040 결정 5). 엔티티의 고정 컬럼은 {@code updatable = false} 라 이 경로가 유일한 쓰기다.
         *
         * <p><b>{@code version}·감사 컬럼을 건드리지 않는다.</b> 고정은 운영자 행위라 게시판 변경 이력이 남기고, 그 사이 열어 둔 작성자
         * 수정이 409 가 되지 않는다(조회수·추천 수 원자 UPDATE 와 같은 이유). 경로 게시판의 지우지 않은 글만 바꾼다 — 영향 수가
         * 대상 수와 다르면 호출부가 롤백한다(동시 삭제 경합).
         *
         * @param endYmd 고정 종료일(yyyyMMdd). 해제면 null 이다. 형 없는 null 바인딩을 피하려고 문장을 나눈다.
         * @return 영향 행 수
         */
        default int updatePin(String bbsId, List<Long> pstSns, String yn, String endYmd) {
                return endYmd == null ? updatePinWithoutEndDate(bbsId, pstSns, yn) : updatePinUntil(bbsId, pstSns, yn, endYmd);
        }

        @Transactional
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query(value = """
                        UPDATE tb_bbs_item
                        SET upend_fix_yn = :yn, upend_fix_end_ymd = :endYmd
                        WHERE bbs_id = :bbsId
                          AND pst_sn IN (:pstSns)
                          AND use_yn = 'Y'
                        """, nativeQuery = true)
        int updatePinUntil(@Param("bbsId") String bbsId, @Param("pstSns") List<Long> pstSns,
                        @Param("yn") String yn, @Param("endYmd") String endYmd);

        @Transactional
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query(value = """
                        UPDATE tb_bbs_item
                        SET upend_fix_yn = :yn, upend_fix_end_ymd = NULL
                        WHERE bbs_id = :bbsId
                          AND pst_sn IN (:pstSns)
                          AND use_yn = 'Y'
                        """, nativeQuery = true)
        int updatePinWithoutEndDate(@Param("bbsId") String bbsId, @Param("pstSns") List<Long> pstSns, @Param("yn") String yn);

        /**
         * 조회수 원자 증가. SET 절은 {@code inq_cnt} 만 갱신하고 {@code @Version} 컬럼({@code version})은 <b>건드리지 않는다</b> —
         * 그래서 조회수 증가만으로 편집 중인 작성자의 수정 요청이 버전 불일치(409)가 되지 않는다.
         *
         * <p>메서드 레벨 {@code @Transactional} 은 이 파일의 {@code deleteById} 선례를 따른다.
         * 건별 트랜잭션이라 한 건의 실패가 배치 전체를 되돌리지 않는다.
         *
         * @return 영향 행 수. 0 이면 해당 게시글이 없다(삭제된 글의 조회수 등).
         */
        @Transactional
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query(value = "UPDATE tb_bbs_item SET inq_cnt = COALESCE(inq_cnt, 0) + :delta WHERE pst_sn = :pstSn",
                        nativeQuery = true)
        int increaseInqCntAtomic(@Param("pstSn") Long pstSn, @Param("delta") int delta);

        /**
         * 댓글 수 변화량을 board 소유 행에서 원자적으로 반영한다.
         *
         * <p>단일 {@code UPDATE ... SET cmnt_cnt = GREATEST(...)} 이므로 동시 {@code +1/-1}의
         * read-modify-write 유실이 없다. 하한 0은 중복 삭제나 방어적 감소가 음수 통계를 만들지 않게
         * 한다. nullable 레거시 행은 {@code COALESCE}로 0에서 시작한다.
         *
         * <p>네이티브 벌크 UPDATE 는 감사 컬럼과 {@code version}을 건드리지 않는다. 따라서 비동기
         * 리스너의 SYSTEM 감사값 덮어쓰기와 게시글 편집의 낙관적 락 위양성도 만들지 않는다.
         *
         * <p>delta는 이미 어긋난 절대값을 복구하지 못하므로 기준값은 Flyway V2_87이 {@code cmnt_cnt}를 실제 활성 댓글 수로
         * 일회성 정합했다. 런타임은 이 경계를 지키기 위해 댓글 저장소를 다시 세지 않고 단건 변화량만 반영한다.
         *
         * @return 영향 행 수. 등록({@code +1})은 활성 게시글만, 삭제({@code -1})는 게시글의
         *         논리 삭제와 경합해도 물리 키가 일치하면 반영한다.
         */
        @Transactional
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query(value = """
                        UPDATE tb_bbs_item
                        SET cmnt_cnt = GREATEST(COALESCE(cmnt_cnt, 0) + :delta, 0)
                        WHERE bbs_id = :bbsId
                          AND pst_sn = :pstSn
                          AND (use_yn = 'Y' OR :delta < 0)
                        """, nativeQuery = true)
        int adjustCmntCntAtomic(
                        @Param("bbsId") String bbsId,
                        @Param("pstSn") Long pstSn,
                        @Param("delta") int delta);

        /**
         * 그 사람들이 쓴 글의 버전을 올린다. 글의 행을 잠그므로, 앞서 저장 중이던 수정은 끝날 때까지 기다리고 그 뒤에 오는 수정은 버전이
         * 달라 거부된다. 계정을 지우는 동안 그 글에 수정 이력이 새로 생기지 않게 이력을 지우기 전에 부른다(ADR-0077). 버전이 비어 있는
         * 옛 글은 비운 채로 둔다 — 고칠 수 없는 글이라 이력도 생기지 않고, 값을 채우면 막아 둔 수정이 열린다.
         */
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("UPDATE Board b SET b.version = b.version + 1 WHERE b.userId IN :userIds")
        int advanceVersionByUserIdIn(@Param("userIds") List<String> userIds);

        // [V2_12 결속] 사용자 삭제 시 게시글 저자를 시스템 계정으로 재귀속 — 콘텐츠 보존 정책
        // (fk_tb_bbs_item_tb_user_info NO ACTION 하에서 저자 행 삭제 전 필수)
        @Modifying(clearAutomatically = true, flushAutomatically = true)
        @Query("UPDATE Board b SET b.userId = :newUserId WHERE b.userId IN :userIds")
        int reassignAuthorByUserIdIn(@Param("userIds") List<String> userIds,
                        @Param("newUserId") String newUserId);

        /**
         * 매뉴얼 AI 채팅이 색인할 공개 FAQ 게시글 목록.
         *
         * <p>비밀글·논리 삭제·게시 기간 밖·비활성 게시판·커뮤니티 전용 게시판의 글을 모두 제외해
         * 로그인한 일반 사용자가 {@code /help}에서 열람 가능한 공개 FAQ만 반환한다.
         */
        @Query("""
                        SELECT b
                        FROM Board b
                        JOIN b.boardMaster m
                        WHERE b.bbsId = :bbsId
                          AND b.useYn = 'Y'
                          AND (b.scrtYn = 'N' OR b.scrtYn IS NULL)
                          AND (b.pstBgngYmd IS NULL OR b.pstBgngYmd = '' OR b.pstBgngYmd <= :today)
                          AND (b.pstEndYmd IS NULL OR b.pstEndYmd = '' OR b.pstEndYmd >= :today)
                          AND m.useYn = 'Y'
                          AND m.cmntySn IS NULL
                        ORDER BY CASE WHEN b.upendFixYn = 'Y' AND b.upendFixEndYmd >= :today THEN 0 ELSE 1 END ASC,
                                 b.crtDt DESC, b.pstSn ASC
                        """)
        List<Board> findPublicFaqEntries(
                        @Param("bbsId") String bbsId,
                        @Param("today") String today,
                        Pageable pageable);
}
