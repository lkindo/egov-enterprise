package nuri.business.service.note;
import nuri.foundation.core.exception.CommonErrorCode;

import nuri.business.domain.note.Note;
import nuri.business.domain.note.NoteDomainRepository;
import nuri.business.domain.note.NoteRecptn;
import nuri.business.domain.note.NoteRecptnDomainRepository;
import nuri.business.domain.note.NoteTrnsmit;
import nuri.business.domain.note.NoteTrnsmitDomainRepository;
import nuri.business.service.note.dto.NoteDto;
import nuri.business.service.note.dto.NoteRecipientDto;
import nuri.business.domain.user.entity.User;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import nuri.foundation.core.exception.BusinessException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;
import java.util.Objects;

@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class NoteService {

    /** 한 번에 보내는 쪽지의 수신자 상한 — 화면(note-form-validation.ts)·메일 수신자 상한과 같다. */
    static final int MAX_RECEIVERS = 100;
    /** 수신자 ID 하나의 길이 상한 — tb_note_rcptn.rcvr_id varchar(20). */
    static final int MAX_RECEIVER_ID_LENGTH = 20;

    private final NoteDomainRepository noteRepository;
    private final NoteTrnsmitDomainRepository noteTrnsmitRepository;
    private final NoteRecptnDomainRepository noteRecptnRepository;

    /**
     * 쪽지 수신 알림을 foundation 이벤트로 요청한다({@code NotificationService} 를 주입하지 않는다).
     *
     * <p>주입하면 note→notification 이라는 교차 도메인 결합이 생긴다(교차 도메인 결합 census, GAP-ARCH-001). 발행만 하면 어느 쪽도
     * 상대를 import 하지 않는다.
     */
    private final ApplicationEventPublisher eventPublisher;

    /**
     * 발신자·수신자 이름 해석. 페이지 단위로 한 번에 조회해 행마다 조회하는 N+1 을 만들지 않는다. 이름만 싣고 연락처는
     * 내보내지 않는다.
     */
    private final UserRepository userRepository;
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;

    /** 질의가 소문자로 바꾼 제목·내용과 견주므로 검색어도 소문자로 바꾼다. */
    static String toLikePattern(String searchWrd) {
        if (searchWrd == null) {
            return null;
        }
        String trimmed = searchWrd.trim().toLowerCase(java.util.Locale.ROOT);
        if (trimmed.isEmpty()) {
            return null;
        }
        return "%" + trimmed.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
    }

    public Page<NoteDto> getReceivedNotes(String userId, String searchWrd, Pageable pageable) {
        return getReceivedNotes(userId, searchWrd, Boolean.FALSE, pageable);
    }

    public Page<NoteDto> getReceivedNotes(String userId, String searchWrd, Boolean unreadOnly, Pageable pageable) {
        Page<NoteRecptn> page = noteRecptnRepository
                .searchNoteRecptns(toLikePattern(searchWrd), userId, Boolean.TRUE.equals(unreadOnly), Objects.requireNonNull(pageable));
        Map<String, String> names = userNames(page.getContent().stream()
                .map(r -> r.getNoteDsptch() != null ? r.getNoteDsptch().getSndrId() : null)
                .toList());
        return page.map(recptn -> {
            NoteDto dto = convertRecptnToDto(recptn);
            dto.setTrnsmiterNm(names.get(dto.getDsptchUserId()));
            return dto;
        });
    }

    /** 받고 아직 열지 않은 쪽지 수(삭제한 쪽지 제외). 받은 쪽지함 머리에 쓴다. */
    public long countUnreadReceived(String userId) {
        return noteRecptnRepository.countUnreadByRcvrId(Objects.requireNonNull(userId));
    }

    /**
     * 보낸 쪽지함. 수신자를 함께 싣는다.
     *
     * <p>행마다 조회하면 페이지당 N+1 이므로 페이지의 발신 일련번호를 모아 한 번만 조회한다.
     * 수신자는 발신자 본인의 쪽지에 속한 값이라 추가 인가 판단이 필요 없다(이 메서드는 이미
     * sndrId = userId 로 스코핑된다).
     *
     * <p>수신자가 자기 사본을 지워도 수신자 목록에 남는다 — 삭제는 당사자의 쪽지함에서만 숨긴다({@link #deleteNote}).
     * 걸러 내면 받은 사람이 지우는 순간 발신자의 기록에서 그 사람이 사라지고, 모두 지우면 수신자 없는 쪽지가 된다.
     * 상대가 지웠는지는 싣지 않는다.
     */
    public Page<NoteDto> getSentNotes(String userId, String searchWrd, Pageable pageable) {
        Page<NoteTrnsmit> page = noteTrnsmitRepository
                .searchNoteTrnsmits(toLikePattern(searchWrd), userId, Objects.requireNonNull(pageable));
        if (page.isEmpty()) {
            return page.map(this::convertTrnsmitToDto);
        }

        List<Long> sndngSns = page.getContent().stream()
                .map(NoteTrnsmit::getNoteSndngSn)
                .filter(Objects::nonNull)
                .toList();
        List<NoteRecptn> recptns = noteRecptnRepository.findByNoteDsptchNoteSndngSnInOrderByNoteRcptnSnAsc(sndngSns);
        Map<String, String> names = userNames(recptns.stream().map(NoteRecptn::getRcvrId).toList());
        Map<Long, List<NoteRecipientDto>> bySndngSn = recptns.stream()
                .filter(r -> r.getNoteDsptch() != null && r.getNoteDsptch().getNoteSndngSn() != null)
                .collect(Collectors.groupingBy(
                        r -> r.getNoteDsptch().getNoteSndngSn(),
                        Collectors.mapping(r -> toRecipient(r, names), Collectors.toList())));

        return page.map(entity -> {
            NoteDto dto = convertTrnsmitToDto(entity);
            dto.setRecipients(bySndngSn.getOrDefault(entity.getNoteSndngSn(), List.of()));
            return dto;
        });
    }

    private static boolean isSentNoteType(String type) {
        if ("sent".equals(type)) {
            return true;
        }
        if ("recv".equals(type) || "received".equals(type)) {
            return false;
        }
        throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                "type 은 'recv', 'received' 또는 'sent' 여야 합니다.");
    }

    /**
     * 쪽지 상세 조회. <b>받은 쪽지는 열람과 동시에 읽음 처리된다</b>({@link NoteRecptn#markOpened}).
     *
     * <p>클래스는 {@code readOnly = true} 지만 이 메서드는 쓰기 트랜잭션이어야 한다 — 받은 쪽지의
     * {@code openYn} 을 'Y' 로 바꾸기 때문이다. 조회 요청(GET)이 상태를 바꾸는 것은 메시지 함의 관례다.
     * 발신자가 자기 보낸 쪽지를 보는 경로에는 읽음 개념이 없으므로 아무것도 바꾸지 않는다.
     */
    @Transactional
    public NoteDto getNoteDetail(Long noteSn, String type, Long relationSn, String currentUserId) {
        if (isSentNoteType(type)) {
            NoteTrnsmit trnsmit = noteTrnsmitRepository.findById(relationSn)
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
            // 발신자 본인만 조회 가능(IDOR 차단). 남의 사본은 없는 번호와 같은 404 라 번호가 있는지도 알 수 없고,
            //   연결 검사보다 먼저 봐서 쪽지 번호와 맞는지도 알 수 없다.
            if (currentUserId == null || !currentUserId.equals(trnsmit.getSndrId())) {
                throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
            }
            assertNoteRelation(noteSn, trnsmit.getNote());
            // [V2_21] 발신자가 삭제한 쪽지는 목록에서 숨긴 것과 일관되게 상세도 부재로 처리
            if ("Y".equals(trnsmit.getDelYn())) {
                throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
            }
            // 보낸 쪽지 상세는 수신자와 수신자별 읽음을 싣는다 — 목록과 같은 기준(수신자가 지운 사본 포함).
            NoteDto dto = convertTrnsmitToDto(trnsmit);
            List<NoteRecptn> recptns = noteRecptnRepository
                    .findByNoteDsptchNoteSndngSnInOrderByNoteRcptnSnAsc(List.of(trnsmit.getNoteSndngSn()));
            Map<String, String> names = userNames(recptns.stream().map(NoteRecptn::getRcvrId).toList());
            dto.setRecipients(recptns.stream().map(r -> toRecipient(r, names)).toList());
            return dto;
        } else {
            NoteRecptn recptn = noteRecptnRepository.findById(relationSn)
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
            // 수신자 본인만 조회 가능(IDOR 차단). 보낸 쪽지와 같이 남의 사본은 404 이고 연결 검사보다 먼저 본다.
            if (currentUserId == null || !currentUserId.equals(recptn.getRcvrId())) {
                throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
            }
            assertNoteRelation(noteSn, recptn.getNote());
            // [V2_21] 수신자가 삭제한 사본은 상세도 부재로 처리
            if ("Y".equals(recptn.getDelYn())) {
                throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
            }
            // 소유자 검증을 통과한 뒤에만 읽음 처리한다 — 남의 쪽지를 '읽음' 으로 만들 수 없다.
            recptn.markOpened();
            NoteDto dto = convertRecptnToDto(recptn);
            dto.setTrnsmiterNm(userNames(Collections.singletonList(dto.getDsptchUserId()))
                    .get(dto.getDsptchUserId()));
            return dto;
        }
    }

    @Transactional
    public Long sendNote(String dsptchUserId, NoteDto dto) {
        List<String> receiverIds = parseAndValidateReceiverIds(dto.getRcverId());
        assertAllReceiversActive(receiverIds);

        Long atchFileSn = dto.getAtchFileSn();
        if (atchFileSn != null) {
            attachmentAssignmentPolicy.assertAssignable(atchFileSn);
            attachmentAssignmentPolicy.lockAssignable(null, atchFileSn);
        }

        Note note = Note.builder()
                .noteTtl(dto.getNoteSj())
                .noteCn(dto.getNoteCn())
                .atchFileSn(atchFileSn)
                .build();
        noteRepository.save(note);

        NoteTrnsmit trnsmit = NoteTrnsmit.builder()
                .note(note)
                .sndrId(dsptchUserId)
                .build();
        noteTrnsmitRepository.save(trnsmit);

        for (String receiverId : receiverIds) {
            NoteRecptn recptn = NoteRecptn.builder()
                    .note(note)
                    .noteDsptch(trnsmit)
                    .rcvrId(receiverId)
                    .openYn("N")
                    .rcptnSeCd("0")
                    .build();
            noteRecptnRepository.save(recptn);
        }
        publishReceivedNotifications(receiverIds, dto.getNoteSj());
        // [ADR-0036] 생성 응답(201)의 본문은 새 쪽지의 일련번호다(GET /notes/{noteSn}).
        return note.getNoteSn();
    }

    private static List<String> parseAndValidateReceiverIds(String rawRcverId) {
        // 수신자 필드가 없으면 공백 수신자(V2_21)와 같은 입력 오류로 저장 전에 거부한다 — 수신자 없는 쪽지가 저장되지 않게.
        if (rawRcverId == null || rawRcverId.isBlank()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        List<String> rawReceiverIds = Arrays.stream(rawRcverId.split(","))
                .map(String::trim)
                .filter(id -> !id.isEmpty())
                .toList();
        if (rawReceiverIds.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
        // 화면(note-form-validation.ts)과 같은 원시 토큰 수 상한을 중복 제거 전에 검사해 반복 ID 도배 요청을 차단한다.
        if (rawReceiverIds.size() > MAX_RECEIVERS) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "수신자는 최대 " + MAX_RECEIVERS + "명까지 지정할 수 있습니다.");
        }
        // 입력 순서를 보존한 채 중복 수신자를 제거해 수신행·알림 중복 발송을 막는다.
        List<String> receiverIds = rawReceiverIds.stream().distinct().toList();
        if (receiverIds.stream().anyMatch(id -> id.length() > MAX_RECEIVER_ID_LENGTH)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "수신자 식별자가 올바르지 않습니다 (개별 최대 " + MAX_RECEIVER_ID_LENGTH + "자).");
        }
        return receiverIds;
    }

    private void assertAllReceiversActive(List<String> receiverIds) {
        // 피커를 우회한 요청도 저장 전에 모든 수신자의 현재 사용 중 상태를 확인한다.
        List<User> receivers = userRepository.findByEsntlIdIn(receiverIds);
        Set<String> activeReceiverIds = receivers.stream()
                .filter(user -> "P".equals(user.getUserSttsCd()))
                .map(User::getEsntlId)
                .collect(Collectors.toSet());
        if (!activeReceiverIds.containsAll(receiverIds)) {
            // 사용 중이 아닌 수신자는 이름을 밝혀 거부한다 — 결재자 지정과 같은 규칙.
            //   없는 식별자는 기본 입력 오류 문구로 거부하고 식별자를 되돌려 주지 않는다.
            List<String> inactiveNames = receivers.stream()
                    .filter(user -> !"P".equals(user.getUserSttsCd()))
                    .map(User::getUserNm)
                    .filter(StringUtils::hasText)
                    .distinct()
                    .toList();
            if (!inactiveNames.isEmpty()) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        String.join(", ", inactiveNames) + " 님은 사용 중인 계정이 아니어서 쪽지를 받을 수 없습니다."
                                + " 이 수신자를 빼고 다시 보내 주세요.");
            }
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE);
        }
    }

    /**
     * 쪽지 수신 알림 요청.
     *
     * <p>쪽지와 알림·전달 의도를 같은 트랜잭션에 저장한다. 실제 전송은 커밋된 작업만 처리한다.
     *
     * <p><b>제목만 싣고 본문은 싣지 않는다.</b> 알림은 목록·종 아이콘·WebSocket 으로 퍼지므로
     * 본문을 복제하면 쪽지의 열람 통제({@code NoteRecptn} 소유자 가드)를 우회하는 사본이 생긴다.
     * 알림은 "왔다" 를 알리고, 내용은 쪽지함에서 본인이 연다.
     */
    private void publishReceivedNotifications(List<String> receiverIds, String subject) {
        if (receiverIds.isEmpty()) {
            return;
        }
        String title = StringUtils.hasText(subject) ? subject : "(제목 없음)";
        UUID eventId = UUID.randomUUID();
        // 알림 저장은 같은 트랜잭션에서 tb_user_noti.rcvr_id FK 로 사용자 행을 참조한다.
        // 일괄 사용자 삭제(UserService#cleanupDependentsAndDelete)와 같은 esntlId 오름차순으로 발행해 교착을 막는다.
        for (String receiverId : receiverIds.stream().sorted().toList()) {
            eventPublisher.publishEvent(new nuri.foundation.core.event.NotificationRequestedEvent(
                    eventId, NoteNotificationTopics.ARRIVED, receiverId, "새 쪽지", title, "/note"));
        }
    }

    /**
     * 쪽지 삭제(파티별 논리삭제, V2_21). 발신자·수신자는 자기 사본만 숨기며 상대 이력은 보존한다.
     * 양측(발신 + 소속 전 수신)이 모두 삭제되면 물리 수거한다.
     */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void deleteNote(Long relationSn, String type, String currentUserId) {
        Runnable action = () -> {
            if (isSentNoteType(type)) {
                NoteTrnsmit trnsmit = noteTrnsmitRepository.findById(relationSn)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                // 발신자 본인만 삭제 가능(IDOR 차단). 남의 사본은 없는 번호와 같은 404 다.
                if (currentUserId == null || !currentUserId.equals(trnsmit.getSndrId())) {
                    throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
                }
                trnsmit.markDeleted();
                purgeIfBothPartiesDeleted(trnsmit.getNoteSndngSn());
            } else {
                NoteRecptn recptn = noteRecptnRepository.findById(relationSn)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                // 수신자 본인만 삭제 가능(IDOR 차단). 남의 사본은 없는 번호와 같은 404 다.
                if (currentUserId == null || !currentUserId.equals(recptn.getRcvrId())) {
                    throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
                }
                recptn.markDeleted();
                if (recptn.getNoteDsptch() != null) {
                    purgeIfBothPartiesDeleted(recptn.getNoteDsptch().getNoteSndngSn());
                }
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                if (isSentNoteType(type)) {
                    NoteTrnsmit trnsmit = noteTrnsmitRepository.findById(relationSn)
                            .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                    if (currentUserId == null || !currentUserId.equals(trnsmit.getSndrId())) {
                        throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
                    }
                    if (noteRecptnRepository.countByNoteDsptchNoteSndngSnAndDelYn(trnsmit.getNoteSndngSn(), "N") > 0) {
                        return null;
                    }
                    return trnsmit.getNote() != null ? trnsmit.getNote().getAtchFileSn() : null;
                }
                NoteRecptn recptn = noteRecptnRepository.findById(relationSn)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
                if (currentUserId == null || !currentUserId.equals(recptn.getRcvrId())) {
                    throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
                }
                NoteTrnsmit sndng = recptn.getNoteDsptch();
                if (sndng == null || !"Y".equals(sndng.getDelYn())) {
                    return null;
                }
                long remaining = noteRecptnRepository.countByNoteDsptchNoteSndngSnAndDelYn(sndng.getNoteSndngSn(), "N");
                long threshold = "Y".equals(recptn.getDelYn()) ? 0 : 1;
                if (remaining > threshold) {
                    return null;
                }
                return sndng.getNote() != null ? sndng.getNote().getAtchFileSn() : null;
            }, action);
            return;
        }
        action.run();
    }

    /**
     * 발신·수신 양측이 모두 논리삭제된 경우에만 물리 수거.
     * <ul>
     *   <li><b>레이스 차단</b>: 부모 발신(sndng)을 PESSIMISTIC_WRITE 로 잠근 뒤 판정 — 두 당사자의
     *       동시 삭제가 '아무도 수거 안 함' 또는 '이중 수거'로 갈라지지 않도록 직렬화한다.</li>
     *   <li><b>cascade 혼용 금지</b>: Note.noteRecptns/noteTrnsmits(cascade=ALL) 에 의존하지 않고
     *       rcptn → flush → sndng → (잔여 참조 0 확인) info 순으로 명시 삭제해 FK 순서를 보장한다.</li>
     * </ul>
     */
    private void purgeIfBothPartiesDeleted(Long noteSndngSn) {
        NoteTrnsmit sndng = noteTrnsmitRepository.findByIdForUpdate(noteSndngSn).orElse(null);
        if (sndng == null || !"Y".equals(sndng.getDelYn())) {
            return; // 발신자가 아직 삭제하지 않음 → 보류
        }
        // 수신 사본 중 미삭제(del_yn='N')가 하나라도 있으면 보류
        if (noteRecptnRepository.countByNoteDsptchNoteSndngSnAndDelYn(noteSndngSn, "N") > 0) {
            return;
        }
        // 양측 모두 삭제 → 물리 수거 (자식 → 부모 순)
        Long noteSn = sndng.getNote() != null ? sndng.getNote().getNoteSn() : null;
        Long atchFileSn = sndng.getNote() != null ? sndng.getNote().getAtchFileSn() : null;
        noteRecptnRepository.deleteAll(noteRecptnRepository.findByNoteDsptchNoteSndngSn(noteSndngSn));
        noteRecptnRepository.flush();
        noteTrnsmitRepository.delete(sndng);
        noteTrnsmitRepository.flush();
        // 쪽지 본문(info)은 이를 참조하는 다른 발신/수신이 전혀 없을 때만 삭제(다중 발신 대비 안전)
        if (noteSn != null
                && noteTrnsmitRepository.countByNoteNoteSn(noteSn) == 0
                && noteRecptnRepository.countByNoteNoteSn(noteSn) == 0) {
            noteRepository.deleteById(noteSn);
            if (atchFileSn != null) {
                noteRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(atchFileSn);
            }
        }
    }

    private NoteDto convertTrnsmitToDto(NoteTrnsmit entity) {
        return NoteDto.builder()
                .noteSndngSn(entity.getNoteSndngSn())
                .noteSn(entity.getNote() != null ? entity.getNote().getNoteSn() : null)
                .noteSj(entity.getNote() != null ? entity.getNote().getNoteTtl() : null)
                .noteCn(entity.getNote() != null ? entity.getNote().getNoteCn() : null)
                .atchFileSn(entity.getNote() != null ? entity.getNote().getAtchFileSn() : null)
                .dsptchUserId(entity.getSndrId())
                .crtDt(entity.getCrtDt())
                .build();
    }

    private NoteDto convertRecptnToDto(NoteRecptn entity) {
        return NoteDto.builder()
                .noteSndngSn(entity.getNoteDsptch() != null ? entity.getNoteDsptch().getNoteSndngSn() : null)
                .noteRcptnSn(entity.getNoteRcptnSn())
                .noteSn(entity.getNote() != null ? entity.getNote().getNoteSn() : null)
                .noteSj(entity.getNote() != null ? entity.getNote().getNoteTtl() : null)
                .noteCn(entity.getNote() != null ? entity.getNote().getNoteCn() : null)
                .atchFileSn(entity.getNote() != null ? entity.getNote().getAtchFileSn() : null)
                .dsptchUserId(entity.getNoteDsptch() != null ? entity.getNoteDsptch().getSndrId() : null)
                .rcverId(entity.getRcvrId())
                .openYn(entity.getOpenYn())
                .recptnSe(entity.getRcptnSeCd())
                .crtDt(entity.getCrtDt())
                .build();
    }

    private NoteRecipientDto toRecipient(NoteRecptn recptn, Map<String, String> names) {
        return NoteRecipientDto.builder()
                .noteRcptnSn(recptn.getNoteRcptnSn())
                .rcverId(recptn.getRcvrId())
                .rcverNm(names.get(recptn.getRcvrId()))
                .recptnSe(recptn.getRcptnSeCd())
                .openYn("Y".equals(recptn.getOpenYn()) ? "Y" : "N")
                .build();
    }

    /** esntlId → 이름. 찾지 못한 사용자(탈퇴 등)는 빠지며, 화면은 그 사실을 이름 대신 말한다. */
    private Map<String, String> userNames(List<String> esntlIds) {
        List<String> ids = esntlIds.stream().filter(Objects::nonNull).distinct().toList();
        if (ids.isEmpty()) {
            // Map.of() 는 null 키 조회에서 예외를 던진다 — 발신자가 비어 있는 레거시 행도 조회할 수 있어야 한다.
            return Collections.emptyMap();
        }
        return userRepository.findByEsntlIdIn(ids).stream()
                .filter(user -> user.getEsntlId() != null && user.getUserNm() != null)
                .collect(Collectors.toMap(User::getEsntlId, User::getUserNm, (first, second) -> first));
    }

    private void assertNoteRelation(Long noteSn, Note note) {
        if (note == null || !Objects.equals(noteSn, note.getNoteSn())) {
            throw new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND);
        }
    }
}
