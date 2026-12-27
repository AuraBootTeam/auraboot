package com.auraboot.framework.agent.provider;

import com.auraboot.framework.application.security.AdminRoleChecker;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.currency.service.CurrencyService;
import com.auraboot.framework.permission.enums.RoleCodes;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.time.LocalDate;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

/** Same tenant and role as the exchange-rate administration surface. No model-supplied rates. */
@Service
@RequiredArgsConstructor
class MetricExchange {
    private final AdminRoleChecker roles;
    private final CurrencyService rates;

    record Quote(BigDecimal factor, LocalDate effective) {}

    Quote quote(String source, String target, LocalDate asOf) {
        Long tenant = MetaContext.getCurrentTenantId();
        Long user = MetaContext.getCurrentUserId();
        if (tenant == null || user == null || !roles.hasRole(tenant, user, RoleCodes.TENANT_ADMIN)) {
            throw unavailable();
        }
        var result = rates.convert(BigDecimal.ONE, source, target, asOf, tenant);
        if (result == null || result.isTriangulated() || result.getRateUsed() == null
                || result.getRateUsed().signum() <= 0 || result.getRateDate() == null
                || result.getRateDate().isAfter(asOf)) {
            throw unavailable();
        }
        return new Quote(result.getRateUsed(), result.getRateDate());
    }
}
