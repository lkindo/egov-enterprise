package nuri.business.service.notification;

import java.util.HashSet;
import java.util.List;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import nuri.business.domain.notification.NotificationSetting;
import nuri.business.domain.notification.NotificationSettingId;
import nuri.business.domain.notification.NotificationSettingRepository;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.service.notification.dto.NotificationSettingGroupDto;
import nuri.business.service.notification.dto.NotificationSettingItemDto;
import nuri.business.service.notification.dto.NotificationSettingRequest;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.notification.NotificationTopic;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 본인이 종류별로 알림을 받을지 정한다. 대상은 언제나 로그인한 사람이다(STRICT_SELF). */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class NotificationSettingService {

    private final NotificationSettingRepository settingRepository;
    private final NotificationTopics topics;
    private final UserRepository userRepository;

    /** 이 구성에 등록된 모든 종류와 내가 받는지. 끌 수 없는 종류는 저장된 값과 상관없이 받는다. */
    public List<NotificationSettingGroupDto> getSettings(String userId) {
        Set<String> declined = new HashSet<>(settingRepository.findDeclinedCodes(userId));
        return topics.providers().stream()
                .map(provider -> new NotificationSettingGroupDto(provider.category(), provider.categoryName(),
                        provider.topics().stream()
                                .map(topic -> new NotificationSettingItemDto(topic.code(), topic.name(), topic.description(),
                                        topic.declinable(), !topic.declinable() || !declined.contains(topic.code())))
                                .toList()))
                .toList();
    }

    /**
     * 한 종류를 받을지 바꾼다. 내 사용자 행을 먼저 잠근다 — 두 화면에서 처음 끄는 요청이 겹치거나 계정 삭제와 겹쳐도 기본키·외래키
     * 위반으로 실패하지 않는다.
     */
    @Transactional
    public void change(String userId, NotificationSettingRequest request) {
        NotificationTopic topic = topics.find(request.getNotiSeCd())
                .orElseThrow(() -> new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "모르는 알림 종류입니다. 화면을 새로고침해 주세요."));
        boolean received = Boolean.TRUE.equals(request.getReceived());
        if (!topic.declinable() && !received) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "'" + topic.name() + "' 알림은 끌 수 없습니다.");
        }
        userRepository.findByEsntlIdForUpdate(userId)
                .orElseThrow(() -> new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND));
        NotificationSetting setting = settingRepository.findById(new NotificationSettingId(userId, topic.code()))
                .orElseGet(() -> NotificationSetting.of(userId, topic.code()));
        setting.receive(received);
        settingRepository.save(setting);
    }

    /**
     * 받는 사람이 이 종류를 껐는가. 끌 수 있는지는 등록된 종류로 본다 — 등록에서 빠진 종류는 설정 화면에 없어 다시 켤 수 없으므로, 전에 끈
     * 기록이 남아 있어도 보낸다. 업무 트랜잭션 안에서 부르므로 잠그지 않는다 — 업무마다 정한 사용자·업무 행의 잠금 순서에 새 잠금이
     * 끼면 서로 기다린다.
     */
    public boolean declines(String receiverEsntlId, NotificationTopic topic) {
        return topics.find(topic.code()).filter(NotificationTopic::declinable).isPresent() && settingRepository.findById(new NotificationSettingId(receiverEsntlId, topic.code()))
                .filter(setting -> "Y".equals(setting.getRcptnRjtYn())).isPresent();
    }
}
