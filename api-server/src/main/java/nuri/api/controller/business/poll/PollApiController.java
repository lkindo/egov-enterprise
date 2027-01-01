package nuri.api.controller.business.poll;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.business.service.survey.OnlinePollService;
import nuri.business.service.survey.dto.OnlinePollArticleDto;
import nuri.business.service.survey.dto.OnlinePollCreateRequest;
import nuri.business.service.survey.dto.OnlinePollManageDto;
import nuri.business.service.survey.dto.OnlinePollManageRequest;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@Tag(name = "Poll", description = "온라인 설문 API")
@RestController
@RequestMapping("/api/v1/polls")
@RequiredArgsConstructor
public class PollApiController {

    private final OnlinePollService pollService;

    @Operation(summary = "설문 목록 조회", description = "온라인 설문 목록을 페이징하여 조회합니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.poll.PollApiController#getPolls')")
    public ResponseEntity<ApiResponse<PageResponse<OnlinePollManageDto>>> getPolls(
            @RequestParam(required = false) String keyword,
            @io.swagger.v3.oas.annotations.Parameter(description = "종류(SATISFACTION 만족도 조사 · POLL 온라인 투표, 비우면 전부)")
            @RequestParam(required = false) String kind,
            @io.swagger.v3.oas.annotations.Parameter(description = "진행 상태(ACTIVE 진행중 · SCHEDULED 예정 · CLOSED 종료 · SUSPENDED 중지, 비우면 전부)")
            @RequestParam(required = false) String status,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<OnlinePollManageDto> page = pollService.getPollList(keyword, kind, status, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(page)));
    }

    @Operation(summary = "설문 상세 조회", description = "설문 상세 정보 및 항목 목록을 조회합니다.")
    @GetMapping("/{pollSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.poll.PollApiController#getPoll')")
    public ResponseEntity<ApiResponse<OnlinePollManageDto>> getPoll(
            @Parameter(description = "설문 일련번호") @PathVariable Long pollSn) {
        return ResponseEntity.ok(ApiResponse.success(pollService.getPoll(pollSn)));
    }

    @Operation(summary = "설문 등록", description = "새로운 설문을 등록합니다.")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.poll.PollApiController#createPoll')")
    public ResponseEntity<ApiResponse<Long>> createPoll(@Valid @RequestBody OnlinePollCreateRequest dto) {
        Long pollSn = pollService.insertPoll(dto);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(pollSn));
    }

    @Operation(summary = "설문 수정", description = "기존 설문 정보를 수정합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @PutMapping("/{pollSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.poll.PollApiController#updatePoll')")
    public ResponseEntity<ApiResponse<Void>> updatePoll(
            @PathVariable Long pollSn,
            @Valid @RequestBody OnlinePollManageRequest dto) {
        dto.setPollSn(pollSn);
        pollService.updatePoll(dto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "설문 삭제", description = "설문과 모인 투표 결과를 삭제합니다. 읽은 버전(version)이 현재 값과 다르면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("읽은 버전과 다름 (code: C013)")
    @DeleteMapping("/{pollSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.poll.PollApiController#deletePoll')")
    public ResponseEntity<ApiResponse<Void>> deletePoll(
            @PathVariable Long pollSn,
            @Parameter(description = "읽은 버전(낙관적 잠금)", required = true)
            @RequestParam(required = false) @Min(0) Integer version) {
        pollService.deletePoll(pollSn, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "설문 참여(투표)", description = "조회한 투표 버전이 다르면 409입니다.")
    @nuri.api.support.ConflictResponse("조회한 투표 버전과 다름")
    @PostMapping("/{pollSn}/vote/{pollArtclSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.poll.PollApiController#vote')")
    public ResponseEntity<ApiResponse<Void>> vote(
            @PathVariable Long pollSn,
            @PathVariable Long pollArtclSn,
            @RequestParam Integer version) {
        // 투표자 식별은 loginId 로 한다. 감사 컬럼 frst_rgtr_id(=loginId)·이중투표 유니크 제약과
        // 동일한 식별자여야 하므로 getUsername()(=esntlId) 이 아니라 getCurrentLoginId() 를 쓴다.
        String loginId = nuri.business.security.util.SecurityUtil.getCurrentLoginId()
                .orElseThrow(() -> new nuri.foundation.core.exception.BusinessException(
                        nuri.foundation.core.exception.CommonErrorCode.UNAUTHORIZED, "로그인이 필요합니다."));
        pollService.vote(pollSn, pollArtclSn, loginId, version);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "설문 항목 목록 조회", description = "특정 설문의 항목 목록을 조회합니다.")
    @GetMapping("/{pollSn}/items")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.poll.PollApiController#getPollItems')")
    public ResponseEntity<ApiResponse<List<OnlinePollArticleDto>>> getPollItems(@PathVariable Long pollSn) {
        return ResponseEntity.ok(ApiResponse.success(pollService.getPollItemList(pollSn)));
    }
}
