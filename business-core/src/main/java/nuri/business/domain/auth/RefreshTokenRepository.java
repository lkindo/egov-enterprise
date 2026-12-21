package nuri.business.domain.auth;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

public interface RefreshTokenRepository extends JpaRepository<RefreshToken, String> {
    Optional<RefreshToken> findByRfshTkn(String rfshTkn);

    /**
     * 사용자 삭제 시 PK 축인 esntlId 목록의 리프레시 토큰을 한 번의 bulk delete로 정리한다.
     * 엔티티 필드명 {@code userId}는 레거시 명칭이지만 실제 저장 키는 esntlId다.
     */
    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM RefreshToken token WHERE token.userId IN :esntlIds")
    int deleteAllByEsntlIdIn(@Param("esntlIds") List<String> esntlIds);

    /**
     * 제시된 토큰이 아직 저장된 값일 때만 회전한다 — 재발급 경합의 원자적 교체.
     *
     * <p>읽어 온 엔티티를 덮어쓰면(dirty checking) 같은 리프레시 토큰으로 <b>동시에</b> 재발급한 두 트랜잭션이
     * <b>둘 다 성공</b>하고 마지막 저장만 남아, 진 쪽 클라이언트가 <b>이미 무효화된 토큰</b>을 들고 있다가 다음 재발급에서
     * 이유 없이 로그아웃된다. 프런트의 단일 실행 계약(frontend/src/lib/api/__tests__/reissue-single-flight.test.ts)이 적은
     * "같은 토큰의 두 번째 재발급은 401" 을 이 메서드가 집행한다.
     *
     * <p>{@code rotated} 와 같은 값이 이미 저장돼 있으면 성공으로 본다 — 돌려주는 토큰이 실제로 저장된 바로 그 값이라 무효한 자격을
     * 발급하는 것이 아니다. ES256 서명은 같은 클레임이라도 매번 다른 문자열을 만들어(ADR-0060) 두 회전의 결과가 같아지는 일은 사실상
     * 없으므로, 이 분기는 같은 요청의 재시도처럼 같은 값을 다시 쓰는 경우만 받는다.
     *
     * @return 갱신된 행 수. 0 이면 그 사이 다른 재발급이 회전을 마쳤다는 뜻이다.
     */
    @Modifying(flushAutomatically = true)
    @Query("""
            UPDATE RefreshToken token
               SET token.rfshTkn = :rotated, token.mdfcnDt = :rotatedAt, token.exprtnDt = :expiresAt
             WHERE token.userId = :userId
               AND (token.rfshTkn = :presented OR token.rfshTkn = :rotated)
            """)
    int rotateIfCurrent(@Param("userId") String userId,
                        @Param("presented") String presented,
                        @Param("rotated") String rotated,
                        @Param("rotatedAt") LocalDateTime rotatedAt,
                        @Param("expiresAt") LocalDateTime expiresAt);

    /**
     * 주어진 토큰 해시가 아직 그 사용자의 저장값일 때만 행을 지운다(만료·거부한 재발급 등) — <b>호출한 트랜잭션과
     * 독립적으로</b> 커밋한다.
     *
     * <p>재발급은 행을 지운 뒤 {@code BusinessException} 을 던지는데, 그것이 {@code RuntimeException} 이라 같은
     * 트랜잭션이면 바깥 롤백이 <b>삭제도 함께 취소</b>한다. 그래서 별도 트랜잭션으로 지운다.
     *
     * <p>0 행은 실패가 아니다. 같은 만료 토큰으로 동시에 두 번 재발급하면 한쪽이 먼저 지운다 —
     * 엔티티 {@code delete} 로는 그때 Hibernate 가 행 수 불일치로 죽어 401 이어야 할 응답이 500 이 된다.
     */
    @Modifying(flushAutomatically = true)
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Query("DELETE FROM RefreshToken token WHERE token.userId = :userId AND token.rfshTkn = :presented")
    int deleteIfCurrent(@Param("userId") String userId, @Param("presented") String presented);

    /**
     * 현재 진행 중인 트랜잭션 안에서 저장 토큰 해시가 일치할 때만 삭제한다.
     * 재사용 폐기의 사용자 행 잠금·세션차수 증가·폐기 시각 기록과 한 트랜잭션으로 묶을 때 쓴다.
     */
    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM RefreshToken token WHERE token.userId = :userId AND token.rfshTkn = :presented")
    int deleteIfCurrentInCurrentTransaction(@Param("userId") String userId, @Param("presented") String presented);
}
