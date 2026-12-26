package nuri.business.service.scrap;

import nuri.business.domain.scrap.Scrap;
import nuri.business.domain.scrap.ScrapRepository;
import nuri.business.service.scrap.dto.ScrapDto;
import nuri.business.service.scrap.dto.ScrapMapper;
import nuri.business.service.scrap.dto.ScrapMapperImpl;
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

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.verify;

@ExtendWith(MockitoExtension.class)
@DisplayName("ScrapService 테스트")
class ScrapServiceTest {

    // 소유권 가드(SecurityUtil.assertOwnerOrPermission)를 no-op 처리 — 소유권 로직은 SecurityUtilTest 가 검증.
    // (가드 배선은 이 mock 제거 시 ACCESS_DENIED 로 실패함으로써 증명됨)
    private org.mockito.MockedStatic<nuri.business.security.util.SecurityUtil> __secUtilMock;
    @org.junit.jupiter.api.BeforeEach
    void __openSecUtilMock() { __secUtilMock = org.mockito.Mockito.mockStatic(nuri.business.security.util.SecurityUtil.class); }
    @org.junit.jupiter.api.AfterEach
    void __closeSecUtilMock() { if (__secUtilMock != null) __secUtilMock.close(); }

    @Mock
    private ScrapRepository scrapRepository;

    @Mock
    private nuri.foundation.core.board.BoardPostAccessPort boardPostAccess;

    // 매핑은 실제 MapStruct 구현으로 검증한다(모킹 시 URL/설명 누락 회귀를 잡지 못함).
    @Spy
    private ScrapMapper scrapMapper = new ScrapMapperImpl();

    @InjectMocks
    private ScrapService scrapService;

    @Test
    @DisplayName("내 스크랩 목록 조회 — 여러 게시판 글 가용성을 페이지당 1회 일괄 조회로 판정한다(N+1 방지)")
    void getMyScrapList_batchesBoardTargetAvailabilityInSinglePortCall() {
        PageRequest pageable = PageRequest.of(0, 10);
        Scrap visiblePost = Scrap.builder().scrapSn(1L).scrapNm("공개글")
                .scrapUrl("/admin/community/boards/detail?bbsId=BBS_1&pstSn=10").useYn("Y").build();
        Scrap hiddenPost = Scrap.builder().scrapSn(2L).scrapNm("비밀글")
                .scrapUrl("/admin/community/boards/detail?bbsId=BBS_2&pstSn=20").useYn("Y").build();
        Scrap external = Scrap.builder().scrapSn(3L).scrapNm("외부링크")
                .scrapUrl("https://example.com").useYn("Y").build();
        given(scrapRepository.findByFrstRgtrIdAndUseYnOrderByScrapSnDesc(eq("user1"), eq("Y"), eq(pageable)))
                .willReturn(new PageImpl<>(List.of(visiblePost, hiddenPost, external)));
        __secUtilMock.when(() -> nuri.business.security.util.SecurityUtil.hasPermission("BOARD_READ"))
                .thenReturn(true);
        nuri.foundation.core.board.BoardPostAccessPort.PostRef ref1 =
                new nuri.foundation.core.board.BoardPostAccessPort.PostRef("BBS_1", 10L);
        nuri.foundation.core.board.BoardPostAccessPort.PostRef ref2 =
                new nuri.foundation.core.board.BoardPostAccessPort.PostRef("BBS_2", 20L);
        given(boardPostAccess.findScrapablePosts(org.mockito.ArgumentMatchers.anyCollection()))
                .willReturn(java.util.Set.of(ref1));

        Page<ScrapDto> result = scrapService.getScrapList("user1", pageable);

        assertThat(result.getContent()).extracting(ScrapDto::getTargetAvailable)
                .containsExactly(Boolean.TRUE, Boolean.FALSE, null);
        verify(boardPostAccess, org.mockito.Mockito.times(1))
                .findScrapablePosts(java.util.Set.of(ref1, ref2));
        verify(boardPostAccess, org.mockito.Mockito.never()).assertScrapablePost(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyLong());
    }

    @Test
    @DisplayName("내 스크랩 목록 조회")
    void getMyScrapList_Success() {
        // Given
        PageRequest pageable = PageRequest.of(0, 10);
        Scrap entity = Scrap.builder().scrapSn(1L).scrapNm("Title").build();
        given(scrapRepository.findByFrstRgtrIdAndUseYnOrderByScrapSnDesc(eq("user1"), eq("Y"), eq(pageable)))
                .willReturn(new PageImpl<>(List.of(entity)));

        // When
        Page<ScrapDto> result = scrapService.getScrapList("user1", pageable);

        // Then
        assertThat(result.getContent()).hasSize(1);
    }

    @Test
    @DisplayName("스크랩 검색어는 공백이면 null 로 정규화하고 소문자·ESCAPE '!' 패턴으로 전달한다")
    void getScrapList_normalizesAndEscapesSearchWrd() {
        PageRequest pageable = PageRequest.of(0, 10);
        given(scrapRepository.findByFrstRgtrIdAndUseYnOrderByScrapSnDesc(eq("user1"), eq("Y"), eq(pageable)))
                .willReturn(Page.empty());
        given(scrapRepository.searchByOwnerAndUseYn(eq("user1"), eq("Y"), eq("%abc!%!_!!%"), eq(pageable)))
                .willReturn(Page.empty());

        for (String blank : new String[] {null, "", "   "}) {
            scrapService.getMyScrapList("user1", blank, pageable);
        }
        verify(scrapRepository, org.mockito.Mockito.times(3))
                .findByFrstRgtrIdAndUseYnOrderByScrapSnDesc(eq("user1"), eq("Y"), eq(pageable));

        scrapService.getMyScrapList("user1", "  AbC%_!  ", pageable);
        verify(scrapRepository)
                .searchByOwnerAndUseYn(eq("user1"), eq("Y"), eq("%abc!%!_!!%"), eq(pageable));
    }

    @Test
    @DisplayName("스크랩 상세 조회 — 응답에 URL·설명이 포함된다")
    void getScrap_Success() {
        // Given
        Scrap entity = Scrap.builder().scrapSn(1L).scrapUrl("https://example.com").scrapExpln("설명").build();
        given(scrapRepository.findById(1L)).willReturn(Optional.of(entity));

        // When
        ScrapDto result = scrapService.getScrap(1L);

        // Then
        assertThat(result.getScrapSn()).isEqualTo(1L);
        assertThat(result.getScrapUrl()).isEqualTo("https://example.com"); // [회귀가드] 과거 convertToDto 누락
        assertThat(result.getScrapExpln()).isEqualTo("설명");
    }

    @Test
    @DisplayName("스크랩 등록 — URL·설명·사용여부가 저장 엔티티까지 전달된다")
    void createScrap_Success() throws Exception {
        // Given
        ScrapDto dto = ScrapDto.builder()
                .scrapNm("New")
                .scrapUrl("https://example.com")
                .scrapExpln("설명")
                .useYn("Y")
                .build();

        // when
        given(scrapRepository.save(org.mockito.ArgumentMatchers.any(Scrap.class)))
                .willReturn(Scrap.builder().scrapSn(2L).build());

        Long result = scrapService.createScrap("user1", dto);

        // then
        org.mockito.ArgumentCaptor<Scrap> captor = org.mockito.ArgumentCaptor.forClass(Scrap.class);
        verify(scrapRepository).save(captor.capture());
        Scrap saved = captor.getValue();
        assertThat(saved.getScrapSn()).isNull();
        assertThat(saved.getScrapNm()).isEqualTo("New");
        assertThat(saved.getScrapUrl()).isEqualTo("https://example.com"); // [회귀가드] 과거 builder 누락으로 항상 null
        assertThat(saved.getScrapExpln()).isEqualTo("설명");
        assertThat(saved.getUseYn()).isEqualTo("Y");
        assertThat(result).isEqualTo(2L);
    }

    @Test
    @DisplayName("스크랩 수정 — DTO 값이 실제로 반영된다")
    void updateScrap_Success() {
        // Given
        Scrap entity = Scrap.builder().scrapSn(1L).scrapNm("Old").scrapUrl("https://old.example.com")
                .scrapExpln("옛 설명").useYn("Y").build();
        given(scrapRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));
        ScrapDto dto = ScrapDto.builder().editToken(scrapMapper.toDto(entity).getEditToken()).scrapSn(999L).scrapNm("Updated")
                .scrapUrl("https://new.example.com").scrapExpln("새 설명").useYn("Y").build();

        // when
        scrapService.updateScrap(1L, "user1", dto);

        // Then
        assertThat(entity.getScrapNm()).isEqualTo("Updated");
        assertThat(entity.getScrapUrl()).isEqualTo("https://new.example.com"); // [회귀가드] 과거 자기값 재대입으로 무동작
        assertThat(entity.getScrapExpln()).isEqualTo("새 설명");
        assertThat(entity.getUseYn()).isEqualTo("Y");
    }

    @Test
    @DisplayName("스크랩 수정 — useYn 미전달 시 기존 값 보존(목록에서 증발 방지)")
    void updateScrap_KeepsUseYnWhenAbsent() {
        // Given
        Scrap entity = Scrap.builder().scrapSn(1L).scrapNm("Old").useYn("Y").build();
        given(scrapRepository.findByIdForUpdate(1L)).willReturn(Optional.of(entity));
        ScrapDto dto = ScrapDto.builder().editToken(scrapMapper.toDto(entity).getEditToken()).scrapSn(999L).scrapNm("Updated").build();

        // when
        scrapService.updateScrap(1L, "user1", dto);

        // Then
        assertThat(entity.getUseYn()).isEqualTo("Y");
    }

    @Test
    @DisplayName("스크랩 삭제")
    void deleteScrap_Success() {
        // Given — 소유권 가드용 findById(삭제 시 findById→delete 로 변경됨)
        nuri.business.domain.scrap.Scrap scrap = nuri.business.domain.scrap.Scrap.builder().scrapSn(1L).build();
        org.mockito.Mockito.when(scrapRepository.findById(1L)).thenReturn(java.util.Optional.of(scrap));

        // When
        scrapService.deleteScrap(1L);

        // Then
        verify(scrapRepository).delete(scrap);
    }

    @Test
    @DisplayName("🔒 사용 중지(useYn='N') 스크랩은 단건 조회와 수정에서 404 로 거부된다")
    void softDeletedScrapRejectedAsNotFound() {
        Scrap inactive = Scrap.builder().scrapSn(5L).scrapNm("비활성").useYn("N").build();
        given(scrapRepository.findById(5L)).willReturn(Optional.of(inactive));
        given(scrapRepository.findByIdForUpdate(5L)).willReturn(Optional.of(inactive));

        assertThatThrownBy(() -> scrapService.getScrap(5L))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND);

        ScrapDto dto = ScrapDto.builder().scrapSn(5L).scrapNm("수정 시도").build();
        assertThatThrownBy(() -> scrapService.updateScrap(5L, "user1", dto))
                .isInstanceOf(nuri.foundation.core.exception.BusinessException.class)
                .hasFieldOrPropertyWithValue("errorCode", nuri.foundation.core.exception.CommonErrorCode.RESOURCE_NOT_FOUND);
    }
}
