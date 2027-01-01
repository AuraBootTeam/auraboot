package com.auraboot.framework.datasync;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import lombok.Data;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.web.bind.annotation.*;

import java.util.Set;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import org.springframework.http.ResponseEntity;

/**
 * REST endpoint for data sync subscription management.
 * Frontend calls subscribe after SSE connection established.
 */
@Slf4j
@RestController
@RequestMapping("/api/data-sync")
@RequiredArgsConstructor
@AuthenticatedAccess("SSE push-channel subscription bookkeeping (binds an existing SSE connection id to model codes); no tenant records are read or returned by this endpoint")
public class DataSyncController {

    private final DataSyncSseRegistry sseRegistry;

    private final Optional<DataSyncBindingRelay> relay;

    @PostMapping("/subscribe")
    public CompletableFuture<ResponseEntity<BindingResult>> subscribe(@RequestBody SubscribeRequest request) {
        Long tenant = MetaContext.getCurrentTenantId();
        Long user = MetaContext.getCurrentUserId();
        Long id = request.getConnectionId();
        Set<String> codes = request.getModelCodes();
        if (user == null || tenant == null) return CompletableFuture.completedFuture(ResponseEntity.status(403).build());
        if (id == null || id <= 0 || id >= (1L << 53) || !DataSyncBindingRelay.valid(codes)) {
            return CompletableFuture.completedFuture(ResponseEntity.badRequest().build());
        }
        if (sseRegistry.bind(id,tenant,user,codes)) return CompletableFuture.completedFuture(ResponseEntity.ok(new BindingResult("0",true)));
        return relay.map(peer -> peer.forward(id,tenant,user,codes))
                .orElseGet(() -> CompletableFuture.completedFuture(false))
                .thenApply(applied -> applied ? ResponseEntity.ok(new BindingResult("0",true)) : ResponseEntity.status(503).build());
    }

    public record BindingResult(String code, boolean success) {}

    @Data
    public static class SubscribeRequest {
        private Long connectionId;
        private Set<String> modelCodes;
    }
}
