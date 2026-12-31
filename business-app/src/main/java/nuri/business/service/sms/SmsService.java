package nuri.business.service.sms;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import nuri.business.domain.sms.Sms;
import nuri.business.domain.sms.SmsRecipientNumber;
import nuri.business.domain.sms.SmsRecptn;
import nuri.business.domain.sms.SmsRecptnRepository;
import nuri.business.domain.sms.SmsRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.sms.dto.SmsDeliveryStatusDto;
import nuri.business.service.sms.dto.SmsDto;
import nuri.business.service.sms.dto.SmsMapper;
import nuri.business.service.sms.dto.SmsRecptnDto;
import nuri.business.service.sms.dto.SmsRecptnMapper;
import nuri.business.service.sms.dto.SmsRecptnResponseDto;
import nuri.business.service.sms.dto.SmsResponseDto;
import nuri.business.service.user.UserContactService;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.job.DurableWork;
import nuri.foundation.core.job.DurableWorkPort;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.validation.annotation.Validated;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

@Slf4j
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
@Validated
public class SmsService {

    private final SmsRepository smsRepository;
    private final SmsRecptnRepository smsRecptnRepository;
    private final DurableWorkPort durableWork;
    private final SmsMapper smsMapper;
    private final SmsRecptnMapper smsRecptnMapper;
    private final SmsSender smsSender;
    /** esntlId → 휴대전화 번호 해석(코어). 결과는 발송에만 쓰고 응답으로 내보내지 않는다. */
    private final UserContactService userContactService;
    /** 사용자별 문자 발송 한도 제한기. Spring 컨텍스트에서는 설정 빈이 주입된다. */
    private SmsUserRateLimiter smsUserRateLimiter =
            new SmsUserRateLimiter(SmsUserRateLimiter.DEFAULT_DISPATCHES_PER_HOUR);

    @Autowired
    public void setSmsUserRateLimiter(SmsUserRateLimiter smsUserRateLimiter) {
        this.smsUserRateLimiter = Objects.requireNonNull(smsUserRateLimiter);
    }

    /** 배포에 등록된 기본 발신 번호. 문자 이벤트 발송({@code SmsRequestListener})과 같은 설정이다. */
    @Value("${nuri.notification.sender.tel:}")
    private String defaultSenderTel;

    /**
     * 이 배포에서 문자가 실제로 전달될 수 있는지 알린다.
     *
     * <p>발송 파이프라인 자체는 정상이다 — 접수·수신자 행 생성·재시도·결과 기록이 모두 동작한다.
     * 다만 현재 배포된 {@link SmsSender} 구현이 실제 게이트웨이가 아니면 모든 수신자 결과가
     * 'F(Gateway delivery failed)' 로 남는다. 그 사실은 <b>보내 보기 전에</b> 알아야 하는
     * 배포 형상이므로 화면이 조회할 수 있게 노출한다.
     */
    public SmsDeliveryStatusDto getDeliveryStatus() {
        boolean configured = smsSender.isDeliveryConfigured();
        String registered = configured ? smsSender.registeredSender() : null;
        String sender = hasText(registered) ? registered : defaultSenderTel;
        int dispatchesPerHour = smsUserRateLimiter.dispatchesPerHour();
        boolean senderTelnoLocked = configured && hasText(registered);
        return new SmsDeliveryStatusDto(
                configured,
                smsSender.getClass().getSimpleName(),
                hasText(sender) ? sender.trim() : null,
                dispatchesPerHour,
                Math.min(SmsDto.MAX_RECIPIENTS_PER_REQUEST, dispatchesPerHour),
                senderTelnoLocked);
    }

    /** 검색 조건의 어휘 — 0(수신번호), 1(내용). */
    private static final Set<String> SEARCH_CONDITIONS = Set.of("0", "1");

    public Page<SmsResponseDto> getSmsList(String keyword, Pageable pageable) {
        log.debug("Fetching SMS list");
        return getSmsList("1", keyword, pageable); // Default to content search
    }

    public Page<SmsResponseDto> getSmsList(String searchCondition, String searchKeyword, Pageable pageable) {
        String condition = hasText(searchCondition) ? searchCondition.trim() : null;
        String keyword = hasText(searchKeyword) ? searchKeyword.trim() : null;
        if (condition != null && !SEARCH_CONDITIONS.contains(condition)) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "검색 조건은 0(수신번호) 또는 1(내용) 중 하나여야 합니다.");
        }
        if (keyword != null && condition == null) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "검색어를 입력할 때는 검색 조건(0: 수신번호, 1: 내용)을 지정해야 합니다.");
        }
        log.debug("Searching SMS");
        String currentLoginId = SecurityUtil.getCurrentLoginId().orElse(null);
        Page<SmsResponseDto> page = smsRepository.searchSms(condition, keyword, currentLoginId, pageable)
                .map(this::toResponseDto);
        attachResultCounts(page.getContent());
        return page;
    }

    /**
     * 목록 한 쪽의 발송 건마다 수신자 결과 수를 싣는다(쿼리 한 번). 수신자가 없는 건은 0 이다.
     * 번호는 싣지 않는다 — 수신자별 결과는 수신자 결과 조회가 보인다.
     */
    private void attachResultCounts(List<SmsResponseDto> rows) {
        List<Long> ids = rows.stream().map(SmsResponseDto::getSmsTrsmSn).filter(Objects::nonNull).toList();
        Map<Long, Map<String, Long>> counts = new HashMap<>();
        if (!ids.isEmpty()) {
            for (var row : smsRecptnRepository.countByResult(ids)) {
                counts.computeIfAbsent(row.getSmsTrsmSn(), k -> new HashMap<>())
                        .merge(row.getRsltCd() == null ? "" : row.getRsltCd(), row.getCnt(), Long::sum);
            }
        }
        for (SmsResponseDto dto : rows) {
            Map<String, Long> byResult = counts.getOrDefault(dto.getSmsTrsmSn(), Map.of());
            long total = byResult.values().stream().mapToLong(Long::longValue).sum();
            dto.setRecptnCnt((int) total);
            dto.setSuccessCnt(byResult.getOrDefault("S", 0L).intValue());
            dto.setFailureCnt(byResult.getOrDefault("F", 0L).intValue());
            dto.setPendingCnt(byResult.getOrDefault("P", 0L).intValue());
        }
    }

    public SmsResponseDto getSms(Long smsTrsmSn) {
        log.debug("Fetching SMS details for transmission serial number: {}", smsTrsmSn);
        SmsResponseDto dto = smsRepository.findById(Objects.requireNonNull(smsTrsmSn))
                .map(this::toResponseDto)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        // 목록과 같은 수신자 결과 수를 싣는다 — 단건만 비면 같은 발송이 목록과 다르게 읽힌다.
        attachResultCounts(List.of(dto));
        return dto;
    }

    private SmsResponseDto toResponseDto(Sms sms) {
        SmsResponseDto dto = smsMapper.toResponseDto(sms);
        if (!isSender(sms)) {
            dto.setSndngTelno(SmsResponseDto.maskPhone(dto.getSndngTelno()));
            dto.setSndngCn(null);
        }
        return dto;
    }

    private boolean isSender(Sms sms) {
        String sender = sms.getFrstRgtrId();
        if (sender == null || sender.isBlank()) {
            return false;
        }
        return SecurityUtil.getCurrentLoginId()
                .map(sender::equals)
                .orElse(false);
    }

    @Transactional
    public Long sendSms(String userId, @Valid SmsDto dto) {
        log.info("SMS dispatch requested");
        assertDeliverable(dto);
        // 수신 번호를 먼저 확정한다 — 해석이 실패하면 수신자 없는 발송 헤더가 남지 않고 한도도 소모하지 않는다.
        Map<String, String> recipients = resolveRecipients(dto);
        SmsUserRateLimiter.Reservation reservation =
                reserveRateLimit(resolveRateLimitActor(userId), recipients.size());
        try {
            return acceptAndEnqueue(dto, recipients);
        } catch (RuntimeException | Error ex) {
            reservation.release();
            throw ex;
        }
    }

    /**
     * 업무 이벤트({@code SmsRequestedEvent})의 비-키 발송 경로.
     *
     * <p>결재 결과 등 시스템 업무 알림이 사용자 수동 발송 한도에 막혀 누락되지 않도록 사용자 한도 제한을 적용하지 않는다.
     */
    @Transactional
    public Long sendSystemSms(String requesterId, @Valid SmsDto dto) {
        log.info("System SMS dispatch requested");
        assertDeliverable(dto);
        Map<String, String> recipients = resolveRecipients(dto);
        return acceptAndEnqueue(dto, recipients);
    }

    private Long acceptAndEnqueue(SmsDto dto, Map<String, String> recipients) {
        Long smsTrsmSn = acceptBatch(dto, recipients);
        if (!recipients.isEmpty()) {
            // Header, recipients and the bounded delivery reference commit together. A restarted
            // worker can recover a batch even when the process died before any async submission.
            durableWork.enqueue(SmsDeliveryWorkHandler.work(smsTrsmSn, currentSenderEsntlId()));
        }
        log.info("SMS request registered successfully for transmission serial number: {}", smsTrsmSn);
        return smsTrsmSn;
    }

    private SmsUserRateLimiter.Reservation reserveRateLimit(String actor, int dispatchCount) {
        SmsUserRateLimiter limiter = Objects.requireNonNull(smsUserRateLimiter);
        SmsUserRateLimiter.Reservation reservation = limiter.reserveOrThrow(actor, dispatchCount);
        if (dispatchCount > 0 && TransactionSynchronizationManager.isSynchronizationActive()) {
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
                .filter(SmsService::hasText)
                .orElseGet(() -> hasText(fallbackUserId) ? fallbackUserId.trim() : null);
    }

    /**
     * 같은 의도 키로는 한 번만 접수한다 — 업무 이벤트({@code SmsRequestedEvent})의 키 경로.
     *
     * <p>결재 결과 알림처럼 영속 작업이 발행하는 요청은 그 작업이 완료 기록 전에 끊기면 다시 실행된다. 그때 같은 키가 실리므로
     * 헤더·수신자와 발송 작업을 새로 만들지 않고 처음 접수의 전송 번호를 돌려준다(백엔드 헌법 제10조 1항). 접수 규칙(본문 거절·
     * 수신자 해석)은 {@link #sendSms} 와 같다.
     */
    @Transactional
    public Long sendSmsOnce(UUID intentKey, String userId, @Valid SmsDto dto) {
        Objects.requireNonNull(intentKey, "intentKey");
        log.info("Keyed SMS dispatch requested");
        assertDeliverable(dto);
        DurableWork work = durableWork.enqueueOnce(intentKey, SmsDeliveryWorkHandler.TYPE, () -> {
            Map<String, String> recipients = resolveRecipients(dto);
            if (recipients.isEmpty()) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "수신자를 한 명 이상 지정해 주세요.");
            }
            return SmsDeliveryWorkHandler.payload(acceptBatch(dto, recipients), currentSenderEsntlId());
        });
        return SmsDeliveryWorkHandler.transmissionId(work);
    }

    /** 게이트웨이가 보낼 수 없는 본문은 접수하지 않는다 — 접수 뒤 수신자 전원이 실패로 끝나는 것보다 지금 알리는 편이 낫다. */
    private void assertDeliverable(SmsDto dto) {
        if (smsSender.rejectsSender(dto.getSndngTelno())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "등록된 발신번호로만 문자를 보낼 수 있습니다.");
        }
        if (smsSender.rejectsMessage(dto.getSndngCn())) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "연결된 문자 게이트웨이가 보낼 수 없는 내용입니다. 길이를 줄이거나 지원하지 않는 문자(이모지 등)를 빼 주세요.");
        }
    }

    private static String currentSenderEsntlId() {
        return SecurityUtil.getCurrentEsntlId().orElse(null);
    }

    /** 발송 헤더와 수신자 행(결과 P)을 저장한다. 발송 작업은 호출한 접수 경로가 같은 트랜잭션에 저장한다. */
    private Long acceptBatch(SmsDto dto, Map<String, String> recipients) {
        Sms sms = Sms.builder()
                .sndngTelno(dto.getSndngTelno())
                .sndngCn(dto.getSndngCn())
                .build();

        Sms savedSms = smsRepository.save(Objects.requireNonNull(sms));
        Long smsTrsmSn = Objects.requireNonNull(savedSms.getSmsTrsmSn(),
                "DB must generate SMS transmission serial number");

        if (!recipients.isEmpty()) {
            log.info("Registering {} recipients for SMS transmission serial number: {}",
                    recipients.size(), smsTrsmSn);
            for (Map.Entry<String, String> recipient : recipients.entrySet()) {
                SmsRecptn recptn = SmsRecptn.builder()
                        .smsTrsmSn(smsTrsmSn)
                        .rcptnTelno(recipient.getKey())
                        .rcvrId(recipient.getValue())
                        .rsltCd("P") // Pending
                        .build();
                smsRecptnRepository.save(Objects.requireNonNull(recptn));
            }
        }
        return smsTrsmSn;
    }

    /**
     * 수신 번호와 그 수신자를 확정한다(값은 사용자를 골랐을 때의 esntlId) — 요청 순서 보존, 같은 번호는 한 번만(수신자 PK 가 (전송번호, 수신번호)다).
     *
     * <p>수신자는 번호 직접 입력({@code rcptnTelno}) 또는 사용자({@code esntlId}) 중
     * 하나다. 사용자는 코어 {@link UserContactService} 로 휴대전화 번호를 해석하고, 등록 번호가 없는 사용자가
     * 하나라도 있으면 <b>이름을 밝히고 전체를 거부</b>한다 — 일부만 접수된 발송이 가장 나쁜 결과다.
     */
    private Map<String, String> resolveRecipients(SmsDto dto) {
        List<SmsRecptnDto> recipients = dto.getRecipients() == null ? List.of() : dto.getRecipients();
        List<String> esntlIds = collectUserRecipientIds(recipients);
        Map<String, UserContactService.UserContact> contacts = resolveUserContacts(esntlIds);

        Map<String, String> receivers = new LinkedHashMap<>();
        for (SmsRecptnDto recipient : recipients) {
            if (hasText(recipient.getEsntlId())) {
                // 번호가 없는 사용자는 위에서 모두 거부했다 — 여기의 연락처는 늘 번호가 있다.
                String esntlId = recipient.getEsntlId().trim();
                UserContactService.UserContact contact = contacts.get(esntlId);
                addReceiver(receivers, SmsRecipientNumber.requireValid(contact.mblTelno()), esntlId);
            } else {
                addReceiver(receivers, SmsRecipientNumber.requireValid(recipient.getRcptnTelno()), null);
            }
        }
        return receivers;
    }

    private static List<String> collectUserRecipientIds(List<SmsRecptnDto> recipients) {
        List<String> esntlIds = new ArrayList<>();
        for (SmsRecptnDto recipient : recipients) {
            boolean hasUser = hasText(recipient.getEsntlId());
            boolean hasNumber = hasText(recipient.getRcptnTelno());
            if (hasUser == hasNumber) {
                throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                        "수신자는 사용자 또는 수신 번호 중 하나로 지정해야 합니다.");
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

        // 번호가 없는 수신자를 한 번에 모두 알린다(부서 전체를 담았을 때 한 명씩 빼며 다시 보내지 않게). 발송은 전체를
        //   거부한다(부분 발송 금지).
        List<String> missing = new ArrayList<>();
        for (String esntlId : esntlIds) {
            UserContactService.UserContact contact = contacts.get(esntlId);
            if (contact == null || contact.mblTelno() == null) {
                missing.add(contact == null || !hasText(contact.userNm()) ? esntlId : contact.userNm().trim());
            }
        }
        if (missing.size() == 1) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "'" + missing.getFirst() + "' 님은 등록된 휴대전화 번호가 없어 문자를 보낼 수 없습니다.");
        }
        if (missing.size() > 1) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE,
                    "등록된 휴대전화 번호가 없는 수신자가 " + missing.size() + "명 있어 문자를 보낼 수 없습니다: "
                            + String.join(", ", missing) + ". 이 수신자를 빼고 다시 보내 주세요.");
        }
        return contacts;
    }

    /** 한 번호에 다른 수신자가 겹치면 한 사람으로 특정할 수 없어 수신자를 비운다(감사 기록에 다른 사람을 남기지 않는다). */
    private static void addReceiver(Map<String, String> receivers, String number, String esntlId) {
        if (!receivers.containsKey(number)) {
            receivers.put(number, esntlId);
        } else if (!Objects.equals(receivers.get(number), esntlId)) {
            receivers.put(number, null);
        }
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    public List<SmsRecptnResponseDto> getSmsRecipients(Long smsTrsmSn) {
        Sms sms = smsRepository.findById(Objects.requireNonNull(smsTrsmSn))
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        boolean sender = isSender(sms);
        return smsRecptnRepository.findByIdSmsTrsmSn(smsTrsmSn).stream()
                .map(smsRecptnMapper::toDto)
                .map(dto -> SmsRecptnResponseDto.from(dto, sender))
                .collect(Collectors.toList());
    }
}
