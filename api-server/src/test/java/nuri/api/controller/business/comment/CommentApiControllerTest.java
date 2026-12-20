package nuri.api.controller.business.comment;

import nuri.business.service.comment.CommentService;
import nuri.business.service.comment.dto.CommentDto;
import nuri.business.service.board.BoardAccessService;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.exception.GlobalExceptionHandler;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultHandlers.print;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("CommentApiController 테스트")
class CommentApiControllerTest {

    private MockMvc mockMvc;

    @Mock
    private CommentService commentService;

    @Mock
    private BoardAccessService boardAccess;

    @InjectMocks
    private CommentApiController commentApiController;

    /** 인증 주체를 심어 두는 principal. 작성자 신원이 여기서 와야 한다. */
    private static final nuri.foundation.security.service.CustomUserDetails PRINCIPAL =
            nuri.foundation.security.service.CustomUserDetails.builder()
                    .userId("writer01")
                    .esntlId("USRCNFRM_00000000001")
                    .userNm("홍길동")
                    .roleName("USER")
                    .enabled(true)
                    .groups(List.of("ROLE_USER"))
                    .permissions(nuri.business.support.AuthorizationTestPrincipal.principal("writer01", "USRCNFRM_00000000001", "USER").getPermissions())
                    .authorizationVersion("fixture")
                    .build();

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.standaloneSetup(commentApiController)
                .setControllerAdvice(new GlobalExceptionHandler())
                .setCustomArgumentResolvers(
                        nuri.business.support.PageableTestResolvers.standard(),
                        // ⚠ 이 리졸버가 없으면 @AuthenticationPrincipal 파라미터가 **null 로 조용히 주입**돼
                        //   "작성자를 인증 주체에서 채운다" 는 계약이 검증되지 않은 채 green 이 된다.
                        new org.springframework.security.web.method.annotation
                                .AuthenticationPrincipalArgumentResolver())
                .build();

        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                        PRINCIPAL, null, PRINCIPAL.getAuthorities()));
    }

    @org.junit.jupiter.api.AfterEach
    void clearSecurityContext() {
        org.springframework.security.core.context.SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("댓글 목록 조회 성공")
    void getComments_Success() throws Exception {
        // Given
        Page<CommentDto> page = new PageImpl<>(List.of(
                CommentDto.builder()
                        .ansSn(1L)
                        .pstSn(1L)
                        .bbsId("BBS_001")
                        .ansCn("Comment")
                        .wrterId("internal-writer-key")
                        .frstRgtrId("owner-login")
                        .editable(true)
                        .deletable(false)
                        .build()
        ));
        given(commentService.getComments(any(Long.class), anyString(), any(Pageable.class))).willReturn(page);

        // When & Then
        mockMvc.perform(get("/api/v1/comments")
                .param("pstSn", "1")
                .param("bbsId", "BBS_001")
                .accept(MediaType.APPLICATION_JSON))
                .andDo(print())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.list[0].ansSn").value(1))
                .andExpect(jsonPath("$.data.list[0].wrterId").doesNotExist())
                .andExpect(jsonPath("$.data.list[0].wrterNm").value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.data.list[0].frstRgtrId").doesNotExist())
                .andExpect(jsonPath("$.data.list[0].editable").value(true))
                .andExpect(jsonPath("$.data.list[0].deletable").value(false))
                .andExpect(jsonPath("$.data.list[0].crtDt").value(org.hamcrest.Matchers.nullValue()))
                .andExpect(jsonPath("$.data.list[0].pswd").doesNotExist());
        // [2026-10-23 ADR-0040 결정 1] 목록은 열람 경계 — 조회 대행 권한자는 사용 안 함 게시판 글의 댓글도 읽는다.
        verify(boardAccess).assertCommentReadAccess("BBS_001", 1L);
    }

    @Test
    @DisplayName("댓글 생성 성공 — 작성자는 인증 주체에서 온다")
    void createComment_Success() throws Exception {
        // Given
        given(commentService.createComment(anyString(), anyString(), any(CommentDto.class))).willReturn(1L);

        // When & Then
        mockMvc.perform(post("/api/v1/comments")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"pstSn\":\"1\", \"bbsId\":\"BBS_001\", \"ansCn\":\"Content\"}")
                .accept(MediaType.APPLICATION_JSON))
                .andDo(print())
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data").value(1));

        // 종전에는 요청 본문의 작성자를 그대로 저장했고, 화면이 그 필드를 보내지 않아 전 건이 null 이었다.
        verify(commentService).createComment(
                org.mockito.ArgumentMatchers.eq("USRCNFRM_00000000001"),
                org.mockito.ArgumentMatchers.eq("홍길동"),
                any(CommentDto.class));
        verify(boardAccess).assertCommentAccess("BBS_001", 1L);
    }

    @Test
    @DisplayName("[DIP B5 F9] 댓글을 쓰지 않는 게시판에는 새 댓글을 받지 않는다 — 등록 서비스까지 가지 않는다")
    void createComment_rejectedWhenBoardDisablesComments() throws Exception {
        doThrow(new BusinessException(CommonErrorCode.INVALID_STATE, "이 게시판은 댓글을 받지 않습니다."))
                .when(boardAccess).assertCommentsEnabled("BBS_001");

        mockMvc.perform(post("/api/v1/comments")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"pstSn\":\"1\", \"bbsId\":\"BBS_001\", \"ansCn\":\"Content\"}")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());

        verify(boardAccess).assertCommentAccess("BBS_001", 1L);
        verify(commentService, never()).createComment(anyString(), anyString(), any(CommentDto.class));
    }

    @Test
    @DisplayName("[위조 차단] 요청이 작성자를 주장해도 저장되는 값은 인증 주체의 것이다")
    void createComment_ignoresClaimedAuthor() throws Exception {
        given(commentService.createComment(anyString(), anyString(), any(CommentDto.class))).willReturn(2L);

        mockMvc.perform(post("/api/v1/comments")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"pstSn\":\"1\",\"bbsId\":\"BBS_001\",\"ansCn\":\"Content\","
                        + "\"wrterId\":\"SPOOFED_ID\",\"wrterNm\":\"남의이름\","
                        + "\"frstRgtrId\":\"SPOOFED_LOGIN\",\"editable\":true,\"deletable\":true,"
                        + "\"crtDt\":\"2099-01-01T00:00:00\"}")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isCreated());

        // DTO 의 두 필드는 READ_ONLY 라 요청 값이 바인딩되지 않는다(400 이 아니라 무시다).
        org.mockito.ArgumentCaptor<CommentDto> body = org.mockito.ArgumentCaptor.forClass(CommentDto.class);
        verify(commentService).createComment(
                org.mockito.ArgumentMatchers.eq("USRCNFRM_00000000001"),
                org.mockito.ArgumentMatchers.eq("홍길동"),
                body.capture());
        assertThat(body.getValue().getWrterId()).isNull();
        assertThat(body.getValue().getWrterNm()).isNull();
        assertThat(body.getValue().getCrtDt()).isNull();
        assertThat(body.getValue().getFrstRgtrId()).isNull();
        assertThat(body.getValue().isEditable()).isFalse();
        assertThat(body.getValue().isDeletable()).isFalse();
    }

    @Test
    @DisplayName("🔒 익명 댓글 비밀번호(pswd)를 실은 등록 요청은 400 이다 — 폐기 필드를 받지 않아 저장 경로가 없다")
    void createComment_rejectsRetiredPasswordField() throws Exception {
        // 운영 매퍼와 같은 엄격 규칙(알 수 없는 필드 거부, application.yml fail-on-unknown-properties)으로 본다.
        tools.jackson.databind.json.JsonMapper strict = tools.jackson.databind.json.JsonMapper.builder()
                .configureForJackson2()
                .enable(tools.jackson.databind.DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                .build();
        MockMvc strictMvc = MockMvcBuilders.standaloneSetup(commentApiController)
                .setControllerAdvice(new GlobalExceptionHandler())
                .setMessageConverters(new org.springframework.http.converter.json.JacksonJsonHttpMessageConverter(strict))
                .setCustomArgumentResolvers(new org.springframework.security.web.method.annotation
                        .AuthenticationPrincipalArgumentResolver())
                .build();

        strictMvc.perform(post("/api/v1/comments")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"pstSn\":\"1\",\"bbsId\":\"BBS_001\",\"ansCn\":\"Content\",\"pswd\":\"plain-secret\"}")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isBadRequest());

        verify(commentService, never()).createComment(anyString(), anyString(), any(CommentDto.class));
    }

    @Test
    @DisplayName("비밀글·게시판 불일치 접근이 거부되면 댓글 조회를 실행하지 않는다")
    void getComments_deniedPostDoesNotReadComments() throws Exception {
        doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED))
                .when(boardAccess).assertCommentReadAccess("WRONG_BBS", 1L);

        mockMvc.perform(get("/api/v1/comments")
                        .param("pstSn", "1")
                        .param("bbsId", "WRONG_BBS"))
                .andExpect(status().isForbidden());

        verify(commentService, never()).getComments(anyLong(), anyString(), any(Pageable.class));
    }

    @Test
    @DisplayName("afterAnsSn 이 오면 열람 경계를 지난 뒤 번호 뒤부터 읽고, 남은 수를 전체 수로 싣는다")
    void getComments_afterCursorReadsFollowingComments() throws Exception {
        Page<CommentDto> page = new PageImpl<>(
                List.of(CommentDto.builder().ansSn(101L).pstSn(1L).bbsId("BBS_001").ansCn("다음").build()),
                org.springframework.data.domain.PageRequest.of(0, 1), 30);
        given(commentService.getCommentsAfter(eq(1L), eq("BBS_001"), eq(100L), any(Pageable.class))).willReturn(page);

        mockMvc.perform(get("/api/v1/comments")
                        .param("pstSn", "1")
                        .param("bbsId", "BBS_001")
                        .param("afterAnsSn", "100")
                        .param("size", "100"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.list[0].ansSn").value(101))
                .andExpect(jsonPath("$.data.total").value(30));

        org.mockito.InOrder order = org.mockito.Mockito.inOrder(boardAccess, commentService);
        order.verify(boardAccess).assertCommentReadAccess("BBS_001", 1L);
        order.verify(commentService).getCommentsAfter(eq(1L), eq("BBS_001"), eq(100L), any(Pageable.class));
        verify(commentService, never()).getComments(anyLong(), anyString(), any(Pageable.class));
    }

    @Test
    @DisplayName("열람이 거부되면 번호 뒤부터 읽기도 실행하지 않는다")
    void getComments_deniedPostDoesNotReadAfterCursor() throws Exception {
        doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED))
                .when(boardAccess).assertCommentReadAccess("WRONG_BBS", 1L);

        mockMvc.perform(get("/api/v1/comments")
                        .param("pstSn", "1")
                        .param("bbsId", "WRONG_BBS")
                        .param("afterAnsSn", "100"))
                .andExpect(status().isForbidden());

        verify(commentService, never()).getCommentsAfter(anyLong(), anyString(), anyLong(), any(Pageable.class));
    }

    @Test
    @DisplayName("댓글 삭제 성공 — 삭제 전에 게시글 접근 가드를 지난다")
    void deleteComment_Success() throws Exception {
        given(commentService.getCommentLocation(1L))
                .willReturn(new CommentService.CommentLocation("BBS_001", 7L));

        // When & Then
        mockMvc.perform(delete("/api/v1/comments/1")
                .accept(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true));

        verify(boardAccess).assertCommentAccess("BBS_001", 7L);
        verify(commentService).deleteComment(1L);
    }

    @Test
    @DisplayName("🔐 회원 전용 게시판에서 접근이 거부되면 자기 댓글도 수정·삭제하지 못한다 (DIP S8)")
    void updateAndDeleteComment_deniedPostDoesNotMutate() throws Exception {
        given(commentService.getCommentLocation(1L))
                .willReturn(new CommentService.CommentLocation("CMNTY_BBS", 7L));
        doThrow(new BusinessException(CommonErrorCode.ACCESS_DENIED))
                .when(boardAccess).assertCommentAccess("CMNTY_BBS", 7L);

        mockMvc.perform(put("/api/v1/comments/1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ansCn\":\"고친 내용\"}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(delete("/api/v1/comments/1"))
                .andExpect(status().isForbidden());

        verify(commentService, never()).updateComment(anyLong(), anyString());
        verify(commentService, never()).deleteComment(anyLong());
    }

    @Test
    @DisplayName("접근이 허용되면 수정은 게시글 가드 뒤에 실행된다")
    void updateComment_passesPostGuardFirst() throws Exception {
        given(commentService.getCommentLocation(1L))
                .willReturn(new CommentService.CommentLocation("BBS_001", 7L));

        mockMvc.perform(put("/api/v1/comments/1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ansCn\":\"고친 내용\"}"))
                .andExpect(status().isOk());

        org.mockito.InOrder order = org.mockito.Mockito.inOrder(boardAccess, commentService);
        order.verify(boardAccess).assertCommentAccess("BBS_001", 7L);
        order.verify(commentService).updateComment(1L, "고친 내용");
    }
}
