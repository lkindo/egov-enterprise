package nuri.migration.protect;

import nuri.migration.etl.EtlContractSupport;
import nuri.migration.lookup.LookupRef;
import nuri.migration.model.MappingSpec;
import nuri.migration.model.MappingSpec.ColumnMapping;
import nuri.migration.model.MappingSpec.IdentityComponentSpec;
import nuri.migration.model.MappingSpec.TableMapping;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * mapping 의 보호 컬럼 선언을 {@link ProtectedTargetColumns} 와 대조한다.
 *
 * <p>매핑 검증({@code MappingValidator})과 적재 시작({@code EtlExecutor}) 두 곳이 같은 판정을 쓴다. 위반 문구는
 * 대상 테이블·컬럼 이름만 담고 값·키·선언 원문을 담지 않는다.
 */
public final class ColumnProtectionPlan {

    /** 이관 도구가 암호화해 쓸 대상 컬럼. */
    public record ProtectedColumn(String targetTable, String column, ProtectedTargetColumns.Entry entry,
                                   ColumnProtection protection) {
        public ProtectedColumn(String targetTable, String column, ProtectedTargetColumns.Entry entry) {
            this(targetTable, column, entry, entry.protection());
        }
    }

    private record SourceColumnKey(String table, String column) {}

    private record EncryptedSource(String targetName, SourceColumnKey key, TableMapping ownerTable, String rawSource) {}

    private final Map<String, ProtectedColumn> columns;
    private final List<String> violations;

    private ColumnProtectionPlan(Map<String, ProtectedColumn> columns, List<String> violations) {
        this.columns = Map.copyOf(columns);
        this.violations = List.copyOf(violations);
    }

    public static ColumnProtectionPlan of(MappingSpec spec) {
        Map<String, ProtectedColumn> columns = new LinkedHashMap<>();
        List<String> violations = new ArrayList<>();
        List<EncryptedSource> encryptedSources = new ArrayList<>();
        for (TableMapping table : spec.tables()) {
            if (table == null || table.target() == null) {
                continue;
            }
            for (ColumnMapping column : table.columns()) {
                if (column != null && column.target() != null) {
                    inspect(table, column, columns, violations);
                    if (column.encrypt() != null && !isBlank(column.source())) {
                        String rawSource = column.source().trim();
                        encryptedSources.add(new EncryptedSource(
                                table.target() + "." + column.target(),
                                resolveSourceColumn(table, rawSource),
                                table,
                                norm(rawSource)));
                    }
                }
            }
            rejectKeyUse(table, violations);
        }
        // 1:N 분할 매핑·타 테이블 조회 조인에서 암호화 대상 소스 컬럼을 형제 매핑이나 보관 덤프가 평문으로 쓰지 못하도록 교차 검사한다.
        rejectSourceKeyUse(spec, encryptedSources, violations);
        rejectArchiveUse(spec, encryptedSources, violations);
        return new ColumnProtectionPlan(columns, violations);
    }

    public List<String> violations() {
        return violations;
    }

    /** 키는 {@link #key(String, String)} 형식이다. */
    public Map<String, ProtectedColumn> columns() {
        return columns;
    }

    static String key(String targetTable, String column) {
        return ProtectedTargetColumns.unqualified(targetTable) + "." + column.toLowerCase(Locale.ROOT);
    }

    private static void inspect(TableMapping table, ColumnMapping column,
                                Map<String, ProtectedColumn> columns, List<String> violations) {
        String name = table.target() + "." + column.target();
        Optional<ProtectedTargetColumns.Entry> registered = ProtectedTargetColumns.find(table.target(), column.target());
        if (column.encrypt() == null) {
            registered.ifPresent(entry -> violations.add(name + ": 온라인 앱이 암호화해 저장하는 컬럼입니다 — "
                    + (entry.protection().migratable()
                    ? "encrypt: " + entry.protection().id() + " 를 선언해야 평문으로 쓰지 않습니다"
                    : "이관 도구가 만들 수 없는 보호 방식이라 매핑할 수 없습니다(온라인 앱에서 다시 만듭니다)")));
            return;
        }
        Optional<ColumnProtection> declared = ColumnProtection.byId(column.encrypt());
        if (declared.isEmpty()) {
            violations.add(name + ": 알 수 없는 encrypt 방식입니다");
            return;
        }
        if (registered.isEmpty()) {
            violations.add(name + ": 온라인 앱이 암호화하지 않는 컬럼에 encrypt 를 선언했습니다");
            return;
        }
        if (!registered.get().allows(declared.get())) {
            violations.add(name + ": encrypt 방식이 온라인 앱의 보호 방식과 다릅니다");
            return;
        }
        if (!declared.get().migratable()) {
            violations.add(name + ": 이관 도구가 만들 수 없는 보호 방식이라 매핑할 수 없습니다(온라인 앱에서 다시 만듭니다)");
            return;
        }
        if (column.constant() != null || isBlank(column.source())) {
            violations.add(name + ": encrypt 컬럼은 const 없이 source 로만 채웁니다");
            return;
        }
        if (!isBlank(column.codemap()) || !isBlank(column.type()) || !isBlank(column.fkRef())) {
            violations.add(name + ": encrypt 컬럼에는 codemap·type·fkRef 를 함께 쓸 수 없습니다");
            return;
        }
        columns.put(key(table.target(), column.target()),
                new ProtectedColumn(table.target(), column.target(), registered.get(), declared.get()));
    }

    /** 보호 컬럼은 암호문이 키가 되므로 idStrategy·identity·복합 FK 의 대상 컬럼으로 쓸 수 없다. */
    private static void rejectKeyUse(TableMapping table, List<String> violations) {
        List<String> keyColumns = new ArrayList<>();
        if (table.idStrategy() != null && table.idStrategy().column() != null) {
            keyColumns.add(table.idStrategy().column());
        }
        if (table.identity() != null) {
            table.identity().targetComponents().stream().map(IdentityComponentSpec::column).forEach(keyColumns::add);
        }
        for (MappingSpec.CompositeForeignKey foreignKey : table.foreignKeys()) {
            foreignKey.targetComponents().stream().map(IdentityComponentSpec::column).forEach(keyColumns::add);
        }
        for (String column : keyColumns) {
            if (ProtectedTargetColumns.find(table.target(), column).isPresent()) {
                violations.add(table.target() + "." + column + ": 보호 컬럼은 식별자·참조 키로 쓸 수 없습니다");
            }
        }
    }

    /**
     * 암호화할 소스 값은 키로도 쓸 수 없다. 정렬 키·idStrategy.sourceKey·identity·복합 FK·fkRef 의 소스 값은 평문 그대로
     * 제어 테이블({@code tb_migration_checkpoint.source_key}·{@code tb_migration_key_map.legacy_key})에 남기 때문이다.
     * 주민번호만 키인 테이블은 지금 적재할 수 없다(GAP-MIG-002). [ADR-0029 L3c·L3d] 같은 소스를 나눠 읽는 형제 매핑과
     * 타 테이블 조회 조인({@code key.from}·{@code lookup.source/key.to})까지 물리 {@code (테이블, 컬럼)} 축으로 교차 검사한다.
     * 변환된 {@code targetKey}·식별자 대상 컬럼을 채우는 소스 컬럼도 {@code tb_migration_checkpoint.target_key} 에 평문으로
     * 남으므로 함께 검사한다.
     */
    private static void rejectSourceKeyUse(MappingSpec spec, List<EncryptedSource> encryptedSources,
                                           List<String> violations) {
        if (encryptedSources.isEmpty()) {
            return;
        }
        Set<String> emitted = new LinkedHashSet<>();
        for (TableMapping table : spec.tables()) {
            if (table == null) {
                continue;
            }
            Set<SourceColumnKey> resolvedKeys = new HashSet<>();
            Set<String> rawKeys = new HashSet<>();
            collectKeySources(table, resolvedKeys, rawKeys);
            for (EncryptedSource origin : encryptedSources) {
                boolean matched = !origin.key().table().isEmpty()
                        ? resolvedKeys.contains(origin.key())
                        : origin.ownerTable() == table && rawKeys.contains(origin.rawSource());
                if (matched) {
                    String message = origin.targetName()
                            + ": 암호화할 소스 값을 정렬·식별자·참조 키로 쓸 수 없습니다(평문이 제어 테이블에 남습니다)";
                    if (emitted.add(message)) {
                        violations.add(message);
                    }
                }
            }
        }
    }

    private static void collectKeySources(TableMapping table, Set<SourceColumnKey> resolvedKeys, Set<String> rawKeys) {
        for (String key : table.effectiveOrderKeys()) {
            addKeySource(table, key, resolvedKeys, rawKeys);
        }
        if (table.idStrategy() != null) {
            addKeySource(table, table.idStrategy().sourceKey(), resolvedKeys, rawKeys);
        }
        if (table.identity() != null) {
            for (IdentityComponentSpec component : table.identity().sourceComponents()) {
                if (component != null) {
                    addKeySource(table, component.column(), resolvedKeys, rawKeys);
                }
            }
        }
        for (MappingSpec.CompositeForeignKey foreignKey : table.foreignKeys()) {
            if (foreignKey == null) {
                continue;
            }
            for (IdentityComponentSpec component : foreignKey.sourceComponents()) {
                if (component != null) {
                    addKeySource(table, component.column(), resolvedKeys, rawKeys);
                }
            }
        }
        for (MappingSpec.Lookup lookup : table.lookups()) {
            if (lookup == null || lookup.key() == null) {
                continue;
            }
            addKeySource(table, lookup.key().from(), resolvedKeys, rawKeys);
            if (!isBlank(lookup.key().to())) {
                if (!isBlank(lookup.source())) {
                    resolvedKeys.add(new SourceColumnKey(norm(lookup.source()), norm(lookup.key().to())));
                } else if (!isBlank(lookup.alias())) {
                    addKeySource(table, lookup.alias().trim() + "." + lookup.key().to().trim(), resolvedKeys, rawKeys);
                }
            }
        }
        Set<String> targetIdentityCols = targetIdentityColumns(table);
        for (ColumnMapping column : table.columns()) {
            if (column == null || column.encrypt() != null || isBlank(column.source())) {
                continue;
            }
            // encrypt 컬럼 자신의 fkRef 는 위(inspect)에서 따로 거부한다.
            if (!isBlank(column.fkRef())
                    || (column.target() != null && targetIdentityCols.contains(norm(column.target())))) {
                addKeySource(table, column.source(), resolvedKeys, rawKeys);
            }
        }
    }

    private static Set<String> targetIdentityColumns(TableMapping table) {
        Set<String> targets = new HashSet<>();
        String primary = EtlContractSupport.targetIdentityColumn(table);
        if (!isBlank(primary)) {
            targets.add(norm(primary));
        }
        if (table.idStrategy() != null && !isBlank(table.idStrategy().column())) {
            targets.add(norm(table.idStrategy().column()));
        }
        if (table.identity() != null) {
            for (IdentityComponentSpec component : table.identity().targetComponents()) {
                if (component != null && !isBlank(component.column())) {
                    targets.add(norm(component.column()));
                }
            }
        }
        return targets;
    }

    private static void addKeySource(TableMapping table, String expression,
                                     Set<SourceColumnKey> resolvedKeys, Set<String> rawKeys) {
        if (isBlank(expression)) {
            return;
        }
        rawKeys.add(norm(expression));
        resolvedKeys.add(resolveSourceColumn(table, expression));
    }

    private static SourceColumnKey resolveSourceColumn(TableMapping table, String expression) {
        String trimmed = expression.trim();
        LookupRef ref = LookupRef.parse(trimmed);
        if (ref != null && !isBlank(ref.alias()) && !isBlank(ref.column())) {
            MappingSpec.Lookup lookup = table.lookup(ref.alias().trim());
            if (lookup != null) {
                String lookupSource = isBlank(lookup.source()) ? "" : norm(lookup.source());
                return new SourceColumnKey(lookupSource, norm(ref.column()));
            }
        }
        String tableName = isBlank(table.source()) ? "" : norm(table.source());
        return new SourceColumnKey(tableName, norm(trimmed));
    }

    /**
     * [ADR-0029 L3c·L3e] 암호화해 적재할 소스 값은 외부 보관 덤프에 넣을 수 없다 — 덤프는 원시 값을 평문 그대로 담으므로 대상에서
     * 암호화한 값이 덤프에 평문으로 남는다. 같은 소스를 나눠 읽는 모든 분할 매핑과 조회 조인으로 암호화한 원천 테이블까지
     * 물리 {@code (테이블, 컬럼)} 축으로 대조하며, 덤프 정렬 키({@code archive.orderByKeys})도 평문 기록 대상이라 함께 본다.
     * 원장은 같은 소스 컬럼을 확정·보관에 함께 두지 못하게 막지만, 손으로 고친 mapping 도 여기서 멈춘다.
     */
    private static void rejectArchiveUse(MappingSpec spec, List<EncryptedSource> encryptedSources,
                                         List<String> violations) {
        if (encryptedSources.isEmpty()) {
            return;
        }
        Set<String> emitted = new LinkedHashSet<>();
        for (MappingSpec.ArchiveDump archive : spec.archives()) {
            if (archive == null || isBlank(archive.source())) {
                continue;
            }
            String archiveTable = norm(archive.source());
            Set<String> dumpedColumns = new HashSet<>();
            for (String dumped : archive.columns()) {
                if (!isBlank(dumped)) {
                    dumpedColumns.add(norm(dumped));
                }
            }
            for (String orderKey : archive.orderByKeys()) {
                if (!isBlank(orderKey)) {
                    dumpedColumns.add(norm(orderKey));
                }
            }
            for (EncryptedSource origin : encryptedSources) {
                if (!origin.key().table().isEmpty()
                        && origin.key().table().equals(archiveTable)
                        && dumpedColumns.contains(origin.key().column())) {
                    String message = origin.targetName()
                            + ": 암호화할 소스 값은 외부 보관 덤프에 넣을 수 없습니다(덤프에 평문으로 남습니다)";
                    if (emitted.add(message)) {
                        violations.add(message);
                    }
                }
            }
        }
    }

    private static String norm(String value) {
        return value.trim().toLowerCase(Locale.ROOT);
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
