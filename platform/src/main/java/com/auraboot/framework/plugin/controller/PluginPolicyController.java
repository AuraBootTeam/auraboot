package com.auraboot.framework.plugin.controller;

import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.plugin.service.PluginPolicyRuntime;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import java.util.*;

@RestController
@RequestMapping("/api/plugins")
@RequiredArgsConstructor
public class PluginPolicyController {
    private final PluginPolicyRuntime runtime;

    @PostMapping("/{pluginId}/{kind:rules|sla}/{key}/evaluate")
    @RequirePermission(MetaPermission.COMMAND_EXECUTE)
    public ResponseEntity<?> evaluatePluginPolicy(@PathVariable String pluginId, @PathVariable String kind,
                                      @PathVariable String key, @RequestBody PluginPolicyRuntime.PluginPolicyInput input) {
        try {
            return ResponseEntity.ok(ApiResponse.success(runtime.evaluate(pluginId,kind,key,input)));
        } catch (NoSuchElementException e) {
            return ResponseEntity.notFound().build();
        } catch (ConcurrentModificationException e) {
            return ResponseEntity.status(409).body(Map.of("error","Review installed plugin version"));
        } catch (IllegalArgumentException | java.time.DateTimeException e) {
            return ResponseEntity.status(422).body(Map.of("error","Invalid policy facts or time interval"));
        }
    }
}
