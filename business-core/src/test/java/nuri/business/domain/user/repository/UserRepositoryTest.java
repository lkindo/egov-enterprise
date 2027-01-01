package nuri.business.domain.user.repository;


import nuri.business.core.harness.HibernateHarnessConfig;
import nuri.business.core.harness.HibernateQueryCounterInspector;
import nuri.business.core.harness.QueryCountInspector;
import nuri.business.domain.user.entity.Role;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.entity.UserAbsence;
import nuri.business.support.PersistenceTestSupport;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.data.domain.PageRequest;

import jakarta.persistence.EntityManager;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;

@Import({HibernateHarnessConfig.class, HibernateQueryCounterInspector.class})
@DisplayName("UserRepository 테스트")
class UserRepositoryTest extends PersistenceTestSupport {

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private EntityManager em;

    private User testUser;

    @BeforeEach
    void setUp() {
        testUser = User.builder()
                .userId("testUser")
                .esntlId("USR_000000000001")
                .userNm("테스트유저")
                .pswd("password")
                .emlAddr("test@example.com")
                .role(Role.USER)
                .build();
        userRepository.save(testUser);
    }

    @Test
    @DisplayName("🚨 [V2_156] 그룹 삭제의 벌크 그룹 해제는 그 사용자의 편집 버전을 올리고, 다른 사용자는 그대로 둔다")
    void groupReleaseBumpsEditVersion() {
        userRepository.saveAndFlush(User.builder().userId("member").esntlId("USR_MEMBER_00001").userNm("소속").pswd("p")
                .groupId("GRP_GONE").role(Role.USER).build());

        int cleared = userRepository.clearGroupIdByGroupIdIn(java.util.List.of("GRP_GONE"));
        em.clear();

        assertThat(cleared).isEqualTo(1);
        User reloaded = userRepository.findByUserId("member").orElseThrow();
        assertThat(reloaded.getGroupId()).isNull();
        assertThat(reloaded.getEditVersion()).as("그 사이 열어 둔 수정 폼의 저장은 409 가 된다").isEqualTo(1);
        assertThat(userRepository.findByUserId("testUser").orElseThrow().getEditVersion()).isZero();
    }

    @Test
    @DisplayName("표시 이름은 탈퇴 전 비활성 사용자도 포함하고 식별자와 이름만 한 번 읽는다")
    void displayNamesUseOnlyTwoColumns() {
        userRepository.saveAndFlush(User.builder().userId("inactive").esntlId("USR_INACTIVE").userNm("이전 수신자")
                .userSttsCd("D").pswd("p").role(Role.USER).build());
        em.clear();

        QueryCountInspector.start();
        try {
            assertThat(userRepository.findRecordedNames(java.util.Collections.singletonList(null))).isEmpty();
            assertThat(QueryCountInspector.getQueries()).isEmpty();
            var names = userRepository.findRecordedNames(java.util.Arrays.asList(
                    "USR_INACTIVE", testUser.getEsntlId(), null, "USR_INACTIVE", "missing"));
            assertThat(names).containsExactlyInAnyOrderEntriesOf(java.util.Map.of(
                    "USR_INACTIVE", "이전 수신자", testUser.getEsntlId(), testUser.getUserNm()));
            assertThat(QueryCountInspector.getQueries()).singleElement().asString()
                    .containsPattern("(?i)select +[a-z0-9_]+[.]esntl_id, *[a-z0-9_]+[.]user_nm +from ");
        } finally {
            QueryCountInspector.clear();
        }
    }

    @Test
    @DisplayName("사용자 ID로 조회")
    void findById() {
        Optional<User> found = userRepository.findByUserId("testUser");
        assertThat(found).isPresent();
        assertThat(found.get().getUserNm()).isEqualTo("테스트유저");
    }

    @Test
    @DisplayName("esntlId로 조회")
    void findByEsntlId() {
        Optional<User> found = userRepository.findByEsntlId("USR_000000000001");
        assertThat(found).isPresent();
        assertThat(found.get().getUserId()).isEqualTo("testUser");
    }

    @Test
    void absenceFilterUsesInternalIdsBeforePagingAndCounting() {
        for (int i = 1; i <= 4; i++) {
            userRepository.save(User.builder().userId("member" + i).esntlId("USR_MEMBER_" + i)
                    .userNm("담당자" + i).pswd("p").role(Role.USER).build());
        }
        em.persist(UserAbsence.create("USR_MEMBER_1", "N"));
        em.persist(UserAbsence.create("USR_MEMBER_3", "Y"));
        em.persist(UserAbsence.create("USR_MEMBER_4", "Y"));
        em.persist(UserAbsence.create(testUser.getEsntlId(), "Y"));

        var filter = UserListFilter.of(null, null, null, true);
        var second = userRepository.getPagedUserList("member", filter, PageRequest.of(1, 1));
        assertThat(second.getTotalElements()).isEqualTo(2);
        assertThat(second.getContent()).extracting(row -> row.userId()).containsExactly("member4");
        assertThat(userRepository.getPagedUserList(null, filter, PageRequest.of(0, 10)).getTotalElements()).isEqualTo(3);
    }

    @Test
    @DisplayName("getPagedUserList - 키워드 없음")
    void getPagedUserList_NoKeyword() {
        var result = userRepository.getPagedUserList(null, UserListFilter.NONE, PageRequest.of(0, 10));
        assertThat(result.getContent()).isNotEmpty();
    }

    @Test
    @DisplayName("getPagedUserList - 키워드 있음")
    void getPagedUserList_WithKeyword() {
        var result = userRepository.getPagedUserList("testUser", UserListFilter.NONE, PageRequest.of(0, 10));
        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).userId()).isEqualTo("testUser");
    }

    @Test
    @DisplayName("[DIP B5 F4] 목록 행은 상태·부서·잠금을 싣고, 그 세 가지로 좁힐 수 있다")
    void getPagedUserList_filtersByStatusDeptAndLock() {
        userRepository.save(User.builder().userId("lockedOne").esntlId("LOCK_001").userNm("잠긴사람").pswd("pw")
                .role(Role.USER).userSttsCd("P").ognzId("ORG_A").lckYn("Y").build());
        userRepository.save(User.builder().userId("pendingOne").esntlId("PEND_001").userNm("대기사람").pswd("pw")
                .role(Role.USER).userSttsCd("A").ognzId("ORG_B").build());
        em.flush();
        em.clear();

        var locked = userRepository.getPagedUserList(null,
                UserListFilter.of(null, null, "Y"), PageRequest.of(0, 50)).getContent();
        assertThat(locked).extracting(nuri.business.service.user.dto.UserDto::userId).contains("lockedOne").doesNotContain("pendingOne");
        var row = locked.stream().filter(u -> "lockedOne".equals(u.userId())).findFirst().orElseThrow();
        assertThat(row.userSttsCd()).isEqualTo("P");
        assertThat(row.ognzId()).isEqualTo("ORG_A");
        assertThat(row.lckYn()).isEqualTo("Y");

        // 잠금 'N' 은 잠기지 않은 계정이다.
        assertThat(userRepository.getPagedUserList(null, UserListFilter.of(null, null, "N"),
                PageRequest.of(0, 50)).getContent()).extracting(nuri.business.service.user.dto.UserDto::userId)
                .contains("pendingOne").doesNotContain("lockedOne");
        assertThat(userRepository.getPagedUserList(null, UserListFilter.of("A", "ORG_B", null),
                PageRequest.of(0, 50)).getContent()).extracting(nuri.business.service.user.dto.UserDto::userId)
                .containsExactly("pendingOne");
    }

    @Test
    @DisplayName("[2026-10-18] 관리자 목록은 휴대전화·이메일을 가리고 사무실 전화는 그대로 싣는다 — 원문은 상세 조회만 낸다")
    void getPagedUserList_masksMobileAndEmail() {
        userRepository.save(User.builder().userId("contactOne").esntlId("CONTACT_001").userNm("연락처사람").pswd("pw")
                .role(Role.USER).mblTelno("01012345678").emlAddr("hong.gildong@example.com").officeTelno("02-1234-5678")
                .build());
        userRepository.save(User.builder().userId("noContact").esntlId("CONTACT_002").userNm("연락처없음").pswd("pw")
                .role(Role.USER).build());
        em.flush();
        em.clear();

        var rows = userRepository.getPagedUserList("Contact", UserListFilter.NONE, PageRequest.of(0, 50)).getContent();
        var masked = rows.stream().filter(u -> "contactOne".equals(u.userId())).findFirst().orElseThrow();
        assertThat(masked.mblTelno()).isEqualTo("010****5678");
        assertThat(masked.emlAddr()).isEqualTo("ho***@example.com");
        assertThat(masked.officeTelno()).as("업무 연락처는 가리지 않는다").isEqualTo("02-1234-5678");
        var empty = rows.stream().filter(u -> "noContact".equals(u.userId())).findFirst().orElseThrow();
        assertThat(empty.mblTelno()).as("없는 값은 가린 값으로 만들지 않는다").isNull();
        assertThat(empty.emlAddr()).isNull();

        assertThat(userRepository.findByUserId("contactOne").orElseThrow().getMblTelno())
                .as("저장값은 원문 그대로다").isEqualTo("01012345678");
    }

    @Test
    @DisplayName("[2026-10-18] refreshForUpdate 는 메모리 변경을 버리고 DB 의 현재 값을 다시 읽는다")
    void refreshForUpdateRereadsTheCurrentRow() {
        em.flush();
        User loaded = userRepository.findByUserId("testUser").orElseThrow();
        em.createNativeQuery("UPDATE tb_user_info SET lck_cnt = 4 WHERE esntl_id = 'USR_000000000001'").executeUpdate();
        loaded.incrementLockCount();

        userRepository.refreshForUpdate(loaded);

        assertThat(loaded.getLckCnt()).as("다른 트랜잭션이 커밋한 실패 횟수를 읽어야 한다").isEqualTo(4);
    }
}
