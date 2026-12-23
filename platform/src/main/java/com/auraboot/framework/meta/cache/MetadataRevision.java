package com.auraboot.framework.meta.cache;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.MetadataRevisionMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import java.util.function.Supplier;

/** One generation per read-only catalogue traversal. Never share a user projection. */
@Component
@RequiredArgsConstructor
public class MetadataRevision {
    private final MetadataRevisionMapper revisions;
    private record Scope(long tenant, long revision) {}
    private final ThreadLocal<Scope> traversal = new ThreadLocal<>();

    public String suffix() {
        Long tenant = MetaContext.getCurrentTenantId();
        if (tenant == null) throw new IllegalStateException("Metadata cache requires tenant");
        Scope scope = traversal.get();
        long token = scope != null && scope.tenant() == tenant ? scope.revision() : revisions.current(tenant);
        return tenant + ":v" + token;
    }

    public <T> T readCatalog(Supplier<T> reader) {
        long tenant = MetaContext.getCurrentTenantId();
        Scope previous = traversal.get();
        traversal.set(new Scope(tenant, revisions.current(tenant)));
        try {
            return reader.get();
        } finally {
            if (previous == null) traversal.remove();
            else traversal.set(previous);
        }
    }
}
