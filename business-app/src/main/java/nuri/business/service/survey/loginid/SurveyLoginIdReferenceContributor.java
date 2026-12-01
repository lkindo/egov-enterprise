package nuri.business.service.survey.loginid;

import nuri.foundation.core.user.LoginIdReferenceContributor;
import org.springframework.stereotype.Component;

import java.util.Collection;
import java.util.List;

/**
 * 투표 참여 여부는 참여자 {@code frst_rgtr_id}(로그인 ID)로 판정한다 — 이미 참여했으면 다시 투표하지 못하고 화면이
 * '참여함' 으로 보인다({@code OnlinePollService}). 설문 응답({@code tb_srvy_rslt})도 같다: 제출 중복 검사, 응답 여부
 * 표시, 진행 중 결과 공개가 응답자 로그인 ID 로 판정한다({@code SurveyResultService}, {@code SurveyService}). 응답
 * 취소만 계정 생성 시각을 대조하므로, 등록하지 않으면 지워진 계정의 로그인 ID 를 받은 새 계정이 '이미 응답' 으로 막히고
 * 진행 중 결과를 미리 본다.
 */
@Component
public class SurveyLoginIdReferenceContributor implements LoginIdReferenceContributor {

    @Override
    public Collection<Reference> loginIdReferences() {
        return List.of(
                new Reference("tb_onln_poll_rslt", "frst_rgtr_id"),
                new Reference("tb_srvy_rslt", "frst_rgtr_id"));
    }
}
