package nuri.config.websocket;

import java.security.Principal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;

import nuri.foundation.security.iam.CustomUserDetailsService;
import nuri.foundation.security.jwt.JwtTokenProvider;
import nuri.foundation.security.mfa.MfaSessionEvidence;
import nuri.foundation.security.service.CustomUserDetails;
import org.jspecify.annotations.Nullable;
import org.springframework.context.event.EventListener;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.SimpMessageType;
import org.springframework.messaging.simp.stomp.StompCommand;
import org.springframework.messaging.simp.stomp.StompHeaderAccessor;
import org.springframework.messaging.support.ChannelInterceptor;
import org.springframework.messaging.support.MessageBuilder;
import org.springframework.messaging.support.MessageHeaderAccessor;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.authentication.AccountStatusUserDetailsChecker;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.messaging.SessionDisconnectEvent;

/**
 * STOMP 클라이언트 인바운드 경계.
 *
 * <p>HTTP 핸드셰이크 인증만으로는 충분하지 않다. 인증된 클라이언트도 broker destination 문자열을
 * 임의로 제시할 수 있으므로, 개인 큐 우회({@code /user/{victim}/...}), 공용 알림 topic, broker 직접
 * SEND를 모두 기본 거부한다. 서버가 발행하는 메시지는 client inbound 채널을 지나지 않는다.
 */
@Component
public class WebSocketAuthorizationInterceptor implements ChannelInterceptor {

    private static final Map<String, String> SUBSCRIPTION_PERMISSIONS = Map.of(
            "/user/queue/notifications", "NOTI_READ",
            "/topic/dashboard/stats", "DASHBOARD_READ");

    private static final int BROADCAST_PRELOAD_CHUNK_SIZE = 500;
    private static final ThreadLocal<Map<String, CachedSubject>> BROADCAST_CACHE = new ThreadLocal<>();
    private static final AccountStatusUserDetailsChecker ACCOUNT_STATUS_CHECKER = new AccountStatusUserDetailsChecker();

    private final UserDetailsService userDetailsService;
    private final Map<String, SessionAuthorization> sessions = new ConcurrentHashMap<>();
    private final Map<String, WebSocketSession> transports = new ConcurrentHashMap<>();

    public WebSocketAuthorizationInterceptor(UserDetailsService userDetailsService) {
        this.userDetailsService = userDetailsService;
    }

    /**
     * 브로드캐스트 fan-out 동안 동일 주체의 사용자·권한 조회 결과를 현재 스레드 범위로 공유한다.
     *
     * <p>{@code SimpleBrokerMessageHandler} 는 브로드캐스트 수신자마다 아웃바운드 채널의
     * {@code preSend} 를 동기 순회하므로, 한 번의 브로드캐스트 안에서 동일 사용자 세션 여러 개나
     * 반복 발행이 DB 조회를 N번 중복 수행하지 않도록 요청 단위 스코프를 둔다(세션 수명 캐시 아님).
     */
    public void runWithBroadcastCache(Runnable action) {
        runWithBroadcastCache(null, action);
    }

    /**
     * 브로드캐스트 목적지 구독자들의 현재 권한 정보를 청크 단위로 일괄 선조회해 현재 스레드 범위에만 둔다.
     * 브로드캐스트 간 캐시는 없으며, 개별 계정 오류·회수는 다른 수신자에게 전파하지 않고 해당 세션만 거부한다.
     */
    public void runWithBroadcastCache(@Nullable String destination, Runnable action) {
        Objects.requireNonNull(action, "action must not be null");
        if (BROADCAST_CACHE.get() != null) {
            action.run();
            return;
        }
        Map<String, CachedSubject> cache = new HashMap<>();
        if (destination != null && userDetailsService instanceof CustomUserDetailsService batchService) {
            preloadDestinationSubjects(destination, batchService, cache);
        }
        BROADCAST_CACHE.set(cache);
        try {
            action.run();
        } finally {
            BROADCAST_CACHE.remove();
        }
    }

    private void preloadDestinationSubjects(
            String destination, CustomUserDetailsService batchService, Map<String, CachedSubject> cache) {
        LinkedHashSet<String> subjects = new LinkedHashSet<>();
        for (SessionAuthorization session : sessions.values()) {
            boolean subscribed = session.subscriptions().values().stream()
                    .anyMatch(subscription -> destination.equals(subscription.destination()));
            if (subscribed) {
                subjects.add(session.subject());
            }
        }
        if (subjects.isEmpty()) {
            return;
        }
        List<String> allSubjects = new ArrayList<>(subjects);
        for (int start = 0; start < allSubjects.size(); start += BROADCAST_PRELOAD_CHUNK_SIZE) {
            List<String> chunk = allSubjects.subList(start, Math.min(allSubjects.size(), start + BROADCAST_PRELOAD_CHUNK_SIZE));
            Map<String, ? extends org.springframework.security.core.userdetails.UserDetails> loaded;
            try {
                loaded = batchService.loadUsersByUsernames(chunk);
            } catch (RuntimeException batchFailure) {
                // 일괄 조회 자체가 실패하면 캐시를 채우지 않아 개별 수신 경로가 fail-closed 로 해당 세션을 닫는다.
                return;
            }
            for (String subject : chunk) {
                try {
                    CustomUserDetails valid = validateLoadedSubject(subject, loaded == null ? null : loaded.get(subject));
                    cache.put(subject, new CachedSubject(valid, null));
                } catch (RuntimeException failure) {
                    cache.put(subject, new CachedSubject(null, failure));
                }
            }
        }
    }

    @Override
    public Message<?> preSend(Message<?> message, MessageChannel channel) {
        StompHeaderAccessor original = MessageHeaderAccessor.getAccessor(message, StompHeaderAccessor.class);
        // Spring keeps its session-principal update callback on the accessor, outside the header map.
        // Preserve that callback when the inbound accessor is mutable; wrap only immutable test/messages.
        StompHeaderAccessor accessor = original != null && original.isMutable()
                ? original : StompHeaderAccessor.wrap(message);
        StompCommand command = accessor.getCommand();

        // STOMP heartbeat는 command/destination이 없고 상태를 바꾸거나 데이터를 읽지 않는다.
        if (command == null) {
            return message;
        }

        String sessionId = accessor.getSessionId();
        if (sessionId == null || sessionId.isBlank()) {
            throw new AccessDeniedException("WebSocket session is required");
        }
        if (command == StompCommand.DISCONNECT) {
            closeSession(sessionId, CloseStatus.NORMAL);
            return message;
        }
        Authentication authentication = authenticated(accessor.getUser());
        if (authentication == null) {
            closeRevokedSession(sessionId);
            throw new AccessDeniedException("Authenticated WebSocket principal required");
        }
        if (command == StompCommand.CONNECT) {
            return handleConnect(accessor, message, sessionId, authentication);
        }

        // HTTP 인증 당시 principal이나 연결 시점의 permission을 계속 신뢰하지 않는다.
        CurrentSession current = requireUnchangedAuthorization(sessionId);
        return switch (command) {
            case ACK, NACK -> message;
            case UNSUBSCRIBE -> {
                current.connected().subscriptions().remove(requireSubscriptionId(accessor.getSubscriptionId()));
                yield message;
            }
            case SUBSCRIBE -> authorizeSubscription(accessor, current, message);
            // 클라이언트의 broker/app 직접 SEND는 전부 거부한다.
            default -> throw new AccessDeniedException("STOMP command is not allowed: " + command);
        };
    }

    private Message<?> handleConnect(
            StompHeaderAccessor accessor, Message<?> message, String sessionId, Authentication authentication) {
        try {
            CustomUserDetails current = loadCurrent(authentication.getName());
            CustomUserDetails handshake = (CustomUserDetails) authentication.getPrincipal();
            MfaSessionEvidence evidence = authentication.getDetails() instanceof MfaSessionEvidence signed ? signed : null;
            assertSessionValid(handshake.getCredentialsChangedAt(), handshake.getLastLogoutAt(),
                    handshake.getSessionCycle(), evidence, current);
            var connected = new SessionAuthorization(current.getUsername(), current.getAuthorizationVersion(),
                    current.getCredentialsChangedAt(), current.getLastLogoutAt(), current.getSessionCycle(), evidence,
                    new ConcurrentHashMap<>());
            if (sessions.putIfAbsent(sessionId, connected) != null) {
                throw new AccessDeniedException("WebSocket session is already connected");
            }
            var canonical = new UsernamePasswordAuthenticationToken(current, null, current.getAuthorities());
            canonical.setDetails(evidence);
            accessor.setUser(canonical);
            return MessageBuilder.createMessage(message.getPayload(), accessor.getMessageHeaders());
        } catch (RuntimeException denied) {
            closeRevokedSession(sessionId);
            throw denied;
        }
    }

    /** 서버에서 보내는 개인 알림·topic 데이터도 수신 세션별 현재 권한을 확인한다. */
    public ChannelInterceptor outboundInterceptor() {
        return new ChannelInterceptor() {
            @Override
            public Message<?> preSend(Message<?> message, MessageChannel channel) {
                return authorizeOutboundMessage(message);
            }
        };
    }

    private Message<?> authorizeOutboundMessage(Message<?> message) {
        if (SimpMessageHeaderAccessor.getMessageType(message.getHeaders()) != SimpMessageType.MESSAGE) {
            return message;
        }
        String sessionId = SimpMessageHeaderAccessor.getSessionId(message.getHeaders());
        try {
            CurrentSession current = requireUnchangedAuthorization(sessionId);
            String subscriptionId = requireSubscriptionId(SimpMessageHeaderAccessor.getSubscriptionId(message.getHeaders()));
            Subscription subscription = current.connected().subscriptions().get(subscriptionId);
            if (subscription == null || !subscription.destination().equals(SimpMessageHeaderAccessor.getDestination(message.getHeaders()))
                    || !current.principal().getPermissions().contains(subscription.permission())) {
                throw new AccessDeniedException("Current WebSocket subscription permission required");
            }
            return message;
        } catch (RuntimeException denied) {
            // 한 수신자의 회수/저장소 장애가 다른 수신자에게 보내는 publish를 실패시키지 않는다.
            // 메시지는 전달하지 않고 해당 연결을 종료한다. 재연결은 현재 권한으로 다시 인증한다.
            closeRevokedSession(sessionId);
            return null;
        }
    }

    public void trackTransport(WebSocketSession session) {
        transports.put(session.getId(), session);
    }

    public void forgetSession(String sessionId) {
        if (sessionId != null) {
            sessions.remove(sessionId);
            transports.remove(sessionId);
        }
    }

    @EventListener
    public void onDisconnect(SessionDisconnectEvent event) {
        forgetSession(event.getSessionId());
    }

    private CurrentSession requireUnchangedAuthorization(String sessionId) {
        try {
            SessionAuthorization connected = sessionId == null ? null : sessions.get(sessionId);
            if (connected == null) {
                throw new AccessDeniedException("Authenticated WebSocket session required");
            }
            CustomUserDetails current = loadCurrent(connected.subject());
            if (!connected.version().equals(current.getAuthorizationVersion())) {
                throw new AccessDeniedException("WebSocket authorization changed; reconnect required");
            }
            assertSessionValid(connected.credentialsChangedAt(), connected.lastLogoutAt(),
                    connected.sessionCycle(), connected.mfaEvidence(), current);
            return new CurrentSession(connected, current);
        } catch (RuntimeException denied) {
            closeRevokedSession(sessionId);
            throw denied;
        }
    }

    private static void assertSessionValid(
            Instant credentialsChangedAt, Instant lastLogoutAt, Integer sessionCycle,
            MfaSessionEvidence mfaEvidence, CustomUserDetails current) {
        if (!Objects.equals(credentialsChangedAt, current.getCredentialsChangedAt())) {
            throw new AccessDeniedException("WebSocket credentials changed; authenticate again");
        }
        // 로그아웃 뒤의 연결은 받지 않는다 — 핸드셰이크와 지금 사이에 로그아웃했으면 그 토큰은 끝났다.
        if (!Objects.equals(lastLogoutAt, current.getLastLogoutAt())) {
            throw new AccessDeniedException("WebSocket session ended by logout; authenticate again");
        }
        // [V2_153] 연결 뒤 세션이 끊겼으면(비밀번호 변경·잠금·권한 그룹 회수·강제 로그아웃) 다음 프레임에서 연결을 끊는다.
        if (!Objects.equals(sessionCycle, current.getSessionCycle())) {
            throw new AccessDeniedException("WebSocket session was revoked; authenticate again");
        }
        JwtTokenProvider.assertMfaSession(current, mfaEvidence);
    }

    private CustomUserDetails loadCurrent(String subject) {
        Map<String, CachedSubject> cache = BROADCAST_CACHE.get();
        if (cache == null) {
            return loadCurrentUncached(subject);
        }
        CachedSubject cached = cache.get(subject);
        if (cached == null) {
            try {
                cached = new CachedSubject(loadCurrentUncached(subject), null);
            } catch (RuntimeException failure) {
                cached = new CachedSubject(null, failure);
            }
            cache.put(subject, cached);
        }
        if (cached.failure() != null) {
            throw cached.failure();
        }
        return cached.user();
    }

    private CustomUserDetails loadCurrentUncached(String subject) {
        return validateLoadedSubject(subject, userDetailsService.loadUserByUsername(subject));
    }

    private static CustomUserDetails validateLoadedSubject(
            String subject, @Nullable UserDetails loaded) {
        if (!(loaded instanceof CustomUserDetails current)
                || subject == null || !subject.equals(current.getUsername())
                || current.getAuthorizationVersion() == null || current.getAuthorizationVersion().isBlank()) {
            throw new AccessDeniedException("Current WebSocket authorization is unavailable");
        }
        ACCOUNT_STATUS_CHECKER.check(current);
        if (current.isPasswordChangeRequired()) {
            throw new AccessDeniedException("Password change is required before using WebSocket");
        }
        return current;
    }

    private void closeRevokedSession(String sessionId) {
        closeSession(sessionId, CloseStatus.POLICY_VIOLATION);
    }

    private void closeSession(String sessionId, CloseStatus status) {
        if (sessionId == null) {
            return;
        }
        sessions.remove(sessionId);
        WebSocketSession transport = transports.remove(sessionId);
        if (transport != null) {
            try {
                transport.close(status);
            } catch (java.io.IOException ignored) {
                // 전송 연결이 먼저 닫혀도 session grant는 위에서 이미 제거됐다.
            }
        }
    }

    private record SessionAuthorization(String subject, String version, Instant credentialsChangedAt, Instant lastLogoutAt,
            Integer sessionCycle, MfaSessionEvidence mfaEvidence,
            Map<String, Subscription> subscriptions) {}
    private record CurrentSession(SessionAuthorization connected, CustomUserDetails principal) {}
    private record Subscription(String destination, String permission) {}
    private record CachedSubject(CustomUserDetails user, RuntimeException failure) {}

    private static Message<?> authorizeSubscription(StompHeaderAccessor accessor, CurrentSession current, Message<?> message) {
        String destination = accessor.getDestination();
        String permission = destination == null ? null : SUBSCRIPTION_PERMISSIONS.get(destination);
        if (permission == null || !current.principal().getPermissions().contains(permission)) {
            throw new AccessDeniedException("STOMP subscription permission is not allowed");
        }
        String subscriptionId = requireSubscriptionId(accessor.getSubscriptionId());
        // Spring DefaultUserDestinationResolver binds private queues to this exact session.
        // Its real broker/resolver contract is exercised by WebSocketAuthorizationInterceptorTest.
        String physicalDestination = "/user/queue/notifications".equals(destination)
                ? "/queue/notifications-user" + accessor.getSessionId() : destination;
        if (current.connected().subscriptions().putIfAbsent(subscriptionId, new Subscription(physicalDestination, permission)) != null) {
            throw new AccessDeniedException("STOMP subscription ID is already registered");
        }
        return message;
    }

    private static String requireSubscriptionId(String subscriptionId) {
        if (subscriptionId == null || subscriptionId.isBlank()) throw new AccessDeniedException("STOMP subscription ID is required");
        return subscriptionId;
    }

    private static Authentication authenticated(Principal principal) {
        if (!(principal instanceof Authentication authentication)
                || !authentication.isAuthenticated()
                || authentication instanceof AnonymousAuthenticationToken
                || !(authentication.getPrincipal() instanceof CustomUserDetails current)
                || !current.isEnabled() || !current.isAccountNonLocked()) {
            return null;
        }
        return authentication;
    }
}
