package com.auraboot.framework.openplatform.controller;

import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.ApplicationView;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.CreateApplicationRequest;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.CredentialSecret;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.CredentialView;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.InstallApplicationRequest;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.InstallationView;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.ApplicationMemberView;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.OpenPlatformAccessView;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.CallAuditView;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.OperationsOverview;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.RotateCredentialRequest;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.RotatedCredentialSecret;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.UpdateInstallationScopesRequest;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.UpsertApplicationMemberRequest;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.WebhookDeliveryView;
import com.auraboot.framework.openplatform.dto.OpenPlatformDtos.WebhookSubscriptionHealthView;
import com.auraboot.framework.openplatform.service.OpenApiEventCatalog;
import com.auraboot.framework.openplatform.service.OpenPlatformManagementService;
import com.auraboot.framework.openplatform.service.OpenApiCapabilityRegistry;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
@RequestMapping("/api/open-platform")
@AuthenticatedAccess("Tenant-scoped Open Platform collaboration is authorized by the service per application")
@RequiredArgsConstructor
public class OpenPlatformManagementController {
    private final OpenPlatformManagementService managementService;
    private final OpenApiCapabilityRegistry capabilityRegistry;
    private final OpenApiEventCatalog eventCatalog;

    @GetMapping("/access")
    public ApiResponse<OpenPlatformAccessView> getAccess() {
        return ApiResponse.success(managementService.getAccess());
    }

    @GetMapping("/capabilities")
    public ApiResponse<List<OpenApiCapabilityRegistry.Capability>> listCapabilities() {
        return ApiResponse.success(capabilityRegistry.list());
    }

    @GetMapping("/event-catalog")
    public ApiResponse<List<OpenApiEventCatalog.EventDescriptor>> listEventCatalog() {
        return ApiResponse.success(eventCatalog.externallyPublished());
    }

    @GetMapping("/applications")
    public ApiResponse<List<ApplicationView>> listApplications() {
        return ApiResponse.success(managementService.listApplications());
    }

    @PostMapping("/applications")
    public ApiResponse<ApplicationView> createApplication(@Valid @RequestBody CreateApplicationRequest request) {
        return ApiResponse.success(managementService.createApplication(request));
    }

    @PutMapping("/applications/{applicationPid}/members/{userPid}")
    public ApiResponse<ApplicationMemberView> upsertMember(
            @PathVariable String applicationPid, @PathVariable String userPid,
            @Valid @RequestBody UpsertApplicationMemberRequest request) {
        return ApiResponse.success(managementService.upsertMember(applicationPid, userPid, request));
    }

    @DeleteMapping("/applications/{applicationPid}/members/{userPid}")
    public ApiResponse<Void> removeMember(@PathVariable String applicationPid, @PathVariable String userPid) {
        managementService.removeMember(applicationPid, userPid);
        return ApiResponse.success();
    }

    @PostMapping("/applications/{applicationPid}/installations")
    public ApiResponse<InstallationView> install(@PathVariable String applicationPid,
                                                 @Valid @RequestBody InstallApplicationRequest request) {
        return ApiResponse.success(managementService.install(applicationPid, request));
    }

    @PostMapping("/installations/{installationPid}/credentials")
    public ApiResponse<CredentialSecret> createCredential(@PathVariable String installationPid) {
        return ApiResponse.success(managementService.createCredential(installationPid));
    }

    @GetMapping("/installations/{installationPid}/credentials")
    public ApiResponse<List<CredentialView>> listCredentials(@PathVariable String installationPid) {
        return ApiResponse.success(managementService.listCredentials(installationPid));
    }

    @PostMapping("/installations/{installationPid}/credentials/{credentialPid}/rotate")
    public ApiResponse<RotatedCredentialSecret> rotateCredential(
            @PathVariable String installationPid, @PathVariable String credentialPid,
            @Valid @RequestBody RotateCredentialRequest request) {
        return ApiResponse.success(managementService.rotateCredential(installationPid, credentialPid, request));
    }

    @GetMapping("/installations/{installationPid}/overview")
    public ApiResponse<OperationsOverview> getOverview(@PathVariable String installationPid,
                                                       @RequestParam(defaultValue = "24") int windowHours) {
        return ApiResponse.success(managementService.getOperationsOverview(installationPid, windowHours));
    }

    @GetMapping("/installations/{installationPid}/audits")
    public ApiResponse<List<CallAuditView>> listAudits(@PathVariable String installationPid,
            @RequestParam(required = false) String requestId, @RequestParam(required = false) Integer status,
            @RequestParam(defaultValue = "50") int limit, @RequestParam(defaultValue = "0") int offset,
            @RequestParam(required = false) String keyword, @RequestParam(required = false) String method,
            @RequestParam(defaultValue = "all") String statusClass,
            @RequestParam(defaultValue = "24") int windowHours,
            @ModelAttribute com.auraboot.framework.openplatform.dto.OpenPlatformDtos.CallAuditFilters filters) {
        return ApiResponse.success(managementService.searchCallAudits(installationPid, requestId, status,
                limit, offset, keyword, method, statusClass, windowHours, filters));
    }

    @GetMapping("/installations/{installationPid}/audits/{auditPid}")
    public ApiResponse<com.auraboot.framework.openplatform.dto.OpenPlatformDtos.CallAuditDetail> auditDetail(
            @PathVariable String installationPid, @PathVariable String auditPid) {
        return ApiResponse.success(managementService.getCallAuditDetail(installationPid, auditPid));
    }

    @GetMapping("/installations/{installationPid}/audits/{auditPid}/outcome")
    public ApiResponse<com.auraboot.framework.openplatform.dto.OpenPlatformDtos.CallAuditOutcome> callAuditOutcome(
            @PathVariable String installationPid, @PathVariable String auditPid) {
        return ApiResponse.success(managementService.getCallAuditOutcome(installationPid, auditPid));
    }

    @GetMapping("/installations/{installationPid}/webhook-deliveries")
    public ApiResponse<List<WebhookDeliveryView>> listWebhookDeliveries(
            @PathVariable String installationPid, @ModelAttribute com.auraboot.framework.openplatform.dto.OpenPlatformDtos.WebhookOperationsQuery filters) {
        return ApiResponse.success(managementService.searchWebhookDeliveries(installationPid, filters));
    }

    @GetMapping("/installations/{installationPid}/webhook-deliveries/{deliveryPid}")
    public ApiResponse<WebhookDeliveryView> webhookDelivery(@PathVariable String installationPid, @PathVariable String deliveryPid) {
        return ApiResponse.success(managementService.getWebhookDelivery(installationPid, deliveryPid));
    }

    @GetMapping("/installations/{installationPid}/webhook-deliveries/{deliveryPid}/attempts")
    public ApiResponse<List<com.auraboot.framework.webhook.mapper.WebhookDeliveryLogMapper.DeliveryAttempt>> webhookAttempts(
            @PathVariable String installationPid, @PathVariable String deliveryPid) {
        return ApiResponse.success(managementService.getWebhookDeliveryAttempts(installationPid, deliveryPid));
    }

    @GetMapping("/installations/{installationPid}/webhook-deliveries/{deliveryPid}/messages")
    public ApiResponse<com.auraboot.framework.webhook.mapper.WebhookDeliveryLogMapper.DeliveryMessages> webhookMessages(
            @PathVariable String installationPid, @PathVariable String deliveryPid) {
        return ApiResponse.success(managementService.getWebhookDeliveryMessages(installationPid, deliveryPid));
    }

    @GetMapping("/installations/{installationPid}/webhook-deliveries/overview")
    public ApiResponse<com.auraboot.framework.webhook.mapper.WebhookDeliveryLogMapper.DeliveryCounts> webhookOverview(
            @PathVariable String installationPid) {
        return ApiResponse.success(managementService.getWebhookDeliveryCounts(installationPid));
    }

    @PostMapping("/installations/{installationPid}/webhook-subscriptions/{subscriptionPid}/test")
    public ApiResponse<com.auraboot.framework.webhook.service.WebhookDispatchResult.Receipt> testWebhookSubscription(
            @PathVariable String installationPid, @PathVariable String subscriptionPid) {
        return ApiResponse.success(managementService.testWebhookSubscription(installationPid, subscriptionPid));
    }

    @GetMapping("/installations/{installationPid}/webhook-health")
    public ApiResponse<List<WebhookSubscriptionHealthView>> listWebhookHealth(
            @PathVariable String installationPid) {
        return ApiResponse.success(managementService.listWebhookHealth(installationPid));
    }

    @PostMapping("/installations/{installationPid}/webhook-deliveries/{deliveryPid}/replay")
    public ApiResponse<Void> replayWebhookDelivery(@PathVariable String installationPid,
                                                    @PathVariable String deliveryPid) {
        managementService.replayWebhookDelivery(installationPid, deliveryPid);
        return ApiResponse.success();
    }

    @DeleteMapping("/installations/{installationPid}/credentials/{credentialPid}")
    public ApiResponse<Void> revokeCredential(@PathVariable String installationPid,
                                              @PathVariable String credentialPid) {
        managementService.revokeCredential(installationPid, credentialPid);
        return ApiResponse.success();
    }

    @DeleteMapping("/installations/{installationPid}")
    public ApiResponse<Void> disableInstallation(@PathVariable String installationPid) {
        managementService.disableInstallation(installationPid);
        return ApiResponse.success();
    }

    @PutMapping("/installations/{installationPid}/scopes")
    public ApiResponse<InstallationView> updateScopes(@PathVariable String installationPid,
                                                       @Valid @RequestBody UpdateInstallationScopesRequest request) {
        return ApiResponse.success(managementService.updateScopes(installationPid, request));
    }

    @DeleteMapping("/applications/{applicationPid}")
    public ApiResponse<Void> disableApplication(@PathVariable String applicationPid) {
        managementService.disableApplication(applicationPid);
        return ApiResponse.success();
    }
}
