package com.auraboot.framework.plugin;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import com.auraboot.framework.plugin.extension.WorkflowCapability.WorkflowRequest;
import com.auraboot.framework.plugin.pf4j.WorkflowCapabilityRegistry;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

/** Optional approval UI contract. Never expose arbitrary registry operations to HTTP. */
@RestController
@RequestMapping("/api/approval-access")
@AuthenticatedAccess("Provider checks permissions and scopes tasks to the authenticated tenant and actor")
@RequiredArgsConstructor
public class ApprovalAccessController {
    private final WorkflowCapabilityRegistry workflows;
    private static final String OP = "approval.access.v1";
    private static final Set<String> COMMANDS = Set.of(
            "create", "deploy", "undeploy", "remove", "inspect", "start", "approve");

    @GetMapping
    public ApiResponse<Map<String, Object>> access() {
        if (!workflows.available(OP)) return ApiResponse.success(Map.of("available", false));
        return invoke("access", Map.of());
    }

    @GetMapping("/catalog")
    public ApiResponse<Map<String, Object>> catalog() {
        return invoke("catalog", Map.of());
    }

    @GetMapping("/current")
    public ApiResponse<Map<String, Object>> current(@RequestParam String instance) {
        return invoke("current", Map.of("instance", instance));
    }

    @PostMapping("/templates/{command}")
    public ApiResponse<Map<String, Object>> template(
            @PathVariable String command, @RequestBody Map<String, Object> input) {
        if (!COMMANDS.contains(command)) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        return invoke(command, input);
    }

    private ApiResponse<Map<String, Object>> invoke(String action, Map<String, Object> input) {
        if (!workflows.available(OP)) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);
        var request = new WorkflowRequest(MetaContext.getCurrentTenantId(), MetaContext.getCurrentUserId(),
                Map.of("action", action, "input", input));
        try {
            return ApiResponse.success(workflows.execute(OP, request).payload());
        } catch (SecurityException denied) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        } catch (IllegalArgumentException invalid) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
    }
}
