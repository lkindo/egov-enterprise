package nuri.business.domain.user.entity;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.LocalDateTime;

import static org.junit.jupiter.api.Assertions.*;

@DisplayName("User (사용자 엔티티) 테스트")
class UserTest {

    @Test
    @DisplayName("사용자 엔티티 빌더 확인")
    void testBuilder() {
        User user = User.builder()
                .userId("user01")
                .userNm("홍길동")
                .pswd("pwd123")
                .esntlId("ESNTL_01")
                .build();

        assertEquals("user01", user.getUserId());
        assertEquals("홍길동", user.getUserNm());
        assertEquals("EMP", user.getUserTypeCd());
        assertEquals("N", user.getLckYn());
        assertEquals(Role.USER, user.getRole());
        assertEquals("P", user.getUserSttsCd());
    }

    @Test
    @DisplayName("프로필 수정은 칸마다 이름 붙은 값을 그 칸에 쓰고, 프로필 밖 칸(비밀번호 힌트·주민번호·역할·인증서)은 두지 않는다")
    void testUpdateProfile() {
        User user = User.builder()
                .userId("user01")
                .userNm("홍길동")
                .pswd("pwd123")
                .esntlId("ESNTL_01")
                .pswdHint("hint")
                .rrno("900101-1234567")
                .role(Role.ADMIN)
                .certDnVl("crtfc123")
                .build();

        user.updateProfile(User.ProfileChange.builder()
                .userNm("김철수").emplNo("EMP001")
                .areaNo("02").middleTelno("1234").endTelno("5678").faxNo("02-123-4567")
                .homeAddr("서울").daddr("강남").zip("12345")
                .officeTelno("02-111-2222").mblTelno("010-1234-5678").emlAddr("test@test.com")
                .ofcpsNm("대리").groupId("GRP01").ognzId("ORG01").pstinstCd("PST01")
                .build());

        assertEquals("김철수", user.getUserNm());
        assertEquals("EMP001", user.getEmplNo());
        assertEquals("02", user.getAreaNo());
        assertEquals("1234", user.getMiddleTelno());
        assertEquals("5678", user.getEndTelno());
        assertEquals("02-123-4567", user.getFaxNo());
        assertEquals("서울", user.getHomeAddr());
        assertEquals("강남", user.getDaddr());
        assertEquals("12345", user.getZip());
        assertEquals("02-111-2222", user.getOfficeTelno());
        assertEquals("010-1234-5678", user.getMblTelno());
        assertEquals("test@test.com", user.getEmlAddr());
        assertEquals("대리", user.getOfcpsNm());
        assertEquals("GRP01", user.getGroupId());
        assertEquals("ORG01", user.getOgnzId());
        assertEquals("PST01", user.getPstinstCd());
        assertEquals("hint", user.getPswdHint());
        assertEquals("900101-1234567", user.getRrno());
        assertEquals(Role.ADMIN, user.getRole());
        assertEquals("crtfc123", user.getCertDnVl());
    }

    @Test
    @DisplayName("프로필 수정에서 이름이 null 이면 이름을 두고, 다른 칸의 null 은 그 칸을 지운다")
    void testUpdateProfileKeepsNameWhenAbsent() {
        User user = User.builder().userId("u").userNm("홍길동").pswd("p").esntlId("e").mblTelno("010-0000-0000").build();

        user.updateProfile(User.ProfileChange.builder().build());

        assertEquals("홍길동", user.getUserNm());
        assertNull(user.getMblTelno());
    }

    @Test
    @DisplayName("비밀번호 업데이트 확인")
    void testUpdatePassword() {
        User user = User.builder().userId("u").userNm("n").pswd("p").esntlId("e").build();
        user.updatePassword("newPwd");
        
        assertEquals("newPwd", user.getPswd());
        assertNotNull(user.getChgPswdLastDt());
    }

    @Test
    @DisplayName("계정 잠금/해제 확인")
    void testLockAndUnlock() {
        User user = User.builder().userId("u").userNm("n").pswd("p").esntlId("e").build();

        user.incrementLockCount();
        assertEquals(1, user.getLckCnt());

        user.incrementLockCount();
        assertEquals(2, user.getLckCnt());

        user.unlockAccount();
        assertEquals("N", user.getLckYn());
        assertEquals(0, user.getLckCnt());
        assertNull(user.getLckLastPnttm());
    }

    @Test
    @DisplayName("lock() 은 잠금 시각(lckLastPnttm)을 함께 기록한다 — 자동 해제의 기준")
    void testLockRecordsTimestamp() {
        User user = User.builder().userId("u").userNm("n").pswd("p").esntlId("e").build();
        assertFalse(user.isLocked());

        LocalDateTime before = LocalDateTime.now();
        user.lockAccount();

        assertTrue(user.isLocked());
        assertEquals("Y", user.getLckYn());
        // (뮤턴트: lock() 에서 lckLastPnttm 대입을 지우면 null 이 되어 이 어서션이 킬)
        assertNotNull(user.getLckLastPnttm());
        assertFalse(user.getLckLastPnttm().isBefore(before));
    }

    @Test
    @DisplayName("잠금 만료 판정 — 기간 내 미만료, 경과 시 만료")
    void testHasLockExpired() {
        User user = User.builder().userId("u").userNm("n").pswd("p").esntlId("e")
                .lckYn("Y").lckCnt(5).lckLastPnttm(LocalDateTime.now().minusMinutes(5))
                .build();

        // 5분 전 잠금 → 15분 정책에서는 아직 잠금 유지
        assertFalse(user.hasLockExpired(Duration.ofMinutes(15)));
        // 5분 정책이라면 경계값(정확히 경과)은 만료로 본다
        assertTrue(user.hasLockExpired(Duration.ofMinutes(5)));
        // 1분 정책이라면 진작 만료
        assertTrue(user.hasLockExpired(Duration.ofMinutes(1)));
    }

    @Test
    @DisplayName("[결정] lckLastPnttm 이 null 인 레거시 잠금은 '만료'로 간주 — 영구잠금 방치 금지")
    void testLegacyLockWithoutTimestampIsExpired() {
        User user = User.builder().userId("u").userNm("n").pswd("p").esntlId("e")
                .lckYn("Y").lckCnt(9).lckLastPnttm(null)
                .build();

        assertTrue(user.isLocked());
        // 시각이 없으면 해제 기준이 없다 → 만료로 처리해 사용자가 스스로 복구할 수 있게 한다.
        // (인증 우회가 아니다: 해제되어도 비밀번호 검증은 그대로 수행된다)
        assertTrue(user.hasLockExpired(Duration.ofMinutes(15)));
    }

    @Test
    @DisplayName("권한 코드 해석 확인")
    void testAuthorCode() {
        assertEquals(Role.ADMIN, Role.fromAuthorCode("ROLE_ADMIN"));
        assertEquals(Role.USER, Role.fromAuthorCode("INVALID_ROLE"));
        assertEquals(Role.USER, Role.fromAuthorCode(null));
    }

    @Test
    @DisplayName("상태 및 조직 업데이트 확인")
    void testStatusAndOgnzUpdate() {
        User user = User.builder().userId("u").userNm("n").pswd("p").esntlId("e").build();
        
        user.updateStatus("ACTIVE");
        assertEquals("ACTIVE", user.getUserSttsCd());
        
        user.updateOrgnztId("ORG123");
        assertEquals("ORG123", user.getOgnzId());
    }

}