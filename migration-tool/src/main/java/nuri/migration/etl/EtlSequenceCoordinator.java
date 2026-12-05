package nuri.migration.etl;

import nuri.migration.adapter.SourceReadSessionPolicy;
import nuri.migration.etl.EtlExecutor.TableResult;
import nuri.migration.keymap.KeyMapRegistry;
import nuri.migration.mapping.MappingIndex;
import nuri.migration.model.MappingSpec.TableMapping;
import nuri.migration.schema.MigrationSchemaManager;
import nuri.migration.state.MigrationStateStore;
import nuri.migration.verify.ReconciliationRun;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.sql.DataSource;
import java.math.BigInteger;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * ETL 실행 전후의 시퀀스 계획/동기화, 복제 역할(`session_replication_role`), 제어 스키마 초기화,
 * 세션·DataSource 사전 검증을 맡는다.
 */
public final class EtlSequenceCoordinator {

    private EtlSequenceCoordinator() {}

    static List<TargetSequenceSynchronizer.Target> planTargetSequences(
            DataSource targetDs,
            List<TableMapping> orderedTables
    ) {
        try (Connection target = targetDs.getConnection()) {
            return TargetSequenceSynchronizer.plan(target, orderedTables);
        } catch (SQLException failure) {
            throw new IllegalStateException("대상 시퀀스 카탈로그를 읽지 못해 적재를 시작하지 않습니다", failure);
        }
    }

    /**
     * 실행한 테이블마다 재설정 기록이나 실패를 결과에 붙인다. 실패는 그 테이블의 오류가 되어 run 을 FAILED 로 만든다.
     * {@code isolatedKeys} 는 표·컬럼마다 격리한 행의 정수 키 최댓값이다 — 재설정 목표가 그 번호 뒤까지 간다(ADR-0029 L3b).
     */
    static void synchronizeTargetSequences(
            DataSource targetDs,
            List<TargetSequenceSynchronizer.Target> plan,
            List<TableResult> results,
            Map<String, Map<String, BigInteger>> isolatedKeys
    ) {
        if (plan.isEmpty()) {
            return;
        }
        Map<String, List<TargetSequenceSynchronizer.SequenceReset>> resets = new LinkedHashMap<>();
        Map<String, List<String>> failures = new LinkedHashMap<>();
        // [ADR-0029 L3c] 결과와 재설정 대상은 매핑 라벨로 잇는다 — 한 소스를 나눈 두 매핑의 재설정이 서로 섞이지 않는다.
        Set<String> ranTables = new HashSet<>();
        for (TableResult result : results) {
            ranTables.add(resultLabel(result));
        }
        try (Connection target = targetDs.getConnection()) {
            for (TargetSequenceSynchronizer.Target planned : plan) {
                String table = planned.mapping().toLowerCase(Locale.ROOT);
                if (!ranTables.contains(table)) {
                    continue;
                }
                BigInteger isolatedMax = isolatedKeys.getOrDefault(table, Map.of())
                        .get(planned.column().toLowerCase(Locale.ROOT));
                try {
                    resets.computeIfAbsent(table, ignored -> new ArrayList<>())
                            .add(TargetSequenceSynchronizer.apply(target, planned, isolatedMax));
                } catch (SQLException failure) {
                    EtlExecutor.safeRollback(target);
                    failures.computeIfAbsent(table, ignored -> new ArrayList<>())
                            .add(sequenceFailure(planned, "SQL_EXECUTION_FAILED"));
                } catch (IllegalStateException failure) {
                    EtlExecutor.safeRollback(target);
                    failures.computeIfAbsent(table, ignored -> new ArrayList<>())
                            .add(sequenceFailure(planned, failure.getMessage()));
                }
            }
        } catch (SQLException connectionFailure) {
            for (TargetSequenceSynchronizer.Target planned : plan) {
                String table = planned.mapping().toLowerCase(Locale.ROOT);
                if (ranTables.contains(table)) {
                    failures.computeIfAbsent(table, ignored -> new ArrayList<>())
                            .add(sequenceFailure(planned, "SQL_EXECUTION_FAILED"));
                }
            }
        }
        for (int i = 0; i < results.size(); i++) {
            TableResult result = results.get(i);
            String table = resultLabel(result);
            if (!resets.containsKey(table) && !failures.containsKey(table)) {
                continue;
            }
            List<String> errors = new ArrayList<>(result.errors());
            errors.addAll(failures.getOrDefault(table, List.of()));
            results.set(i, new TableResult(result.sourceTable(), result.targetTable(), result.read(),
                    result.transformed(), result.written(), errors, resets.getOrDefault(table, List.of()),
                    result.nullified(), result.mappingId(), result.lookupMisses(), result.isolated(),
                    result.isolations()));
        }
    }

    /** 결과의 매핑 라벨(소문자). {@link TargetSequenceSynchronizer.Target#mapping} 과 같은 규칙이다. */
    private static String resultLabel(TableResult result) {
        String label = result.mappingId() == null ? result.sourceTable() : result.sourceTable() + "#" + result.mappingId();
        return label.toLowerCase(Locale.ROOT);
    }

    private static String sequenceFailure(TargetSequenceSynchronizer.Target planned, String reason) {
        return "시퀀스 재설정 실패(" + planned.targetTable() + "." + planned.column() + "): " + reason;
    }

    /**
     * 제어 스키마를 만들거나(확인이 있으면) 올리고, 기존 keymap·checkpoint 를 읽는다. 재개 가드(ADR-0029 L3c)가 이 run 의
     * checkpoint 에 있는데 mapping 에 없는 매핑 id 를 찾으면 run 상태를 바꾸거나 행을 쓰기 전에 멈춘다.
     */
    static void initializeCommitState(
            JdbcTemplate target,
            KeyMapRegistry registry,
            MigrationStateStore state,
            List<TableMapping> declared,
            boolean controlSchemaUpgradeAcknowledged
    ) {
        new MigrationSchemaManager().migrateAndValidate(target, controlSchemaUpgradeAcknowledged);
        registry.preload(target); // 재실행 멱등: 기존 대응 재사용
        state.initialize(target, declared);
    }

    /** 매핑 색인 오류를 고정 어휘로 알린다. 문구는 소스 표기·매핑 id 뿐이다. */
    static MappingIndex requireMappingIndex(List<TableMapping> tables) {
        MappingIndex index = MappingIndex.of(tables);
        if (!index.errors().isEmpty()) {
            throw new IllegalArgumentException(index.errors().getFirst());
        }
        return index;
    }

    static void requireSourceReadSession(
            SourceReadSessionPolicy policy,
            boolean sourceFreezeAcknowledged
    ) {
        if (policy == null || !policy.supported()) {
            throw new IllegalStateException("source read session policy is unsupported");
        }
        if (policy.sourceFreezeRequired() && !sourceFreezeAcknowledged) {
            throw new IllegalStateException("source freeze acknowledgement is required");
        }
    }

    static DataSource requireDataSource(JdbcTemplate jdbc, String boundary) {
        DataSource dataSource = jdbc == null ? null : jdbc.getDataSource();
        if (dataSource == null) {
            throw new IllegalArgumentException(boundary + " DataSource가 없습니다.");
        }
        return dataSource;
    }

    /** 이 매핑에서 시퀀스를 재설정할 대상 컬럼(소문자). COMMIT 이 아니거나 none 선언뿐이면 비어 있다. */
    static Set<String> sequenceColumns(List<TargetSequenceSynchronizer.Target> plan, TableMapping table) {
        Set<String> columns = new HashSet<>();
        String mapping = MappingIndex.label(table);
        for (TargetSequenceSynchronizer.Target planned : plan) {
            if (planned.sequence() != null && planned.mapping().equalsIgnoreCase(mapping)) {
                columns.add(planned.column().toLowerCase(Locale.ROOT));
            }
        }
        return columns;
    }

    /**
     * [ADR-0029 L4 D2] 대사가 활성이면 원천을 읽기 전에 대상 연결 하나로 복제 역할을 본다. origin 이 아니면 첫 표의 결과에 고정
     * 사유만 남기고 아무것도 읽지 않는다 — 원천 표 전체를 훑는 집계·사전 검사보다 먼저 멈춘다.
     */
    static TableResult requireOriginRole(DataSource targetDs, List<TableMapping> orderedTables,
                                         ReconciliationRun reconciliation) {
        if (!reconciliation.active() || orderedTables.isEmpty()) {
            return null;
        }
        try (Connection target = targetDs.getConnection()) {
            if (replicationRoleOrigin(target, reconciliation)) {
                return null;
            }
        } catch (SQLException failure) {
            throw new IllegalStateException("대상 세션의 복제 역할을 읽지 못해 적재를 시작하지 않습니다", failure);
        }
        TableMapping first = orderedTables.getFirst();
        return new TableResult(first.source(), first.target(), 0, 0, 0,
                List.of("이관 실패(" + MappingIndex.label(first) + "): SESSION_REPLICATION_ROLE_NOT_ORIGIN"),
                List.of(), Map.of(), EtlExecutor.resultMappingId(first));
    }

    /**
     * [ADR-0029 L4 D2] PostgreSQL 대상 쓰기 연결의 {@code session_replication_role} 이 origin 인가. replica 세션에서는 기본
     * ({@code tgenabled = 'O'}) RI 트리거가 발화하지 않아 물리 FK 집행을 증명할 수 없으므로 그 표를 쓰지 않는다. local 세션은
     * 기본 트리거가 발화하지만 origin 만 받는다(보수적). 결과는 대사 홀더에 남긴다. PostgreSQL 이 아니면 확인하지 않는다(승인
     * workflow 의 대상은 PostgreSQL 이다).
     */
    static boolean replicationRoleOrigin(Connection target, ReconciliationRun reconciliation)
            throws SQLException {
        if (!"PostgreSQL".equals(target.getMetaData().getDatabaseProductName())) {
            return true;
        }
        boolean origin;
        try (Statement statement = target.createStatement();
             ResultSet rows = statement.executeQuery("SELECT current_setting('session_replication_role')")) {
            origin = rows.next() && "origin".equals(rows.getString(1));
        }
        reconciliation.replicationRole(origin);
        return origin;
    }
}
