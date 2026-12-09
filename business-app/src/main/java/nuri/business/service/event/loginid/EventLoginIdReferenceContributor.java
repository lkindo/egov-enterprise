package nuri.business.service.event.loginid;

import nuri.foundation.core.user.LoginIdReferenceContributor;
import org.springframework.stereotype.Component;

import java.util.Collection;
import java.util.List;

/**
 * 행사와 외부인사의 수정·삭제는 등록자 {@code frst_rgtr_id}(로그인 ID)로 판정한다({@code EventInfoService}·
 * {@code ExternalHrService}). 같은 로그인 ID 를 새 계정에 주면 그 계정이 지워진 계정의 행사·외부인사를 고치고 지울 수 있게 된다.
 */
@Component
public class EventLoginIdReferenceContributor implements LoginIdReferenceContributor {

    @Override
    public Collection<Reference> loginIdReferences() {
        return List.of(
                new Reference("tb_event_info", "frst_rgtr_id"),
                new Reference("tb_extrl_hr_info", "frst_rgtr_id"));
    }
}
