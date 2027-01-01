package nuri.business.service.help;

import nuri.business.domain.help.*;
import nuri.business.service.help.dto.HpcmDto;
import nuri.business.service.help.dto.OnlineManualDto;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;

import java.util.List;
import java.util.Optional;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("HelpService 테스트")
class HelpServiceTest {

    @Mock
    private HpcmRepository hpcmRepository;
    @Mock
    private OnlineManualRepository onlineManualRepository;

    @org.mockito.Spy
    nuri.business.service.help.dto.HpcmMapper hpcmMapper = new nuri.business.service.help.dto.HpcmMapperImpl();

    @org.mockito.Spy
    nuri.business.service.help.dto.OnlineManualMapper onlineManualMapper = new nuri.business.service.help.dto.OnlineManualMapperImpl();

    @InjectMocks
    private HelpService helpService;

    @BeforeEach
    @AfterEach
    void clearAuthentication() {
        SecurityContextHolder.clearContext();
    }

    private static void authorize(String permission) {
        authenticate(List.of(permission), List.of());
    }

    private static void authenticate(List<String> permissions, List<String> groups) {
        var principal = CustomUserDetails.builder().userId("operator").esntlId("OPERATOR")
                .enabled(true).permissions(permissions).groups(groups).build();
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, groups.isEmpty()
                        ? principal.getAuthorities() : groups.stream().map(SimpleGrantedAuthority::new).toList()));
    }

    static Stream<Arguments> deniedWrites() {
        return Stream.of("HPCM_CREATE", "HPCM_UPDATE", "HPCM_DELETE", "MANUAL_CREATE", "MANUAL_UPDATE", "MANUAL_DELETE")
                .flatMap(operation -> Stream.of("NONE", "ANONYMOUS", "USER", "WRONG", "ROLE")
                        .map(identity -> Arguments.of(operation, identity)));
    }

    @ParameterizedTest
    @MethodSource("deniedWrites")
    void managementWriteRequiresItsExactPermissionBeforeRepositories(String operation, String identity) {
        String action = operation.substring(operation.lastIndexOf('_') + 1);
        switch (identity) {
            case "ANONYMOUS" -> SecurityContextHolder.getContext().setAuthentication(
                    new AnonymousAuthenticationToken("fixture", "anonymous",
                            List.of(new SimpleGrantedAuthority("HELP_" + action))));
            case "USER" -> authenticate(List.of(), List.of());
            case "WRONG" -> authorize(action.equals("CREATE") ? "HELP_UPDATE" : "HELP_CREATE");
            case "ROLE" -> authenticate(List.of(), List.of("ROLE_ADMIN", "ROLE_SYSTEM"));
            default -> SecurityContextHolder.clearContext();
        }
        Hpcm foreignHelp = Hpcm.builder().hlpSn(1L).hlpDfn("foreign help").build();
        foreignHelp.setFrstRgtrId("foreign-writer");
        OnlineManual foreignManual = OnlineManual.builder().onlnMnlSn(1L).onlnMnlNm("foreign manual").build();
        foreignManual.setFrstRgtrId("foreign-writer");
        if (!action.equals("CREATE")) {
            if (operation.startsWith("HPCM")) {
                lenient().when(hpcmRepository.findById(1L)).thenReturn(Optional.of(foreignHelp));
            } else {
                lenient().when(onlineManualRepository.findById(1L)).thenReturn(Optional.of(foreignManual));
            }
        }
        Runnable write = switch (operation) {
            case "HPCM_CREATE" -> () -> helpService.createHpcm(HpcmDto.builder().hlpDfn("new").build());
            case "HPCM_UPDATE" -> () -> helpService.updateHpcm(1L, HpcmDto.builder().hlpDfn("changed").build());
            case "HPCM_DELETE" -> () -> helpService.deleteHpcm(1L, 0);
            case "MANUAL_CREATE" -> () -> helpService.createOnlineManual(OnlineManualDto.builder().onlnMnlNm("new").build());
            case "MANUAL_UPDATE" -> () -> helpService.updateOnlineManual(1L, OnlineManualDto.builder().onlnMnlNm("changed").build());
            default -> () -> helpService.deleteOnlineManual(1L, 0);
        };
        org.assertj.core.api.Assertions.assertThatThrownBy(write::run)
                .isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", CommonErrorCode.ACCESS_DENIED);
        verifyNoInteractions(hpcmRepository, onlineManualRepository);
        assertThat(foreignHelp.getHlpDfn()).isEqualTo("foreign help");
        assertThat(foreignManual.getOnlnMnlNm()).isEqualTo("foreign manual");
    }

    // --- HPCM (Help) Tests ---

    @Test
    @DisplayName("도움말 목록 조회 테스트")
    void getHpcmList_Success() {
        Pageable pageable = PageRequest.of(0, 10);
        Hpcm entity = Hpcm.builder().hlpSn(1L).hlpDfn("Definition").build();
        when(hpcmRepository.findByHlpDfnContainingIgnoreCase(anyString(), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(entity)));

        Page<HpcmDto> result = helpService.getHpcmList("keyword", pageable);

        assertThat(result.getContent()).hasSize(1);
        assertThat(result.getContent().get(0).getHlpDfn()).isEqualTo("Definition");
        verify(hpcmRepository).findByHlpDfnContainingIgnoreCase("keyword",
                PageRequest.of(0, 10, org.springframework.data.domain.Sort.by(
                        org.springframework.data.domain.Sort.Direction.DESC, "hlpSn")));
    }

    @Test
    @DisplayName("도움말 상세 조회 테스트")
    void getHpcm_Success() {
        Hpcm entity = Hpcm.builder().hlpSn(1L).hlpDfn("Def").build();
        when(hpcmRepository.findById(1L)).thenReturn(Optional.of(entity));

        HpcmDto result = helpService.getHpcm(1L);

        assertThat(result.getHlpDfn()).isEqualTo("Def");
    }

    @Test
    @DisplayName("도움말 등록 테스트")
    void createHpcm_Success() {
        authorize("HELP_CREATE");
        HpcmDto dto = HpcmDto.builder().hlpDfn("New Help").build();
        when(hpcmRepository.save(any(Hpcm.class))).thenReturn(Hpcm.builder().hlpSn(1L).build());

        Long hlpSn = helpService.createHpcm(dto);

        assertThat(hlpSn).isEqualTo(1L);
        verify(hpcmRepository).save(any(Hpcm.class));
    }

    @Test
    @DisplayName("도움말 수정 테스트")
    void updateHpcm_Success() {
        authorize("HELP_UPDATE");
        Hpcm entity = org.mockito.Mockito.spy(Hpcm.builder().hlpSn(1L).build());
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        entity.setFrstRgtrId("foreign-writer");
        when(hpcmRepository.findById(1L)).thenReturn(Optional.of(entity));
        HpcmDto dto = HpcmDto.builder().hlpDfn("Updated").version(0).build();

        helpService.updateHpcm(1L, dto);

        verify(entity).update(any(), any(), any());
        assertThat(entity.getHlpDfn()).isEqualTo("Updated");
        assertThat(entity.getFrstRgtrId()).isEqualTo("foreign-writer");
    }

    @Test
    @DisplayName("도움말 수정 — 버전 누락은 400, 낡은 버전은 409 로 거부하고 본문을 바꾸지 않는다")
    void updateHpcm_RejectsMissingOrStaleVersion() {
        authorize("HELP_UPDATE");
        Hpcm entity = Hpcm.builder().hlpSn(1L).hlpDfn("Original").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 2);
        when(hpcmRepository.findById(1L)).thenReturn(Optional.of(entity));

        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> helpService.updateHpcm(1L, HpcmDto.builder().hlpDfn("NoVersion").build()))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);

        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> helpService.updateHpcm(1L, HpcmDto.builder().hlpDfn("Stale").version(1).build()))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);

        assertThat(entity.getHlpDfn()).isEqualTo("Original");
    }

    @Test
    @DisplayName("도움말 삭제 테스트")
    void deleteHpcm_Success() {
        authorize("HELP_DELETE");
        Hpcm entity = Hpcm.builder().hlpSn(1L).hlpDfn("Def").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        entity.setFrstRgtrId("foreign-writer");
        when(hpcmRepository.findById(1L)).thenReturn(Optional.of(entity));

        helpService.deleteHpcm(1L, 0);

        verify(hpcmRepository).delete(entity);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.NullSource
    @org.junit.jupiter.params.provider.ValueSource(ints = 1)
    @DisplayName("도움말·온라인 매뉴얼 삭제 - 화면이 읽은 버전이 없거나(400) 낡았으면(409) 지우지 않는다")
    void deletes_rejectMissingOrStaleVersion(Integer read) {
        authorize("HELP_DELETE");
        Hpcm help = Hpcm.builder().hlpSn(1L).build();
        OnlineManual manual = OnlineManual.builder().onlnMnlSn(1L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(help, "version", 0);
        org.springframework.test.util.ReflectionTestUtils.setField(manual, "version", 0);
        when(hpcmRepository.findById(1L)).thenReturn(Optional.of(help));
        when(onlineManualRepository.findById(1L)).thenReturn(Optional.of(manual));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> helpService.deleteHpcm(1L, read))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", read == null
                        ? nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE : nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> helpService.deleteOnlineManual(1L, read))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", read == null
                        ? nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE : nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);
        verify(hpcmRepository, org.mockito.Mockito.never()).delete(any());
        verify(onlineManualRepository, org.mockito.Mockito.never()).delete(any());
    }

    /**
     * [2026-09-02] 없는 id 의 삭제는 404 다. 종전에는 deleteById 를 바로 불러 Spring Data 3 에서
     * 없는 id 가 조용히 200 으로 끝났다 — 같은 서비스의 조회·수정은 404 를 주는데 삭제만 달랐고,
     * 화면은 성공 토스트를 띄우고 목록은 그대로였다.
     */
    @Test
    @DisplayName("도움말 삭제 - 없는 id 는 404 이고 삭제를 호출하지 않는다")
    void deleteHpcm_NotFound() {
        authorize("HELP_DELETE");
        when(hpcmRepository.findById(99L)).thenReturn(Optional.empty());

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> helpService.deleteHpcm(99L, 0))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND);
        verify(hpcmRepository, org.mockito.Mockito.never()).delete(any());
        verify(hpcmRepository, org.mockito.Mockito.never()).deleteById(any());
    }

    // --- Online Manual Tests ---

    @Test
    @DisplayName("온라인 매뉴얼 목록 조회 테스트")
    void getOnlineManualList_Success() {
        Pageable pageable = PageRequest.of(0, 10);
        OnlineManual entity = OnlineManual.builder().onlnMnlSn(1L).onlnMnlNm("Name").build();
        when(onlineManualRepository.findByOnlnMnlNmContainingIgnoreCase(anyString(), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(entity)));

        Page<OnlineManualDto> result = helpService.getOnlineManualList("keyword", pageable);

        assertThat(result.getContent()).hasSize(1);
        verify(onlineManualRepository).findByOnlnMnlNmContainingIgnoreCase("keyword",
                PageRequest.of(0, 10, org.springframework.data.domain.Sort.by(
                        org.springframework.data.domain.Sort.Direction.DESC, "onlnMnlSn")));
    }

    @Test
    @DisplayName("온라인 매뉴얼 상세 조회 테스트")
    void getOnlineManual_Success() {
        OnlineManual entity = OnlineManual.builder().onlnMnlSn(1L).onlnMnlNm("Name").build();
        when(onlineManualRepository.findById(1L)).thenReturn(Optional.of(entity));

        OnlineManualDto result = helpService.getOnlineManual(1L);

        assertThat(result.getOnlnMnlNm()).isEqualTo("Name");
    }

    @Test
    @DisplayName("온라인 매뉴얼 등록 테스트")
    void createOnlineManual_Success() {
        authorize("HELP_CREATE");
        OnlineManualDto dto = OnlineManualDto.builder().onlnMnlNm("Manual").build();
        when(onlineManualRepository.save(any(OnlineManual.class)))
                .thenReturn(OnlineManual.builder().onlnMnlSn(1L).build());

        Long onlnMnlSn = helpService.createOnlineManual(dto);

        assertThat(onlnMnlSn).isEqualTo(1L);
        verify(onlineManualRepository).save(any(OnlineManual.class));
    }

    @Test
    @DisplayName("온라인 매뉴얼 수정 테스트")
    void updateOnlineManual_Success() {
        authorize("HELP_UPDATE");
        OnlineManual entity = org.mockito.Mockito.spy(OnlineManual.builder().onlnMnlSn(1L).build());
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        entity.setFrstRgtrId("foreign-writer");
        when(onlineManualRepository.findById(1L)).thenReturn(Optional.of(entity));
        OnlineManualDto dto = OnlineManualDto.builder().onlnMnlNm("Updated").version(0).build();

        helpService.updateOnlineManual(1L, dto);

        verify(entity).update(any(), any(), any(), any());
        assertThat(entity.getOnlnMnlNm()).isEqualTo("Updated");
        assertThat(entity.getFrstRgtrId()).isEqualTo("foreign-writer");
    }

    @Test
    @DisplayName("온라인 매뉴얼 수정 — 버전 누락은 400, 낡은 버전은 409 로 거부한다")
    void updateOnlineManual_RejectsMissingOrStaleVersion() {
        authorize("HELP_UPDATE");
        OnlineManual entity = OnlineManual.builder().onlnMnlSn(1L).onlnMnlNm("Original").build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 5);
        when(onlineManualRepository.findById(1L)).thenReturn(Optional.of(entity));

        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> helpService.updateOnlineManual(1L, OnlineManualDto.builder().onlnMnlNm("NoVer").build()))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.INVALID_INPUT_VALUE);

        org.assertj.core.api.Assertions.assertThatThrownBy(
                        () -> helpService.updateOnlineManual(1L, OnlineManualDto.builder().onlnMnlNm("Stale").version(4).build()))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.CONCURRENT_MODIFICATION);

        assertThat(entity.getOnlnMnlNm()).isEqualTo("Original");
    }

    @Test
    @DisplayName("온라인 매뉴얼 삭제 테스트")
    void deleteOnlineManual_Success() {
        authorize("HELP_DELETE");
        OnlineManual entity = OnlineManual.builder().onlnMnlSn(1L).build();
        org.springframework.test.util.ReflectionTestUtils.setField(entity, "version", 0);
        entity.setFrstRgtrId("foreign-writer");
        when(onlineManualRepository.findById(1L)).thenReturn(Optional.of(entity));

        helpService.deleteOnlineManual(1L, 0);

        verify(onlineManualRepository).delete(entity);
    }

    /** 없는 id 는 404 — {@link #deleteHpcm_NotFound} 와 같은 이유. */
    @Test
    @DisplayName("온라인 매뉴얼 삭제 - 없는 id 는 404 이고 삭제를 호출하지 않는다")
    void deleteOnlineManual_NotFound() {
        authorize("HELP_DELETE");
        when(onlineManualRepository.findById(99L)).thenReturn(Optional.empty());

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> helpService.deleteOnlineManual(99L, 0))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .extracting("errorCode")
                .isEqualTo(nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND);
        verify(onlineManualRepository, org.mockito.Mockito.never()).delete(any());
        verify(onlineManualRepository, org.mockito.Mockito.never()).deleteById(any());
    }

    /**
     * [2026-10-19] 도움말 센터가 읽는 열람 목록. 화면이 보낸 정렬을 쓰지 않고 서버가 제목 가나다순(같으면 일련번호)으로 정하며,
     * 응답은 등록자 ID 가 없는 공개용 DTO 다. 열람은 인증만 요구하므로 서비스는 권한을 단언하지 않는다(관리 쓰기와 다르다).
     */
    @Test
    @DisplayName("도움말 열람 목록은 서버가 정한 순서로 공개용 필드만 돌려준다")
    void publicHelpListUsesServerOrderAndReaderProjection() {
        Hpcm entity = Hpcm.builder().hlpSn(3L).hlpSeCd("GNR").hlpDfn("결재 도움말").hlpExpln("설명").build();
        var pageable = org.mockito.ArgumentCaptor.forClass(Pageable.class);
        when(hpcmRepository.findByHlpDfnContainingIgnoreCase(eq(""), pageable.capture())).thenReturn(new PageImpl<>(List.of(entity)));

        var result = helpService.getPublicHpcmList(null, PageRequest.of(2, 5, org.springframework.data.domain.Sort.by("hlpExpln").descending()));

        assertThat(pageable.getValue().getPageNumber()).isEqualTo(2);
        assertThat(pageable.getValue().getPageSize()).isEqualTo(5);
        assertThat(pageable.getValue().getSort()).containsExactly(
                org.springframework.data.domain.Sort.Order.asc("hlpDfn"), org.springframework.data.domain.Sort.Order.asc("hlpSn"));
        assertThat(result.getContent()).containsExactly(new nuri.business.service.help.dto.PublicHpcmDto(3L, "결재 도움말", "설명"));
    }

    @Test
    @DisplayName("온라인 매뉴얼 열람 목록은 서버가 정한 순서로 공개용 필드만 돌려준다")
    void publicManualListUsesServerOrderAndReaderProjection() {
        OnlineManual entity = OnlineManual.builder().onlnMnlSn(7L).onlnMnlNm("결재 매뉴얼").onlnMnlSeCd("GNR")
                .onlnMnlDfn("/docs/approval").onlnMnlExpln("설명").build();
        var pageable = org.mockito.ArgumentCaptor.forClass(Pageable.class);
        when(onlineManualRepository.findByOnlnMnlNmContainingIgnoreCase(eq("결재"), pageable.capture())).thenReturn(new PageImpl<>(List.of(entity)));

        var result = helpService.getPublicOnlineManualList("결재", PageRequest.of(0, 10));

        assertThat(pageable.getValue().getSort()).containsExactly(
                org.springframework.data.domain.Sort.Order.asc("onlnMnlNm"), org.springframework.data.domain.Sort.Order.asc("onlnMnlSn"));
        assertThat(result.getContent()).containsExactly(
                new nuri.business.service.help.dto.PublicOnlineManualDto(7L, "결재 매뉴얼", "/docs/approval", "설명"));
    }
}
