package nuri.business.service.community;

import nuri.business.domain.community.Community;
import nuri.business.domain.community.CommunityRepository;
import nuri.business.domain.community.QCommunity;
import nuri.business.domain.community.QCommunityUser;
import nuri.business.domain.community.CommunityMemberStatus;
import nuri.business.domain.user.repository.UserRepository;
import nuri.business.security.util.SecurityUtil;
import nuri.business.service.community.dto.CommunityDto;
import nuri.business.service.community.dto.CommunityMemberDto;
import nuri.business.service.community.dto.CommunityMembershipDto;
import nuri.business.service.community.dto.CommunityOperatorRequests;
import nuri.business.service.community.dto.CommunityTemplateOptionsDto;
import nuri.business.domain.community.CommunityUser;
import nuri.business.domain.community.CommunityUserRepository;
import nuri.business.domain.community.CommunityUserId;
import com.querydsl.core.BooleanBuilder;
import com.querydsl.jpa.JPAExpressions;
import com.querydsl.jpa.impl.JPAQueryFactory;
import lombok.RequiredArgsConstructor;
import nuri.foundation.core.exception.BusinessException;
import nuri.foundation.core.exception.CommonErrorCode;
import nuri.foundation.core.util.EntityVersions;
import org.jspecify.annotations.NonNull;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class CommunityService {

    private static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");

    private final CommunityRepository communityRepository;
    private final CommunityUserRepository communityUserRepository;
    private final JPAQueryFactory queryFactory;
    /**
     * 회원 목록의 이름 해석용 — app→core 결합 +1(community → user).
     * {@code tb_cmnty_user_map.user_id} 는 esntlId 라 화면이 이름을 알 수 없고, 사용자 검색 응답은 개인정보를
     * 의도적으로 빼므로 해석은 코어 사용자 도메인만 할 수 있다. 이름만 싣고 연락처는
     * 내보내지 않는다(H3).
     */
    private final UserRepository userRepository;
    /**
     * 템플릿은 커뮤니티의 선택 연동이다. 템플릿 기능이 빠진 구성에는 구현이 없으므로 선택 주입으로 받고,
     * 구현이 없으면 새 템플릿 지정을 거부한다(fail-closed). 기존 값을 그대로 두는 수정과 템플릿 없음은 구현 없이 통과한다.
     */
    private final ObjectProvider<nuri.foundation.core.template.TemplateAssignmentPolicy> templateAssignmentPolicy;

    /** 가입 신청은 승인 권한자에게, 결과는 신청자에게 알린다(커밋 뒤). */
    private final ApplicationEventPublisher eventPublisher;

    /** 가입 신청을 알릴 승인 권한자 수의 상한 — 권한 그룹이 넓어도 알림이 폭주하지 않게 한다. */
    private static final int MAX_APPROVER_NOTICES = 20;
    private static final String COMMUNITY_MANAGE_ROUTE = "/admin/help?tab=COMMUNITY";

    /**
     * 관리자용 커뮤니티 목록 — 사용 중지(useYn='N')된 것까지 <b>전부</b> 보여 준다.
     * 중지된 커뮤니티를 되살리거나 정리하려면 관리자가 볼 수 있어야 한다.
     */
    public Page<CommunityDto> getCommunityList(String searchCnd, String searchWrd,
            @NonNull Pageable pageable) {
        Page<CommunityDto> page = searchCommunities(searchCnd, searchWrd, pageable, false);
        // 관리 목록에 승인 대기 가입 신청 수를 싣는다. 한 페이지를 한 번의 집계로 채우고, 신청이 없으면 0 이다.
        List<Long> cmntySns = page.getContent().stream().map(CommunityDto::getCmntySn)
                .filter(Objects::nonNull).toList();
        Map<Long, Long> pending = new HashMap<>();
        if (!cmntySns.isEmpty()) {
            communityUserRepository.countByStatusForCommunities(CommunityMemberStatus.REQUESTED.code(), cmntySns)
                    .forEach(row -> pending.put(row.getCmntySn(), row.getCnt()));
        }
        page.getContent().forEach(dto -> dto.setPendingMemberCount(pending.getOrDefault(dto.getCmntySn(), 0L)));
        return page;
    }

    /**
     * 일반 사용자용 커뮤니티 목록 — 사용 중(useYn='Y')인 것만. 관리자가 '삭제'(논리 삭제, useYn='N')한 커뮤니티가 사용자 목록에
     * 남지 않게 하며, 포틀릿용 목록({@link #getCommunityListPortlet})과 같은 규칙이다. 관리자 목록과 한 메서드에 필터를 넣지 않은
     * 것은 관리자 목록의 의미(전체)를 보존하기 위해서다(H3).
     */
    public Page<CommunityDto> getActiveCommunityList(String searchCnd, String searchWrd,
            @NonNull Pageable pageable) {
        return getActiveCommunityList(searchCnd, searchWrd, false, pageable);
    }

    /**
     * 일반 사용자용 목록에 '내가 가입한 커뮤니티만' 조건을 더한다(GAP-CMTY-001). 가입은 승인된 회원({@code P})만이며
     * 신청(A)·탈퇴(W)는 빠진다. 신원 축은 esntlId 다 — loginId 로 대조하면 조용히 0건이 된다. 인증 주체가 없으면 빈 목록이다.
     */
    public Page<CommunityDto> getActiveCommunityList(String searchCnd, String searchWrd, boolean joinedOnly,
            @NonNull Pageable pageable) {
        return getActiveCommunityList(searchCnd, searchWrd, joinedOnly, false, pageable);
    }

    /**
     * 일반 사용자용 목록에 가입(joinedOnly)·관리 중(managedOnly) 서버 필터를 더한다.
     * 가입은 승인 회원(P), 관리 중은 개설자(frstRgtrId) 또는 승인 운영자(P + mngrYn='Y') 기준이며
     * 미인증 주체는 질의 없이 빈 페이지를 돌려준다(fail-closed).
     */
    public Page<CommunityDto> getActiveCommunityList(String searchCnd, String searchWrd, boolean joinedOnly,
            boolean managedOnly, @NonNull Pageable pageable) {
        String joinedEsntlId = null;
        if (joinedOnly) {
            joinedEsntlId = SecurityUtil.getCurrentEsntlId().orElse(null);
            if (joinedEsntlId == null) {
                return new PageImpl<>(List.of(), pageable, 0);
            }
        }
        String managedLoginId = null;
        String managedEsntlId = null;
        if (managedOnly) {
            managedLoginId = SecurityUtil.getCurrentLoginId().orElse(null);
            managedEsntlId = SecurityUtil.getCurrentEsntlId().orElse(null);
            if (managedLoginId == null && managedEsntlId == null) {
                return new PageImpl<>(List.of(), pageable, 0);
            }
        }
        return searchCommunities(searchCnd, searchWrd, pageable, true, joinedEsntlId, managedOnly, managedLoginId, managedEsntlId);
    }

    private Page<CommunityDto> searchCommunities(String searchCnd, String searchWrd,
            Pageable pageable, boolean activeOnly) {
        return searchCommunities(searchCnd, searchWrd, pageable, activeOnly, null, false, null, null);
    }

    private Page<CommunityDto> searchCommunities(String searchCnd, String searchWrd,
            Pageable pageable, boolean activeOnly, String joinedEsntlId,
            boolean managedOnly, String managedLoginId, String managedEsntlId) {
        QCommunity qCommunity = QCommunity.community;
        BooleanBuilder builder = new BooleanBuilder();

        builder.and(qCommunity.regSeCd.eq("REGC01"));
        if (activeOnly) {
            builder.and(qCommunity.useYn.eq("Y"));
        }
        if (joinedEsntlId != null) {
            QCommunityUser membership = QCommunityUser.communityUser;
            builder.and(qCommunity.cmntySn.in(JPAExpressions.select(membership.id.cmntySn).from(membership)
                    .where(membership.id.userId.eq(joinedEsntlId),
                            membership.mbrSttsCd.eq(CommunityMemberStatus.APPROVED.code()))));
        }
        if (managedOnly) {
            BooleanBuilder managedPredicate = new BooleanBuilder();
            if (managedLoginId != null) {
                managedPredicate.or(qCommunity.frstRgtrId.eq(managedLoginId));
            }
            if (managedEsntlId != null) {
                // joined 서브쿼리와 동시 사용될 때 별칭이 겹치지 않도록 별도 Q 인스턴스를 쓴다.
                QCommunityUser operatorMembership = new QCommunityUser("operatorMembership");
                managedPredicate.or(qCommunity.cmntySn.in(JPAExpressions.select(operatorMembership.id.cmntySn)
                        .from(operatorMembership)
                        .where(operatorMembership.id.userId.eq(managedEsntlId),
                                operatorMembership.mbrSttsCd.eq(CommunityMemberStatus.APPROVED.code()),
                                operatorMembership.mngrYn.eq("Y"))));
            }
            builder.and(managedPredicate);
        }

        if (searchWrd != null && !searchWrd.isBlank()) {
            String likePattern = "%" + escapeLike(searchWrd.trim()) + "%";
            if ("1".equals(searchCnd)) {
                builder.and(qCommunity.cmntyIntroCn.likeIgnoreCase(likePattern, '!'));
            } else {
                builder.and(qCommunity.cmntyNm.likeIgnoreCase(likePattern, '!'));
            }
        }

        List<Community> content = queryFactory
                .selectFrom(qCommunity)
                .where(builder)
                .offset(pageable.getOffset())
                .limit(pageable.getPageSize())
                .orderBy(qCommunity.crtDt.desc(), qCommunity.cmntySn.desc())
                .fetch();

        long totalCount = Objects.requireNonNullElse(queryFactory
                .select(qCommunity.count())
                .from(qCommunity)
                .where(builder)
                .fetchOne(), 0L);

        return new PageImpl<>(
                Objects.requireNonNull(content.stream().map(this::toDto).collect(Collectors.toList())),
                Objects.requireNonNull(pageable), totalCount);
    }

    public CommunityDto getCommunity(Long cmntySn) {
        return communityRepository.findById(Objects.requireNonNull(cmntySn))
                .map(this::toDto)
                .orElseThrow(() -> communityNotFound(cmntySn));
    }

    /**
     * 일반 사용자용 커뮤니티 상세 — 사용 중(useYn='Y')이고 정식 등록(regSeCd='REGC01')인 것만. 사용자 경로가 무필터
     * {@link #getCommunity} 를 쓰면 cmntySn 을 직접 지정해 관리자가 '삭제' 한 커뮤니티를 열 수 있다.
     *
     * <p><b>{@link #getCommunity} 안에 필터를 넣지 않은 이유</b>는 목록({@link #getActiveCommunityList})과 같다(H3) — 관리자 상세
     * ({@code admin/.../CommunityApiController}) 도 같은 메서드를 쓰며, 관리자가 중지된 커뮤니티를
     * 되살리거나 정리하려면 그것을 열 수 있어야 한다.
     *
     * <p>없는 것과 감춰진 것을 구분하지 않고 둘 다 {@code RESOURCE_NOT_FOUND} 로 답한다 —
     * 존재 여부 자체가 정보가 되지 않게 하기 위해서다.
     */
    public CommunityDto getActiveCommunity(Long cmntySn) {
        return communityRepository.findById(Objects.requireNonNull(cmntySn))
                .filter(community -> "Y".equals(community.getUseYn()) && "REGC01".equals(community.getRegSeCd()))
                .map(this::toDto)
                .orElseThrow(() -> communityNotFound(cmntySn));
    }

    @Transactional
    public CommunityDto createCommunity(String userId, CommunityDto dto) {
        SecurityUtil.assertPermission("COMMUNITY_CREATE_ALL");
        String templateId = normalizeTemplateId(dto.getTmpltId());
        if (templateId != null) assertAssignableTemplate(templateId);
        Community community = Community.builder()
                .cmntyNm(dto.getCmntyNm())
                .cmntyIntroCn(dto.getCmntyIntroCn())
                .regSeCd("REGC01")
                .tmpltId(templateId)
                .useYn("Y")
                .build();
        Community saved = Objects.requireNonNull(communityRepository.save(Objects.requireNonNull(community)));
        // [GAP-CMTY-001] 개설자는 그 커뮤니티의 첫 운영자다 — 승인 회원(P)이면서 mngrYn='Y' 로 등록한다.
        //   신원 축은 esntlId(tb_cmnty_user_map.user_id → tb_user_info.esntl_id)다.
        SecurityUtil.getCurrentEsntlId().ifPresent(creator -> communityUserRepository.save(CommunityUser.builder()
                .id(new CommunityUserId(saved.getCmntySn(), creator))
                .mbrSttsCd(CommunityMemberStatus.APPROVED.code())
                .mngrYn("Y")
                .joinYmd(today())
                .useYn("Y")
                .build()));
        return toDto(saved);
    }

    @Transactional
    public void updateCommunity(String userId, CommunityDto dto) {
        SecurityUtil.assertPermission("COMMUNITY_UPDATE_ALL");
        Community community = communityRepository.findByIdForUpdate(Objects.requireNonNull(dto.getCmntySn()))
                .orElseThrow(() -> communityNotFound(dto.getCmntySn()));
        EntityVersions.assertCurrent(dto.getVersion(), community.getVersion());

        String templateId = normalizeTemplateId(dto.getTmpltId());
        // 기존 비활성·식별 불가 ID의 유지 정정은 허용한다. 새 선택만 활성 검증을 한다.
        if (templateId != null && !Objects.equals(templateId, community.getTmpltId())) {
            assertAssignableTemplate(templateId);
        }

        community.update(
                dto.getCmntyNm(),
                dto.getCmntyIntroCn(),
                templateId,
                dto.getUseYn());
    }

    @Transactional
    public void deleteCommunity(Long cmntySn, String userId, Integer version) {
        SecurityUtil.assertPermission("COMMUNITY_DELETE_ALL");
        Community community = communityRepository.findByIdForUpdate(Objects.requireNonNull(cmntySn))
                .orElseThrow(() -> communityNotFound(cmntySn));
        EntityVersions.assertCurrent(version, community.getVersion());
        community.delete();
    }

    private static final int PORTLET_COMMUNITY_LIMIT = 10;

    public List<CommunityDto> getCommunityListPortlet() {
        QCommunity qCommunity = QCommunity.community;
        return queryFactory
                .selectFrom(qCommunity)
                .where(qCommunity.regSeCd.eq("REGC01").and(qCommunity.useYn.eq("Y")))
                .orderBy(qCommunity.crtDt.desc(), qCommunity.cmntySn.desc())
                .limit(PORTLET_COMMUNITY_LIMIT)
                .fetch()
                .stream()
                .map(this::toDto)
                .collect(Collectors.toList());
    }

    private static String normalizeTemplateId(String templateId) {
        return templateId == null || templateId.isBlank() ? null : templateId;
    }

    /** 새로 지정하는 템플릿이 사용 중인지 템플릿 기능에 묻는다. 이 구성에 템플릿 기능이 없으면 지정할 수 없다. */
    private void assertAssignableTemplate(String templateId) {
        var policy = templateAssignmentPolicy.getIfAvailable();
        if (policy == null) {
            throw new BusinessException(CommonErrorCode.INVALID_INPUT_VALUE, "이 구성에는 템플릿 기능이 없어 템플릿을 지정할 수 없습니다.");
        }
        policy.assertActiveForAssignment(templateId);
    }

    /**
     * 관리 창의 템플릿 후보. 템플릿 기능이 없으면 {@code available=false} 와 빈 목록이다 — 화면은 템플릿 칸을
     * 그리지 않는다. 후보는 템플릿 기능이 템플릿 조회 권한을 다시 확인해 준다.
     */
    public CommunityTemplateOptionsDto getTemplateOptions() {
        var policy = templateAssignmentPolicy.getIfAvailable();
        if (policy == null) {
            return CommunityTemplateOptionsDto.unavailable();
        }
        return new CommunityTemplateOptionsDto(true, policy.assignableTemplates().stream()
                .map(template -> new CommunityTemplateOptionsDto.CommunityTemplateOptionDto(template.tmpltId(), template.tmpltNm()))
                .toList());
    }

    private CommunityDto toDto(Community community) {
        CommunityDto dto = CommunityDto.from(community);
        dto.setCreatedByMe(SecurityUtil.getCurrentLoginId()
                .filter(loginId -> loginId.equals(community.getFrstRgtrId())).isPresent());
        // 개설자라는 이유로 관리자 쓰기 권한을 부여하지 않는다. 현행 API의 명시 권한과 같다.
        dto.setEditable(SecurityUtil.hasPermission("COMMUNITY_UPDATE_ALL"));
        dto.setDeletable(SecurityUtil.hasPermission("COMMUNITY_DELETE_ALL"));
        return dto;
    }

    @Transactional
    public void joinCommunity(Long cmntySn, String userId) {
        // 정식 등록(REGC01)이 아닌 커뮤니티는 사용자 상세(getActiveCommunity)처럼 없는 것으로 답한다 — 번호만 알면 신청이 되는 길을 닫는다.
        Community community = communityRepository.findById(Objects.requireNonNull(cmntySn))
                .filter(found -> "REGC01".equals(found.getRegSeCd()))
                .orElseThrow(() -> communityNotFound(cmntySn));

        // 아래 둘(비활성·이미 가입)은 '미존재'가 아니라 '상태 위반'이라 404·400 이 아닌 409 다 — 요청은 올바르고 현재 리소스
        //   상태와 충돌할 뿐이라 고칠 입력이 없다. 같은 메서드에 '미존재→404'와 '상태위반→409' 두 축이 함께 있어 축별로
        //   판정한다(AGENTS.md Evidence guardrails H4).
        if (!"Y".equals(community.getUseYn())) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "비활성 상태인 커뮤니티에는 가입할 수 없습니다.");
        }

        // 알림을 쓰기 전에 신청자와 모든 수신자를 esntlId 오름차순으로 함께 잠가 계정 삭제(사용자 → 멤버십)와 순서를 맞춘다.
        Map<String, String> routesByReceiver = collectApproverRoutes(community, userId);
        Set<String> usersToLock = new TreeSet<>(routesByReceiver.keySet());
        usersToLock.add(userId);
        Set<String> existingUsers = lockExistingUsers(usersToLock);

        CommunityUserId id = new CommunityUserId(cmntySn, userId);
        Optional<CommunityUser> existing = communityUserRepository.findByIdForUpdate(id);
        if (existing.isPresent()) {
            // 탈퇴한 사용자는 다시 신청할 수 있다. 복합 PK 라 새 행을 만들 수 없으므로 같은 행을
            //   신청 상태로 되돌린다 — 승인 없이 회원으로 되살리지 않는다. 신청·회원·어휘 밖 상태는 409 다.
            CommunityUser member = existing.get();
            if (!member.isWithdrawn()) {
                throw new BusinessException(CommonErrorCode.DUPLICATE_RESOURCE, "이미 가입했거나 가입을 신청한 상태입니다.");
            }
            member.requestAgain(today());
            publishApproverNotices(community, routesByReceiver, existingUsers);
            return;
        }

        CommunityUser communityUser = CommunityUser.builder()
                .id(id)
                .mbrSttsCd(CommunityMemberStatus.REQUESTED.code())
                .mngrYn("N")
                .joinYmd(today())
                .useYn("Y")
                .build();

        communityUserRepository.save(communityUser);
        publishApproverNotices(community, routesByReceiver, existingUsers);
    }

    /** 가입 승인 권한자와 운영자의 알림 경로를 중복 없이 모은다. 신청자 자신은 빼고, 각각 상한까지만 둔다. */
    private Map<String, String> collectApproverRoutes(Community community, String applicantEsntlId) {
        // 상한 + 1 만 읽는다 — 신청자 자신이 보유자여도 빼고 나서 상한을 채운다(보유자 전체를 메모리로 올리지 않는다).
        List<String> approvers = userRepository.findActiveEsntlIdsHoldingPermission("COMMUNITY_APPROVE",
                        Limit.of(MAX_APPROVER_NOTICES + 1)).stream()
                .filter(id -> !id.equals(applicantEsntlId))
                .limit(MAX_APPROVER_NOTICES)
                .toList();
        Map<String, String> routesByReceiver = new TreeMap<>();
        approvers.forEach(receiver -> routesByReceiver.put(receiver, COMMUNITY_MANAGE_ROUTE));
        // [GAP-CMTY-001] 그 커뮤니티의 운영자에게도 알린다 — 운영자는 관리 화면이 아니라 커뮤니티 상세의 운영 패널에서 처리한다.
        //   권한 보유자로 이미 알린 사람과 신청자 자신은 뺀다.
        String detailRoute = communityDetailRoute(community.getCmntySn());
        communityUserRepository.findOperatorIds(community.getCmntySn()).stream()
                .filter(id -> !id.equals(applicantEsntlId) && !routesByReceiver.containsKey(id))
                .limit(MAX_APPROVER_NOTICES)
                .forEach(operator -> routesByReceiver.put(operator, detailRoute));
        return routesByReceiver;
    }

    /** 정렬된 집합 순으로 사용자 행을 잠그고 실제로 있는 사람만 돌려준다. */
    private Set<String> lockExistingUsers(Set<String> sortedEsntlIds) {
        Set<String> existing = new HashSet<>();
        for (String id : sortedEsntlIds) {
            if (userRepository.findByEsntlIdForUpdate(id).isPresent()) {
                existing.add(id);
            }
        }
        return existing;
    }

    private void publishApproverNotices(Community community, Map<String, String> routesByReceiver,
                                        Set<String> existingUsers) {
        if (routesByReceiver.isEmpty()) {
            return;
        }
        String title = "커뮤니티 가입 신청이 들어왔습니다";
        String content = communityName(community) + " 에 새 가입 신청이 있습니다.";
        UUID eventId = UUID.randomUUID();
        for (Map.Entry<String, String> entry : routesByReceiver.entrySet()) {
            if (existingUsers.contains(entry.getKey())) {
                eventPublisher.publishEvent(new nuri.foundation.core.event.NotificationRequestedEvent(
                        eventId, CommunityNotificationTopics.APPLY, entry.getKey(), title, content, entry.getValue()));
            }
        }
    }

    private static String communityDetailRoute(Long cmntySn) {
        return "/cop/cmy/selectCommunityDetail/" + cmntySn;
    }

    private void notifyApplicant(Long cmntySn, String applicantEsntlId, boolean approved) {
        String name = communityRepository.findById(Objects.requireNonNull(cmntySn)).map(CommunityService::communityName)
                .orElse("커뮤니티");
        String title = approved ? "커뮤니티 가입이 승인되었습니다" : "커뮤니티 가입 신청이 반려되었습니다";
        String content = approved ? name + " 의 회원이 되었습니다." : name + " 가입 신청이 반려되었습니다. 다시 신청할 수 있습니다.";
        publishNotification(applicantEsntlId, title, content, communityDetailRoute(cmntySn));
    }

    private static String communityName(Community community) {
        return community.getCmntyNm() != null && !community.getCmntyNm().isBlank() ? community.getCmntyNm() : "커뮤니티";
    }

    private void publishNotification(String receiver, String title, String content, String link) {
        eventPublisher.publishEvent(
                new nuri.foundation.core.event.NotificationRequestedEvent(CommunityNotificationTopics.RESULT, receiver, title, content, link));
    }

    // ─── 멤버십 전이 (GAP-CMTY-001) ─────────────────────
    //   신청(A) → 승인(P) 또는 반려(행 삭제), 회원(P) → 탈퇴(W), 탈퇴(W) → 재신청(A).
    //   승인·반려·강제 탈퇴는 명시 operation 권한 보유자 또는 그 커뮤니티의 운영자가 한다(GAP-CMTY-001).
    //   운영자 = 사용 중·정식 등록 커뮤니티의 승인 회원(P)이면서 mngrYn='Y'. 운영 범위는 그 커뮤니티 하나다 —
    //   다른 커뮤니티의 운영자·신청(A)·탈퇴(W)·일반 회원은 403 이다. 운영자가 없어지는 변경(마지막 운영자의 탈퇴·해제)은
    //   관리자(COMMUNITY_UPDATE_ALL)만 한다.

    /**
     * 관리자용 회원·가입 신청 목록. {@code status} 가 null 이면 전체.
     *
     * <p>관리자는 폐쇄된 커뮤니티의 회원도 볼 수 있어야 하므로(정리·복구) 무필터 {@code findById} 로 존재만 확인한다.
     */
    public Page<CommunityMemberDto> getMembers(Long cmntySn, CommunityMemberStatus status,
            @NonNull Pageable pageable) {
        SecurityUtil.assertPermission("COMMUNITY_READ_ALL");
        requireCommunity(cmntySn);
        Pageable sorted = memberPageable(pageable);
        Page<CommunityUser> page = status == null
                ? communityUserRepository.findByIdCmntySn(Objects.requireNonNull(cmntySn), sorted)
                : communityUserRepository.findByIdCmntySnAndMbrSttsCd(Objects.requireNonNull(cmntySn), status.code(), sorted);
        return toMemberPage(page);
    }

    /**
     * 가입 신청 승인 — 신청 상태({@code A})인 행만 회원({@code P})으로 옮긴다. 그 외 상태는 400(INVALID_STATE).
     *
     * <p>사용 안 함(폐쇄) 커뮤니티는 새 회원을 받지 않는다(409) — 가입 신청을 거부하는 것과 같은 기준이다. 닫히기 전에 들어온
     * 신청은 지우지 않는다: 커뮤니티를 다시 사용으로 바꾸면 승인할 수 있고, 정리는 반려로 한다(반려는 닫힌 동안에도 된다).
     */
    @Transactional
    public void approveMember(Long cmntySn, String userId) {
        assertOperatorOrPermission(cmntySn, "COMMUNITY_APPROVE");
        // 계정 삭제(사용자 → 멤버십)와 같은 순서로 사용자 행을 먼저 잠가 교착과 알림 FK 위반을 막는다.
        boolean applicantExists = userRepository.findByEsntlIdForUpdate(userId).isPresent();
        CommunityUser member = requireMembership(cmntySn, userId);
        if (!member.isRequested()) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE, "가입 신청 상태가 아니어서 승인할 수 없습니다.");
        }
        // 닫는 처리(커뮤니티 행 잠금)와 겹치면 먼저 커밋된 사용 여부로 판정한다 — 신청 행 → 커뮤니티 행 순서로 잠근다(교착 회피).
        Community community = communityRepository.findByIdForUpdate(Objects.requireNonNull(cmntySn))
                .orElseThrow(() -> communityNotFound(cmntySn));
        if (!"Y".equals(community.getUseYn())) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE,
                    "사용 안 함(폐쇄) 상태인 커뮤니티의 가입 신청은 승인할 수 없습니다. 사용 여부를 '사용'으로 바꾼 뒤 승인하거나 신청을 반려하세요.");
        }
        member.approve();
        if (applicantExists) {
            notifyApplicant(cmntySn, userId, true);
        }
    }

    /**
     * 가입 신청 반려 — 신청 행을 지운다(사용자는 다시 신청할 수 있다). 이미 회원인 행은 반려 대상이 아니다 —
     * 탈퇴 처리는 별도 절차이며 이 메서드가 회원을 조용히 지우지 않게 하기 위해서다(H3).
     */
    @Transactional
    public void rejectMember(Long cmntySn, String userId) {
        assertOperatorOrPermission(cmntySn, "COMMUNITY_REJECT");
        boolean applicantExists = userRepository.findByEsntlIdForUpdate(userId).isPresent();
        CommunityUser member = requireMembership(cmntySn, userId);
        if (!member.isRequested()) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE,
                    "가입 신청 상태가 아니어서 반려할 수 없습니다. 회원은 탈퇴 처리를 사용하세요.");
        }
        communityUserRepository.delete(member);
        if (applicantExists) {
            notifyApplicant(cmntySn, userId, false);
        }
    }

    /**
     * 커뮤니티 회원 탈퇴 — 승인된 회원(P)을 탈퇴 상태(W, useYn='N')로 전이한다.
     * 본인(esntlId 일치) 또는 {@code COMMUNITY_UPDATE_ALL} 보유자만 한다. 본인 경로는 컨트롤러가 대상을 현재
     * 사용자로 고정하고, 관리자 경로(강제 탈퇴)는 URL 권한이 같은 코드를 요구한다.
     */
    @Transactional
    public void withdrawMember(Long cmntySn, String userId) {
        SecurityUtil.assertOwnerOrPermissionByEsntlId(userId, "COMMUNITY_UPDATE_ALL");
        CommunityUser member = requireMembership(cmntySn, userId);
        if (member.isWithdrawn()) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE, "이미 탈퇴 처리된 회원입니다.");
        }
        if (!member.isApproved()) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE, "승인된 회원만 탈퇴할 수 있습니다.");
        }
        if (member.isOperator() && !SecurityUtil.hasPermission("COMMUNITY_UPDATE_ALL")) {
            assertNotLastOperator(cmntySn, "마지막 운영자는 탈퇴할 수 없습니다. 다른 회원을 운영자로 지정한 뒤 탈퇴하세요.");
        }
        member.withdraw(today());
    }

    // ─── 커뮤니티 운영자(GAP-CMTY-001) ────────────────────────────────────────────────

    /**
     * 운영자 회원·가입 신청 목록 — 그 커뮤니티의 운영자 또는 {@code COMMUNITY_READ_ALL} 보유자. 이름만 싣고 연락처는 싣지 않는다.
     */
    public Page<CommunityMemberDto> getMembersAsOperator(Long cmntySn, CommunityMemberStatus status,
            @NonNull Pageable pageable) {
        assertOperatorOrPermission(cmntySn, "COMMUNITY_READ_ALL");
        Pageable sorted = memberPageable(pageable);
        Page<CommunityUser> page = status == null
                ? communityUserRepository.findByIdCmntySn(Objects.requireNonNull(cmntySn), sorted)
                : communityUserRepository.findByIdCmntySnAndMbrSttsCd(Objects.requireNonNull(cmntySn), status.code(), sorted);
        return toMemberPage(page);
    }

    private static Pageable memberPageable(Pageable pageable) {
        return PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(),
                Sort.by(Sort.Order.desc("joinYmd"), Sort.Order.asc("id.userId")));
    }

    private Page<CommunityMemberDto> toMemberPage(Page<CommunityUser> page) {
        Map<String, String> names = userRepository.findRecordedNames(
                page.stream().map(member -> member.getId().getUserId()).toList());
        return page.map(member -> CommunityMemberDto.from(member, names.get(member.getId().getUserId())));
    }

    /**
     * 운영자의 강제 탈퇴 — 일반 회원만 탈퇴시킨다. 운영자(본인 포함)는 먼저 운영자를 해제해야 한다(409) — 운영자끼리 서로를
     * 내보내는 경로를 두지 않고, 마지막 운영자 보호를 해제 한 곳에서만 판정하기 위해서다.
     */
    @Transactional
    public void withdrawMemberAsOperator(Long cmntySn, String userId) {
        assertOperatorOrPermission(cmntySn, "COMMUNITY_UPDATE_ALL");
        CommunityUser member = requireMembership(cmntySn, userId);
        if (!member.isApproved()) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE, "승인된 회원만 탈퇴시킬 수 있습니다.");
        }
        if (member.isOperator()) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, "운영자는 먼저 운영자를 해제한 뒤 탈퇴시킬 수 있습니다.");
        }
        member.withdraw(today());
    }

    /**
     * 운영자 지정·해제 — 승인된 회원만 지정한다. 운영자를 0명으로 만드는 해제는 관리자만 한다(409). 판정은 커뮤니티 행을
     * 잠근 뒤 운영자 수를 세서 한다 — 두 운영자가 동시에 서로를 해제해도 마지막 한 명은 남는다.
     */
    @Transactional
    public void designateOperator(Long cmntySn, String userId, Boolean manager) {
        assertOperatorOrPermission(cmntySn, "COMMUNITY_UPDATE_ALL");
        CommunityUser member = requireMembership(cmntySn, userId);
        if (!member.isApproved()) {
            throw new BusinessException(CommonErrorCode.INVALID_STATE, "승인된 회원만 운영자로 지정할 수 있습니다.");
        }
        if (Boolean.TRUE.equals(manager)) {
            member.designateOperator();
            return;
        }
        if (!member.isOperator()) {
            return;
        }
        if (!SecurityUtil.hasPermission("COMMUNITY_UPDATE_ALL")) {
            assertNotLastOperator(cmntySn, "마지막 운영자는 해제할 수 없습니다. 다른 회원을 먼저 운영자로 지정하세요.");
        }
        member.releaseOperator();
    }

    /**
     * 운영자의 소개·기본 정보 수정 — 이름·소개만 바꾸고 사용 여부·템플릿은 그대로 둔다(관리자 몫). 읽은 버전과 다르면 409.
     */
    @Transactional
    public void updateProfileAsOperator(Long cmntySn, CommunityOperatorRequests.ProfileRequest request) {
        assertOperatorOrPermission(cmntySn, "COMMUNITY_UPDATE_ALL");
        Community community = communityRepository.findByIdForUpdate(Objects.requireNonNull(cmntySn))
                .orElseThrow(() -> communityNotFound(cmntySn));
        EntityVersions.assertCurrent(request.version(), community.getVersion());
        community.update(request.cmntyNm(), request.cmntyIntroCn(), community.getTmpltId(), community.getUseYn());
    }

    /**
     * 권한 보유자이거나 그 커뮤니티의 운영자인지 확인한다. 운영자는 사용 중·정식 등록 커뮤니티의 승인 회원이면서 운영자 표시가
     * 있어야 한다. 다른 커뮤니티의 운영자·신청·탈퇴·일반 회원·인증 없음은 403 — 커뮤니티가 없는 것과 구분하지 않는다.
     */
    private void assertOperatorOrPermission(Long cmntySn, String permission) {
        if (SecurityUtil.hasPermission(permission)) {
            return;
        }
        String actor = SecurityUtil.getCurrentEsntlId()
                .orElseThrow(() -> new BusinessException(CommonErrorCode.ACCESS_DENIED, "이 커뮤니티의 운영자만 할 수 있습니다."));
        boolean active = communityRepository.findActiveStateById(Objects.requireNonNull(cmntySn))
                .filter(community -> "Y".equals(community.getUseYn()) && "REGC01".equals(community.getRegSeCd()))
                .isPresent();
        boolean operator = active && communityUserRepository.existsActiveOperator(cmntySn, actor);
        if (!operator) {
            throw new BusinessException(CommonErrorCode.ACCESS_DENIED, "이 커뮤니티의 운영자만 할 수 있습니다.");
        }
    }

    /** 커뮤니티 행을 잠근 뒤 운영자 수를 센다 — 한 명뿐이면 409. 회원 행 → 커뮤니티 행 순서로 잠근다(교착 회피). */
    private void assertNotLastOperator(Long cmntySn, String message) {
        communityRepository.findByIdForUpdate(Objects.requireNonNull(cmntySn))
                .orElseThrow(() -> communityNotFound(cmntySn));
        if (communityUserRepository.countOperators(cmntySn) <= 1) {
            throw new BusinessException(CommonErrorCode.RESOURCE_IN_USE, message);
        }
    }

    private static String escapeLike(String raw) {
        return raw.replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }

    private static String today() {
        return LocalDate.now(SEOUL).format(DateTimeFormatter.BASIC_ISO_DATE);
    }

    /** 현재 사용자({@code userId} = esntlId)의 멤버십 상태. 행이 없으면 NONE. */
    public CommunityMembershipDto getMembership(Long cmntySn, String userId) {
        return communityUserRepository.findById(new CommunityUserId(Objects.requireNonNull(cmntySn), userId))
                .map(CommunityMembershipDto::from)
                .orElseGet(() -> CommunityMembershipDto.none(cmntySn));
    }

    private Community requireCommunity(Long cmntySn) {
        return communityRepository.findById(Objects.requireNonNull(cmntySn))
                .orElseThrow(() -> communityNotFound(cmntySn));
    }

    private static BusinessException communityNotFound(Long cmntySn) {
        return new BusinessException(CommonErrorCode.RESOURCE_NOT_FOUND, "커뮤니티를 찾을 수 없습니다: " + cmntySn);
    }

    private CommunityUser requireMembership(Long cmntySn, String userId) {
        // 승인·반려·탈퇴가 동시에 오면 먼저 커밋된 결정 뒤의 상태를 보고 판정한다(비관적 잠금).
        return communityUserRepository.findByIdForUpdate(new CommunityUserId(Objects.requireNonNull(cmntySn), userId))
                .orElseThrow(() -> new BusinessException(
                        CommonErrorCode.RESOURCE_NOT_FOUND, "가입 신청 내역을 찾을 수 없습니다."));
    }
}
