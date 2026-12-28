package nuri.business.domain.auth.mfa;

import jakarta.persistence.LockModeType;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface MfaCredentialRepository extends JpaRepository<MfaCredential, Long>, MfaCredentialRepositoryCustom {
    Optional<MfaCredential> findBySubject(String subject);

    List<MfaCredential> findBySubjectIn(Collection<String> subjects);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT c FROM MfaCredential c WHERE c.subject = :subject")
    Optional<MfaCredential> findBySubjectForUpdate(@Param("subject") String subject);

    /** 사용 중인 계정 가운데 인증앱을 등록해 둔 계정 수. */
    @Query("SELECT COUNT(c) FROM MfaCredential c, User u"
            + " WHERE u.esntlId = c.subject AND u.userSttsCd = 'P' AND c.state = 'ACTIVE'")
    long countActiveOfUsableAccounts();

    /**
     * 사용 중인 계정 가운데 주어진 권한을 하나라도 가진 계정마다 한 행 — [내부 식별자, 인증앱 등록 여부(1/0)].
     * 권한은 로그인 때의 권한 판정과 같은 경로(계정의 그룹 → 그룹의 OPERATION 부여)로 읽는다.
     */
    @Query("""
            SELECT u.esntlId, MAX(CASE WHEN c.state = 'ACTIVE' THEN 1 ELSE 0 END)
              FROM User u
              JOIN UserAuthority m ON m.scrtyDcsnTrgtId = u.esntlId
              JOIN Authority a ON a.authrtCd = m.authrtId
              JOIN AuthorityGrant g ON g.authrtCd = m.authrtId
              LEFT JOIN MfaCredential c ON c.subject = u.esntlId
             WHERE u.userSttsCd = 'P' AND g.authrtTypeCd = 'OPERATION' AND g.authrtGrntCd IN :permissions
               AND (m.authrtEndYmd IS NULL OR m.authrtEndYmd >= :today)
             GROUP BY u.esntlId
            """)
    List<Object[]> findEnrollmentOfUsableAccountsHolding(@Param("permissions") Collection<String> permissions, @Param("today") String today);

    default List<Object[]> findEnrollmentOfUsableAccountsHolding(Collection<String> permissions) {
        return findEnrollmentOfUsableAccountsHolding(permissions, nuri.business.domain.auth.AuthorizationTerm.today());
    }
}
