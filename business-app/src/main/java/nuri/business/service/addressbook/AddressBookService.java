package nuri.business.service.addressbook;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.business.domain.addressbook.AddressBook;
import nuri.business.domain.addressbook.AddressBookRepository;
import nuri.business.domain.addressbook.AddressBookUser;
import nuri.business.domain.addressbook.AddressBookUserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.addressbook.dto.AddressBookDto;
import nuri.business.service.addressbook.dto.AddressBookUserDto;
import nuri.business.service.addressbook.dto.AddressBookUserSelectionDto;
import nuri.foundation.core.exception.BusinessException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.jspecify.annotations.NonNull;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class AddressBookService {

    private static final int USER_SEARCH_MIN_KEYWORD_LENGTH = 2;
    private static final int USER_SEARCH_MAX_PAGE_SIZE = 20;
    // 화면의 trim()이 제거하는 줄바꿈 없는 공백과 BOM도 빈 이름으로 본다.
    private static final Pattern BLANK_NAME = Pattern.compile("[\\p{javaWhitespace}\\p{Z}\\uFEFF]*");
    private static final Pattern EMAIL = Pattern.compile(
            "[^\\s@.\\uFEFF]+(?:\\.[^\\s@.\\uFEFF]+)*@[^\\s@.\\uFEFF]+(?:\\.[^\\s@.\\uFEFF]+)+",
            Pattern.UNICODE_CHARACTER_CLASS);
    private static final Pattern PHONE = Pattern.compile("[0-9]*");

    private final AddressBookRepository addressBookRepository;
    private final AddressBookUserRepository addressBookUserRepository;

    public Page<AddressBookDto> getAddressBookList(String wrterId, String trgetOgnzId, String searchCnd,
            String searchWrd, @NonNull Pageable pageable) {
        return getAddressBookList(wrterId, trgetOgnzId, searchCnd, searchWrd, null, pageable);
    }

    public Page<AddressBookDto> getAddressBookList(String wrterId, String trgetOgnzId, String searchCnd,
            String searchWrd, String scope, @NonNull Pageable pageable) {
        // 메일·문자 수신자 피커 등 기본 호출부는 본인 주소록만 기대하므로 scope 미지정/mine 은 항상 작성자로 제한한다.
        // 관리 화면의 전체 조회(scope=all)만 ADBK_READ_ALL 을 명시 검사해 전체 활성 주소록을 연다.
        final String scopedWrterId;
        if (scope == null || scope.isBlank() || "mine".equals(scope)) {
            scopedWrterId = wrterId;
        } else if ("all".equals(scope)) {
            SecurityUtil.assertPermission("ADBK_READ_ALL");
            scopedWrterId = null;
        } else {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "허용되지 않는 조회 범위(scope)입니다.");
        }
        return addressBookRepository
                .searchAddressBooks(scopedWrterId, trgetOgnzId, searchCnd, searchWrd, Objects.requireNonNull(pageable))
                .map(this::convertToDto);
    }

    public AddressBookDto getAddressBook(@NonNull Long adbkSn) {
        AddressBook entity = addressBookRepository.findById(adbkSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "주소록을 찾을 수 없습니다: " + adbkSn));
        // [IDOR] 소유자 또는 ADBK_READ_ALL 보유자만 열람(PII)한다(목록의 scope=all 과 같은 권한).
        // 공개범위(rlsScopeCd) 예외는 두지 않는다: 코드값이 표준화돼 있지 않고('P'/'G'/'PUBLIC'/'COMPANY' 혼재)
        // 목록 기본 조회도 타인의 '공개' 주소록을 노출하지 않으므로, 상세만 여는 것은 열거 취약점이 된다.
        SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "ADBK_READ_ALL");
        assertInUse(entity);

        AddressBookDto dto = convertToDto(entity);
        List<AddressBookUser> users = addressBookUserRepository.findByAdbkSn(adbkSn);
        dto.setAdbkMan(users.stream().map(this::convertToUserDto).collect(Collectors.toList()));
        dto.setEditToken(createEditToken(entity, users));

        return dto;
    }

    @Transactional
    public Long createAddressBook(String userId, AddressBookDto dto) {
        if (dto.getAdbkMan() != null) {
            dto.getAdbkMan().forEach(member -> validateContact(member, null));
        }
        AddressBook entity = AddressBook.builder()
                .adbkNm(dto.getAdbkNm())
                .rlsScopeCd(dto.getRlsScopeCd())
                .trgetOgnzId(dto.getTrgetOgnzId())
                .useYn("Y")
                .wrterId(userId)
                .build();

        addressBookRepository.save(entity);

        if (dto.getAdbkMan() != null) {
            for (AddressBookUserDto userDto : dto.getAdbkMan()) {
                addressBookUserRepository.save(buildAddressBookUser(entity, userDto));
            }
        }
        // [ADR-0036] 생성 응답(201)의 본문은 새 주소록의 일련번호다.
        return entity.getAdbkSn();
    }

    @Transactional
    public void updateAddressBook(String userId, AddressBookDto dto) {
        AddressBook entity = addressBookRepository.findByIdForUpdate(Objects.requireNonNull(dto.getAdbkSn()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "수정할 주소록이 존재하지 않습니다."));
        SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "ADBK_UPDATE_ALL"); // [IDOR] 소유자/관리자만 수정(PII)
        assertInUse(entity);
        if (dto.getUseYn() != null && !"Y".equals(dto.getUseYn())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "주소록 삭제(사용 중지)는 삭제 API를 사용해 주세요.");
        }

        // 잠금만으로는 앞선 조회에서 만들어진 오래된 전체 구성원 목록을 판별할 수 없다.
        // 잠금을 얻은 뒤 현재 상태와 요청의 조회 토큰을 비교하고, 충돌이면 어떤 필드도 바꾸지 않는다.
        List<AddressBookUser> existingUsers = addressBookUserRepository.findByAdbkSn(dto.getAdbkSn());
        assertEditToken(entity, existingUsers, dto.getEditToken());

        // 수정 API 는 삭제(사용 중지)를 대행하지 않는다 — 삭제는 ADBK_DELETE 인가 경계(DELETE)만 처리한다.
        String useYn = entity.getUseYn();
        if (dto.getAdbkMan() == null) {
            entity.update(dto.getAdbkNm(), dto.getRlsScopeCd(), useYn);
            return;
        }

        /*
         * 구성원은 adbkMbrSn 으로 가리킨다. 요청의 adbkMbrSn 이 이 주소록의 구성원이 아니거나 두 번 나오면 무엇을 고칠지
         * 정할 수 없어 400 이다 — 남의 주소록 구성원을 번호로 끌어와 고치는 경로도 이것으로 막힌다.
         */
        Map<Long, AddressBookUser> existingById = new HashMap<>();
        for (AddressBookUser existing : existingUsers) {
            existingById.put(existing.getAdbkMbrSn(), existing);
        }
        Set<Long> kept = validateUpdatedMembers(dto.getAdbkMan(), existingById);

        entity.update(dto.getAdbkNm(), dto.getRlsScopeCd(), useYn);

        for (AddressBookUser existing : existingUsers) {
            if (!kept.contains(existing.getAdbkMbrSn())) {
                addressBookUserRepository.delete(existing);
            }
        }

        for (AddressBookUserDto userDto : dto.getAdbkMan()) {
            if (userDto.getAdbkMbrSn() != null) {
                existingById.get(userDto.getAdbkMbrSn()).updateContact(userDto.getNm(), userDto.getEmlAddr(),
                        userDto.getHomeTelno(), userDto.getMblTelno(), userDto.getOfcTelno(), userDto.getFaxNo());
                continue;
            }
            addressBookUserRepository.save(buildAddressBookUser(entity, userDto));
        }
    }

    private static Set<Long> validateUpdatedMembers(
            List<AddressBookUserDto> members, Map<Long, AddressBookUser> existingById) {
        Set<Long> kept = new HashSet<>();
        for (AddressBookUserDto userDto : members) {
            Long adbkMbrSn = userDto.getAdbkMbrSn();
            if (adbkMbrSn == null) {
                validateContact(userDto, null);
                continue;
            }
            if (!existingById.containsKey(adbkMbrSn)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "이 주소록의 구성원이 아닙니다.");
            }
            if (!kept.add(adbkMbrSn)) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "같은 구성원이 두 번 들어 있습니다.");
            }
            validateContact(userDto, existingById.get(adbkMbrSn));
        }
        return kept;
    }

    // 수정은 구성원 전체를 다시 보내므로 기존 연락처의 변경하지 않은 값은 그대로 받는다.
    private static void validateContact(AddressBookUserDto member, AddressBookUser existing) {
        String name = member.getNm();
        if ((existing == null || !Objects.equals(name, existing.getNm()))
                && (name == null || BLANK_NAME.matcher(name).matches())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "구성원 성명을 입력해 주세요.");
        }
        String email = member.getEmlAddr();
        if (email != null && !email.isEmpty() && (existing == null || !email.equals(existing.getEmlAddr()))
                && !EMAIL.matcher(email).matches()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "이메일 형식을 확인해 주세요.");
        }
        validatePhone(member.getMblTelno(), existing == null ? null : existing.getMblTelno());
        validatePhone(member.getHomeTelno(), existing == null ? null : existing.getHomeTelno());
        validatePhone(member.getOfcTelno(), existing == null ? null : existing.getOfcTelno());
        validatePhone(member.getFaxNo(), existing == null ? null : existing.getFaxNo());
    }

    private static void validatePhone(String number, String existing) {
        if (number != null && !number.equals(existing) && !PHONE.matcher(number).matches()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "전화번호와 팩스 번호는 숫자만 입력해 주세요.");
        }
    }

    private static AddressBookUser buildAddressBookUser(AddressBook entity, AddressBookUserDto userDto) {
        // 연결된 사용자는 요청에서 받지 않는다 — 손으로 적는 연락처다.
        return AddressBookUser.builder()
                .addressBook(entity)
                .nm(userDto.getNm())
                .emlAddr(userDto.getEmlAddr())
                .homeTelno(userDto.getHomeTelno())
                .mblTelno(userDto.getMblTelno())
                .ofcTelno(userDto.getOfcTelno())
                .faxNo(userDto.getFaxNo())
                .build();
    }

    @Transactional
    public void deleteAddressBook(Long adbkSn, String editToken) {
        AddressBook entity = addressBookRepository.findByIdForUpdate(adbkSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "삭제할 주소록이 존재하지 않습니다."));
        SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "ADBK_DELETE_ALL"); // [IDOR] 소유자/관리자만 삭제(PII)
        assertInUse(entity);
        assertEditToken(entity, addressBookUserRepository.findByAdbkSn(adbkSn), editToken);

        entity.update(entity.getAdbkNm(), entity.getRlsScopeCd(), "N");
    }

    /**
     * 주소록에 담을 활성 사용자 선택 — 내부 키·성명·부서만 돌려준다(ADR-0025 D03). ADBK_READ 는 일반 사용자 그룹도 가지므로
     * 로그인 ID·이메일·휴대전화를 실으면 전 직원 연락처 열람 창구가 된다.
     */
    public Page<AddressBookUserSelectionDto> searchUserSelections(String searchWrd, @NonNull Pageable pageable) {
        SecurityUtil.assertPermission("ADBK_READ");
        Pageable requestedPageable = Objects.requireNonNull(pageable);
        Pageable cappedPageable = PageRequest.of(
                requestedPageable.getPageNumber(),
                Math.min(requestedPageable.getPageSize(), USER_SEARCH_MAX_PAGE_SIZE),
                requestedPageable.getSort());
        String normalizedSearchWrd = searchWrd == null ? "" : searchWrd.trim();
        if (normalizedSearchWrd.length() < USER_SEARCH_MIN_KEYWORD_LENGTH) {
            return Page.empty(cappedPageable);
        }

        return addressBookRepository.searchAddressBookUserSelections(normalizedSearchWrd, cappedPageable)
                .map(res -> new AddressBookUserSelectionDto(res.getEsntlId(), res.getUserNm(), res.getOgnzNm()));
    }

    /** 상세를 읽은 뒤 주소록이나 구성원이 바뀌었으면 고치거나 지우지 않는다. */
    private void assertEditToken(AddressBook entity, List<AddressBookUser> users, String editToken) {
        if (!Objects.equals(createEditToken(entity, users), editToken)) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "주소록이 변경되었습니다. 최신 내용을 확인한 뒤 변경을 다시 적용해 주세요.");
        }
    }

    /** 삭제는 use_yn 을 끄는 논리 삭제다. 목록에서 사라진 주소록을 번호로 다시 열거나 고치지 않는다. */
    private static void assertInUse(AddressBook entity) {
        if (!"Y".equals(entity.getUseYn())) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "주소록을 찾을 수 없습니다: " + entity.getAdbkSn());
        }
    }

    private AddressBookDto convertToDto(AddressBook entity) {
        return AddressBookDto.builder()
                .adbkSn(entity.getAdbkSn())
                .adbkNm(entity.getAdbkNm())
                .rlsScopeCd(entity.getRlsScopeCd())
                .trgetOgnzId(entity.getTrgetOgnzId())
                .useYn(entity.getUseYn())
                .wrterId(entity.getWrterId())
                .frstRgtrId(entity.getFrstRgtrId())
                .crtDt(entity.getCrtDt())
                .lastMdfrId(entity.getLastMdfrId())
                .mdfcnDt(entity.getMdfcnDt())
                .build();
    }

    private AddressBookUserDto convertToUserDto(AddressBookUser entity) {
        return AddressBookUserDto.builder()
                .adbkMbrSn(entity.getAdbkMbrSn())
                .adbkSn(entity.getAddressBook() != null ? entity.getAddressBook().getAdbkSn() : null)
                .userId(entity.getUserId())
                .nm(entity.getNm())
                .emlAddr(entity.getEmlAddr())
                .homeTelno(entity.getHomeTelno())
                .mblTelno(entity.getMblTelno())
                .ofcTelno(entity.getOfcTelno())
                .faxNo(entity.getFaxNo())
                .build();
    }

    /** 요청의 순서·구분자와 무관한 스냅샷 지문. 목록 조회에는 구성원을 읽거나 토큰을 계산하지 않는다. */
    private String createEditToken(AddressBook entity, List<AddressBookUser> users) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            addTokenValues(digest, "nuri.addressbook.snapshot.v1", entity.getAdbkSn(), entity.getAdbkNm(),
                    entity.getRlsScopeCd(), entity.getTrgetOgnzId(), entity.getUseYn(), entity.getWrterId(),
                    entity.getFrstRgtrId(), entity.getMdfcnDt(), users.size());
            users.stream().sorted(Comparator.comparing(AddressBookUser::getAdbkMbrSn)).forEach(user ->
                    addTokenValues(digest, user.getAdbkMbrSn(), user.getUserId(), user.getNm(), user.getEmlAddr(),
                            user.getHomeTelno(), user.getMblTelno(), user.getOfcTelno(), user.getFaxNo(),
                            user.getMdfcnDt()));
            return HexFormat.of().formatHex(digest.digest());
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 is required", impossible);
        }
    }

    private static void addTokenValues(MessageDigest digest, Object... values) {
        for (Object value : values) {
            byte[] bytes = value == null ? null : value.toString().getBytes(StandardCharsets.UTF_8);
            digest.update(ByteBuffer.allocate(Integer.BYTES).putInt(bytes == null ? -1 : bytes.length).array());
            if (bytes != null) digest.update(bytes);
        }
    }
}
