package nuri.foundation;

import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTag;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.lang.ArchRule;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;
import static com.tngtech.archunit.library.Architectures.layeredArchitecture;

// egovframework.* 는 eGovFrame 호환 이름을 가진 foundation 소속 클래스(EgovFileScrty)다. nuri.foundation 만 스캔하면 이 패키지가 규칙 밖에 남는다.
@AnalyzeClasses(packages = {"nuri.foundation", "egovframework"}, importOptions = ImportOption.DoNotIncludeTests.class)
@ArchTag("architecture-gate")
public class ArchunitTest {

    @ArchTest
    static final ArchRule layered_architecture_rule = layeredArchitecture()
            .consideringOnlyDependenciesInAnyPackage("nuri.foundation..", "egovframework..")
            .layer("Core").definedBy("..core..")
            .whereLayer("Core").mayOnlyBeAccessedByLayers("Core");

    @ArchTest
    static final ArchRule egovframework_should_not_depend_on_application_modules =
            noClasses().that().resideInAPackage("egovframework..")
                    .should().dependOnClassesThat().resideInAnyPackage("nuri.business..", "nuri.api..");
}
