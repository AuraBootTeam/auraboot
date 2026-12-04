package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.plugin.extension.BackgroundDataAccessor;
import com.auraboot.framework.plugin.extension.TenantProjectionAccessor;
import com.auraboot.framework.plugin.extension.DataAccessorException;
import com.auraboot.framework.plugin.extension.DataAccessErrorCode;
import com.auraboot.framework.meta.exception.MetaRecordNotFoundException;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.BiPredicate;

/** Host bridge for tenant-bound, read-only projection commands. */
public final class TenantProjectionAccessorImpl implements TenantProjectionAccessor {

    private final long tenantId;
    private final BackgroundDataAccessor delegate;
    private final BiPredicate<String, String> callerRead;

    public TenantProjectionAccessorImpl(long tenantId, BackgroundDataAccessor delegate) {
        this(tenantId, delegate, (model, pid) -> false);
    }

    public TenantProjectionAccessorImpl(long tenantId, BackgroundDataAccessor delegate,
                                        BiPredicate<String, String> callerRead) {
        this.tenantId = tenantId;
        this.delegate = Objects.requireNonNull(delegate, "delegate");
        this.callerRead = Objects.requireNonNull(callerRead, "callerRead");
    }

    @Override
    public boolean canReadInCallerScope(String modelCode, String recordId) {
        return Long.valueOf(tenantId).equals(MetaContext.getCurrentTenantId())
                && callerRead.test(modelCode, recordId);
    }

    @Override
    public Map<String, Object> getById(String modelCode, String recordId) {
        try {
            return delegate.getById(tenantId, modelCode, recordId);
        } catch (MetaRecordNotFoundException unavailable) {
            // CATCH: tenant-bound SPI boundary; retain diagnostics in the cause and expose a coded denial.
            throw new DataAccessorException(DataAccessErrorCode.PERMISSION_DENIED, unavailable);
        }
    }

    @Override
    public com.auraboot.framework.plugin.extension.DataPage queryPage(String modelCode,
            com.auraboot.framework.plugin.extension.DataPageQuery query) {
        return delegate.queryPage(tenantId, modelCode, query);
    }

    @Override
    public List<Map<String, Object>> query(String modelCode, Map<String, Object> filters) {
        return delegate.query(tenantId, modelCode, filters);
    }

    @Override
    public List<Map<String, Object>> queryIn(String modelCode, String fieldName,
                                             Collection<?> values) {
        return delegate.queryIn(tenantId, modelCode, fieldName, values);
    }
}
