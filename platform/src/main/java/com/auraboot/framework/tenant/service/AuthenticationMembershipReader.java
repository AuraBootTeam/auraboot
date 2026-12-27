package com.auraboot.framework.tenant.service;

import java.util.List;
import com.auraboot.framework.tenant.dao.entity.TenantMember;

/** One live read for the JWT membership and its persisted bindings. */
public interface AuthenticationMembershipReader {
    record Membership(TenantMember member, List<Long> roleIds) {}
    Membership readAuthenticationMembership(Long tenantId, Long userId);
}
