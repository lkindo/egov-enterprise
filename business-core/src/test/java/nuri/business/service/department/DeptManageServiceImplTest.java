package nuri.business.service.department;

import nuri.business.domain.user.entity.DeptManage;
import nuri.business.domain.user.repository.DeptManageRepository;
import nuri.business.service.department.dto.DeptManageDto;
import nuri.business.service.department.dto.DeptManageMapper;
import nuri.business.service.department.dto.DeptManageMapperImpl;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@org.mockito.junit.jupiter.MockitoSettings(strictness = org.mockito.quality.Strictness.LENIENT)
@DisplayName("DeptManageService 단위 테스트")
class DeptManageServiceImplTest {

    /** 쓰기 서비스는 현재 권한을 다시 본다(백엔드 헌법 제8조). 권한을 따로 쥐지 않은 시험은 관리자로 돈다. */
    @org.junit.jupiter.api.BeforeEach
    void authorizeServiceGuard() {
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                nuri.business.support.AuthorizationTestPrincipal.authentication("fixture", "FIXTURE_ESNTL", "ROLE_ADMIN"));
    }

    @org.junit.jupiter.api.AfterEach
    void clearServiceGuard() {
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @InjectMocks
    private DeptManageService deptManageService;

    @Mock
    private DeptManageRepository deptManageRepository;

    @Mock
    private nuri.business.domain.user.repository.UserRepository userRepository;

    @Mock
    private nuri.business.domain.deptjob.DeptJobBoxRepository deptJobBoxRepository;

    @Mock
    private org.springframework.context.ApplicationEventPublisher eventPublisher;

    // 실제 MapStruct 생성 구현(DeptManageMapperImpl)을 spy 로 주입 — 수기 from() 과 동일 매핑 거동 보장
    @Spy
    private DeptManageMapper deptManageMapper = new DeptManageMapperImpl();

    @Test
    @DisplayName("부서 목록 조회")
    void getDeptManageList() {
        Pageable pageable = PageRequest.of(0, 10);
        DeptManage entity = DeptManage.builder().ognzId("OR_01").ognzNm("Dept").build();
        given(deptManageRepository.searchDeptManages(any(), eq(pageable))).willReturn(new PageImpl<>(List.of(entity)));

        Page<DeptManageDto> result = deptManageService.getDeptManageList(null, pageable);

        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getOgnzId()).isEqualTo("OR_01");
    }

    @Test
    @DisplayName("부서 상세 조회 - 성공")
    void getDeptManage_Success() {
        DeptManage entity = DeptManage.builder().ognzId("OR_01").ognzNm("Dept").build();
        given(deptManageRepository.findById("OR_01")).willReturn(Optional.of(entity));

        DeptManageDto result = deptManageService.getDeptManage("OR_01");

        assertThat(result.getOgnzId()).isEqualTo("OR_01");
    }

    @Test
    @DisplayName("부서 등록")
    void insertDeptManage() {
        DeptManageDto dto = DeptManageDto.builder().ognzId("OR_01").ognzNm("New").build();
        deptManageService.insertDeptManage(dto);
        verify(deptManageRepository).findParentLinksForUpdate();
        verify(deptManageRepository).save(any(DeptManage.class));
    }

    @Test
    @DisplayName("부서 수정 - 성공")
    void updateDeptManage_Success() {
        DeptManage entity = DeptManage.builder().ognzId("OR_01").ognzNm("Old").build();
        // [V2_155] 저장된 행의 버전과 화면이 읽은 버전이 같다.
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 1);
        given(deptManageRepository.findByIdForUpdate("OR_01")).willReturn(Optional.of(entity));

        DeptManageDto dto = DeptManageDto.builder().ognzId("OR_01").ognzNm("New").version(1).build();
        deptManageService.updateDeptManage(dto);

        assertThat(entity.getOgnzNm()).isEqualTo("New");
    }

    @Test
    @DisplayName("부서 삭제")
    void deleteDeptManage() {
        DeptManage dept = DeptManage.builder().ognzId("OR_01").ognzNm("Dept").build();
        org.springframework.test.util.ReflectionTestUtils.setField(dept, "version", 2);
        given(deptManageRepository.findByIdForUpdate("OR_01")).willReturn(Optional.of(dept));
        deptManageService.deleteDeptManage("OR_01", 2);
        verify(deptManageRepository).deleteById("OR_01");
    }
}
