package nuri.foundation.security.iam;

import java.util.Collection;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class CustomUserDetailsService implements UserDetailsService {

    private final UserAuthPort userAuthPort;

    @Override
    @Transactional(readOnly = true)
    public UserDetails loadUserByUsername(String username)
            throws UsernameNotFoundException {
        UserDetails userDetails = userAuthPort.loadUserByUsername(username);
        if (userDetails == null) {
            throw new UsernameNotFoundException("User not found: " + username);
        }
        return userDetails;
    }

    @Transactional(readOnly = true)
    public Map<String, UserDetails> loadUsersByUsernames(Collection<String> usernames) {
        if (usernames == null || usernames.isEmpty()) {
            return Map.of();
        }
        return userAuthPort.loadUsersByUsernames(usernames);
    }
}
