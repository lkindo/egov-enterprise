package nuri.business.security.authorization;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.sql.ResultSet;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.PreparedStatementCreator;
import org.springframework.jdbc.core.RowCallbackHandler;

@DisplayName("AuthorizationSnapshotService 단위 테스트")
class AuthorizationSnapshotServiceTest {

    private static final String OPERATION = PermissionCodes.ALL.stream().sorted().findFirst().orElseThrow();
    private static final String OTHER_OPERATION = PermissionCodes.ALL.stream().sorted().skip(1).findFirst().orElseThrow();

    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final AuthorizationSnapshotService service = new AuthorizationSnapshotService(jdbc);

    /** 사용자·그룹·권한 종류·권한 코드 순서의 조회 결과 행을 그대로 흘려보낸다. */
    private void storedRows(String[]... rows) {
        doAnswer(invocation -> {
            RowCallbackHandler handler = invocation.getArgument(1);
            for (String[] row : rows) {
                ResultSet rs = mock(ResultSet.class);
                for (int column = 0; column < row.length; column++) {
                    when(rs.getString(column + 1)).thenReturn(row[column]);
                }
                handler.processRow(rs);
            }
            return null;
        }).when(jdbc).query(any(PreparedStatementCreator.class), any(RowCallbackHandler.class));
    }

    @Test
    @DisplayName("한 번의 조회로 사용자마다 그룹·작업 권한·버전 지문을 만들고, 배정이 없는 사용자도 빈 스냅숏으로 돌려준다")
    void buildsSnapshotsPerUserFromOneQuery() {
        storedRows(
                new String[] {"U1", "G_ADMIN", "OPERATION", OPERATION},
                new String[] {"U1", "G_ADMIN", "NAVIGATION", "MENU_X"},
                new String[] {"U1", "G_USER", null, null},
                new String[] {"U2", "G_AUDIT", "OPERATION", OTHER_OPERATION});

        Map<String, AuthorizationSnapshotService.Snapshot> snapshots = service.loadAll(List.of("U1", "U2", "U3"));

        verify(jdbc, times(1)).query(any(PreparedStatementCreator.class), any(RowCallbackHandler.class));
        assertThat(snapshots).containsOnlyKeys("U1", "U2", "U3");
        AuthorizationSnapshotService.Snapshot u1 = snapshots.get("U1");
        assertThat(u1.groups()).containsExactly("G_ADMIN", "G_USER");
        assertThat(u1.permissions()).containsExactly(OPERATION);
        assertThat(u1.authorizationVersion()).isEqualTo(AuthorizationSnapshotService.digest(
                PermissionCodes.CATALOG_VERSION + "\n[G_ADMIN, G_USER]\n[G_ADMIN:NAVIGATION:MENU_X, G_ADMIN:OPERATION:" + OPERATION + "]"));
        AuthorizationSnapshotService.Snapshot u2 = snapshots.get("U2");
        assertThat(u2.groups()).containsExactly("G_AUDIT");
        assertThat(u2.permissions()).containsExactly(OTHER_OPERATION);
        AuthorizationSnapshotService.Snapshot u3 = snapshots.get("U3");
        assertThat(u3.groups()).isEmpty();
        assertThat(u3.permissions()).isEmpty();
        assertThat(u3.authorizationVersion())
                .isEqualTo(AuthorizationSnapshotService.digest(PermissionCodes.CATALOG_VERSION + "\n[]\n[]"))
                .isNotEqualTo(u1.authorizationVersion())
                .isNotEqualTo(u2.authorizationVersion());

        // 한 사용자 조회는 그 사용자의 행만 받는다(질의가 IN (:ids) 로 거른다).
        storedRows(
                new String[] {"U1", "G_ADMIN", "OPERATION", OPERATION},
                new String[] {"U1", "G_ADMIN", "NAVIGATION", "MENU_X"},
                new String[] {"U1", "G_USER", null, null});
        assertThat(service.load("U1")).isEqualTo(u1);
    }

    @Test
    @DisplayName("버전 지문은 내용의 SHA-256 16진수다")
    void digestIsSha256Hex() {
        assertThat(AuthorizationSnapshotService.digest("abc"))
                .isEqualTo("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    @Test
    @DisplayName("카탈로그에 없는 작업 권한이나 모르는 권한 종류가 저장돼 있으면 스냅숏을 만들지 않고 멈춘다")
    void failsClosedOnUnknownStoredPermissions() {
        storedRows(new String[] {"U1", "G_ADMIN", "OPERATION", "NOT_A_CATALOG_CODE"});
        assertThatThrownBy(() -> service.loadAll(List.of("U1")))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("Unknown stored operation permission");

        storedRows(new String[] {"U1", "G_ADMIN", "ROLE", "ANY"});
        assertThatThrownBy(() -> service.loadAll(List.of("U1")))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("Unknown stored permission type");
    }

    @Test
    @DisplayName("대상 사용자가 없으면 조회하지 않고 빈 결과를 돌려준다")
    void emptyInputSkipsTheQuery() {
        assertThat(service.loadAll(List.of())).isEmpty();
        verify(jdbc, never()).query(any(PreparedStatementCreator.class), any(RowCallbackHandler.class));
    }
}
