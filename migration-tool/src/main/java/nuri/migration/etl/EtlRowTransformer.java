package nuri.migration.etl;

import nuri.migration.archive.ArchiveRun.TableArchive;
import nuri.migration.archive.ArchiveWriteException;
import nuri.migration.domain.DomainValueRejected;
import nuri.migration.domain.DomainViolation;
import nuri.migration.domain.TargetValueGuard;
import nuri.migration.etl.EtlExecutor.RowFailureReason;
import nuri.migration.etl.EtlExecutor.RowTransformFailure;
import nuri.migration.identity.JdbcTypedValueCodec;
import nuri.migration.identity.TargetIdentityPolicy;
import nuri.migration.identity.TypedKeyEncoding;
import nuri.migration.identity.TypedKeyTuple;
import nuri.migration.identity.TypedValue;
import nuri.migration.isolate.IsolationTally;
import nuri.migration.isolate.RowIsolationPolicy;
import nuri.migration.keymap.KeyMapRegistry;
import nuri.migration.mapping.MappingIndex;
import nuri.migration.model.MappingSpec;
import nuri.migration.model.MappingSpec.CodeMap;
import nuri.migration.model.MappingSpec.ColumnMapping;
import nuri.migration.model.MappingSpec.CompositeForeignKey;
import nuri.migration.model.MappingSpec.IdStrategy;
import nuri.migration.model.MappingSpec.IdentityComponentSpec;
import nuri.migration.model.MappingSpec.IdentityStrategy;
import nuri.migration.model.MappingSpec.Nullify;
import nuri.migration.model.MappingSpec.TableMapping;
import nuri.migration.protect.ColumnProtector;
import nuri.migration.state.MigrationStateStore;
import nuri.migration.state.MigrationStateStore.CheckpointEntry;
import nuri.migration.state.RowChecksum;
import nuri.migration.transform.CodeTranslator;
import nuri.migration.transform.TransformerRegistry;
import nuri.migration.transform.TypeConverter;
import nuri.migration.verify.ReconciliationRun.CodeHit;
import nuri.migration.verify.ReconciliationRun.MappingTally;

import java.math.BigInteger;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * {@link EtlExecutor}의 행 변환(transform·codemap·type·fkRef·identity·보호 컬럼), nullify 정제 집계,
 * 승인 행 격리 판정 및 checkpoint identity 생성을 담당한다.
 */
public final class EtlRowTransformer {

    private final TransformerRegistry transformers;
    private final JdbcTypedValueCodec identityCodec;

    EtlRowTransformer(TransformerRegistry transformers, JdbcTypedValueCodec identityCodec) {
        this.transformers = Objects.requireNonNull(transformers, "transformers");
        this.identityCodec = Objects.requireNonNull(identityCodec, "identityCodec");
    }

    /** 한 행에서 nullify 로 NULL 이 된 컬럼과 위반. 값은 담지 않는다. */
    record Nullified(String column, DomainViolation violation, long maxRows) {}

    /**
     * 표 하나에서 nullify 로 NULL 이 된 값의 수(ADR-0029 L3a-1). 실행마다 표 전체를 다시 읽으므로 끝까지 적재한 실행의
     * 집계가 곧 표 집계다 — 이미 커밋된 행도 checkpoint 대조를 위해 다시 변환되며 함께 센다. 멈춘 실행의 집계는
     * {@code transformed} 처럼 변환한 행의 수라 롤백한 chunk 의 앞선 행도 들어 있다. 쓰기 재시도의 재변환은 세지 않는다.
     */
    static final class NullifyTally {
        private final Map<String, Long> columns = new LinkedHashMap<>();
        private final Map<RuleKey, Long> rules = new HashMap<>();

        /**
         * 변환에 성공한 행 하나의 정제를 더한다. 위반의 상한을 넘으면 그 컬럼과 위반만 밝혀 멈추고, 그 행은 세지 않는다
         * — 집계는 상한을 넘지 않는다. 한 행에서 같은 컬럼은 한 번만 NULL 이 되므로 규칙 키도 행 안에서 겹치지 않는다.
         */
        void add(List<Nullified> row) {
            for (Nullified nullified : row) {
                long count = rules.getOrDefault(new RuleKey(nullified.column(), nullified.violation()), 0L) + 1;
                if (count > nullified.maxRows()) {
                    throw new RowTransformFailure(nullified.column(), RowFailureReason.NULLIFY_CAP_EXCEEDED,
                            nullified.violation().name());
                }
            }
            for (Nullified nullified : row) {
                columns.merge(nullified.column(), 1L, Long::sum);
                rules.merge(new RuleKey(nullified.column(), nullified.violation()), 1L, Long::sum);
            }
        }

        Map<String, Long> columns() {
            return columns;
        }

        private record RuleKey(String column, DomainViolation violation) {}
    }

    /**
     * 표 하나의 쓰기 계획. {@code guards} 는 값 한계 가드를 받는 대상 컬럼과 한계, {@code isolation} 은 isolate 선언,
     * {@code sequenceColumns} 는 적재 뒤 시퀀스를 재설정할 대상 컬럼(소문자)이다(ADR-0029 L3b).
     */
    record WritePlan(
            List<String> targetColumns,
            List<String> insertColumns,
            List<String> returningColumns,
            String insertSql,
            ColumnProtector protector,
            Map<String, TargetValueGuard.Limit> guards,
            RowIsolationPolicy isolation,
            Set<String> sequenceColumns
    ) {}

    /**
     * 행 하나를 대상 컬럼 값으로 바꾼다. {@code tally} 가 있으면 nullify 정제를 세고 상한을 확인한다 — 쓰기 재시도의
     * 재변환은 같은 행을 두 번 세지 않도록 null 을 넘긴다(정제 자체는 똑같이 한다).
     *
     * <p>[ADR-0029 L3b] {@code collector} 가 있으면 수집 모드다 — 실패를 던지지 않고 모으며 남은 컬럼·idStrategy 채번·
     * 복합 FK·typed identity 까지 평가한다. 실패를 모은 행은 nullify 를 세지 않는다(적재하지 않으므로). 채번은 호출자가
     * 되돌린다. {@code collector} 가 null 이면 종전처럼 첫 실패를 던진다.
     */
    Map<String, Object> transformRow(Map<String, Object> src, MappingSpec spec, TableMapping t,
                                     KeyMapRegistry reg, WritePlan plan, NullifyTally tally,
                                     List<RuntimeException> collector, MappingTally reconciliation) {
        Map<String, Object> out = new LinkedHashMap<>();
        List<Nullified> nullified = new ArrayList<>(0);
        List<CodeHit> codes = new ArrayList<>(0);
        for (ColumnMapping col : t.columns()) {
            try {
                Object value;
                if (col.constant() != null) {
                    value = col.constant();
                } else if (col.source() != null) {
                    value = columnValue(src.get(col.source().toLowerCase(Locale.ROOT)), spec, col, reg, nullified,
                            codes);
                    // 보호 컬럼은 변환의 마지막에 온라인 앱과 같은 암호문으로 바꾼다. 평문 형태면 이 chunk 를 쓰지 않는다.
                    value = protectColumn(plan.protector(), t, col, value);
                } else {
                    value = null;
                }
                // [ADR-0029 L3b] 격리·완화 컬럼은 변환을 마친 값(보호 컬럼 암호화 뒤)이 대상 한계에 드는지 쓰기 전에 본다.
                //   쓰기 단계 오류(SQLSTATE)는 격리하지 않으므로 격리할 수 있는 위반은 여기서 코드로 알린다.
                guardValue(plan.guards(), col, value);
                out.put(col.target(), value);
            } catch (RuntimeException failure) {
                collectOrThrow(collector, failure);
            }
        }
        IdStrategy id = t.idStrategy();
        if (id != null && id.column() != null) {
            try {
                Object legacy = id.sourceKey() == null ? null : src.get(id.sourceKey().toLowerCase(Locale.ROOT));
                String newKey = reg.mintOrGet(t.source(), legacy == null ? null : legacy.toString(), id.generator());
                out.put(id.column(), newKey);
            } catch (RuntimeException failure) {
                collectOrThrow(collector, failure);
            }
        }
        try {
            applyCompositeForeignKeys(src, out, t, reg);
        } catch (RuntimeException failure) {
            collectOrThrow(collector, new RowTransformFailure("<foreignKeys>", RowFailureReason.FK_REF_FAILED));
        }
        try {
            applyTypedIdentity(src, out, t, reg);
        } catch (RuntimeException failure) {
            collectOrThrow(collector, new RowTransformFailure("<identity>", RowFailureReason.IDENTITY_FAILED));
        }
        if (collector != null && !collector.isEmpty()) {
            return out;
        }
        if (tally != null) {
            tally.add(nullified);
        }
        // [ADR-0029 L4 D2·D7] codemap 결과는 nullify 와 같은 자리·같은 규칙으로 센다 — 실패 없이 변환한 행만, 재시도는 빼고.
        if (reconciliation != null) {
            reconciliation.codes(codes);
        }
        return out;
    }

    /**
     * [ADR-0029 L3b] 실패한 행 하나를 격리하거나 멈출 이유를 돌려준다(격리하면 null). 이미 커밋된 checkpoint 가 있는 행은
     * 격리하지 않는다 — 대상에 남은 행을 적재하지 않은 것으로 셀 수 없다. 격리하면 원장 행마다 세고, 상한을 넘으면 멈춘다.
     * 격리 행이 시퀀스 컬럼에 썼을 정수 키도 모은다(시퀀스 재설정 목표). 그 키를 모르면(격리한 컬럼 자신이 시퀀스 컬럼이다)
     * 재설정이 그 번호를 넘지 못하므로 멈춘다. 문구는 표·컬럼·행 순번·코드와 원장 행 ID 뿐이다.
     *
     * <p>[ADR-0029 L3e] 격리한 행은 정렬 키 원값·순번·위반 코드를 반출한다(COMMIT). 반출하지 못하면 멈춘다 — 격리한 행을
     * 다시 찾을 키 없이 적재를 마치지 않는다.
     */
    String isolateRow(Map<String, Object> row, Map<String, Object> out, TableMapping t, WritePlan plan,
                      MigrationStateStore state, IsolationTally tally, TableArchive archive,
                      MappingTally reconciliation, List<RuntimeException> raised, long ordinal) {
        List<RowIsolationPolicy.Failure> failures = new ArrayList<>(raised.size() + 1);
        raised.forEach(failure -> failures.add(failureOf(failure)));
        RowIsolationPolicy.Failure identity = missingIdentity(out, t, failures);
        if (identity != null) {
            failures.add(identity);
        }
        boolean durable = state != null && state.find(t.source(), t.effectiveId(), sourceKey(row, t)) != null;
        RowIsolationPolicy.Decision decision = plan.isolation().decide(failures, durable);
        if (decision instanceof RowIsolationPolicy.Stopped stopped) {
            return rowFailureMessage(t, stopped.failure(), ordinal, "격리하지 않음(" + stopped.cause().name() + "), ");
        }
        Map<String, BigInteger> keys = new HashMap<>();
        for (String column : plan.sequenceColumns()) {
            String key = keyIgnoreCase(out, column);
            if (key == null) {
                // 실패한 컬럼의 값은 out 에 없다. 격리 행이 시퀀스 컬럼에 쓸 키를 모르면 재설정 목표가 대상 최댓값에서
                //   멈춰, 데이터를 고쳐 다시 적재할 번호를 온라인 앱이 먼저 내줄 수 있다.
                return "행 변환 실패(" + MappingIndex.label(t) + ", column=" + column + ", row=" + ordinal
                        + "): ISOLATION_KEY_UNKNOWN — 격리 행이 시퀀스 컬럼에 쓸 키를 몰라 재설정 목표를 정할 수 없어"
                        + " 이 chunk 는 기록하지 않고 적재를 멈췄습니다";
            }
            try {
                BigInteger value = IsolationTally.integerKey(out.get(key));
                if (value != null) {
                    keys.put(column, value);
                }
            } catch (IllegalArgumentException fractional) {
                return "행 변환 실패(" + MappingIndex.label(t) + ", column=" + column + ", row=" + ordinal
                        + "): ISOLATION_KEY_NOT_INTEGER — 격리 행의 키로 시퀀스 재설정 목표를 정할 수 없어"
                        + " 이 chunk 는 기록하지 않고 적재를 멈췄습니다";
            }
        }
        List<RowIsolationPolicy.Match> matches = ((RowIsolationPolicy.Isolated) decision).matches();
        try {
            tally.add(ordinal, matches, keys);
        } catch (IsolationTally.CapExceeded exceeded) {
            return exceeded.getMessage() + " — ISOLATION_CAP_EXCEEDED, 이 chunk 는 기록하지 않고 적재를 멈췄습니다";
        }
        try {
            archive.isolated(row, ordinal, matches);
        } catch (ArchiveWriteException failure) {
            return "격리 키를 반출하지 못했습니다(" + MappingIndex.label(t) + ", row=" + ordinal + "): " + failure.reason()
                    + " — 이 chunk 는 기록하지 않고 적재를 멈췄습니다";
        }
        // [ADR-0029 L4 D2] 실제로 격리한 행만 원천 집계에서 뺄 기여(NULL 아닌 수·합)와 대상 PK 를 남긴다.
        reconciliation.isolated(row, out);
        return null;
    }

    /**
     * [ADR-0029 L3b] 실패가 있는 행은 checkpoint identity 를 만들지 않으므로 대상 identity 가 비었는지 여기서 본다 — 그
     * 행에 실패가 없었다면 커밋 경로({@link #identityCheckpoint})가 {@code IDENTITY_FAILED} 로 멈췄을 것이다(idStrategy 의
     * 소스 키나 targetKey 의 값이 NULL·공백). 승인된 컬럼 위반 뒤에 그 실패가 숨지 않게 같은 실패를 돌려준다. typed identity 는
     * applyTypedIdentity 가 이미 평가했고, identity 컬럼 자신이 실패해 값을 모르면 그 실패가 판정한다. 없으면 null.
     */
    static RowIsolationPolicy.Failure missingIdentity(Map<String, Object> out, TableMapping table,
                                                      List<RowIsolationPolicy.Failure> failures) {
        if (table.identity() != null) {
            return null;
        }
        String column = EtlContractSupport.targetIdentityColumn(table);
        if (column == null) {
            return new RowIsolationPolicy.Failure("<identity>", RowFailureReason.IDENTITY_FAILED.name(), null);
        }
        for (RowIsolationPolicy.Failure failure : failures) {
            if (column.equalsIgnoreCase(failure.column())) {
                return null;
            }
        }
        Object value = out.get(column);
        if (value == null || value.toString().isBlank()) {
            return new RowIsolationPolicy.Failure(column, RowFailureReason.IDENTITY_FAILED.name(), null);
        }
        return null;
    }

    /**
     * 행 변환 실패를 테이블·컬럼·행 위치로만 밝힌다. 값·키·예외 원문은 담지 않는다.
     * 행 위치는 이 테이블을 원천 정렬(orderBy/orderByKeys) 순서로 읽은 1부터의 순번이다.
     */
    static String rowFailureMessage(TableMapping table, RuntimeException failure, long ordinal) {
        return rowFailureMessage(table, failureOf(failure), ordinal, "");
    }

    private static String rowFailureMessage(TableMapping table, RowIsolationPolicy.Failure failure, long ordinal,
                                            String note) {
        String detail = failure.detail() != null ? "(" + failure.detail() + ")" : "";
        return "행 변환 실패(" + MappingIndex.label(table) + ", column=" + failure.column() + ", row=" + ordinal
                + "): ROW_TRANSFORM_FAILED:" + failure.reason() + detail
                + " — " + note + "이 chunk 는 기록하지 않고 적재를 멈췄습니다";
    }

    /** 실행기의 행 변환 실패를 격리 판정의 실패로 옮긴다. 분류되지 않은 실패는 어느 컬럼의 것인지 모르는 ROW_FAILED 다. */
    private static RowIsolationPolicy.Failure failureOf(RuntimeException failure) {
        if (failure instanceof RowTransformFailure classified) {
            return new RowIsolationPolicy.Failure(
                    classified.columnName(), classified.reason().name(), classified.detail());
        }
        return new RowIsolationPolicy.Failure("-", RowFailureReason.ROW_FAILED.name(), null);
    }

    /** checkpoint identity 를 만들지 못하면(대리키·target identity 없음) identity 단계의 행 변환 실패다. */
    CheckpointEntry identityCheckpoint(Map<String, Object> source, Map<String, Object> transformed,
                                       TableMapping table, WritePlan writePlan) {
        try {
            return checkpoint(source, transformed, table, writePlan);
        } catch (RuntimeException failure) {
            String column = EtlContractSupport.targetIdentityColumn(table);
            throw new RowTransformFailure(column == null ? "<identity>" : column, RowFailureReason.IDENTITY_FAILED);
        }
    }

    /**
     * 체크섬은 쓴 값에서 만들되 무작위 nonce 암호 컬럼은 평문 지문으로 바꾼다 — 같은 행을 다시 적재해도 같은 체크섬이어야
     * 재개·재실행이 커밋된 행을 알아본다({@code ProtectedRowChecksum}). 검증기도 같은 규칙으로 대상 행을 센다.
     */
    CheckpointEntry checkpoint(Map<String, Object> source, Map<String, Object> transformed,
                               TableMapping table, WritePlan writePlan) {
        List<String> targetColumns = writePlan.targetColumns();
        Map<String, ?> checksumRow = writePlan.protector().checksumView(table.target(), transformed);
        if (table.identity() != null) {
            return CheckpointEntry.typed(
                    table.source(),
                    tupleFromValues(source, table.identity().sourceComponents()),
                    table.target(),
                    tupleFromValues(transformed, table.identity().targetComponents()),
                    RowChecksum.calculate(targetColumns, checksumRow),
                    table.effectiveId());
        }
        String sourceKey = sourceKey(source, table);
        Object targetValue = transformed.get(EtlContractSupport.targetIdentityColumn(table));
        if (targetValue == null || targetValue.toString().isBlank()) {
            throw new IllegalStateException(table.source() + ": target identity가 null/blank입니다");
        }
        return new CheckpointEntry(table.source(), sourceKey, table.target(), targetValue.toString(),
                RowChecksum.calculate(targetColumns, checksumRow), table.effectiveId());
    }

    String sourceKey(Map<String, Object> source, TableMapping table) {
        if (table.identity() != null) {
            return TypedKeyEncoding.encode(
                    tupleFromValues(source, table.identity().sourceComponents()),
                    256,
                    "tb_migration_checkpoint.source_key");
        }
        List<Object> values = EtlSourceQuerySupport.orderValues(source, table);
        if (values.size() == 1) {
            return values.get(0).toString(); // 기존 단일키 checkpoint identity 호환
        }
        StringBuilder encoded = new StringBuilder();
        for (Object value : values) {
            String text = value.toString();
            encoded.append(text.length()).append(':').append(text).append('|');
        }
        if (encoded.length() > 256) {
            throw new IllegalStateException("복합 order identity가 checkpoint varchar(256)을 초과합니다");
        }
        return encoded.toString();
    }

    static Object[] toArguments(Map<String, Object> transformed, List<String> targetColumns) {
        Object[] arguments = new Object[targetColumns.size()];
        for (int i = 0; i < targetColumns.size(); i++) {
            arguments[i] = transformed.get(targetColumns.get(i));
        }
        return arguments;
    }

    private static void collectOrThrow(List<RuntimeException> collector, RuntimeException failure) {
        if (collector == null) {
            throw failure;
        }
        collector.add(failure);
    }

    /**
     * [ADR-0029 L3b] 값 한계 가드를 받는 컬럼이면 값이 대상 길이·정밀도·NOT NULL 안인지 본다. 넘으면
     * {@code DOMAIN_VIOLATION(<코드>)} 로 알리고 값은 싣지 않는다. 가드가 없는 컬럼은 종전처럼 정적 판정과 쓰기 단계가 맡는다.
     */
    private static void guardValue(Map<String, TargetValueGuard.Limit> guards, ColumnMapping col, Object value) {
        TargetValueGuard.Limit limit = guards.get(col.target());
        if (limit == null) {
            return;
        }
        TargetValueGuard.Violation violation = TargetValueGuard.check(value, limit);
        if (violation != null) {
            throw new RowTransformFailure(col.target(), RowFailureReason.DOMAIN_VIOLATION, violation.name());
        }
    }

    /**
     * 보호 컬럼이면 온라인 앱과 같은 암호문으로 바꾼다. 쓰지 않기로 한 판정은 고정 사유만 남기고,
     * 그 밖의 실패(원문에 값이 들어갈 수 있다)는 사유 없이 PROTECTED_COLUMN 으로만 알린다.
     */
    private static Object protectColumn(ColumnProtector protector, TableMapping table, ColumnMapping col, Object value) {
        try {
            return protector.protect(table.target(), col.target(), value);
        } catch (ColumnProtector.ProtectedColumnException refused) {
            throw new RowTransformFailure(col.target(), RowFailureReason.PROTECTED_COLUMN, refused.reason());
        } catch (RuntimeException failure) {
            throw new RowTransformFailure(col.target(), RowFailureReason.PROTECTED_COLUMN);
        }
    }

    /**
     * 한 컬럼의 값을 {@code transform → codemap → type → fkRef} 순서로 만든다.
     * 실패하면 어느 단계였는지만 남기고 원인 예외(원문에 값이 들어갈 수 있다)는 버린다.
     *
     * <p>[ADR-0029 L3a-1] 표준 도메인 변환기의 거부는 위반 코드로 남긴다. 비문자 {@code type} 에 공백 문자가 오면 변환
     * 전에 {@code BLANK} 위반이다(제어 문자뿐이면 {@code FORMAT}) — 종전에는 {@link TypeConverter} 가 조용히 NULL 로
     * 바꿨다. 두 경우 모두 mapping 이 {@code nullify} 로 그 위반을 밝혔을 때만 NULL 로 바꾸고 {@code nullified} 에 남긴다.
     * 내장 {@code date}·{@code timestamp} 가 표기를 읽지 못하면 {@code TRANSFORM_FAILED(FORMAT)} 이다.
     */
    private Object columnValue(Object sourceValue, MappingSpec spec, ColumnMapping col, KeyMapRegistry reg,
                               List<Nullified> nullified, List<CodeHit> codes) {
        Object value;
        try {
            value = transformers.apply(col.transform(), sourceValue);
        } catch (DomainValueRejected rejected) {
            if (!transformers.isDomain(col.transform())) {
                // 사용자 변환기가 던진 위반 코드는 인정하지 않는다 — nullify·격리 어휘를 위조하지 못하게 한다.
                throw new RowTransformFailure(col.target(), RowFailureReason.TRANSFORM_FAILED);
            }
            value = nullifyOrReject(col, rejected.violation(), nullified);
        } catch (RuntimeException failure) {
            throw new RowTransformFailure(col.target(), RowFailureReason.TRANSFORM_FAILED,
                    builtinParseFailure(col.transform(), sourceValue));
        }
        if (!isBlank(col.codemap())) {
            CodeMap codemap = spec.codemaps().get(col.codemap());
            if (codemap == null) {
                throw new RowTransformFailure(col.target(), RowFailureReason.CODEMAP_UNDEFINED);
            }
            try {
                CodeTranslator.Translation translation = CodeTranslator.translate(codemap, value);
                value = translation.value();
                codes.add(new CodeHit(col.target(), col.codemap(), translation));
            } catch (CodeTranslator.UnmappedCodeException unmapped) {
                throw new RowTransformFailure(col.target(), RowFailureReason.CODEMAP_UNMAPPED);
            } catch (RuntimeException invalid) {
                throw new RowTransformFailure(col.target(), RowFailureReason.CODEMAP_INPUT_INVALID);
            }
        }
        DomainViolation typeViolation = TypeConverter.isNonTextType(col.type()) ? emptyText(value) : null;
        if (typeViolation != null) {
            value = nullifyOrReject(col, typeViolation, nullified);
        }
        try {
            value = TypeConverter.convert(col.type(), value);
        } catch (RuntimeException failure) {
            throw new RowTransformFailure(col.target(), RowFailureReason.TYPE_CONVERSION_FAILED);
        }
        try {
            return applyFkRef(col, value, reg);
        } catch (RuntimeException failure) {
            throw new RowTransformFailure(col.target(), RowFailureReason.FK_REF_ORPHAN);
        }
    }

    /** 선언한 nullify 가 있으면 NULL 로 바꾸고 기록한다. 없으면 위반 코드만 밝혀 멈춘다. */
    private static Object nullifyOrReject(ColumnMapping col, DomainViolation violation, List<Nullified> nullified) {
        for (Nullify rule : col.nullify()) {
            if (rule.violation() == violation) {
                nullified.add(new Nullified(col.target(), violation, rule.maxRows()));
                return null;
            }
        }
        throw new RowTransformFailure(col.target(), RowFailureReason.DOMAIN_VIOLATION, violation.name());
    }

    /**
     * type 경로에서 {@link TypeConverter} 가 조용히 NULL 로 바꿀 문자(trim 결과가 빈 문자열)의 위반. 프로파일러가 공백으로
     * 세는 문자(isBlank)만 {@code BLANK} 다. NUL 채움처럼 제어 문자만 있는 값은 프로파일러·추정기·도메인 변환기가 모두
     * 형식 위반으로 보므로 {@code FORMAT} 이고, nullify 로 NULL 이 되지 않는다. 문자가 아닌 값과 나머지는 null 이다.
     */
    static DomainViolation emptyText(Object value) {
        if (!(value instanceof CharSequence) && !(value instanceof Character)) {
            return null;
        }
        String text = value.toString();
        if (text.isBlank()) {
            return DomainViolation.BLANK;
        }
        return text.trim().isEmpty() ? DomainViolation.FORMAT : null;
    }

    /**
     * 내장 {@code date}·{@code timestamp} 가 문자·숫자 값의 표기를 읽지 못한 실패의 사유({@code FORMAT}). 격리 어휘가 이
     * 사유로 형식 위반을 가린다(설계서 격리 어휘 대응표). 사용자 변환기·그 밖의 값 종류의 실패는 사유 없이 남겨 격리할 수
     * 없게 한다. 값은 싣지 않는다.
     */
    private String builtinParseFailure(String transform, Object sourceValue) {
        boolean parser = "date".equals(transform) || "timestamp".equals(transform);
        boolean text = sourceValue instanceof CharSequence || sourceValue instanceof Character
                || sourceValue instanceof Number;
        return parser && text && transformers.isBuiltin(transform) ? DomainViolation.FORMAT.name() : null;
    }

    private void applyTypedIdentity(
            Map<String, Object> source,
            Map<String, Object> target,
            TableMapping table,
            KeyMapRegistry registry
    ) {
        IdentityStrategy identity = table.identity();
        if (identity == null || identity.policy() == TargetIdentityPolicy.TARGET_GENERATED) {
            return;
        }
        TypedKeyTuple sourceTuple = tupleFromValues(source, identity.sourceComponents());
        if (identity.policy() == TargetIdentityPolicy.PRESERVE) {
            for (int i = 0; i < identity.sourceComponents().size(); i++) {
                TypedValue sourceValue = identityCodec.encode(
                        identity.sourceComponents().get(i).type(),
                        valueIgnoreCase(source, identity.sourceComponents().get(i).column()));
                putOrValidateTarget(
                        target,
                        identity.targetComponents().get(i),
                        sourceValue.jdbcValue());
            }
        }
        TypedKeyTuple targetTuple = tupleFromValues(target, identity.targetComponents());
        registry.register(table.source(), sourceTuple, targetTuple);
    }

    private void applyCompositeForeignKeys(
            Map<String, Object> source,
            Map<String, Object> target,
            TableMapping table,
            KeyMapRegistry registry
    ) {
        for (CompositeForeignKey foreignKey : table.foreignKeys()) {
            List<Object> sourceValues = foreignKey.sourceComponents().stream()
                    .map(component -> valueIgnoreCase(source, component.column()))
                    .toList();
            if (sourceValues.isEmpty()) {
                throw new IllegalStateException("복합 FK source identity component가 비어 있습니다: "
                        + foreignKey.parentSource());
            }
            long nullComponents = sourceValues.stream().filter(value -> value == null).count();
            if (nullComponents == sourceValues.size()) {
                for (IdentityComponentSpec targetComponent : foreignKey.targetComponents()) {
                    putOrValidateTarget(target, targetComponent, null);
                }
                continue;
            }
            if (nullComponents > 0) {
                throw new IllegalStateException("복합 FK partial-null은 허용되지 않습니다: "
                        + foreignKey.parentSource());
            }
            TypedKeyTuple sourceTuple = tupleFromValues(source, foreignKey.sourceComponents());
            TypedKeyTuple translated = registry.translate(foreignKey.parentSource(), sourceTuple);
            if (translated == null) {
                throw new IllegalStateException("복합 FK 고아: 부모 '" + foreignKey.parentSource()
                        + "' typed keymap에 source identity 없음");
            }
            if (translated.values().size() != foreignKey.targetComponents().size()) {
                throw new IllegalStateException("복합 FK target identity arity 불일치: "
                        + foreignKey.parentSource());
            }
            for (int i = 0; i < foreignKey.targetComponents().size(); i++) {
                IdentityComponentSpec targetComponent = foreignKey.targetComponents().get(i);
                TypedValue translatedValue = translated.values().get(i);
                TypedValue declared = identityCodec.encode(targetComponent.type(), translatedValue.jdbcValue());
                if (!declared.equals(translatedValue)) {
                    throw new IllegalStateException("복합 FK target identity 타입 불일치: "
                            + targetComponent.column());
                }
                putOrValidateTarget(target, targetComponent, translatedValue.jdbcValue());
            }
        }
    }

    TypedKeyTuple tupleFromValues(
            Map<String, Object> row,
            List<IdentityComponentSpec> components
    ) {
        List<TypedValue> values = new ArrayList<>(components.size());
        for (IdentityComponentSpec component : components) {
            values.add(identityCodec.encode(
                    component.type(), valueIgnoreCase(row, component.column())));
        }
        return TypedKeyTuple.of(values.toArray(TypedValue[]::new));
    }

    void applyTargetIdentity(
            Map<String, Object> target,
            List<IdentityComponentSpec> components,
            TypedKeyTuple identity
    ) {
        if (components.size() != identity.values().size()) {
            throw new IllegalStateException("returned target identity arity 불일치");
        }
        for (int i = 0; i < components.size(); i++) {
            TypedValue value = identity.values().get(i);
            TypedValue declared = identityCodec.encode(components.get(i).type(), value.jdbcValue());
            if (!declared.equals(value)) {
                throw new IllegalStateException("returned target identity 타입 불일치: "
                        + components.get(i).column());
            }
            putOrValidateTarget(target, components.get(i), value.jdbcValue());
        }
    }

    private void putOrValidateTarget(
            Map<String, Object> target,
            IdentityComponentSpec component,
            Object value
    ) {
        String existingKey = keyIgnoreCase(target, component.column());
        if (existingKey != null) {
            TypedValue existing = identityCodec.encode(component.type(), target.get(existingKey));
            TypedValue candidate = identityCodec.encode(component.type(), value);
            if (!existing.equals(candidate)) {
                throw new IllegalStateException("target identity mapped/returned 값 불일치: "
                        + component.column());
            }
        }
        target.put(component.column(), value);
    }

    static Object valueIgnoreCase(Map<String, Object> values, String column) {
        String key = keyIgnoreCase(values, column);
        return key == null ? null : values.get(key);
    }

    static String keyIgnoreCase(Map<String, Object> values, String column) {
        for (String key : values.keySet()) {
            if (key.equalsIgnoreCase(column)) {
                return key;
            }
        }
        return null;
    }

    /** 자식 FK 값을 부모 키맵으로 신규 키에 번역. 미매핑(고아)은 행 변환 실패다(값은 메시지에 싣지 않는다). null 은 통과. */
    private Object applyFkRef(ColumnMapping col, Object value, KeyMapRegistry reg) {
        if (col.fkRef() == null || col.fkRef().isBlank() || value == null) {
            return value;
        }
        String translated = reg.translate(col.fkRef(), value.toString());
        if (translated == null) {
            throw new IllegalStateException("FK 고아: 부모 '" + col.fkRef() + "' 키맵에 대응 없음");
        }
        return translated;
    }

    private static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }
}
