package com.auraboot.framework.tenant.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.menu.service.ShellReads;
import com.auraboot.framework.tenant.dao.mapper.TenantMemberMapper;
import com.auraboot.framework.tenant.dao.mapper.TenantMemberMapper.SpaceRole;
import com.auraboot.framework.tenant.dto.UserSpaceDTO;
import com.auraboot.framework.saas.config.service.SystemModeService;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Objects;
import java.util.stream.Collectors;

@org.springframework.stereotype.Service
@lombok.RequiredArgsConstructor
public class UserSpaceService {
    private final TenantMemberMapper memberships;
    private final SystemModeService systemModeService;

    public List<UserSpaceDTO> listForUser(Long userId) {
        if (userId == null) return List.of();
        var rows = ShellReads.home(MetaContext.exists() ? MetaContext.getCurrentTenantId() : null, userId,
                ShellReads.HomeInput.SPACES, () -> MetaContext.runWithoutTenantFilter(
                        () -> List.copyOf(memberships.findSpaceRoles(userId))));
        ShellReads.recordPlatformEntry(userId,
                rows.stream().anyMatch(SpaceRole::platformEntry));
        if (rows.isEmpty()) return List.of();
        var membershipsById = rows.stream().collect(Collectors.groupingBy(
                SpaceRole::memberId, LinkedHashMap::new, Collectors.toList()));
        boolean single = systemModeService.isSingleTenant();
        Long defaultTenantId = single ? systemModeService.getDefaultTenantId() : null;
        boolean hasBusiness = false;
        List<UserSpaceDTO> spaces = new ArrayList<>();
        for (var group : membershipsById.values()) {
            var tenant = group.getFirst();
            Long tenantId = tenant.tenantId();
            boolean isSystem = "System".equals(tenant.name());
            var roleCodes = group.stream().map(SpaceRole::roleCode).filter(Objects::nonNull).distinct().toList();
            if (single) {
                boolean defaultBusinessSpace = !isSystem && tenantId.equals(defaultTenantId);
                boolean platformOperatorSpace = isSystem && roleCodes.contains("platform_admin");
                if (!defaultBusinessSpace && !platformOperatorSpace) {
                    continue;
                }
            }

            spaces.add(UserSpaceDTO.builder()
                    .tenantId(tenantId)
                    .tenantName(tenant.name())
                    .tenantDisplayName(tenant.displayName())
                    .spaceType(isSystem ? "platform" : "business")
                    .roleCodes(roleCodes)
                    .isDefault(!isSystem && !hasBusiness)
                    .build());
            if (!isSystem) hasBusiness = true;
        }

        return spaces;
    }
}
