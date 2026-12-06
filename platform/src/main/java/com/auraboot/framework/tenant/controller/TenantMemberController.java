package com.auraboot.framework.tenant.controller;

import io.swagger.v3.oas.annotations.tags.Tag;

import com.auraboot.framework.application.annotation.CurrentUserId;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.exception.RootUnCheckedException;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.organization.service.AccountPersonnelLinkService;
import com.auraboot.framework.organization.service.AccountPersonnelLinkService.PersonnelOption;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import com.auraboot.framework.permission.annotation.DisallowImpersonation;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.tenant.controller.request.ApproveRequest;
import com.auraboot.framework.tenant.controller.request.BatchMemberStatusRequest;
import com.auraboot.framework.tenant.controller.request.MemberLifecycleRequest;
import com.auraboot.framework.tenant.dto.MemberQueryRequest;
import com.auraboot.framework.tenant.dto.MemberResponse;
import com.auraboot.framework.tenant.dto.MemberSearchOption;
import com.auraboot.framework.tenant.dto.TenantMemberOffboardingImpactResponse;
import com.auraboot.framework.tenant.dto.TenantMemberOffboardingCandidate;
import com.auraboot.framework.tenant.service.CurrentUserTeamResolver;
import com.auraboot.framework.tenant.service.MemberMobileBindingService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Size;
import jakarta.validation.constraints.Pattern;
import com.auraboot.framework.tenant.service.TenantMemberApplicationService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.web.bind.annotation.*;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

@Slf4j
@RestController
@RequestMapping("/api/tenant/members")
@Tag(name = "Tenant Members", description = "Tenant membership management")
@AuthenticatedAccess("unguarded handlers are member read/search endpoints scoped to the caller's own tenant member data via @CurrentUserId")
public class TenantMemberController {

    private static final int MAX_BATCH_SIZE = 100;

    @Autowired
    private TenantMemberApplicationService memberApplicationService;
    @Autowired
    private CurrentUserTeamResolver currentUserTeamResolver;

    @Autowired
    private MemberMobileBindingService mobileBindingService;

    @Autowired
    private AccountPersonnelLinkService personnelLinks;

    @GetMapping("/{memberPid}/personnel-candidates")
    @RequirePermission(MetaPermission.TENANT_MEMBER_MANAGE_PERSONNEL_LINK)
    @DisallowImpersonation
    public ApiResponse<PaginationResult<PersonnelOption>> getPersonnelCandidates(
            @PathVariable String memberPid, @CurrentUserId Long actorId,
            @RequestParam(defaultValue = "") @Size(max = 100) String keyword,
            @RequestParam(defaultValue = "1") @Min(1) int page) {
        return ApiResponse.success(personnelLinks.candidates(memberPid, keyword, page, actorId));
    }

    @PutMapping("/{memberPid}/personnel/{employeePid}")
    @RequirePermission(MetaPermission.TENANT_MEMBER_MANAGE_PERSONNEL_LINK)
    @DisallowImpersonation
    public ApiResponse<Void> linkPersonnel(@PathVariable String memberPid, @PathVariable String employeePid,
            @CurrentUserId Long actorId) {
        personnelLinks.link(memberPid, employeePid, actorId);
        return ApiResponse.success();
    }

    @DeleteMapping("/{memberPid}/personnel/{employeePid}")
    @RequirePermission(MetaPermission.TENANT_MEMBER_MANAGE_PERSONNEL_LINK)
    @DisallowImpersonation
    public ApiResponse<Void> unlinkPersonnel(@PathVariable String memberPid, @PathVariable String employeePid,
            @CurrentUserId Long actorId) {
        personnelLinks.unlink(memberPid, employeePid, actorId);
        return ApiResponse.success();
    }

    @PostMapping("/{memberPid}/mobile/send-code")
    @RequirePermission(MetaPermission.TENANT_MEMBER_MOBILE_REBIND)
    @DisallowImpersonation
    public ApiResponse<Void> sendMobileCode(
            @PathVariable String memberPid, @CurrentUserId Long actorId,
            @Valid @RequestBody MobileDestination request, HttpServletRequest rawRequest) {
        mobileBindingService.send(memberPid, actorId, request.mobile(), rawRequest.getRemoteAddr());
        return ApiResponse.success();
    }

    @PostMapping("/{memberPid}/mobile/confirm")
    @RequirePermission(MetaPermission.TENANT_MEMBER_MOBILE_REBIND)
    @DisallowImpersonation
    public ApiResponse<Void> confirmMobile(
            @PathVariable String memberPid, @CurrentUserId Long actorId,
            @Valid @RequestBody MobileConfirmation request) {
        mobileBindingService.confirm(memberPid, actorId, request.mobile(), request.code());
        return ApiResponse.success();
    }

    public record MobileDestination(@NotBlank String mobile) {}
    public record MobileConfirmation(@NotBlank String mobile, @Pattern(regexp = "[0-9]{6}") @NotBlank String code) {}

    @PostMapping("/search")
    @ResponseBody
    public ApiResponse<PaginationResult<MemberSearchOption>> searchMembers(
            @RequestBody MemberQueryRequest request,
            @CurrentUserId Long userId) {
        
        PaginationResult<MemberSearchOption> result = memberApplicationService.searchMembers(request, userId);
        return ApiResponse.success(result);
    }

    @GetMapping("/current/teams")
    @ResponseBody
    public ApiResponse<List<String>> getCurrentUserTeams() {
        return ApiResponse.success(currentUserTeamResolver.resolveCurrentUserTeamIds());
    }

    @GetMapping("/{memberPid}")
    @ResponseBody
    public ApiResponse<MemberResponse> getMember(
            @PathVariable String memberPid,
            @CurrentUserId Long userId) {
        
        MemberResponse response = memberApplicationService.getMemberById(memberPid, userId);
        return ApiResponse.success(response);
    }

    @PostMapping("/{memberPid}/approve")
    @RequirePermission(MetaPermission.TENANT_MEMBER_MANAGE)
    @ResponseBody
    public ApiResponse<Boolean> approveMember(
            @PathVariable String memberPid,
            @RequestBody ApproveRequest approveRequest,
            @CurrentUserId Long userId) {
        
        boolean result = memberApplicationService.approveMember(memberPid,  approveRequest.getAction(), approveRequest.getReason(), userId);
        return ApiResponse.success(result);
    }

    @PutMapping("/{memberPid}/status")
    @RequirePermission(MetaPermission.TENANT_MEMBER_MANAGE)
    @ResponseBody
    public ApiResponse<Boolean> updateMemberStatus(
            @PathVariable String memberPid,
            @RequestBody MemberLifecycleRequest approveRequest,
            @CurrentUserId Long userId) {
        
        boolean result = memberApplicationService.updateMemberStatus(
                memberPid, approveRequest.getAction(), approveRequest.getReason(),
                approveRequest.getTargetMemberPid(), userId);
        return ApiResponse.success(result);
    }

    @DeleteMapping("/{memberPid}")
    @RequirePermission(MetaPermission.TENANT_MEMBER_MANAGE)
    @ResponseBody
    public ApiResponse<Boolean> removeMember(
            @PathVariable String memberPid,
            @RequestParam(required = false) String targetMemberPid,
            @CurrentUserId Long userId) {
        
        boolean result = memberApplicationService.removeMember(memberPid, targetMemberPid, userId);
        return ApiResponse.success(result);
    }

    @GetMapping("/{memberPid}/offboarding-impact")
    public ApiResponse<TenantMemberOffboardingImpactResponse> inspectOffboardingImpact(
            @PathVariable String memberPid,
            @RequestParam(required = false) String targetMemberPid,
            @RequestParam(defaultValue = "remove") String action,
            @CurrentUserId Long userId) {
        return ApiResponse.success(memberApplicationService.inspectOffboardingImpact(
                memberPid, targetMemberPid, action, userId));
    }

    @GetMapping("/{memberPid}/offboarding-candidates")
    public ApiResponse<List<TenantMemberOffboardingCandidate>> listOffboardingCandidates(
            @PathVariable String memberPid,
            @RequestParam(defaultValue = "remove") String action,
            @CurrentUserId Long userId) {
        return ApiResponse.success(memberApplicationService.listOffboardingCandidates(memberPid, action, userId));
    }

    @GetMapping("/{memberPid}/teams")
    @ResponseBody
    public ApiResponse<List<Map<String, Object>>> getMemberTeams(@PathVariable String memberPid) {
        return ApiResponse.success(memberApplicationService.getMemberTeams(memberPid));
    }

    @PostMapping("/batch-delete")
    @RequirePermission(MetaPermission.TENANT_MEMBER_MANAGE)
    @ResponseBody
    public ApiResponse<Boolean> batchRemoveMembers(
            @RequestBody List<String> memberPids,
            @CurrentUserId Long userId) {

        boolean result = memberApplicationService.batchRemoveMembers(memberPids, userId);
        return ApiResponse.success(result);
    }

    /**
     * Batch enable/disable members. Each member transitions independently —
     * a failure on one member does not roll the others back.
     * Action values match the single-member status endpoint:
     * active | inactive | suspended.
     */
    @PostMapping("/batch-status")
    @RequirePermission(MetaPermission.TENANT_MEMBER_MANAGE)
    @ResponseBody
    public ApiResponse<Map<String, Object>> batchUpdateMemberStatus(
            @RequestBody BatchMemberStatusRequest request,
            @CurrentUserId Long userId) {

        List<String> memberPids = request.getMemberPids();
        if (memberPids == null || memberPids.isEmpty()) {
            throw new RootUnCheckedException(ResponseCode.BadParam, "memberPids is required");
        }
        if (memberPids.size() > MAX_BATCH_SIZE) {
            throw new RootUnCheckedException(ResponseCode.BadParam,
                    "Batch size is limited to " + MAX_BATCH_SIZE + " members");
        }

        int succeeded = 0;
        List<Map<String, String>> failed = new ArrayList<>();
        for (String memberPid : memberPids) {
            try {
                memberApplicationService.updateMemberStatus(
                        memberPid, request.getAction(), request.getReason(), null, userId);
                succeeded++;
            } catch (Exception e) {
                log.warn("Batch status transition failed for member {}: {}", memberPid, e.getMessage());
                failed.add(Map.of("memberPid", memberPid,
                        "error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
            }
        }
        return ApiResponse.success(Map.of("succeeded", succeeded, "failed", failed));
    }
}
