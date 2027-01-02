package nuri.business.domain.auth.sso;

import java.util.Collection;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface UserExternalIdentityRepository extends JpaRepository<UserExternalIdentity, Long> {

    /** 통합로그인한 사람의 계정. */
    @Query("SELECT e.userInsdIdntfr FROM UserExternalIdentity e WHERE e.isprNm = :issuer AND e.otsdIdntIdntfr = :subject")
    Optional<String> findAccount(@Param("issuer") String issuer, @Param("subject") String subject);

    Optional<UserExternalIdentity> findByUserInsdIdntfrAndIsprNm(String esntlId, String issuer);

    /** 끊는다. 인증 서버를 바꾸기 전의 짝까지 함께 지운다. */
    @Modifying(flushAutomatically = true)
    @Query("DELETE FROM UserExternalIdentity e WHERE e.userInsdIdntfr IN :esntlIds")
    int deleteByAccounts(@Param("esntlIds") Collection<String> esntlIds);
}
