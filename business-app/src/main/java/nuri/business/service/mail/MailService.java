package nuri.business.service.mail;

import nuri.business.domain.mail.SentMail;
import nuri.business.domain.mail.SentMailRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.file.AttachmentAssignmentPolicy;
import nuri.business.service.mail.dto.MailDeliveryStatusDto;
import nuri.business.service.mail.dto.MailRecipientDto;
import nuri.business.service.mail.dto.SentMailDto;
import nuri.business.service.user.UserContactService;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkPort;
import nuri.foundation.core.persistence.VendorSqlDialect;
import nuri.foundation.core.util.ServiceTime;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class MailService {

    private final SentMailRepository sentMailRepository;
    private final DurableWorkPort durableWork;
    /** esntlId → 이메일 해석(코어). 결과는 발송에만 쓰고 응답으로 내보내지 않는다. */
    private final UserContactService userContactService;
    /** 현재 배포의 발송 구현. 발송 가능 상태를 알리는 데만 쓴다 — 발송은 {@link MailAsyncProcessor} 가 한다. */
    private final EmailSender emailSender;
    private final VendorSqlDialect vendorSql;
    /** 이력을 지울 때 그 행만 가리키던 옛 첨부를 거둔다(메일은 새 첨부를 받지 않는다 — {@link #assertNoAttachment}). */
    private final AttachmentAssignmentPolicy attachmentAssignmentPolicy;
    /** 사용자별 메일 발송 한도 제한기(GAP-MAIL-001 ②). Spring 컨텍스트에서는 설정 빈이 주입된다. */
    private MailUserRateLimiter mailUserRateLimiter =
            new MailUserRateLimiter(MailUserRateLimiter.DEFAULT_DISPATCHES_PER_HOUR);

    @Autowired
    public void setMailUserRateLimiter(MailUserRateLimiter mailUserRateLimiter) {
        this.mailUserRateLimiter = Objects.requireNonNull(mailUserRateLimiter);
    }

    /**
     * 대기('P')에 이 시간보다 오래 멈춘 메일은 재발송할 수 있다. 비동기 발송은 재시도를 포함해도
     * 수십 초 안에 끝나므로, 그보다 넉넉히 두어 진행 중인 발송을 다시 보내 같은 메일이 두 번 나가지 않게 한다.
     */
    static final Duration RESEND_STUCK_AFTER = Duration.ofMinutes(10);

    /** 이력의 수신자 칸이 직접 입력한 주소인가 — 사용자 수신자는 이름, 직접 입력은 주소다. */
    private static final Pattern ADDRESS = Pattern.compile("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$");

    /** 사용자 수신자의 이름을 모를 때 이력에 남기는 표시값. 주소를 대신 적지 않는다. */
    static final String UNNAMED_RECIPIENT = "(이름 미등록)";

    private static final int MAX_DISPLAY_LENGTH = 100;

    /**
     * 발송에 쓰는 시스템 메일 주소(SMTP {@code From}). 요청 본문이 아니라 설정에서 가져와 위조 가능한 축을 클라이언트가 정하지
     * 않는다. 운영에서 개인 주소를 {@code From} 에 넣으면 SPF/DMARC 로 거부되므로 시스템 메일함 주소를 쓴다. "누가 보냈는가" 는
     * 별도로 이력에 남긴다.
     */
    @Value("${nuri.mail.from:${spring.mail.username:no-reply@egov.local}}")
    private String systemSenderAddress;

    /** 제목 키워드 조회. 검색조건 "1"(제목)로 위임하여 발신자 스코프가 동일하게 적용되도록 한다. */
    public Page<SentMailDto> getSentMailList(String keyword, Pageable pageable) {
        return getSentMailList("1", keyword, Objects.requireNonNull(pageable));
    }

    public Page<SentMailDto> getSentMailList(String searchCondition, String searchKeyword, Pageable pageable) {
        return getSentMailList(searchCondition, searchKeyword, null, pageable);
    }

    /** 발송 결과 조건의 어휘. 이력 행의 {@code dsptch_rslt_cd} 값과 같다. */
    private static final Set<String> RESULT_CODES = Set.of("P", "S", "F", "U");
    /** 검색 조건의 어휘 — 1(제목), 2(본문, 발신자 본인 한정), 3(발신자). */
    private static final Set<String> SEARCH_CONDITIONS = Set.of("1", "2", "3");

    /**
     * 발신 이력을 조회한다. {@code resultCode} 로 발송 결과를 좁힐 수 있다 — 실패한 메일을 찾으려고
     * 페이지를 넘기지 않게 한다. 어휘 밖 값은 400 이다(빈 결과로 보이면 입력 실수를 사실로 읽는다).
     */
    public Page<SentMailDto> getSentMailList(String searchCondition, String searchKeyword, String resultCode,
            Pageable pageable) {
        searchCondition = hasText(searchCondition) ? searchCondition.trim() : null;
        searchKeyword = hasText(searchKeyword) ? searchKeyword.trim() : null;
        if (searchCondition != null && !SEARCH_CONDITIONS.contains(searchCondition)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "검색 조건은 1(제목), 2(본문), 3(발신자) 중 하나여야 합니다.");
        }
        if (searchKeyword != null && searchCondition == null) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "검색어를 입력할 때는 검색 조건(1: 제목, 2: 본문, 3: 발신자)을 지정해야 합니다.");
        }
        String result = hasText(resultCode) ? resultCode.trim() : null;
        if (result != null && !RESULT_CODES.contains(result)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "발송 결과 조건은 P, S, F, U 중 하나여야 합니다.");
        }
        log.debug("Searching sent mails");
        // 본문 검색은 발신자 본인만 허용한다. 응답에서 본문을 지워도 검색 결과·전체 건수가
        // 타인 본문에 따라 달라지면 내용을 추론할 수 있으므로, 페이지와 count 쿼리의 공통 스코프를 제한한다.
        boolean searchesBody = "2".equals(searchCondition) && hasText(searchKeyword);
        String senderLoginId = searchesBody
                ? nuri.business.security.util.SecurityUtil.getCurrentLoginId().filter(MailService::hasText)
                        .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED))
                : resolveSenderScope();
        return sentMailRepository
                .searchSentMails(senderLoginId, searchCondition, searchKeyword, result,
                        Objects.requireNonNull(pageable))
                .map(this::toResponse);
    }

    public SentMailDto getSentMail(Long emlDsptchSn) {
        log.debug("Fetching mail details for dispatch serial number: {}", emlDsptchSn);
        SentMail sentMail = findSentMail(emlDsptchSn);
        SecurityUtil.assertOwnerOrPermission(sentMail.getFrstRgtrId(), "MAIL_READ_ALL"); // [IDOR] 발신자/관리자만 열람
        return toResponse(sentMail);
    }

    private SentMail findSentMail(Long emlDsptchSn) {
        return sentMailRepository.findById(Objects.requireNonNull(emlDsptchSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
    }

    /**
     * 응답 투영. <b>본문은 발신자 본인에게만 싣는다</b>(GAP-DOMAIN-001 ①).
     *
     * <p>{@code MAIL_READ_ALL} 관리자는 전 사용자의 발송 이력을 조회하지만, 그 권한은 "누가 누구에게 언제
     * 보냈는가" 를 보는 권한이지 남의 편지를 읽는 권한이 아니다. 화면은 이미 본문을 보여 주지 않는데
     * API 가 본문을 실어 보내면 발신 메일 첨부를 PERSONAL 로 막아 둔 경계
     * (FileAccessPolicy §5)를 옆으로 돌아가게 된다. 소유 축은 조회 스코프와 같은 {@code frstRgtrId}(loginId)다.
     */
    private SentMailDto toResponse(SentMail sentMail) {
        SentMailDto dto = SentMailDto.from(sentMail);
        if (dto == null) {
            return null;
        }
        boolean sender = isSender(sentMail);
        if (!sender) {
            dto.setEmailCn(null);
        }
        dto.setResendable(sender && isResendState(sentMail, ServiceTime.now()) && canResolveRecipient(sentMail));
        return dto;
    }

    /** 실패·미확정이거나 대기에 {@link #RESEND_STUCK_AFTER} 넘게 멈춘 메일인가. 저장소 차지 조건과 같다. */
    private static boolean isResendState(SentMail sentMail, LocalDateTime now) {
        String code = sentMail.getDsptchRsltCd();
        if ("F".equals(code) || "U".equals(code)) {
            return true;
        }
        if (!"P".equals(code)) {
            return false;
        }
        LocalDateTime attemptedAt = sentMail.getDsptchDt();
        return attemptedAt == null || attemptedAt.isBefore(now.minus(RESEND_STUCK_AFTER));
    }

    /** 수신자를 다시 찾을 수 있는가 — 사용자 식별자가 남아 있거나, 수신자 칸이 직접 입력한 주소일 때. */
    private static boolean canResolveRecipient(SentMail sentMail) {
        return hasText(sentMail.getRcvrId())
                || isRecordedDirectAddress(sentMail.getRcvrNm());
    }

    /**
     * 실패·미확정이거나 대기에 멈춘 본인 메일을 다시 보낸다.
     *
     * <p>같은 이력 행을 대기로 되돌려 다시 보낸다 — 새 행을 만들면 멈춘 'P' 행이 영원히 남고 같은 메일이 두 줄이 된다.
     * 사용자 수신자는 저장된 식별자로 <b>지금</b> 등록된 주소를 다시 해석한다(주소는 이력에 저장하지 않는다).
     * 식별자가 없는 사용자 수신자 행(이름만 남은 옛 이력)은 누구에게 보냈는지 알 수 없어 다시 보낼 수 없다.
     * 상태 확인과 전환은 한 번의 UPDATE 로 한다 — 두 번 누른 재발송은 하나만 이긴다.
     */
    @Transactional
    public void resendMail(Long emlDsptchSn) {
        SentMail sentMail = findSentMail(emlDsptchSn);
        String loginId = assertSender(sentMail);
        String address = resolveResendAddress(sentMail);
        LocalDateTime now = acceptanceTime();
        if (!isResendState(sentMail, now)) {
            throw resendNotAllowed(sentMail);
        }
        String rateLimitActor = resolveRateLimitActor(sentMail.getFrstRgtrId());
        if (mailUserRateLimiter != null && rateLimitActor != null) {
            mailUserRateLimiter.assertWithinLimit(rateLimitActor, 1);
        }
        int claimed = sentMailRepository.claimForResend(emlDsptchSn, loginId, now, now.minus(RESEND_STUCK_AFTER));
        if (claimed == 0) {
            throw resendNotAllowed(sentMail);
        }
        MailUserRateLimiter.Reservation reservation = reserveRateLimit(rateLimitActor, 1);
        try {
            String senderEsntlId = SecurityUtil.getCurrentEsntlId().orElse(null);
            durableWork.enqueue(MailDeliveryWorkHandler.work(emlDsptchSn, now, address, systemSenderAddress, senderEsntlId));
        } catch (RuntimeException | Error ex) {
            reservation.release();
            throw ex;
        }
    }

    private static BusinessException resendNotAllowed(SentMail sentMail) {
        if ("S".equals(sentMail.getDsptchRsltCd())) {
            return new BusinessException(CommonErrorCode.INVALID_STATE, "이미 발송된 메일입니다.");
        }
        return new BusinessException(CommonErrorCode.CONCURRENT_MODIFICATION,
                "발송을 처리하고 있습니다. 잠시 뒤 결과를 확인한 다음 다시 시도해 주세요.");
    }

    /**
     * 재발송은 발신자 본인만 한다. 관리자 전체 조회 권한({@code MAIL_READ_ALL})은 "누가 누구에게 보냈는가" 를 보는
     * 권한이지 남의 이름으로 다시 보내는 권한이 아니다. 소유 축은 조회 스코프와 같은 {@code frstRgtrId}(loginId)다.
     */
    private static String assertSender(SentMail sentMail) {
        String loginId = SecurityUtil.getCurrentLoginId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
        if (!loginId.equals(sentMail.getFrstRgtrId())) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED);
        }
        return loginId;
    }

    /** 재발송 주소 — 사용자 수신자는 현재 등록 주소, 직접 입력 수신자는 그 주소. */
    private String resolveResendAddress(SentMail sentMail) {
        if (hasText(sentMail.getRcvrId())) {
            String rcvrId = sentMail.getRcvrId().trim();
            UserContactService.UserContact contact = userContactService.resolve(List.of(rcvrId)).stream()
                    .findFirst()
                    .orElseThrow(() -> new BusinessException(CommonErrorCode.INVALID_STATE,
                            "수신자 계정을 찾을 수 없어 다시 보낼 수 없습니다."));
            if (!hasText(contact.emlAddr())) {
                throw new BusinessException(CommonErrorCode.INVALID_STATE,
                        "'" + displayNameOf(contact.userNm()) + "' 님은 등록된 이메일 주소가 없어 다시 보낼 수 없습니다.");
            }
            return contact.emlAddr().trim();
        }
        if (isRecordedDirectAddress(sentMail.getRcvrNm())) {
            return sentMail.getRcvrNm().trim();
        }
        throw new BusinessException(CommonErrorCode.INVALID_STATE,
                "이 메일은 수신자를 다시 찾을 수 없어 재발송할 수 없습니다. 새로 작성해 주세요.");
    }

    /** 이 배포에서 메일이 실제로 전달될 수 있는지. */
    public MailDeliveryStatusDto getDeliveryStatus() {
        int dispatchesPerHour = mailUserRateLimiter.dispatchesPerHour();
        return new MailDeliveryStatusDto(
                emailSender.isDeliveryConfigured(),
                emailSender.getClass().getSimpleName(),
                dispatchesPerHour,
                Math.min(SentMailDto.MAX_RECIPIENTS_PER_REQUEST, dispatchesPerHour));
    }

    private static boolean isSender(SentMail sentMail) {
        String owner = sentMail.getFrstRgtrId();
        return owner != null && SecurityUtil.getCurrentLoginId()
                .map(owner::equals)
                .orElse(false);
    }

    /**
     * 발송메일 조회 스코프를 결정한다. {@code MAIL_READ_ALL} 권한자는 전건({@code null}),
     * 그 밖의 사용자는 자신의 loginId 로 한정한다.
     *
     * <p>소유 축은 감사 컬럼 {@code frstRgtrId}(=loginId, {@code LoginUserAuditorAware})이며
     * esntlId 가 아니다. — 백엔드 헌법 제8조(서비스 레이어 권한 재검증)</p>
     */
    private String resolveSenderScope() {
        if (SecurityUtil.hasPermission("MAIL_READ_ALL")) {
            return null;
        }
        return SecurityUtil.getCurrentLoginId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED));
    }

    @Transactional
    public Long sendMail(String userId, SentMailDto dto) {
        log.info("Mail dispatch requested");
        assertRequiredContent(dto);
        assertNoAttachment(dto);
        List<ResolvedRecipient> recipients = resolveRecipients(dto);
        MailUserRateLimiter.Reservation reservation = reserveRateLimit(resolveRateLimitActor(userId), recipients.size());
        try {
            return dispatchAll(userId, dto, recipients);
        } catch (RuntimeException | Error ex) {
            reservation.release();
            throw ex;
        }
    }

    private MailUserRateLimiter.Reservation reserveRateLimit(String actor, int dispatchCount) {
        if (mailUserRateLimiter == null || actor == null) {
            return MailUserRateLimiter.Reservation.NOOP;
        }
        MailUserRateLimiter.Reservation reservation = mailUserRateLimiter.reserveOrThrow(actor, dispatchCount);
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(
                    new TransactionSynchronization() {
                        @Override
                        public void afterCompletion(int status) {
                            if (status != STATUS_COMMITTED) {
                                reservation.release();
                            }
                        }
                    });
        }
        return reservation;
    }

    private static String resolveRateLimitActor(String fallbackUserId) {
        return SecurityUtil.getCurrentEsntlId()
                .or(SecurityUtil::getCurrentLoginId)
                .filter(MailService::hasText)
                .orElseGet(() -> hasText(fallbackUserId) ? fallbackUserId.trim() : null);
    }

    /**
     * 발행 측이 이미 해석한 주소로 1건을 보낸다 — 업무 이벤트({@code MailRequestedEvent}) 경로.
     *
     * <p>이력의 수신자 칸에는 {@code recipientName} 을 남긴다. 주소를 넘겨받았다고 그것을 이력에 적으면
     * 화면 발송(사용자 수신자 → 이름)과 이벤트 발송의 표시가 갈리고, 관리자 이력 조회가 주소록이 된다.
     */
    @Transactional
    public Long sendToResolvedAddress(String requesterId, SentMailDto dto, String address, String recipientName) {
        assertRequiredContent(dto);
        assertNoAttachment(dto);
        return dispatchAll(requesterId, dto, List.of(resolveDirectRecipient(address, recipientName)));
    }

    private static void assertRequiredContent(SentMailDto dto) {
        if (dto == null || !hasText(dto.getSj())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "메일 제목을 입력해 주세요.");
        }
        if (!hasText(dto.getEmailCn())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "메일 본문을 입력해 주세요.");
        }
    }

    private Long dispatchAll(String userId, SentMailDto dto, List<ResolvedRecipient> recipients) {
        Long firstDispatchSn = null;
        for (ResolvedRecipient recipient : recipients) {
            Long emlDsptchSn = dispatchOne(userId, dto, recipient);
            if (firstDispatchSn == null) {
                firstDispatchSn = emlDsptchSn;
            }
        }
        log.info("Mail request registered successfully: {} dispatch(es), first serial number: {}",
                recipients.size(), firstDispatchSn);
        return firstDispatchSn;
    }

    /**
     * 메일 첨부는 발송되지 않는다 — 지정하면 거부한다. {@code EmailSender} 는 첨부를 싣지 않아, 받아 두면 발신자는 첨부해서
     * 보냈다고 믿고 수신자는 파일을 받지 못한다(성공처럼 보이는 실패). 기존 이력의 첨부 번호는 열람 판정용으로 남는다.
     */
    private static void assertNoAttachment(SentMailDto dto) {
        if (dto.getAtchFileSn() != null) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "메일 첨부 발송은 지원하지 않습니다. 파일은 게시판이나 쪽지로 공유해 주세요.");
        }
    }

    /**
     * 발송 1건의 대상. {@code address} 는 SMTP 수신 주소로만 쓰고, 이력의 수신자 칸에는
     * {@code displayName} 을 남긴다 — 사용자 수신자는 이름, 직접 입력한 주소는 그 주소다.
     */
    private record ResolvedRecipient(String address, String displayName, String rcvrId) {
    }

    /**
     * 수신 주소 목록을 확정한다 — 요청 순서 보존, 같은 주소는 한 번만.
     *
     * <p>{@code recipients} 의 사용자(esntlId)는 코어 {@link UserContactService} 로
     * 이메일을 해석한다. 등록된 이메일이 없는 사용자가 하나라도 있으면 <b>이름을 밝히고 전체를 거부</b>한다 —
     * 일부만 보낸 뒤 "발송 요청되었습니다" 로 끝나는 것이 가장 나쁜 결과다. 옛 계약인
     * {@code recptnPerson}(주소 문자열 1건)도 받으며 발송 1건이 된다.
     */
    private List<ResolvedRecipient> resolveRecipients(SentMailDto dto) {
        List<MailRecipientDto> recipients = dto.getRecipients() == null ? List.of() : dto.getRecipients();
        List<String> esntlIds = collectUserRecipientIds(recipients);
        Map<String, UserContactService.UserContact> contacts = resolveUserContacts(esntlIds);

        // 소문자 주소 → 이력 표시값·수신자 식별자. 같은 주소는 대소문자 무관하게 먼저 나온 수신자로 한 번만 보낸다.
        LinkedHashMap<String, ResolvedRecipient> byAddress = new LinkedHashMap<>();
        for (MailRecipientDto recipient : recipients) {
            if (hasText(recipient.getEsntlId())) {
                UserContactService.UserContact contact = contacts.get(recipient.getEsntlId().trim());
                String address = contact.emlAddr().trim();
                // 사용자 수신자의 이력 표시값은 이름이다 — 해석된 주소는 저장·응답하지 않는다.
                // 재발송이 현재 주소를 다시 찾을 수 있도록 식별자를 남긴다(주소는 남기지 않는다).
                byAddress.putIfAbsent(address.toLowerCase(Locale.ROOT), new ResolvedRecipient(address,
                        displayNameOf(contact.userNm()), contact.esntlId()));
            } else {
                String address = recipient.getEmlAddr().trim();
                byAddress.putIfAbsent(address.toLowerCase(Locale.ROOT), new ResolvedRecipient(address, address, null));
            }
        }
        if (hasText(dto.getRecptnPerson())) {
            String address = dto.getRecptnPerson().trim();
            byAddress.putIfAbsent(address.toLowerCase(Locale.ROOT), new ResolvedRecipient(address, address, null));
        }
        if (byAddress.isEmpty()) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "수신자를 한 명 이상 지정해 주세요.");
        }
        return new ArrayList<>(byAddress.values());
    }

    private static List<String> collectUserRecipientIds(List<MailRecipientDto> recipients) {
        List<String> esntlIds = new ArrayList<>();
        for (MailRecipientDto recipient : recipients) {
            boolean hasUser = hasText(recipient.getEsntlId());
            boolean hasAddress = hasText(recipient.getEmlAddr());
            if (hasUser == hasAddress) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "수신자는 사용자 또는 이메일 주소 중 하나로 지정해야 합니다.");
            }
            if (hasUser) {
                esntlIds.add(recipient.getEsntlId().trim());
            }
        }
        return esntlIds;
    }

    private Map<String, UserContactService.UserContact> resolveUserContacts(List<String> esntlIds) {
        Map<String, UserContactService.UserContact> contacts = userContactService.resolve(esntlIds).stream()
                .collect(Collectors.toMap(UserContactService.UserContact::esntlId, Function.identity(),
                        (first, second) -> first));

        // 연락처가 없는 수신자를 한 번에 모두 알린다 — 첫 사람에서 멈추면 부서 전체를 담은 사용자가 한 명씩 빼며 다시
        //   보내야 한다. 부분 발송은 하지 않는다(전체 거부).
        List<String> missing = new ArrayList<>();
        for (String esntlId : esntlIds) {
            UserContactService.UserContact contact = contacts.get(esntlId);
            if (contact == null || contact.emlAddr() == null) {
                missing.add(contact == null ? esntlId : displayNameOf(contact.userNm()));
            }
        }
        if (missing.size() == 1) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "'" + missing.getFirst() + "' 님은 등록된 이메일 주소가 없어 메일을 보낼 수 없습니다.");
        }
        if (missing.size() > 1) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "등록된 이메일 주소가 없는 수신자가 " + missing.size() + "명 있어 메일을 보낼 수 없습니다: "
                            + String.join(", ", missing) + ". 이 수신자를 빼고 다시 보내 주세요.");
        }
        return contacts;
    }

    private static ResolvedRecipient resolveDirectRecipient(String address, String recipientName) {
        if (!hasText(address)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "수신자를 한 명 이상 지정해 주세요.");
        }
        return new ResolvedRecipient(address.trim(), displayNameOf(recipientName), null);
    }

    /** 접수 시각은 시도 토큰이다. 작업이 실어 간 값과 저장된 값을 Java 에서 비교하므로 이 벤더가 저장하는 정밀도로 만든다(VendorSqlDialect). */
    private LocalDateTime acceptanceTime() {
        return vendorSql.storedTimestamp(ServiceTime.now());
    }

    private static boolean isRecordedDirectAddress(String recorded) {
        // A 100-character display value may be a truncated longer address, even if it still matches ADDRESS.
        return recorded != null && recorded.length() < MAX_DISPLAY_LENGTH && ADDRESS.matcher(recorded.trim()).matches();
    }

    private static String truncateDisplayColumn(String value) {
        return value.length() > MAX_DISPLAY_LENGTH ? value.substring(0, MAX_DISPLAY_LENGTH) : value;
    }

    private static String displayNameOf(String userNm) {
        return hasText(userNm) ? userNm.trim() : UNNAMED_RECIPIENT;
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    /**
     * 발신자의 이름. 이름이 없거나 계정이 없으면 식별자를 쓴다.
     *
     * <p>발송 대상 해석({@code resolve}) 대신 계정 상태와 관계없이 이름만 찾는 {@code nameOf} 를 쓴다 — {@code resolve} 는 사용
     * 중이 아닌 계정을 거부하므로, 그것을 쓰면 결재자가 퇴직한 뒤 나가는 결재 결과 메일이 발신자 이름 때문에 접수째 롤백된다(참여
     * 트랜잭션이라 잡아도 되돌림 표시가 남는다). 발신자 칸은 귀속 표시일 뿐이다.
     */
    private String senderDisplayName(String esntlId) {
        return userContactService.nameOf(esntlId).filter(MailService::hasText).orElse(esntlId);
    }

    /**
     * 수신 주소 1건 = 발송 이력 1건. 수신자 칸({@code tb_eml_dsptch.rcvr_nm}, 100자)에 표시값을 남기고
     * 동일 트랜잭션에 durable intent를 저장한다. 접수 주소는 작업에 암호화하여 보관하고 종료 때 지운다.
     */
    private Long dispatchOne(String userId, SentMailDto dto, ResolvedRecipient recipient) {
        AcceptedMail accepted = acceptOne(userId, dto, recipient);
        durableWork.enqueue(MailDeliveryWorkHandler.work(accepted.emlDsptchSn(), accepted.queuedAt(), recipient.address(),
                systemSenderAddress, accepted.senderEsntlId()));
        return accepted.emlDsptchSn();
    }

    /**
     * 같은 의도 키로는 한 번만 접수한다 — 업무 이벤트({@code MailRequestedEvent})의 키 경로.
     *
     * <p>결재 결과 알림처럼 영속 작업이 발행하는 요청은 그 작업이 완료 기록 전에 끊기면 다시 실행된다. 그때 같은 키가 실리므로
     * 이력과 발송 작업을 새로 만들지 않고 처음 접수의 발송 번호를 돌려준다 — 받는 쪽이 중복을 거르지 못하는 메일을 두 번 보내지
     * 않는다(백엔드 헌법 제10조 1항). 처음 접수가 이미 발송을 마쳐 작업 payload 를 비웠으면 번호를 알 수 없으므로 {@code null} 이다.
     */
    @Transactional
    public Long sendToResolvedAddressOnce(UUID intentKey, String requesterId, SentMailDto dto, String address,
            String recipientName) {
        Objects.requireNonNull(intentKey, "intentKey");
        assertRequiredContent(dto);
        assertNoAttachment(dto);
        ResolvedRecipient recipient = resolveDirectRecipient(address, recipientName);
        DurableWork work = durableWork.enqueueOnce(intentKey, MailDeliveryWorkHandler.TYPE, () -> {
            AcceptedMail accepted = acceptOne(requesterId, dto, recipient);
            return MailDeliveryWorkHandler.payload(accepted.emlDsptchSn(), accepted.queuedAt(), recipient.address(),
                    systemSenderAddress, accepted.senderEsntlId());
        });
        return MailDeliveryWorkHandler.dispatchIdOf(work).orElse(null);
    }

    /** 접수한 발송 1건 — 이력 번호, 접수 시각(작업과 이력을 잇는 표지), 접수한 사람. */
    private record AcceptedMail(Long emlDsptchSn, LocalDateTime queuedAt, String senderEsntlId) {
    }

    private AcceptedMail acceptOne(String userId, SentMailDto dto, ResolvedRecipient recipient) {
        // 발신자 이력은 **인증 주체**에서 온다. 요청 본문의 dsptchPerson 은 클라이언트가 스스로를 다른 사람이라 주장할 수
        // 있는 축이다(게시글과 같은 규칙).
        SentMail sentMail = Objects.requireNonNull(SentMail.builder()
                .emlTtl(dto.getSj())
                .emlCn(dto.getEmailCn())
                .sndptyNm(resolveSenderName(userId, dto))
                .rcvrNm(truncateDisplayColumn(recipient.displayName()))
                .rcvrId(recipient.rcvrId())
                .dsptchRsltCd("Q") // Committed queue, not yet claimed for SMTP
                .build());

        LocalDateTime queuedAt = acceptanceTime();
        sentMail.queueAt(queuedAt);
        SentMail savedMail = sentMailRepository.save(Objects.requireNonNull(sentMail));
        Long emlDsptchSn = Objects.requireNonNull(savedMail.getEmlDsptchSn(),
                "Generated email dispatch serial number must not be null");

        String senderEsntlId = SecurityUtil.getCurrentEsntlId().orElse(null);
        return new AcceptedMail(emlDsptchSn, queuedAt, senderEsntlId);
    }

    /**
     * 발신자 이력에 남길 이름을 정한다.
     *
     * <p>인증 주체({@code userId})가 정본이다. 내부 시스템 발송처럼 인증 주체가 없는 경로에서는
     * 호출자가 명시한 {@code dsptchPerson} 을, 그것도 없으면 시스템 주소를 남긴다 —
     * 어느 경우에도 이력의 발신자 칸이 비지 않게 한다.
     *
     * <p>{@code tb_eml_dsptch.sndpty_nm} 은 100자다. 초과 입력이 저장 시점에 터지지 않도록 자른다.
     *
     * <p>인증 주체는 esntlId 라 사용자 이름으로 해석해 저장한다 — 이력의 발신자 검색(검색 조건 3)이 이름으로 찾는다. 이름이
     * 없는 계정만 식별자를 남긴다. 이미 쌓인 이력은 소급해 바꾸지 않는다.
     */
    private String resolveSenderName(String userId, SentMailDto dto) {
        String resolved = hasText(userId) ? senderDisplayName(userId.trim()) : null;
        if (!hasText(resolved)) {
            resolved = dto.getDsptchPerson();
        }
        if (!hasText(resolved)) {
            resolved = systemSenderAddress;
        }
        return truncateDisplayColumn(resolved);
    }

    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.SUPPORTS)
    public void deleteMail(Long emlDsptchSn) {
        java.util.function.Consumer<SentMail> authorize = target ->
                SecurityUtil.assertOwnerOrPermission(target.getFrstRgtrId(), "MAIL_DELETE_ALL"); // [IDOR] 발신자/관리자만 삭제
        Runnable action = () -> {
            SentMail sentMail = findSentMail(emlDsptchSn);
            authorize.accept(sentMail);
            Long atchFileSn = sentMail.getAtchFileSn();
            if (atchFileSn != null) {
                // 다른 첨부 해제 경로와 같은 순서로 첨부 묶음을 먼저 잠근다.
                attachmentAssignmentPolicy.lockForRelease(atchFileSn);
            }
            sentMailRepository.delete(Objects.requireNonNull(sentMail));
            if (atchFileSn != null) {
                // 이 행이 첨부를 발신자만 열게 하는 개인 참조(SENT_MAIL)다. 남겨 두면 참조를 잃은 첨부를 전체 파일 열람 관리자가
                //   열 수 있으므로, 다른 참조가 남지 않았으면 첨부도 거둔다(실물은 커밋 뒤 내구 작업).
                sentMailRepository.flush();
                attachmentAssignmentPolicy.releaseIfUnreferenced(atchFileSn);
            }
        };
        if (AttachmentAssignmentPolicy.supportsOutsideTransactionDiscard(attachmentAssignmentPolicy)) {
            attachmentAssignmentPolicy.runWithPreparedDiscard(() -> {
                SentMail existing = findSentMail(emlDsptchSn);
                authorize.accept(existing);
                return existing.getAtchFileSn();
            }, action);
            return;
        }
        action.run();
    }
}
