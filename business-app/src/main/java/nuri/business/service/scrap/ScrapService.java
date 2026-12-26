package nuri.business.service.scrap;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.business.domain.scrap.Scrap;
import nuri.business.domain.scrap.ScrapRepository;
import nuri.business.service.scrap.dto.ScrapDto;
import nuri.business.service.scrap.dto.ScrapMapper;
import nuri.foundation.core.board.BoardPostAccessPort;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.util.SafeUrls;
import nuri.business.security.util.SecurityUtil;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.jspecify.annotations.NonNull;
import org.jspecify.annotations.Nullable;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Pattern;

@Service
@Transactional(readOnly = true)
public class ScrapService {

    private static final String DUPLICATE_SCRAP_MESSAGE = "이미 같은 주소를 스크랩했습니다. 스크랩 보관함에서 확인해 주세요.";
    private static final String INVALID_SCRAP_URL_MESSAGE = "안전한 참조 URL 형식이 아닙니다.";
    private static final String INVALID_BOARD_SCRAP_URL_MESSAGE = "유효한 게시글 참조 URL 형식이 아닙니다.";
    private static final int MAX_BBS_ID_LENGTH = 20;
    private static final Pattern POSITIVE_LONG_PATTERN = Pattern.compile("^[1-9][0-9]{0,18}$");

    private final ScrapRepository scrapRepository;
    /** 엔티티↔DTO 매핑 단일 창구(MapStruct) — 수기 매핑의 필드 누락(스크랩 URL/설명 소실)을 막는다. */
    private final ScrapMapper scrapMapper;
    private final @Nullable BoardPostAccessPort boardPostAccess;

    @Autowired
    public ScrapService(
            ScrapRepository scrapRepository,
            ScrapMapper scrapMapper,
            @Nullable BoardPostAccessPort boardPostAccess) {
        this.scrapRepository = scrapRepository;
        this.scrapMapper = scrapMapper;
        this.boardPostAccess = boardPostAccess;
    }

    ScrapService(ScrapRepository scrapRepository, ScrapMapper scrapMapper) {
        this(scrapRepository, scrapMapper, null);
    }

    static @Nullable String toLikePattern(@Nullable String searchWrd) {
        if (searchWrd == null) {
            return null;
        }
        String trimmed = searchWrd.strip();
        if (trimmed.isEmpty()) {
            return null;
        }
        String escaped = trimmed.toLowerCase(Locale.ROOT)
                .replace("!", "!!")
                .replace("%", "!%")
                .replace("_", "!_");
        return "%" + escaped + "%";
    }

    /**
     * 내 스크랩 목록. 게시판 글을 가리키는 스크랩에는 지금도 열 수 있는지({@code targetAvailable})를 함께 알린다 — 글이 삭제·비밀글·
     * 게시 기간 밖이 되었거나, 게시글 열람 권한(BOARD_READ)이 없거나, 게시판 기능이 빠진 생성물이면 false, 외부·일반 주소는 판정 대상이 아니라 null 이다.
     *
     * <p>판정은 트랜잭션 밖에서 건마다 한다(NOT_SUPPORTED). 판정 쪽({@link BoardPostAccessPort} 구현, @Transactional)이 거부 예외를
     * 던지면 함께 참여한 트랜잭션 전체가 롤백 전용으로 표시되어, 예외를 잡아도 목록 응답이 UnexpectedRollbackException 으로 실패한다.
     * 별칭 {@link #getMyScrapList} 는 이 메서드를 자기 호출하므로 같은 전파를 따로 선언한다.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public Page<ScrapDto> getScrapList(String userId, @NonNull Pageable pageable) {
        return getScrapList(userId, null, pageable);
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public Page<ScrapDto> getScrapList(String userId, @Nullable String searchWrd, @NonNull Pageable pageable) {
        String searchPattern = toLikePattern(searchWrd);
        Page<Scrap> entityPage = searchPattern == null
                ? scrapRepository.findByFrstRgtrIdAndUseYnOrderByScrapSnDesc(
                        Objects.requireNonNull(userId), "Y", Objects.requireNonNull(pageable))
                : scrapRepository.searchByOwnerAndUseYn(
                        Objects.requireNonNull(userId), "Y", searchPattern, Objects.requireNonNull(pageable));
        Page<ScrapDto> page = entityPage.map(scrapMapper::toDto);
        if (page.isEmpty()) {
            return page;
        }
        // 게시글 상세 API 는 기능 권한 BOARD_READ 를 요구한다. 판정 포트는 글 단위 조건(게시판·회원·비밀글·게시 기간)만 보므로,
        //   그 권한이 없으면(회수됐으면) 글마다 묻지 않고 모두 '열 수 없음' 이다 — 권한 밖에서 원본 상태 변화를 알려 주지 않는다.
        boolean mayReadBoards = SecurityUtil.hasPermission("BOARD_READ");
        List<ScrapDto> rows = page.getContent();
        List<BoardTarget> parsedTargets = new ArrayList<>(rows.size());
        Set<BoardPostAccessPort.PostRef> queryRefs = new LinkedHashSet<>();
        for (ScrapDto dto : rows) {
            BoardTarget parsed = parseBoardTargetOrNull(dto.getScrapUrl());
            parsedTargets.add(parsed);
            if (parsed != null && parsed.valid() && mayReadBoards && boardPostAccess != null) {
                queryRefs.add(new BoardPostAccessPort.PostRef(parsed.bbsId(), parsed.pstSn()));
            }
        }
        Set<BoardPostAccessPort.PostRef> accessible =
                queryRefs.isEmpty() ? Set.of() : boardPostAccess.findScrapablePosts(queryRefs);
        for (int i = 0; i < rows.size(); i++) {
            BoardTarget parsed = parsedTargets.get(i);
            if (parsed == null) {
                rows.get(i).setTargetAvailable(null);
            } else if (!parsed.valid() || !mayReadBoards || boardPostAccess == null) {
                rows.get(i).setTargetAvailable(Boolean.FALSE);
            } else {
                rows.get(i).setTargetAvailable(
                        accessible.contains(new BoardPostAccessPort.PostRef(parsed.bbsId(), parsed.pstSn())));
            }
        }
        return page;
    }

    /** getMyScrapList 별칭 — getScrapList 위임(하위호환). */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public Page<ScrapDto> getMyScrapList(String userId, @NonNull Pageable pageable) {
        return getScrapList(userId, null, pageable);
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public Page<ScrapDto> getMyScrapList(String userId, @Nullable String searchWrd, @NonNull Pageable pageable) {
        return getScrapList(userId, searchWrd, pageable);
    }

    private @Nullable BoardTarget parseBoardTargetOrNull(@Nullable String storedUrl) {
        try {
            return internalBoardTarget(storedUrl == null ? null : storedUrl.strip()).orElse(null);
        } catch (BusinessException malformedBoardUrl) {
            return BoardTarget.MALFORMED; // 검증 도입 전에 저장된 형식 밖 게시판 주소 — 어느 글로도 열리지 않는다.
        }
    }

    private record BoardTarget(String bbsId, long pstSn, boolean valid) {
        private static final BoardTarget MALFORMED = new BoardTarget("", -1L, false);

        private BoardTarget(String bbsId, long pstSn) {
            this(bbsId, pstSn, true);
        }
    }

    public ScrapDto getScrap(@NonNull Long scrapSn) {
        Scrap entity = requireActive(scrapRepository.findById(scrapSn));
        SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "SCRAP_READ_ALL"); // [IDOR] 소유자/관리자만 조회
        return scrapMapper.toDto(entity);
    }

    private static Scrap requireActive(Optional<Scrap> row) {
        return row
                .filter(s -> "Y".equals(s.getUseYn()))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    /**
     * 스크랩 등록. 한 사용자는 같은 주소를 하나만 보관한다.
     *
     * <p>이미 사용 중인 같은 주소의 스크랩이 있으면 409 이고, 사용 안 함(N)으로
     * 둔 같은 주소의 스크랩이 있으면 그 행을 새 이름·설명으로 되살린다 — DB 유일 제약
     * ({@code uk_tb_bbs_scrap_frst_rgtr_id_scrap_url})이 사용 안 함 행도 세기 때문이다(만족도 1인 1건과 같은 규칙).
     * 주소가 없는 스크랩(NULL)은 대상을 알 수 없어 겹침을 보지 않는다(DB 도 NULL 끼리 충돌하지 않는다).
     *
     * @param userId 등록자 loginId — 저장 감사값(frstRgtrId)과 같은 축
     */
    @Transactional
    public Long createScrap(String userId, ScrapDto dto) {
        if (dto.getUseYn() != null && !"Y".equals(dto.getUseYn())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "스크랩은 사용 상태(Y)로만 등록할 수 있습니다.");
        }
        String normalizedUrl = normalizeAndValidateUrl(dto.getScrapUrl());
        if (normalizedUrl != null) {
            List<Scrap> sameTarget = scrapRepository.findByFrstRgtrIdAndScrapUrlOrderByScrapSnAsc(userId, normalizedUrl);
            if (sameTarget.stream().anyMatch(s -> "Y".equals(s.getUseYn()))) {
                throw new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE, DUPLICATE_SCRAP_MESSAGE);
            }
            verifyBoardTargetIfInternal(normalizedUrl);
            if (!sameTarget.isEmpty()) {
                Scrap previous = sameTarget.get(0);
                previous.update(dto.getScrapNm(), normalizedUrl, dto.getScrapExpln(), "Y");
                previous.setLastMdfrId(userId);
                return previous.getScrapSn();
            }
        }
        // bbsId/pstSn 는 요청 본문을 신뢰하지 않으며(mass assignment 차단), 수정 시 URL 변경과 함께
        // Scrap.update 가 원자적으로 갱신할 수 있을 때까지 null 로 일관되게 유지해
        // scrapUrl 과 FK(pst_sn) 불일치를 막는다. 내부 게시글 경로의 열람 권한 검증은 위에서 선행한다.
        Scrap entity = Scrap.builder()
                .scrapNm(dto.getScrapNm())
                .scrapUrl(normalizedUrl)
                .scrapExpln(dto.getScrapExpln())
                .useYn("Y")
                .build();
        return scrapRepository.save(entity).getScrapSn();
    }

    @Transactional
    public void updateScrap(Long scrapSn, String userId, ScrapDto dto) {
        // 편집 시점과 비교한 뒤 커밋할 때까지 다른 수정이 끼어들 수 없도록 같은 행을 잠근다.
        Scrap entity = requireActive(scrapRepository.findByIdForUpdate(Objects.requireNonNull(scrapSn)));
        SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "SCRAP_UPDATE_ALL");
        if (dto.getUseYn() != null && !"Y".equals(dto.getUseYn())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "스크랩 삭제(사용 중지)는 삭제 API를 사용해 주세요.");
        }
        if (!ScrapMapper.editToken(entity).equals(dto.getEditToken())) {
            throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                    "스크랩이 변경되었습니다. 목록을 새로 고친 뒤 최신 내용을 확인하고 다시 수정해 주세요.");
        }
        String normalizedUrl = normalizeAndValidateUrl(dto.getScrapUrl());
        String existingNormalizedUrl = entity.getScrapUrl() != null && !entity.getScrapUrl().strip().isEmpty()
                ? entity.getScrapUrl().strip()
                : null;
        boolean rawUrlChanged = !Objects.equals(normalizedUrl, entity.getScrapUrl());
        boolean targetUrlChanged = !Objects.equals(normalizedUrl, existingNormalizedUrl);
        // 주소를 바꿔 같은 사용자의 다른 활성 스크랩과 겹치면 409 — 등록과 같은 1인 1주소 규칙이다.
        //   겹침은 스크랩 주인(frstRgtrId) 기준이며, 사용 중지(useYn='N') 비가시 행은 등록 되살리기와 일관되게 정리한다.
        List<Scrap> inactiveDuplicates = List.of();
        if (normalizedUrl != null && rawUrlChanged) {
            List<Scrap> otherRows = scrapRepository
                    .findByFrstRgtrIdAndScrapUrlOrderByScrapSnAsc(entity.getFrstRgtrId(), normalizedUrl).stream()
                    .filter(other -> !other.getScrapSn().equals(entity.getScrapSn()))
                    .toList();
            if (otherRows.stream().anyMatch(other -> "Y".equals(other.getUseYn()))) {
                throw new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE, DUPLICATE_SCRAP_MESSAGE);
            }
            inactiveDuplicates = otherRows;
        }
        // 대상 URL 이 바뀔 때만 내부 게시글 열람 권한을 검증한다 — 검증 통과 전에 비가시 행을 삭제하지 않는다.
        if (targetUrlChanged) {
            verifyBoardTargetIfInternal(normalizedUrl);
        }
        for (Scrap inactive : inactiveDuplicates) {
            // 동시 createScrap() 복원으로 활성화된 행('Y')을 삭제하지 않도록 조건부 DELETE 로 원자성을 보장한다.
            int deleted = scrapRepository.deleteInactiveByIdAndOwnerAndUrl(
                    inactive.getScrapSn(), entity.getFrstRgtrId(), normalizedUrl);
            if (deleted != 1) {
                throw new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                        "스크랩 상태가 변경되었습니다. 최신 목록을 확인한 뒤 다시 시도해 주세요.");
            }
        }
        entity.update(dto.getScrapNm(), normalizedUrl, dto.getScrapExpln(), entity.getUseYn());
        entity.setLastMdfrId(userId);
    }

    private static @Nullable String normalizeAndValidateUrl(@Nullable String rawUrl) {
        if (rawUrl == null) {
            return null;
        }
        if (rawUrl.chars().anyMatch(ch -> Character.isISOControl(ch) || ch == '\\')) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, INVALID_SCRAP_URL_MESSAGE);
        }
        String stripped = rawUrl.strip();
        if (stripped.isEmpty()) {
            return null;
        }
        if (!SafeUrls.isLinkable(stripped)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, INVALID_SCRAP_URL_MESSAGE);
        }
        return stripped;
    }

    /**
     * 사이트 내 상대 경로({@code /...}) 가운데 게시판 게시글을 가리키는 경로·쿼리만 추려 열람 가능 여부를 검증한다.
     * fragment({@code #...}) 뒤는 서버 라우팅 대상이 아니므로 버리고, {@code http(s)://} 절대 URL 은 외부 링크로 취급한다.
     */
    private void verifyBoardTargetIfInternal(@Nullable String normalizedUrl) {
        internalBoardTarget(normalizedUrl).ifPresent(target -> assertBoardTargetScrapable(target.bbsId(), target.pstSn()));
    }

    /** 내부 게시판 글 주소를 게시판·글 번호로 읽는다. 게시판 주소가 아니면 비어 있고, 게시판 주소인데 형식이 어긋나면 400 이다. */
    private Optional<BoardTarget> internalBoardTarget(@Nullable String normalizedUrl) {
        if (normalizedUrl == null || !normalizedUrl.startsWith("/")) {
            return Optional.empty();
        }
        int fragmentIdx = normalizedUrl.indexOf('#');
        String withoutFragment = fragmentIdx >= 0 ? normalizedUrl.substring(0, fragmentIdx) : normalizedUrl;
        int queryIdx = withoutFragment.indexOf('?');
        String path = queryIdx >= 0 ? withoutFragment.substring(0, queryIdx) : withoutFragment;
        String query = queryIdx >= 0 ? withoutFragment.substring(queryIdx + 1) : "";

        String lowerPath = path.toLowerCase(Locale.ROOT);
        boolean explicitBoardPath = lowerPath.equals("/admin/community/boards/detail")
                || lowerPath.startsWith("/admin/community/boards/detail/")
                || lowerPath.startsWith("/cop/bbs/");

        String bbsId = null;
        String postIdRaw = null;
        boolean seenBoardQueryParam = false;

        if (!query.isEmpty()) {
            for (String pair : query.split("&")) {
                if (pair.isEmpty()) {
                    continue;
                }
                int eqIdx = pair.indexOf('=');
                String rawKey = eqIdx >= 0 ? pair.substring(0, eqIdx) : pair;
                String rawVal = eqIdx >= 0 ? pair.substring(eqIdx + 1) : "";
                String key = decodeUrlComponent(rawKey);
                if ("bbsid".equalsIgnoreCase(key)) {
                    seenBoardQueryParam = true;
                    bbsId = requireConsistentParam(bbsId, rawVal);
                } else if ("pstsn".equalsIgnoreCase(key) || "nttid".equalsIgnoreCase(key)) {
                    seenBoardQueryParam = true;
                    postIdRaw = requireConsistentParam(postIdRaw, rawVal);
                }
            }
        }

        if (!explicitBoardPath && !seenBoardQueryParam) {
            return Optional.empty();
        }
        if (bbsId == null || bbsId.isEmpty() || bbsId.length() > MAX_BBS_ID_LENGTH
                || bbsId.chars().anyMatch(Character::isISOControl)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, INVALID_BOARD_SCRAP_URL_MESSAGE);
        }
        if (postIdRaw == null || !POSITIVE_LONG_PATTERN.matcher(postIdRaw).matches()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, INVALID_BOARD_SCRAP_URL_MESSAGE);
        }
        final long pstSn;
        try {
            pstSn = Long.parseLong(postIdRaw);
        } catch (NumberFormatException ex) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, INVALID_BOARD_SCRAP_URL_MESSAGE);
        }

        return Optional.of(new BoardTarget(bbsId, pstSn));
    }

    private static String requireConsistentParam(@Nullable String existing, String rawValue) {
        String decoded = decodeUrlComponent(rawValue).strip();
        if (existing != null && !existing.equals(decoded)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, INVALID_BOARD_SCRAP_URL_MESSAGE);
        }
        return decoded;
    }

    private void assertBoardTargetScrapable(String bbsId, long pstSn) {
        if (boardPostAccess == null) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED, "게시글 열람 권한을 확인할 수 없습니다.");
        }
        boardPostAccess.assertScrapablePost(bbsId, pstSn);
    }

    private static String decodeUrlComponent(String raw) {
        try {
            return URLDecoder.decode(raw, StandardCharsets.UTF_8);
        } catch (IllegalArgumentException ex) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, INVALID_BOARD_SCRAP_URL_MESSAGE);
        }
    }

    @Transactional
    public void deleteScrap(@NonNull Long scrapSn) {
        Scrap entity = scrapRepository.findById(scrapSn)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        SecurityUtil.assertOwnerOrPermission(entity.getFrstRgtrId(), "SCRAP_DELETE_ALL"); // [IDOR] 소유자/관리자만 삭제
        scrapRepository.delete(entity);
    }
}
