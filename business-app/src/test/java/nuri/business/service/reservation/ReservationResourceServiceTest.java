package nuri.business.service.reservation;

import java.util.List;
import java.util.Optional;
import nuri.business.domain.reservation.ReservationResource;
import nuri.business.domain.reservation.ReservationResourceRepository;
import nuri.business.domain.reservation.ReservationResourceType;
import nuri.business.service.reservation.dto.ReservationResourceRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.security.service.CustomUserDetails;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@DisplayName("예약 자원 관리")
class ReservationResourceServiceTest {

    private final ReservationResourceRepository resources = mock(ReservationResourceRepository.class);
    private final ReservationResourceService service = new ReservationResourceService(resources);
    private final ReservationResource hall = ReservationResource.register(ReservationResourceType.ROOM, "대회의실", null, 20, null, true);

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(hall, "rsrcSn", 1L);
        ReflectionTestUtils.setField(hall, "version", 2);
        lenient().when(resources.findByIdForUpdate(1L)).thenReturn(Optional.of(hall));
        signIn("RSRC_READ", "RSRC_CREATE", "RSRC_UPDATE");
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    private static void signIn(String... permissions) {
        var principal = CustomUserDetails.builder().userId("m").esntlId("M").enabled(true).permissions(List.of(permissions)).build();
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(principal, null, principal.getAuthorities()));
    }

    private static ReservationResourceRequest request(String type, String name, String useYn, Integer version) {
        return new ReservationResourceRequest(type, name, " ", null, " 설명 ", useYn, version);
    }

    private static void assertCode(org.assertj.core.api.ThrowableAssert.ThrowingCallable call, CommonErrorCode code) {
        assertThatThrownBy(call).isInstanceOf(BusinessException.class).hasFieldOrPropertyWithValue("errorCode", code);
    }

    @Test
    @DisplayName("같은 자원의 표기와 사용 여부를 고치고, 빈 위치는 비운다")
    void updatesTheSameResource() {
        when(resources.findByRsrcSeCdAndRsrcNm("ROOM", "본관 대회의실")).thenReturn(Optional.of(hall));
        service.updateResource(1L, request("ROOM", " 본관 대회의실 ", "N", 2));
        assertThat(hall.getRsrcNm()).isEqualTo("본관 대회의실");
        assertThat(hall.getRsrcPstnNm()).isNull();
        assertThat(hall.getRsrcExpln()).isEqualTo("설명");
        assertThat(hall.usable()).isFalse();
    }

    @Test
    @DisplayName("구분을 바꾸거나, 이름이 겹치거나, 읽은 버전이 다르면 저장하지 않는다")
    void refusesToBecomeAnotherResource() {
        assertCode(() -> service.updateResource(1L, request("VHCL", "대회의실", "Y", 2)), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.updateResource(1L, request("ROOM", "대회의실", "Y", 1)), CommonErrorCode.CONCURRENT_MODIFICATION);
        ReservationResource another = ReservationResource.register(ReservationResourceType.ROOM, "소회의실", null, null, null, false);
        ReflectionTestUtils.setField(another, "rsrcSn", 2L);
        when(resources.findByRsrcSeCdAndRsrcNm("ROOM", "소회의실")).thenReturn(Optional.of(another));
        assertCode(() -> service.updateResource(1L, request("ROOM", "소회의실", "Y", 2)), CommonErrorCode.DUPLICATE_RESOURCE);
        assertCode(() -> service.createResource(request("ROOM", "소회의실", "Y", null)), CommonErrorCode.DUPLICATE_RESOURCE);
        assertThat(hall.getRsrcNm()).isEqualTo("대회의실");
    }

    @Test
    @DisplayName("자원 구분과 사용 여부 필터를 정규화해 전달하고, 잘못된 사용 여부는 400 이다")
    void filtersResourcesAndRejectsInvalidUseYn() {
        var pageable = PageRequest.of(0, 10);
        when(resources.search("ROOM", "Y", "%100!%!_실!!%", pageable)).thenReturn(new org.springframework.data.domain.PageImpl<>(List.of(hall)));
        when(resources.search("ALL", "ALL", "%%", pageable)).thenReturn(new org.springframework.data.domain.PageImpl<>(List.of(hall)));

        assertThat(service.getResources(ReservationResourceType.ROOM, "Y", " 100%_실! ", pageable).getContent()).hasSize(1);
        assertThat(service.getResources(null, " ", null, pageable).getContent()).hasSize(1);
        assertCode(() -> service.getResources(null, "X", null, pageable), CommonErrorCode.INVALID_INPUT_VALUE);
        assertCode(() -> service.getResources(null, "y", null, pageable), CommonErrorCode.INVALID_INPUT_VALUE);
    }

    @Test
    @DisplayName("예약 담당 권한만으로는 자원을 보거나 고치지 못한다")
    void needsResourcePermissions() {
        signIn("RSVT_READ_ALL", "RSVT_UPDATE_ALL");
        assertCode(() -> service.getResources(null, null, null, PageRequest.of(0, 10)), CommonErrorCode.ACCESS_DENIED);
        assertCode(() -> service.createResource(request("ROOM", "대회의실", "Y", null)), CommonErrorCode.ACCESS_DENIED);
        assertCode(() -> service.updateResource(1L, request("ROOM", "대회의실", "Y", 2)), CommonErrorCode.ACCESS_DENIED);
        verifyNoInteractions(resources);
    }
}
