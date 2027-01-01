package nuri.api.controller.business.addressbook;

import nuri.foundation.core.response.ApiResponse;
import nuri.foundation.core.response.PageResponse;
import nuri.foundation.core.annotation.PrivacyAccess;
import nuri.business.service.addressbook.AddressBookService;
import nuri.business.service.addressbook.dto.AddressBookDto;
import nuri.business.service.addressbook.dto.AddressBookUserSelectionDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Pattern;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.web.bind.annotation.*;

@Tag(name = "AddressBook", description = "주소록 관리 API")
@RestController
@RequestMapping("/api/v1/address-books")
@RequiredArgsConstructor
public class AddressBookApiController {

    private final AddressBookService addressBookService;

    @Operation(summary = "주소록 목록 조회", description = "기본값(scope 미지정 또는 mine)은 로그인한 사용자가 만든 주소록 목록을 조회합니다. scope=all 은 ADBK_READ_ALL 권한 보유자만 전체 활성 주소록을 조회할 수 있습니다.")
    @GetMapping
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.addressbook.AddressBookApiController#getAddressBooks')")
    public ResponseEntity<ApiResponse<PageResponse<AddressBookDto>>> getAddressBooks(
            @AuthenticationPrincipal UserDetails userDetails,
            @RequestParam(required = false) String trgetOgnzId,
            @RequestParam(required = false) String searchCnd,
            @RequestParam(required = false) String searchWrd,
            @RequestParam(required = false) String scope,
            @PageableDefault(size = 10) Pageable pageable) {
        Page<AddressBookDto> result = addressBookService.getAddressBookList(userDetails.getUsername(), trgetOgnzId, searchCnd, searchWrd, scope, pageable);
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(result)));
    }

    @Operation(summary = "주소록 상세 조회", description = "주소록의 상세 정보와 포함된 사용자 목록을 조회합니다.")
    @PrivacyAccess("주소록 상세 구성원(성명·이메일·전화번호·팩스)")
    @GetMapping("/{adbkSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.addressbook.AddressBookApiController#getAddressBook')")
    public ResponseEntity<ApiResponse<AddressBookDto>> getAddressBook(
            @Parameter(description = "주소록 일련번호") @PathVariable Long adbkSn) {
        return ResponseEntity.ok(ApiResponse.success(addressBookService.getAddressBook(adbkSn)));
    }

    @Operation(summary = "주소록 등록", description = "새로운 주소록을 생성합니다.")
    @PostMapping
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.CREATED)
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.addressbook.AddressBookApiController#createAddressBook')")
    public ResponseEntity<ApiResponse<Long>> createAddressBook(
            @AuthenticationPrincipal UserDetails userDetails,
            @Valid @RequestBody AddressBookDto addressBookDto) {
        Long adbkSn = addressBookService.createAddressBook(userDetails.getUsername(), addressBookDto);
        return ResponseEntity.status(org.springframework.http.HttpStatus.CREATED).body(ApiResponse.created(adbkSn));
    }

    @Operation(summary = "주소록 정보 수정", description = "상세 조회에서 받은 editToken으로 현재 상태를 확인한 뒤 수정합니다. 구성원 목록을 생략하면 기존 구성원을 보존합니다.")
    @io.swagger.v3.oas.annotations.responses.ApiResponses({
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "200",
                    description = "수정 성공", useReturnTypeSchema = true),
            @io.swagger.v3.oas.annotations.responses.ApiResponse(responseCode = "409",
                    description = "수정 상태 토큰이 없거나 주소록이 먼저 변경됨. 최신 내용을 확인한 뒤 변경 재적용 필요 (code: C013)",
                    content = @io.swagger.v3.oas.annotations.media.Content(mediaType = "application/json",
                            schema = @io.swagger.v3.oas.annotations.media.Schema(ref = "#/components/schemas/ApiResponseVoid")))
    })
    @PutMapping("/{adbkSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.addressbook.AddressBookApiController#updateAddressBook')")
    public ResponseEntity<ApiResponse<Void>> updateAddressBook(
            @AuthenticationPrincipal UserDetails userDetails,
            @Parameter(description = "주소록 일련번호") @PathVariable Long adbkSn,
            @Valid @RequestBody AddressBookDto addressBookDto) {
        addressBookDto.setAdbkSn(adbkSn);
        addressBookService.updateAddressBook(userDetails.getUsername(), addressBookDto);
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @Operation(summary = "주소록 삭제 (사용중지)", description = "상세 조회에서 받은 editToken으로 현재 상태를 확인한 뒤 주소록을 삭제(사용중지) 상태로 변경합니다. 그 사이 주소록이나 구성원이 바뀌었으면 409 로 거절합니다.")
    @nuri.api.support.ConflictResponse("상세 조회 뒤 주소록이나 구성원이 바뀜 (code: C013)")
    @DeleteMapping("/{adbkSn}")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.addressbook.AddressBookApiController#deleteAddressBook')")
    public ResponseEntity<ApiResponse<Void>> deleteAddressBook(
            @Parameter(description = "주소록 일련번호") @PathVariable Long adbkSn,
            @Valid @RequestBody AddressBookDeleteRequest request) {
        addressBookService.deleteAddressBook(adbkSn, request.editToken());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    /** 상세를 읽은 시점의 편집 기준. */
    public record AddressBookDeleteRequest(
            // 누락·불일치는 서비스가 인가 판정 뒤 409 로 거부한다(수정과 같다).
            @Pattern(regexp = "^[a-f0-9]{64}$", message = "수정 상태 토큰이 올바르지 않습니다.")
            @Schema(requiredMode = Schema.RequiredMode.REQUIRED, description = "상세 조회에서 받은 editToken", minLength = 64, maxLength = 64)
            String editToken) {
    }

    // [2026-10-18] 구 계약 GET /search-users(로그인 ID·이메일·휴대전화를 ADBK_READ 보유자 누구에게나 반환)를 걷었다.
    //   프런트·E2E 소비자가 없었고, 사용자 선택은 연락처 없는 아래 /user-selections 가 맡는다.
    @Operation(summary = "주소록 활성 사용자 선택", description = "활성 사용자의 내부 키·이름·부서만 반환합니다. 연락처와 로그인 ID는 반환하지 않습니다.")
    @PrivacyAccess("주소록 활성 사용자 선택(성명·부서)")
    @GetMapping("/user-selections")
    @org.springframework.security.access.prepost.PreAuthorize("@permissionPolicy.allowed(authentication, 'nuri.api.controller.business.addressbook.AddressBookApiController#searchUserSelections')")
    public ResponseEntity<ApiResponse<PageResponse<AddressBookUserSelectionDto>>> searchUserSelections(
            @RequestParam String searchWrd, @PageableDefault(size = 10) Pageable pageable) {
        return ResponseEntity.ok(ApiResponse.success(PageResponse.of(addressBookService.searchUserSelections(searchWrd, pageable))));
    }
}
