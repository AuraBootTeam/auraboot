package com.auraboot.framework.tenant.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.auth.service.PasswordPolicyService;
import com.auraboot.framework.auth.service.SessionManagementService;
import com.auraboot.framework.auth.service.PasswordManagementService;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.common.constant.StatusConstants;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.permission.service.PermissionFacade;
import com.auraboot.framework.rbac.service.UserRoleService;
import com.auraboot.framework.tenant.dto.TenantMemberCreateRequest;
import com.auraboot.framework.tenant.dto.TenantMemberCreateResult;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.organization.service.TeamMemberService;
import com.auraboot.framework.tenant.dao.entity.TenantMember;
import com.auraboot.framework.tenant.dto.MemberQueryRequest;
import com.auraboot.framework.tenant.dto.MemberResponse;
import com.auraboot.framework.tenant.dto.MemberSearchOption;
import com.auraboot.framework.tenant.service.TenantMemberApplicationService;
import com.auraboot.framework.tenant.service.TenantMemberService;
import com.auraboot.framework.tenant.dto.TenantMemberOffboardingImpactResponse;
import com.auraboot.framework.tenant.dto.TenantMemberOffboardingCandidate;
import com.auraboot.framework.tenant.dao.mapper.TenantMemberMapper;
import com.auraboot.framework.tenant.offboarding.TenantMemberOffboardingAction;
import com.auraboot.framework.tenant.offboarding.TenantMemberOffboardingCoordinator;
import com.auraboot.framework.user.dao.entity.User;
import com.auraboot.framework.user.service.UserService;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.BeanUtils;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.security.SecureRandom;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Locale;
import java.util.stream.Collectors;

@Slf4j
@Service
@Transactional
public class TenantMemberApplicationServiceImpl implements TenantMemberApplicationService {

    private static final String TEMP_PASSWORD_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$";
    private static final SecureRandom RANDOM = new SecureRandom();
    
    @Autowired
    private TenantMemberService tenantMemberService;

    @Autowired
    private UserService userService;

    @Autowired
    private PasswordManagementService passwordManagementService;

    @Autowired(required = false)
    private PasswordPolicyService passwordPolicyService;

    @Autowired(required = false)
    private SessionManagementService sessionManagementService;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private TeamMemberService teamMemberService;

    @Autowired
    private UserRoleService userRoleService;

    @Autowired
    private TenantMemberOffboardingCoordinator offboardingCoordinator;

    @Autowired
    private TenantMemberMapper tenantMemberMapper;

    @Autowired
    private UserPermissionService userPermissionService;

    @Autowired
    private PermissionFacade permissionFacade;

    @Autowired
    private DynamicDataService dynamicDataService;
    
    @Override
    public PaginationResult<MemberSearchOption> searchMembers(MemberQueryRequest request, Long userId) {
        try {
            // 获取当前用户的租户ID
            Long tenantId = MetaContext.getCurrentTenantId();
            if (tenantId == null) {
                tenantId = tenantMemberService.getTenantIdByUserId(userId);
            }
            
            if (tenantId == null) {
                throw new BusinessException(ResponseCode.BadParam, "用户未加入任何租户");
            }
            
            // 分页查询成员
            Page<TenantMember> page = tenantMemberService.findMembers(
                request.getPageNum(), 
                request.getPageSize(), 
                tenantId,
                request.getKeyword(), 
                request.getMemberType(), 
                request.getStatus()
            );
            
            // 转换为响应对象
            List<MemberSearchOption> memberResponses = page.getRecords().stream()
                .map(this::toMemberSearchOption)
                .collect(Collectors.toList());


            PaginationResult<MemberSearchOption> memberResponsePaginationResult = PaginationResult.of(memberResponses, page.getTotal(), request.getPageNum(), request.getPageSize());

            return memberResponsePaginationResult;
            
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            log.error("搜索成员失败", e);
            throw new BusinessException(ResponseCode.BUSINESS_ERROR, "搜索成员失败: " + e.getMessage(), e);
        }
    }
    
    @Override
    @Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public MemberResponse getMemberById(String memberPid, Long userId) {
        try {
            TenantMember member = tenantMemberService.findByPid(memberPid);
            if (member == null) {
                throw new BusinessException(ResponseCode.NOT_FOUND, "成员不存在");
            }

            authorizeMemberRead(member, userId);

            return convertToMemberResponse(member);

        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            log.error("获取成员信息失败，memberPid: {}", memberPid, e);
            throw new BusinessException(ResponseCode.BUSINESS_ERROR, "获取成员信息失败: " + e.getMessage(), e);
        }
    }
    
    @Override
    public boolean approveMember(String memberPid, String action, String reason, Long userId) {
        try {
            TenantMember member = tenantMemberService.findByPid(memberPid);
            if (member == null) {
                throw new BusinessException(ResponseCode.NOT_FOUND, "成员不存在");
            }

            // 验证权限：只能操作同租户的成员
            Long currentTenantId = MetaContext.getCurrentTenantId();
            if (currentTenantId == null) {
                currentTenantId = tenantMemberService.getTenantIdByUserId(userId);
            }

            if (!member.getTenantId().equals(currentTenantId)) {
                throw new BusinessException(ResponseCode.FORBIDDEN, "无权限操作该成员");
            }

            // 根据操作类型更新状态
            if ("approve".equals(action)) {
                member.setStatus(StatusConstants.ACTIVE);
                log.info("用户 {} 审批通过成员 {}", userId, memberPid);
            } else if ("reject".equals(action)) {
                member.setStatus(StatusConstants.REJECTED);
                
                // 将拒绝原因存储到extensions JSON字段中
                if (reason != null && !reason.trim().isEmpty()) {
                    try {
                        ObjectMapper objectMapper = new ObjectMapper();
                        ObjectNode extensionsNode;
                        
                        // 如果已有extensions数据，则解析现有数据
                        if (member.getExtensions() != null && !member.getExtensions().trim().isEmpty()) {
                            extensionsNode = (ObjectNode) objectMapper.readTree(member.getExtensions());
                        } else {
                            extensionsNode = objectMapper.createObjectNode();
                        }
                        
                        // 添加拒绝原因和拒绝时间
                        extensionsNode.put("rejectReason", reason.trim());
                        extensionsNode.put("rejectTime", Instant.now().toEpochMilli());
                        extensionsNode.put("rejectedBy", userId);
                        
                        member.setExtensions(objectMapper.writeValueAsString(extensionsNode));
                    } catch (Exception e) {
                        // Fail the whole transaction so member status and rejection
                        // reason stay consistent. Silent best-effort would leave the
                        // member as REJECTED while losing the audit-critical reason.
                        log.error("Failed to persist rejection reason to extensions JSON for memberPid={}", memberPid, e);
                        throw new BusinessException(ResponseCode.SystemError, "Failed to persist rejection reason");
                    }
                }
                
                log.info("用户 {} 拒绝成员 {}, 原因: {}", userId, memberPid, reason);
            } else {
                throw new BusinessException(ResponseCode.BadParam, "无效的操作类型: " + action);
            }
            
            member.setUpdatedBy(userId);
            member.setUpdatedAt(Instant.now());
            
            tenantMemberService.updateMember(member);
            return true;
            
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            log.error("审批成员失败，memberPid: {}, action: {}", memberPid, action, e);
            throw new BusinessException(ResponseCode.BUSINESS_ERROR, "审批成员失败: " + e.getMessage(), e);
        }
    }
    
    @Override
    public boolean updateMemberStatus(String memberPid, String status, String reason, Long userId) {
        return updateMemberStatus(memberPid, status, reason, null, userId);
    }

    @Override
    public boolean updateMemberStatus(String memberPid, String status, String reason,
                                      String targetMemberPid, Long userId) {
        try {
            TenantMember member = tenantMemberService.findByPid(memberPid);
            if (member == null) {
                throw new BusinessException(ResponseCode.NOT_FOUND, "成员不存在");
            }

            // 验证权限：只能操作同租户的成员
            Long currentTenantId = MetaContext.getCurrentTenantId();
            if (currentTenantId == null) {
                currentTenantId = tenantMemberService.getTenantIdByUserId(userId);
            }

            if (!member.getTenantId().equals(currentTenantId)) {
                throw new BusinessException(ResponseCode.FORBIDDEN, "无权限操作该成员");
            }

            // 根据状态调用相应的服务方法
            boolean result = false;
            switch (status) {
                case StatusConstants.ACTIVE:
                    result = tenantMemberService.activateMember(member.getId());
                    break;
                case StatusConstants.INACTIVE:
                    offboardingCoordinator.prepare(member, targetMemberPid, userId,
                            TenantMemberOffboardingAction.DEACTIVATE);
                    result = tenantMemberService.deactivateMember(member.getId());
                    applyMemberOffboardingSideEffects(member);
                    break;
                case StatusConstants.SUSPENDED:
                    offboardingCoordinator.prepare(member, targetMemberPid, userId,
                            TenantMemberOffboardingAction.SUSPEND);
                    result = tenantMemberService.suspendMember(member.getId(), reason);
                    revokeUserSessions(member);
                    // Suspension is a per-membership decision, but the session revocation above is
                    // already user-wide. Bump the user security version with the same blast radius
                    // so pre-suspension tokens fail closed (401 20002) on EVERY authenticated
                    // endpoint — including tenant-selection/my-spaces, which otherwise still
                    // answers 200 on an onboarding-stage token whose membership filter never runs.
                    if (member.getUserId() != null) {
                        passwordManagementService.incrementSecurityVersion(member.getUserId());
                    }
                    break;
                default:
                    throw new BusinessException(ResponseCode.BadParam, "无效的状态: " + status);
            }
            
            log.info("用户 {} 更新成员 {} 状态为 {}, 原因: {}", userId, memberPid, status, reason);
            return result;
            
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            log.error("更新成员状态失败，memberPid: {}, status: {}", memberPid, status, e);
            throw new BusinessException(ResponseCode.BUSINESS_ERROR, "更新成员状态失败: " + e.getMessage(), e);
        }
    }
    
    @Override
    public boolean removeMember(String memberPid, Long userId) {
        return removeMember(memberPid, null, userId);
    }

    @Override
    public boolean removeMember(String memberPid, String targetMemberPid, Long userId) {
        try {
            TenantMember member = tenantMemberService.findByPid(memberPid);
            if (member == null) {
                throw new BusinessException(ResponseCode.NOT_FOUND, "成员不存在");
            }

            // 验证权限：只能操作同租户的成员
            Long currentTenantId = MetaContext.getCurrentTenantId();
            if (currentTenantId == null) {
                currentTenantId = tenantMemberService.getTenantIdByUserId(userId);
            }

            if (!member.getTenantId().equals(currentTenantId)) {
                throw new BusinessException(ResponseCode.FORBIDDEN, "无权限操作该成员");
            }

            // 不能删除自己
            if (member.getUserId().equals(userId)) {
                throw new BusinessException(ResponseCode.BadParam, "不能删除自己");
            }
            
            offboardingCoordinator.prepare(member, targetMemberPid, userId,
                    TenantMemberOffboardingAction.REMOVE);
            boolean result = tenantMemberService.removeMember(member.getId());
            revokeUserSessions(member);
            log.info("用户 {} 移除成员 {}", userId, memberPid);
            return result;
            
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            log.error("移除成员失败，memberPid: {}", memberPid, e);
            throw new BusinessException(ResponseCode.BUSINESS_ERROR, "移除成员失败: " + e.getMessage(), e);
        }
    }

    @Override
    @Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public TenantMemberOffboardingImpactResponse inspectOffboardingImpact(
            String memberPid, String targetMemberPid, String action, Long userId) {
        TenantMember member = tenantMemberService.findByPid(memberPid);
        if (member == null) {
            throw new BusinessException(ResponseCode.NOT_FOUND, "成员不存在");
        }
        Long currentTenantId = MetaContext.getCurrentTenantId();
        if (currentTenantId == null) {
            currentTenantId = tenantMemberService.getTenantIdByUserId(userId);
        }
        if (!member.getTenantId().equals(currentTenantId)) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "无权限操作该成员");
        }
        TenantMemberOffboardingAction parsedAction = parseOffboardingAction(action);
        authorizeOffboardingPreflight(memberPid, parsedAction, userId);
        return offboardingCoordinator.inspect(member, targetMemberPid, userId, parsedAction);
    }

    @Override
    @Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public List<TenantMemberOffboardingCandidate> listOffboardingCandidates(
            String memberPid, String action, Long userId) {
        TenantMember member = tenantMemberService.findByPid(memberPid);
        if (member == null) {
            throw new BusinessException(ResponseCode.NOT_FOUND, "成员不存在");
        }
        Long currentTenantId = MetaContext.getCurrentTenantId();
        if (currentTenantId == null) {
            currentTenantId = tenantMemberService.getTenantIdByUserId(userId);
        }
        if (!member.getTenantId().equals(currentTenantId)) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "无权限操作该成员");
        }
        Long subjectMemberId = authorizeOffboardingPreflight(
                memberPid, parseOffboardingAction(action), userId);
        return tenantMemberMapper.findActiveOffboardingCandidates(currentTenantId, memberPid).stream()
                .filter(row -> subjectMemberId == null || canReadMemberRecord(
                        String.valueOf(row.get("memberPid")), subjectMemberId))
                .map(row -> new TenantMemberOffboardingCandidate(
                        String.valueOf(row.get("memberPid")),
                        String.valueOf(row.get("displayName")),
                        row.get("email") == null ? null : String.valueOf(row.get("email"))))
                .toList();
    }

    private TenantMemberOffboardingAction parseOffboardingAction(String action) {
        if (action == null) {
            throw new BusinessException(ResponseCode.BadParam, "Offboarding action is required");
        }
        try {
            return TenantMemberOffboardingAction.valueOf(action.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException ex) {
            throw new BusinessException(ResponseCode.BadParam, "Invalid offboarding action: " + action);
        }
    }

    /** Null denotes the existing tenant-wide legacy member administrator path. */
    private Long authorizeOffboardingPreflight(
            String memberPid, TenantMemberOffboardingAction action, Long userId) {
        if (userId == null) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "Authenticated member is required");
        }
        if (userPermissionService.hasPermission(userId, MetaPermission.TENANT_MEMBER_MANAGE)) {
            return null;
        }
        String verb = switch (action) {
            case SUSPEND -> "suspend";
            case DEACTIVATE -> "leave";
            case REMOVE -> "delete";
        };
        if (!userPermissionService.hasPermission(userId, "model.tenant_member." + verb)) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "Member action is not permitted");
        }
        Long subjectMemberId = MetaContext.getCurrentMemberId();
        if (subjectMemberId == null) {
            TenantMember subject = tenantMemberService.findByTenantIdAndUserId(
                    MetaContext.getCurrentTenantId(), userId);
            subjectMemberId = subject == null ? null : subject.getId();
        }
        if (subjectMemberId == null || !canReadMemberRecord(memberPid, subjectMemberId)) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "Member record is not accessible");
        }
        return subjectMemberId;
    }

    private void authorizeMemberRead(TenantMember member, Long userId) {
        if (userId == null) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "Authenticated member is required");
        }
        Long tenantId = resolveCurrentTenantId(userId);
        if (tenantId == null || !tenantId.equals(member.getTenantId())) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "Member is not in the current tenant");
        }
        if (userPermissionService.hasPermission(userId, MetaPermission.TENANT_MEMBER_MANAGE)) {
            return;
        }
        if (!userPermissionService.hasPermission(userId, "model.tenant_member.read")) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "Member read is not permitted");
        }
        Long subjectMemberId = MetaContext.getCurrentMemberId();
        if (subjectMemberId == null) {
            TenantMember subject = tenantMemberService.findByTenantIdAndUserId(tenantId, userId);
            subjectMemberId = subject == null ? null : subject.getId();
        }
        if (subjectMemberId == null || !canReadMemberRecord(member.getPid(), subjectMemberId)) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "Member record is not accessible");
        }
    }

    private boolean canReadMemberRecord(String memberPid, Long subjectMemberId) {
        // Load the actual model map before evaluating, as the command target-scope phase does.
        Map<String, Object> record = MetaContext.runWithCommandPermitScope("ALL",
                () -> dynamicDataService.getById("tenant_member", memberPid));
        return record != null && permissionFacade.canOperate(
                subjectMemberId, "tenant_member", "read", record).granted();
    }

    @Override
    public boolean sendPasswordResetEmail(String memberPid, Long userId) {
        try {
            TenantMember member = tenantMemberService.findByPid(memberPid);
            if (member == null) {
                throw new BusinessException(ResponseCode.NOT_FOUND, "成员不存在");
            }

            Long currentTenantId = MetaContext.getCurrentTenantId();
            if (currentTenantId == null) {
                currentTenantId = tenantMemberService.getTenantIdByUserId(userId);
            }

            if (!member.getTenantId().equals(currentTenantId)) {
                throw new BusinessException(ResponseCode.FORBIDDEN, "无权限操作该成员");
            }

            User targetUser = userService.findByUserId(member.getUserId());
            if (targetUser == null) {
                throw new BusinessException(ResponseCode.NOT_FOUND, "成员关联用户不存在");
            }
            if (targetUser.getEmail() == null || targetUser.getEmail().isBlank()) {
                throw new BusinessException(ResponseCode.BadParam, "成员未配置邮箱，无法发送重置密码邮件");
            }

            passwordManagementService.sendPasswordResetEmail(targetUser.getId());
            log.info("用户 {} 为成员 {} 发送了重置密码邮件", userId, memberPid);
            return true;
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            log.error("发送成员重置密码邮件失败，memberPid: {}", memberPid, e);
            throw new BusinessException(ResponseCode.BUSINESS_ERROR, "发送重置密码邮件失败: " + e.getMessage(), e);
        }
    }

    @Override
    public String resetMemberPasswordByAdmin(String memberPid, Long userId) {
        try {
            TenantMember member = tenantMemberService.findByPid(memberPid);
            if (member == null) {
                throw new BusinessException(ResponseCode.NOT_FOUND, "成员不存在");
            }

            Long currentTenantId = MetaContext.getCurrentTenantId();
            if (currentTenantId == null) {
                currentTenantId = tenantMemberService.getTenantIdByUserId(userId);
            }

            if (!member.getTenantId().equals(currentTenantId)) {
                throw new BusinessException(ResponseCode.FORBIDDEN, "无权限操作该成员");
            }

            User targetUser = userService.findByUserId(member.getUserId());
            if (targetUser == null) {
                throw new BusinessException(ResponseCode.NOT_FOUND, "成员关联用户不存在");
            }

            String tempPassword = generateTemporaryPassword(16);
            passwordManagementService.resetPasswordByAdmin(targetUser.getPid(), tempPassword);
            log.info("用户 {} 为成员 {} 重置了管理员托管临时密码", userId, memberPid);
            return tempPassword;
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            log.error("管理员重置成员密码失败，memberPid: {}", memberPid, e);
            throw new BusinessException(ResponseCode.BUSINESS_ERROR, "重置成员密码失败: " + e.getMessage(), e);
        }
    }
    
    @Override
    @Transactional(rollbackFor = Exception.class)
    public TenantMemberCreateResult createMember(TenantMemberCreateRequest request, Long operatorId) {
        if (request == null || isBlank(request.getName())) {
            throw new BusinessException(ResponseCode.BadParam, "name is required");
        }
        if (isBlank(request.getEmail())) {
            throw new BusinessException(ResponseCode.BadParam, "email is required");
        }
        // MetaContext.get() throws when there is no context, so a null-check here
        // would be dead code — the platform refuses before we ever see a null.
        Long tenantId = MetaContext.getCurrentTenantId();

        String email = request.getEmail().trim();
        String password = request.getPassword();
        boolean generated = isBlank(password);
        if (generated) {
            password = generateTemporaryPassword(16);
        }

        User user = userService.findByEmail(email);
        if (user == null) {
            user = userService.signUp(email, password, request.getName().trim());
            if (!isBlank(request.getPhone())) {
                user.setMobile(request.getPhone().trim());
                userService.update(user);
            }
        } else if (!generated) {
            // The email already has an account on the platform. Creating a member
            // for it is fine; silently resetting its password because this caller
            // supplied one is not — that account may belong to another tenant.
            throw new BusinessException(ResponseCode.BadParam,
                    "A user with this email already exists; omit `password` to add them as a member");
        }

        if (tenantMemberService.findByTenantIdAndUserId(tenantId, user.getId()) != null) {
            throw new BusinessException(ResponseCode.BadParam, "This email is already a member of the tenant");
        }

        // ACTIVE, not PENDING: an admin creating an account on purpose is a
        // different act from an invitation the invitee still has to accept.
        TenantMember member = tenantMemberService.addMember(user.getId(), tenantId, StatusConstants.ACTIVE);

        List<String> assigned = request.getRoleCodes() == null ? List.of() : request.getRoleCodes();
        if (!assigned.isEmpty()) {
            userRoleService.assignRolesToMemberByRoleCodes(member.getPid(), assigned, tenantId, operatorId);
        }

        log.info("Member created by admin: email={}, memberPid={}, roles={}, operator={}",
                email, member.getPid(), assigned, operatorId);

        return TenantMemberCreateResult.builder()
                .memberPid(member.getPid())
                .userPid(user.getPid())
                .email(email)
                .password(password)
                .passwordGenerated(generated)
                .assignedRoles(assigned)
                .build();
    }

    private boolean isBlank(String s) {
        return s == null || s.isBlank();
    }

    @Override
    public boolean batchRemoveMembers(List<String> memberPids, Long userId) {
        try {
            if (memberPids == null || memberPids.isEmpty()) {
                return true;
            }
            
            Long currentTenantId = MetaContext.getCurrentTenantId();
            if (currentTenantId == null) {
                currentTenantId = tenantMemberService.getTenantIdByUserId(userId);
            }
            
            List<TenantMember> removable = new ArrayList<>();
            for (String memberPid : memberPids) {
                TenantMember member = tenantMemberService.findByPid(memberPid);
                if (member == null) {
                    throw new BusinessException(ResponseCode.NOT_FOUND, "成员不存在: " + memberPid);
                }
                
                // 验证权限
                if (!member.getTenantId().equals(currentTenantId)) {
                    throw new BusinessException(ResponseCode.FORBIDDEN, "无权限操作成员: " + memberPid);
                }
                
                // 不能删除自己
                if (member.getUserId().equals(userId)) {
                    throw new BusinessException(ResponseCode.BadParam, "不能删除自己: " + memberPid);
                }

                offboardingCoordinator.prepare(member, null, userId,
                        TenantMemberOffboardingAction.REMOVE);
                removable.add(member);
            }
            for (TenantMember member : removable) {
                tenantMemberService.removeMember(member.getId());
                revokeUserSessions(member);
            }
            
            log.info("用户 {} 批量移除成员: {}", userId, memberPids);
            return true;
            
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            log.error("批量移除成员失败", e);
            throw new BusinessException(ResponseCode.BUSINESS_ERROR, "批量移除成员失败: " + e.getMessage(), e);
        }
    }
    
    @Override
    @Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public List<Map<String, Object>> getMemberTeams(String memberPid) {
        TenantMember member = tenantMemberService.findByPid(memberPid);
        if (member == null) {
            throw new BusinessException(ResponseCode.NOT_FOUND, "Member not found");
        }
        authorizeMemberRead(member, MetaContext.getCurrentUserId());
        Long tenantId = resolveCurrentTenantId(MetaContext.getCurrentUserId());
        return teamMemberService.getTeamMembershipsByUserId(member.getUserId(), tenantId);
    }

    /**
     * 转换为成员响应对象
     */
    private MemberSearchOption toMemberSearchOption(TenantMember member) {
        User user = member.getUserId() == null ? null : userService.findByUserId(member.getUserId());
        MemberSearchOption.UserIdentity identity = user == null ? null : new MemberSearchOption.UserIdentity(
                user.getPid(), user.getUserName(), user.getEmail(), user.getNickName(), null);
        return new MemberSearchOption(member.getPid(), member.getStatus(), identity);
    }

    private MemberResponse convertToMemberResponse(TenantMember member) {
        MemberResponse response = new MemberResponse();
        BeanUtils.copyProperties(member, response);
        response.setPersonnelLinked(member.getEmployeeId() != null);
        
        // 获取用户信息
        if (member.getUserId() != null) {
            try {
                User user = userService.findByUserId(member.getUserId());
                if (user != null) {
                    MemberResponse.UserInfo userInfo = new MemberResponse.UserInfo();
                    userInfo.setId(user.getId());
                    userInfo.setPid(user.getPid());
                    userInfo.setUsername(user.getUserName());
                    userInfo.setEmail(user.getEmail());
                    userInfo.setPhone(user.getMobile());
                    userInfo.setUserType(user.getUserType());
                    // ab_user.nick_name is the human-facing display name used by
                    // authentication and organization APIs. Expose it through the
                    // existing public DTO field so member pickers never fall back to
                    // long usernames or email addresses when a real name is present.
                    userInfo.setRealName(user.getNickName());
                    response.setUser(userInfo);
                }
            } catch (Exception e) {
                log.warn("获取用户信息失败，userId: {}", member.getUserId(), e);
            }
        }
        
        return response;
    }

    private Long resolveCurrentTenantId(Long userId) {
        Long currentTenantId = MetaContext.getCurrentTenantId();
        if (currentTenantId == null) {
            currentTenantId = tenantMemberService.getTenantIdByUserId(userId);
        }
        if (currentTenantId == null) {
            throw new BusinessException(ResponseCode.BadParam, "用户未加入任何租户");
        }
        return currentTenantId;
    }

    private void applyMemberOffboardingSideEffects(TenantMember member) {
        markLinkedEmployeeResigned(member);
        revokeUserSessions(member);
    }

    private void markLinkedEmployeeResigned(TenantMember member) {
        if (member == null) {
            return;
        }
        int updated;
        if (member.getEmployeeId() != null) {
            updated = jdbcTemplate.update(
                    "UPDATE mt_org_employee SET org_emp_status = ?, updated_at = NOW() WHERE id = ?",
                    "resigned", member.getEmployeeId());
        } else {
            updated = jdbcTemplate.update(
                    "UPDATE mt_org_employee SET org_emp_status = ?, updated_at = NOW() WHERE org_emp_member_id = ?",
                    "resigned", member.getPid());
        }
        log.info("Marked {} employee record(s) resigned for member {}", updated, member.getPid());
    }

    private void revokeUserSessions(TenantMember member) {
        if (sessionManagementService == null || member == null || member.getUserId() == null) {
            return;
        }
        sessionManagementService.revokeAllSessions(member.getUserId());
    }

    private String generateTemporaryPassword(int length) {
        for (int attempt = 0; attempt < 100; attempt++) {
            StringBuilder sb = new StringBuilder(length);
            for (int i = 0; i < length; i++) {
                sb.append(TEMP_PASSWORD_CHARS.charAt(RANDOM.nextInt(TEMP_PASSWORD_CHARS.length())));
            }
            String candidate = sb.toString();
            if (passwordPolicyService == null || passwordPolicyService.validate(candidate).isEmpty()) {
                return candidate;
            }
        }
        throw new BusinessException(ResponseCode.SystemError, "Unable to generate a policy-compliant temporary password");
    }

}
