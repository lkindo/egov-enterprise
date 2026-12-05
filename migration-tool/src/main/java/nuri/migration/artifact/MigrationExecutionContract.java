package nuri.migration.artifact;

import nuri.migration.adapter.AdapterIdentity;
import nuri.migration.adapter.SourceAdapter;
import nuri.migration.adapter.SourceReadSessionPolicy;
import nuri.migration.archive.ArchiveFileWriter;
import nuri.migration.archive.ArchiveRun;
import nuri.migration.domain.DomainValues;
import nuri.migration.domain.TargetValueGuard;
import nuri.migration.etl.EtlChunkCoordinator;
import nuri.migration.etl.EtlChunkWriter;
import nuri.migration.etl.EtlContractSupport;
import nuri.migration.etl.EtlExecutor;
import nuri.migration.etl.EtlPostgresCopySupport;
import nuri.migration.etl.EtlRowTransformer;
import nuri.migration.etl.EtlSequenceCoordinator;
import nuri.migration.etl.EtlSourceQuerySupport;
import nuri.migration.etl.EtlSourceReader;
import nuri.migration.isolate.IsolationTally;
import nuri.migration.isolate.RowIsolationPolicy;
import nuri.migration.lookup.LookupResolver;
import nuri.migration.lookup.LookupRules;
import nuri.migration.mapping.MappingIndex;
import nuri.migration.model.MappingSpec;
import nuri.migration.protect.ColumnProtector;
import nuri.migration.protect.EgovAriaColumnCipher;
import nuri.migration.transform.CodeTranslator;
import nuri.migration.transform.TransformerRegistry;
import nuri.migration.transform.TypeConverter;
import nuri.migration.validate.CodeSetPrecheck;
import nuri.migration.validate.CodeSetTargets;
import nuri.migration.validate.MappingLiveMetadataValidator;
import nuri.migration.validate.MappingValidator;
import nuri.migration.validate.ProductCodeBindings;
import nuri.migration.validate.VerifyReferenceRules;
import nuri.migration.verify.CodeSetReconciler;
import nuri.migration.verify.ColumnClassifier;
import nuri.migration.verify.ColumnReplay;
import nuri.migration.verify.ConstraintProof;
import nuri.migration.verify.DomainConformance;
import nuri.migration.verify.MigrationVerifier;
import nuri.migration.verify.ReconciliationJudge;
import nuri.migration.verify.ReconciliationPlanner;
import nuri.migration.verify.ReconciliationRun;
import nuri.migration.verify.ReconciliationValues;
import nuri.migration.verify.ReferenceChecks;
import nuri.migration.verify.SourceAggregateQuery;
import nuri.migration.verify.TargetTally;
import nuri.migration.workflow.SourceLoadSurfaceGate;
import org.springframework.boot.system.ApplicationHome;

import java.io.IOException;
import java.io.InputStream;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import java.util.jar.JarFile;

/** 승인 plan을 실제 실행 바이트·adapter 정책·선택 transformer 계약에 결속한다. */
public record MigrationExecutionContract(
        int schemaVersion,
        String moduleImplementationDigest,
        Map<String, String> coreClassDigests,
        AdapterContract adapter,
        String transformerContractDigest
) {

    public static final int CURRENT_SCHEMA_VERSION = 1;
    private static final List<Class<?>> CORE_CLASSES = List.of(
            EtlExecutor.class,
            EtlContractSupport.class,
            EtlSourceQuerySupport.class,
            EtlSourceReader.class,
            EtlRowTransformer.class,
            EtlChunkWriter.class,
            EtlChunkCoordinator.class,
            EtlSequenceCoordinator.class,
            EtlPostgresCopySupport.class,
            TypeConverter.class,
            MappingValidator.class,
            MappingLiveMetadataValidator.class,
            MigrationVerifier.class,
            SourceLoadSurfaceGate.class,
            // 보호 컬럼 암호화. 승인 뒤 암호 구현이 바뀌면 같은 승인으로 적재하지 않는다.
            ColumnProtector.class,
            EgovAriaColumnCipher.class,
            // 표준 도메인 변환기(ADR-0029 L3a-1). 승인 뒤 받는 값·거부 사유가 바뀌면 같은 승인으로 적재하지 않는다.
            DomainValues.class,
            // 승인 행 격리·값 한계 가드(ADR-0029 L3b). 승인 뒤 격리 판정·상한·한계가 바뀌면 같은 승인으로 적재하지 않는다.
            TargetValueGuard.class,
            RowIsolationPolicy.class,
            IsolationTally.class,
            // 매핑 키·keymap 소유 매핑·부모 판정(ADR-0029 L3c). 승인 뒤 실행 순서·FK 번역 대상이 바뀌면 같은 승인으로 적재하지 않는다.
            MappingIndex.class,
            // 조회 조인의 규칙·짝 판정(ADR-0029 L3d). 승인 뒤 짝을 정하는 방식이 바뀌면 같은 승인으로 적재하지 않는다.
            LookupRules.class,
            LookupResolver.class,
            // 같은 세션 보관 덤프·격리 키 반출(ADR-0029 L3e). 승인 뒤 덤프 형식·대상 행·파일 쓰기가 바뀌면 같은 승인으로 적재하지
            // 않는다.
            ArchiveRun.class,
            ArchiveFileWriter.class,
            // load 안 대사·공통코드 대사의 판정(ADR-0029 L4 D2·D7). 승인 뒤 무엇을 어떻게 대사하는지가 바뀌면 같은 승인으로
            // 적재하지 않는다.
            ColumnClassifier.class,
            SourceAggregateQuery.class,
            ReconciliationJudge.class,
            DomainConformance.class,
            ColumnReplay.class,
            ConstraintProof.class,
            ReferenceChecks.class,
            ReconciliationPlanner.class,
            // 표본 간격·종류 상한·격리 행 기여(수집)와 대상 누적·표본 비교(누적)도 판정이다.
            ReconciliationRun.class,
            TargetTally.class,
            ReconciliationValues.class,
            CodeSetReconciler.class,
            ProductCodeBindings.class,
            CodeSetPrecheck.class,
            CodeSetTargets.class,
            VerifyReferenceRules.class,
            CodeTranslator.class);

    public MigrationExecutionContract {
        if (schemaVersion != CURRENT_SCHEMA_VERSION) {
            throw new IllegalArgumentException("unsupported migration execution contract version");
        }
        moduleImplementationDigest = requireText(
                moduleImplementationDigest, "moduleImplementationDigest");
        coreClassDigests = Map.copyOf(Objects.requireNonNull(coreClassDigests, "coreClassDigests"));
        adapter = Objects.requireNonNull(adapter, "adapter");
        transformerContractDigest = requireText(
                transformerContractDigest, "transformerContractDigest");
    }

    public static MigrationExecutionContract capture(
            MappingSpec mapping,
            SourceAdapter adapter,
            TransformerRegistry transformers
    ) {
        Objects.requireNonNull(mapping, "mapping");
        Objects.requireNonNull(adapter, "adapter");
        Objects.requireNonNull(transformers, "transformers");
        LinkedHashMap<String, String> core = new LinkedHashMap<>();
        CORE_CLASSES.stream().sorted(Comparator.comparing(Class::getName))
                .forEach(type -> core.put(type.getName(), classDigest(type)));
        List<String> selected = mapping.tables().stream()
                .flatMap(table -> table.columns().stream())
                .map(MappingSpec.ColumnMapping::transform)
                .filter(value -> value != null && !value.isBlank())
                .distinct().sorted().toList();
        String transformerDigest = transformers.executionContractDigest(
                selected, classDigest(TransformerRegistry.class));
        ModuleImplementation module = moduleImplementation();
        return new MigrationExecutionContract(
                CURRENT_SCHEMA_VERSION,
                module.digest(),
                core,
                AdapterContract.from(adapter),
                transformerDigest);
    }

    public String digest() {
        return CanonicalArtifactDigest.sha256(this);
    }

    private static String classDigest(Class<?> type) {
        String resource = "/" + type.getName().replace('.', '/') + ".class";
        try (InputStream input = type.getResourceAsStream(resource)) {
            if (input == null) {
                throw new IllegalStateException("execution contract class bytes are unavailable");
            }
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) >= 0) {
                if (read > 0) {
                    digest.update(buffer, 0, read);
                }
            }
            return HexFormat.of().formatHex(digest.digest());
        } catch (IOException failure) {
            throw new IllegalStateException("execution contract class bytes are unavailable");
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 is required by the Java platform");
        }
    }

    /** JAR 배포면 JAR 전체 bytes, exploded 배포면 migration-tool class와 Flyway resource bytes를 결속한다. */
    private static ModuleImplementation moduleImplementation() {
        return computeModuleImplementation();
    }

    private static ModuleImplementation computeModuleImplementation() {
        Path codeSource = codeSourcePath();
        if (Files.isRegularFile(codeSource, LinkOption.NOFOLLOW_LINKS)) {
            return jarImplementation(codeSource);
        }
        if (Files.isDirectory(codeSource, LinkOption.NOFOLLOW_LINKS)) {
            return directoryImplementation(codeSource, resourceRootPath());
        }
        throw new IllegalStateException("migration module implementation bytes are unavailable");
    }

    private static ModuleImplementation directoryImplementation(Path classesRoot, Path resourcesRoot) {
        Objects.requireNonNull(classesRoot, "classesRoot");
        Objects.requireNonNull(resourcesRoot, "resourcesRoot");
        Path packageRoot = classesRoot.resolve("nuri").resolve("migration");
        Path migrationResourceRoot = resourcesRoot.resolve("db").resolve("migration-tool");
        if (!Files.isDirectory(packageRoot, LinkOption.NOFOLLOW_LINKS)) {
            throw new IllegalStateException("migration module implementation bytes are unavailable");
        }
        if (!Files.isDirectory(migrationResourceRoot, LinkOption.NOFOLLOW_LINKS)) {
            throw new IllegalStateException("migration module implementation bytes are unavailable");
        }
        try {
            List<Path> classes;
            try (java.util.stream.Stream<Path> stream = Files.walk(packageRoot)) {
                classes = stream
                        .filter(path -> Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS))
                        .filter(path -> path.getFileName().toString().endsWith(".class"))
                        .toList();
            }
            List<Path> resources;
            try (java.util.stream.Stream<Path> stream = Files.walk(migrationResourceRoot)) {
                resources = stream
                        .filter(path -> Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS))
                        .toList();
            }
            if (classes.isEmpty() || resources.isEmpty()) {
                throw new IllegalStateException("migration module implementation bytes are unavailable");
            }
            List<ImplementationEntry> entries = java.util.stream.Stream.concat(
                            classes.stream().map(path -> new ImplementationEntry(
                                    entryName(classesRoot, path), path)),
                            resources.stream().map(path -> new ImplementationEntry(
                                    entryName(resourcesRoot, path), path)))
                    .sorted(Comparator.comparing(ImplementationEntry::name))
                    .toList();
            MessageDigest digest = newDigest();
            updateFramed(digest, "migration-module-directory-v2".getBytes(StandardCharsets.UTF_8));
            TreeSet<String> names = new TreeSet<>();
            for (ImplementationEntry entry : entries) {
                updateFramed(digest, entry.name().getBytes(StandardCharsets.UTF_8));
                updateFramed(digest, Files.readAllBytes(entry.path()));
                if (entry.name().startsWith("nuri/migration/")
                        && entry.name().endsWith(".class")) {
                    names.add(entry.name());
                }
            }
            return new ModuleImplementation(
                    HexFormat.of().formatHex(digest.digest()), Set.copyOf(names));
        } catch (IOException failure) {
            throw new IllegalStateException("migration module implementation bytes are unavailable");
        }
    }

    private static ModuleImplementation jarImplementation(Path jar) {
        MessageDigest digest = newDigest();
        TreeSet<String> names = new TreeSet<>();
        try (InputStream input = Files.newInputStream(jar); JarFile archive = new JarFile(jar.toFile())) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) >= 0) {
                if (read > 0) {
                    digest.update(buffer, 0, read);
                }
            }
            archive.stream()
                    .map(java.util.jar.JarEntry::getName)
                    .filter(name -> name.endsWith(".class"))
                    .filter(name -> name.startsWith("nuri/migration/")
                            || name.contains("/classes/nuri/migration/"))
                    .forEach(names::add);
        } catch (IOException failure) {
            throw new IllegalStateException("migration module implementation bytes are unavailable");
        }
        if (names.isEmpty()) {
            throw new IllegalStateException("migration module implementation bytes are unavailable");
        }
        return new ModuleImplementation(
                HexFormat.of().formatHex(digest.digest()), Set.copyOf(names));
    }

    private static Path codeSourcePath() {
        try {
            URL location = MigrationExecutionContract.class.getProtectionDomain()
                    .getCodeSource().getLocation();
            if (location == null) {
                throw new IllegalStateException("migration module implementation bytes are unavailable");
            }
            if ("file".equalsIgnoreCase(location.getProtocol())) {
                return Path.of(location.toURI()).toRealPath(LinkOption.NOFOLLOW_LINKS);
            }
            if ("jar".equalsIgnoreCase(location.getProtocol())) {
                // Boot's nested class URL must bind the entire shipped outer JAR.
                // getSource() returns null on failure; never fall back to the working directory.
                var source = new ApplicationHome(MigrationExecutionContract.class).getSource();
                if (source != null) {
                    Path jar = source.toPath().toRealPath(LinkOption.NOFOLLOW_LINKS);
                    if (Files.isRegularFile(jar, LinkOption.NOFOLLOW_LINKS)) return jar;
                }
            }
            throw new IllegalStateException("migration module implementation bytes are unavailable");
        } catch (IOException | URISyntaxException | NullPointerException failure) {
            throw new IllegalStateException("migration module implementation bytes are unavailable");
        }
    }

    private static Path resourceRootPath() {
        try {
            URL location = MigrationExecutionContract.class.getResource("/db/migration-tool");
            if (location == null || !"file".equalsIgnoreCase(location.getProtocol())) {
                throw new IllegalStateException("migration module implementation bytes are unavailable");
            }
            Path migrationRoot = Path.of(location.toURI()).toRealPath(LinkOption.NOFOLLOW_LINKS);
            Path databaseRoot = migrationRoot.getParent();
            Path resourcesRoot = databaseRoot == null ? null : databaseRoot.getParent();
            if (resourcesRoot == null
                    || !migrationRoot.equals(resourcesRoot.resolve("db").resolve("migration-tool")
                            .toRealPath(LinkOption.NOFOLLOW_LINKS))) {
                throw new IllegalStateException("migration module implementation bytes are unavailable");
            }
            return resourcesRoot;
        } catch (IOException | URISyntaxException | NullPointerException failure) {
            throw new IllegalStateException("migration module implementation bytes are unavailable");
        }
    }

    private static String entryName(Path root, Path path) {
        return root.relativize(path).toString().replace('\\', '/');
    }

    private static void updateFramed(MessageDigest digest, byte[] bytes) {
        digest.update(ByteBuffer.allocate(Long.BYTES).putLong(bytes.length).array());
        digest.update(bytes);
    }

    private static MessageDigest newDigest() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 is required by the Java platform");
        }
    }

    static Set<String> implementationClassNamesForTesting() {
        return moduleImplementation().classNames();
    }

    static String directoryImplementationDigestForTesting(Path classesRoot, Path resourcesRoot) {
        return directoryImplementation(classesRoot, resourcesRoot).digest();
    }

    private static String requireText(String value, String field) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(field + " must not be blank");
        }
        return value;
    }

    /** 선택 adapter의 실행 의미만 포함하며 JDBC URL·credential은 포함하지 않는다. */
    public record AdapterContract(
            String adapterId,
            String databaseFamily,
            String versionPolicy,
            String identityEvidence,
            String isolationMode,
            boolean sourceFreezeRequired,
            boolean quotedIdentifiersSupported,
            boolean lobStreamingSupported,
            boolean longValueStreamingSupported,
            String executionPolicy,
            String policyEvidence,
            String mechanism
    ) {
        static AdapterContract from(SourceAdapter adapter) {
            AdapterIdentity identity = Objects.requireNonNull(adapter.identity(), "adapter identity");
            SourceReadSessionPolicy policy = Objects.requireNonNull(
                    adapter.sourceReadSessionPolicy(), "source read session policy");
            if (!adapter.id().equals(identity.adapterId())) {
                throw new IllegalStateException("adapter execution identity mismatch");
            }
            return new AdapterContract(
                    adapter.id(),
                    identity.databaseFamily().name(),
                    identity.versionPolicy(),
                    identity.evidenceLevel().name(),
                    policy.isolationMode().name(),
                    policy.sourceFreezeRequired(),
                    policy.quotedIdentifiersSupported(),
                    policy.lobStreamingSupported(),
                    policy.longValueStreamingSupported(),
                    policy.executionPolicy().name(),
                    policy.evidenceLevel().name(),
                    policy.mechanism());
        }
    }

    private record ModuleImplementation(String digest, Set<String> classNames) {
        private ModuleImplementation {
            digest = requireText(digest, "module implementation digest");
            classNames = Set.copyOf(Objects.requireNonNull(classNames, "classNames"));
        }
    }

    private record ImplementationEntry(String name, Path path) {}
}
