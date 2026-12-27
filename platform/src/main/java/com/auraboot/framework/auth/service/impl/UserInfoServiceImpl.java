package com.auraboot.framework.auth.service.impl;

import com.auraboot.framework.menu.service.ShellReads;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.auth.dto.UserInfoResponse;
import com.auraboot.framework.auth.service.UserInfoService;
import com.auraboot.framework.auth.dto.CustomUserDetails;
import org.springframework.security.core.context.SecurityContextHolder;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.rbac.entity.Role;
import com.auraboot.framework.rbac.mapper.RoleMapper;
import com.auraboot.framework.tenant.service.TenantMemberService;
import com.auraboot.framework.user.dao.entity.User;
import com.auraboot.framework.user.service.UserPreferenceService;
import com.auraboot.framework.user.service.UserService;
import com.auraboot.framework.tenant.service.TenantPreferenceService;
import com.fasterxml.jackson.databind.JsonNode;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.util.*;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
public class UserInfoServiceImpl implements UserInfoService {

    private final UserService userService;
    private final RoleMapper roleMapper;
    private final UserPermissionService userPermissionService;
    private final UserPreferenceService userPreferenceService;
    private final TenantPreferenceService tenantPreferenceService;

    @Autowired(required = false)
    private TenantMemberService tenantMemberService;

    @Override
    public UserInfoResponse buildCurrentUserInfo(Long userId, String userPid, Long tenantId) {
        UserInfoResponse.UserDTO userDTO = buildUserDTO(userId, userPid, tenantId);

        // 2. Roles and permissions
        UserInfoResponse.PermissionsDTO permissionsDTO = buildPermissionsDTO(userId, tenantId);

        // 3. Preferences (user > tenant > default)
        UserInfoResponse.PreferencesDTO preferencesDTO = buildPreferencesDTO(userId, tenantId);

        return new UserInfoResponse(userDTO, permissionsDTO, preferencesDTO);
    }

    private UserInfoResponse.UserDTO buildUserDTO(Long userId, String userPid, Long tenantId) {
        var authentication = SecurityContextHolder.getContext().getAuthentication();
        CustomUserDetails.Profile profile;
        if (authentication != null && authentication.isAuthenticated()
                && authentication.getPrincipal() instanceof CustomUserDetails principal
                && userId != null && userId.equals(principal.getUserId())
                && userPid != null && userPid.equals(principal.getUserPid())
                && principal.getProfile() != null) {
            profile = principal.getProfile();
        } else {
            User user = userService.findByUserId(userId);
            if (user == null) {
                throw new BusinessException(ResponseCode.UserNotLoginInOrAccessTokenInvalid,
                        "The account for this session no longer exists");
            }
            profile = CustomUserDetails.Profile.from(user);
            userPid = user.getPid();
            userId = user.getId();
        }
        UserInfoResponse.UserDTO dto = new UserInfoResponse.UserDTO();
        dto.setId(String.valueOf(userId));
        dto.setPid(userPid);
        dto.setName(profile.name());
        dto.setEmail(profile.email());
        dto.setMobile(profile.mobile());
        dto.setTenantId(tenantId);
        if (tenantId != null && tenantMemberService != null) {
            dto.setTenantName(ShellReads.tenantName(tenantId, () -> tenantMemberService.getTenantNameById(tenantId)));
        }
        dto.setImgId(profile.imgId());
        return dto;
    }

    private UserInfoResponse.PermissionsDTO buildPermissionsDTO(Long userId, Long tenantId) {
        List<Role> roles = List.of();
        List<String> permissionCodes = List.of();

        if (tenantId != null) {
            Long memberId = MetaContext.getCurrentMemberId();
            roles = memberId != null ? ShellReads.read(tenantId, "profile-roles", memberId,
                    () -> roleMapper.findByMemberIdAndTenantId(memberId, tenantId)) : List.of();

            // Use the same effective codes as backend authorization, including
            // immutable Application Release roles in zero-import schools.
            permissionCodes = new ArrayList<>(userPermissionService.getUserPermissionCodes(userId));
        }

        List<UserInfoResponse.RoleDTO> roleDTOs = roles.stream()
                .map(UserInfoResponse.RoleDTO::fromEntity)
                .collect(Collectors.toList());

        return new UserInfoResponse.PermissionsDTO(roleDTOs, permissionCodes);
    }

    private UserInfoResponse.PreferencesDTO buildPreferencesDTO(Long userId, Long tenantId) {
        Map<String, JsonNode> userPrefs = ShellReads.read(tenantId, "user-ui", userId,
                () -> userPreferenceService.getPreferencesByPrefix(userId, "ui."));
        Map<String, JsonNode> tenantPrefs = tenantId != null
                ? ShellReads.read(tenantId, "tenant-ui", tenantId,
                    () -> tenantPreferenceService.getPreferencesByPrefix(tenantId, "ui."))
                : Map.of();

        UserInfoResponse.PreferencesDTO dto = new UserInfoResponse.PreferencesDTO();
        if (tenantId != null) {
            JsonNode theme = tenantPrefs.get("ui.theme");
            dto.setTenantDisplay(new UserInfoResponse.TenantDisplay(tenantId.toString(),
                    theme != null && theme.isObject() ? theme.deepCopy() : null));
        }
        // Timezone has NO server-imposed default: when neither the user nor the
        // tenant has set one, return null so the client falls back to its own
        // (browser/device) timezone. Forcing "UTC" here made every datetime
        // render in UTC regardless of where the user is (2026-06-03 incident).
        dto.setTimezone(resolvePreference(userPrefs, tenantPrefs, "ui.timezone", null));
        dto.setDateFormat(resolvePreference(userPrefs, tenantPrefs, "ui.date.format",
                UserInfoResponse.PreferencesDTO.DEFAULT_DATE_FORMAT));
        dto.setDatetimeFormat(resolvePreference(userPrefs, tenantPrefs, "ui.datetime.format",
                UserInfoResponse.PreferencesDTO.DEFAULT_DATETIME_FORMAT));
        dto.setTimeFormat(resolvePreference(userPrefs, tenantPrefs, "ui.time.format",
                UserInfoResponse.PreferencesDTO.DEFAULT_TIME_FORMAT));
        return dto;
    }

    private String resolvePreference(Map<String, JsonNode> userPrefs,
                                      Map<String, JsonNode> tenantPrefs,
                                      String key, String defaultValue) {
        JsonNode userVal = userPrefs.get(key);
        if (userVal != null && !userVal.isNull()) {
            String text = userVal.asText().trim();
            if (!text.isEmpty()) return text;
        }
        JsonNode tenantVal = tenantPrefs.get(key);
        if (tenantVal != null && !tenantVal.isNull()) {
            String text = tenantVal.asText().trim();
            if (!text.isEmpty()) return text;
        }
        return defaultValue;
    }
}
