package nuri.business.service.system.user;

import nuri.business.domain.user.dto.UserAbsenceDto;
import java.util.List;

public interface UserAbsenceService {
    List<UserAbsenceDto> getAbsences();
    List<UserAbsenceDto> getAbsences(List<String> userIds);
    UserAbsenceDto getAbsence(String emplyrId);
    void updateAbsence(String emplyrId, UserAbsenceDto dto);
}
