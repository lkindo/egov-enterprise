package nuri.foundation.security.iam;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.security.core.userdetails.UserDetails;

/**
 * 프레임워크 보안 모듈이 특정 사용자 엔티티 결합을 피하기 위한 포트 인터페이스 (DIP)
 */
public interface UserAuthPort {
    /** 검증한 내부 사용자 식별자(JWT subject)를 해석한다. 입력 로그인 ID와 혼합 조회하지 않는다. */
    UserDetails loadUserByUsername(String username);

    /** 브로드캐스트 권한 재검증 등에서 여러 내부 식별자를 일괄 조회한다. */
    default Map<String, UserDetails> loadUsersByUsernames(Collection<String> usernames) {
        if (usernames == null || usernames.isEmpty()) {
            return Map.of();
        }
        Map<String, UserDetails> result = new LinkedHashMap<>();
        for (String username : usernames) {
            if (username != null && !result.containsKey(username)) {
                UserDetails details = loadUserByUsername(username);
                if (details != null) {
                    result.put(username, details);
                }
            }
        }
        return result;
    }
}
