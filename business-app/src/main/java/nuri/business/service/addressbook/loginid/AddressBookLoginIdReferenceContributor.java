package nuri.business.service.addressbook.loginid;

import nuri.foundation.core.user.LoginIdReferenceContributor;
import org.springframework.stereotype.Component;

import java.util.Collection;
import java.util.List;

/**
 * 주소록의 열람·수정·삭제는 등록자 {@code frst_rgtr_id}(로그인 ID)로 판정한다({@code AddressBookService}). 사용자를 지울
 * 때 그 사람의 주소록은 함께 파기하지만, 그 이전 정책으로 작성자({@code wrter_id})만 시스템 계정으로 넘어간 주소록은
 * 등록자 컬럼이 그대로 남아 있어 이 등록이 계속 필요하다.
 */
@Component
public class AddressBookLoginIdReferenceContributor implements LoginIdReferenceContributor {

    @Override
    public Collection<Reference> loginIdReferences() {
        return List.of(new Reference("tb_adbk_manage", "frst_rgtr_id"));
    }
}
