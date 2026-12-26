package nuri.api.controller.business.note;

import jakarta.validation.Valid;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.service.note.NoteService;
import nuri.business.service.note.dto.NoteDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.web.bind.annotation.*;

/**
 * 쪽지 관리를 위한 API 컨트롤러
 */
@Tag(name = "Note", description = "쪽지 관리 API")
@RestController("noteNoteApiController")
@RequestMapping("/api/v1/notes")
@RequiredArgsConstructor
public class NoteApiController {

    private final NoteService noteService;

    @Operation(summary = "수신 쪽지 목록 조회", description = "로그인한 사용자의 수신 쪽지 목록을 조회합니다.")
    @GetMapping("/received")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.note.NoteApiController#getReceivedNotes')")
    public ResponseEntity<ApiResponse<PageResponse<NoteDto>>> getReceivedNotes(
            @AuthenticationPrincipal UserDetails userDetails,
            @RequestParam(required = false) String searchWrd,
            @RequestParam(required = false) Boolean unreadOnly,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<NoteDto> result = noteService.getReceivedNotes(userDetails.getUsername(), searchWrd, unreadOnly, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    @Operation(summary = "받은 쪽지 미읽음 수",
            description = "로그인한 사용자가 받고 아직 열지 않은 쪽지 수입니다. 삭제한 쪽지는 세지 않습니다.")
    @GetMapping("/received/unread-count")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.note.NoteApiController#getUnreadReceivedCount')")
    public ResponseEntity<ApiResponse<Long>> getUnreadReceivedCount(@AuthenticationPrincipal UserDetails userDetails) {
        return ResponseEntity.ok(ApiResponse.success(noteService.countUnreadReceived(userDetails.getUsername())));
    }

    @Operation(summary = "발신 쪽지 목록 조회", description = "로그인한 사용자의 발신 쪽지 목록을 조회합니다.")
    @GetMapping("/sent")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.note.NoteApiController#getSentNotes')")
    public ResponseEntity<ApiResponse<PageResponse<NoteDto>>> getSentNotes(
            @AuthenticationPrincipal UserDetails userDetails,
            @RequestParam(required = false) String searchWrd,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<NoteDto> result = noteService.getSentNotes(userDetails.getUsername(), searchWrd, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    @Operation(summary = "쪽지 상세 조회", description = "쪽지 상세 정보를 조회합니다.")
    @GetMapping("/{noteSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.note.NoteApiController#getNote')")
    public ResponseEntity<ApiResponse<NoteDto>> getNote(
            @AuthenticationPrincipal UserDetails userDetails,
            @Parameter(description = "쪽지 일련번호") @PathVariable Long noteSn,
            @Parameter(description = "쪽지 구분 (recv: 수신, sent: 발신)") @RequestParam String type,
            @Parameter(description = "관계 일련번호 (수신 또는 발송)") @RequestParam Long relationSn) {
        // [보안 H1] 요청자를 전달해 서비스에서 소유자(발신/수신) 검증 → 타인 쪽지 열람(IDOR) 차단
        return ResponseEntity.ok(ApiResponse.success(
                noteService.getNoteDetail(noteSn, type, relationSn, userDetails.getUsername())));
    }

    @Operation(summary = "쪽지 발송", description = "새로운 쪽지를 작성하여 발송합니다.")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.note.NoteApiController#sendNote')")
    public ResponseEntity<ApiResponse<Long>> sendNote(
            @AuthenticationPrincipal UserDetails userDetails,
            @Valid @RequestBody NoteDto noteDto) {
        Long noteSn = noteService.sendNote(userDetails.getUsername(), noteDto);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(noteSn));
    }

    // 상세(GET /{noteSn})와 같은 자리에 다른 식별자를 두지 않는다 — 삭제는 쪽지가 아니라 내 사본(수신·발송 관계)을 지운다.
    @Operation(summary = "쪽지 삭제", description = "수신 또는 발신 목록에서 쪽지를 삭제합니다.")
    @DeleteMapping("/relations/{relationSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.note.NoteApiController#deleteNote')")
    public ResponseEntity<ApiResponse<Void>> deleteNote(
            @AuthenticationPrincipal UserDetails userDetails,
            @Parameter(description = "관계 일련번호") @PathVariable Long relationSn,
            @Parameter(description = "쪽지 구분 (recv: 수신, sent: 발신)") @RequestParam String type) {
        // [보안 H1] 요청자를 전달해 서비스에서 소유자 검증 → 타인 쪽지 삭제(IDOR) 차단
        noteService.deleteNote(relationSn, type, userDetails.getUsername());
        return ResponseEntity.ok(ApiResponse.success(null));
    }
}
