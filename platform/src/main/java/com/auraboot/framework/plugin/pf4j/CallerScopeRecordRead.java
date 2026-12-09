package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.exception.PermissionDeniedException;
import com.auraboot.framework.meta.exception.MetaRecordNotFoundException;
import com.auraboot.framework.meta.service.DynamicDataService;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.util.StringUtils;

/** Checks ordinary caller visibility without inheriting the active command's write permit. */
public final class CallerScopeRecordRead {
    private CallerScopeRecordRead() {}

    public static boolean canRead(DynamicDataService data, String model, String id) {
        if (!StringUtils.hasText(id)) return false;
        try {
            return MetaContext.runWithoutCommandPermit(() -> data.getByIdForProcessing(model, id)) != null;
        } catch (MetaRecordNotFoundException | AccessDeniedException | PermissionDeniedException denied) {
            return false;
        }
    }
}
