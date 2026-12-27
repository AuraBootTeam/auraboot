package com.auraboot.framework.saas.bootstrap;

import com.auraboot.framework.auth.dto.AccessPolicyResponse;
import com.auraboot.framework.saas.bootstrap.constant.BootstrapMissingPart;
import com.auraboot.framework.menu.service.ShellReads;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.saas.bootstrap.dto.BootstrapStatusResponse;
import com.auraboot.framework.saas.config.service.SystemConfigService;
import com.auraboot.framework.saas.config.service.SystemModeService;
import com.auraboot.framework.saas.constant.BootstrapStatus;
import com.auraboot.framework.saas.constant.SystemConfigKeys;
import java.util.List;

/** Shared projection for public routes and authenticated shell initialization. */
public final class PublicPageSettings {
    private PublicPageSettings() {}

    public static AccessPolicyResponse policy(SystemModeService systemModeService) {
        if (systemModeService == null) {
            return AccessPolicyResponse.builder()
                    .deploymentMode("single")
                    .userRegistrationPolicy("closed")
                    .tenantProvisioningPolicy("disabled")
                    .partyCreationPolicy("approval_required")
                    .partyInvitationEnabled(false)
                    .actorSwitchEnabled(false)
                    .build();
        }
        return AccessPolicyResponse.builder()
                .deploymentMode(systemModeService.getMode().getCode())
                .userRegistrationPolicy(systemModeService.getUserRegistrationPolicy().getCode())
                .tenantProvisioningPolicy(systemModeService.getTenantProvisioningPolicy().getCode())
                .partyCreationPolicy(systemModeService.getPartyCreationPolicy().getCode())
                .partyInvitationEnabled(systemModeService.isPartyInvitationEnabled())
                .actorSwitchEnabled(systemModeService.isActorSwitchEnabled())
                .build();
    }

    public static BootstrapStatusResponse status(SystemConfigService systemConfigService,
                                                  BootstrapEngineService bootstrapEngineService) {
        boolean initialized = systemConfigService.isInitialized();
        String status = MetaContext.exists()
                ? ShellReads.home(MetaContext.getCurrentTenantId(), MetaContext.getCurrentUserId(),
                        ShellReads.HomeInput.BOOTSTRAP, () -> bootstrapEngineService.getProgress().getStatus())
                : bootstrapEngineService.getProgress().getStatus();
        boolean inProgress = BootstrapStatus.RUNNING.getCode().equals(status)
                          || BootstrapStatus.PENDING.getCode().equals(status);

        return BootstrapStatusResponse.builder()
                .initialized(initialized)
                .mode(systemConfigService.get(SystemConfigKeys.SYSTEM_MODE).orElse(null))
                .inProgress(inProgress)
                .missingParts(initialized ? List.of() : List.of(BootstrapMissingPart.SYSTEM_CONFIG))
                .reason(initialized ? null : "Bootstrap not completed")
                .build();
    }
}
