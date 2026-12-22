package com.auraboot.framework.bi.controller;

import io.swagger.v3.oas.annotations.media.Schema;
import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;
import static com.auraboot.framework.permission.constants.MetaPermission.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.dataset.*;
import com.auraboot.framework.bi.service.ReportStorageService;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.http.*;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.web.bind.annotation.*;

import java.util.*;
import java.util.concurrent.Semaphore;

@RestController
@RequestMapping("/api/report-definitions/quality")
@RequiredArgsConstructor
public class ReportQualityController {
    private final DatasetEngine engine;
    private final RepairComparison repairs;

    @PostMapping("/repair")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<RepairComparison.ReportDifference>> compareRepair(
            @RequestBody RepairComparison.RepairInput input) {
        var rules = policy();
        require(slots.tryAcquire(), 429, "QUALITY_BUSY");
        try {
            return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                    .body(ApiResponse.success(repairs.compare(input, rules)));
        } catch (Problem known) {
            throw known;
        } catch (AccessDeniedException denied) {
            throw new Problem(403, "DENIED");
        } catch (RuntimeException invalid) {
            throw new Problem(422, "TRIAL_FAILED");
        } finally {
            slots.release();
        }
    }

    private final ReportStorageService storage;
    private final ObjectMapper json;
    private final Optional<QualityPolicy> repository;
    private final Semaphore slots = new Semaphore(3);

    @Schema(name = "ReportQualitySettings")
    public record Settings(boolean editable, QualityPolicy.Policy policy) {}
    @Schema(name = "ReportQualityInspection")
    public record Inspection(String pid, String title, int revision, String mode,
                             List<ReportAudit.Read> reads, ReportAudit.Assessment assessment,
                             int policyRevision, String failure) {}
    @Schema(name = "ReportQualitySelection")
    public record Selection(List<String> pids, Map<String, JsonNode> parameters) {}

    private static MetaContext.Snapshot identity() {
        var a = MetaContext.snapshot();
        require(a != null && a.tenantId() != null && a.memberId() != null
                        && (a.sessionContext() == null || !a.sessionContext().impersonation()),
                403, "IDENTITY");
        return a;
    }

    private QualityPolicy.Policy policy() {
        var a = identity();
        return repository.map(r -> r.load(a.tenantId(), Objects.requireNonNullElse(a.envId(), 0L)))
                .orElseGet(() -> new QualityPolicy.Policy(0, List.of()));
    }

    @GetMapping("/rules")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<Settings>> reportQualitySettings() {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(new Settings(repository.isPresent(), policy())));
    }

    @PutMapping("/rules")
    @RequirePermission(REPORT_PUBLICATION_REVIEW)
    public ApiResponse<Settings> reportQualityUpdate(@RequestBody QualityPolicy.Policy next) {
        var a = identity();
        require(repository.isPresent(), 403, "RULES_UNAVAILABLE");
        require(repository.orElseThrow().replace(a.tenantId(),
                Objects.requireNonNullElse(a.envId(), 0L), a.memberId(), next), 409, "RULES_CHANGED");
        return ApiResponse.success(new Settings(true, policy()));
    }

    @PostMapping("/inspect")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<Inspection> reportQualityInspect(@RequestBody DatasetEngine.Trial trial) {
        var policy = policy();
        require(slots.tryAcquire(), 429, "QUALITY_BUSY");
        try {
            return ApiResponse.success(execute(null, 0, trial, policy));
        } finally {
            slots.release();
        }
    }

    private Inspection execute(String pid, int revision, DatasetEngine.Trial trial,
                               QualityPolicy.Policy rules) {
        require(trial.dsl() != null && trial.code() != null
                && trial.code().matches("[A-Za-z][A-Za-z0-9_]{0,63}"), 422, "INVALID_REPORT");
        var doc = trial.dsl();
        String mode = doc.at("/layout/kind").asText();
        var fresh = new DatasetEngine.Trial(trial.code(), doc, trial.parameters(), null, null);
        var audit = new ReportAudit(true);
        try {
            audit.collect(() -> "block".equals(mode)
                    ? engine.blocks(fresh).preview() : engine.calculate(fresh).preview());
        } catch (AccessDeniedException denied) {
            throw new Problem(403, "DENIED");
        } catch (RuntimeException invalid) {
            throw new Problem(422, "TRIAL_FAILED");
        }
        var reads = audit.reads();
        return new Inspection(pid, doc.path("title").asText(), revision, mode, reads,
                ReportAudit.assess(mode, reads, rules.rules()), rules.revision(), null);
    }

    @PostMapping("/batch")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<List<Inspection>> reportQualityBatch(@RequestBody Selection input) {
        var ids = input.pids();
        require(ids != null && !ids.isEmpty() && ids.size() <= 8
                && ids.stream().allMatch(id -> id != null && !id.isBlank() && id.length() <= 64)
                && new HashSet<>(ids).size() == ids.size(), 422, "SELECTION");
        var rules = policy();
        var tenant = identity().tenantId();
        require(slots.tryAcquire(), 429, "QUALITY_BUSY");
        try {
            var items = new ArrayList<Inspection>();
            long start = System.nanoTime();
            for (String pid : ids) {
                String failure = "UNAVAILABLE";
                try {
                    require(System.nanoTime() - start < 25_000_000_000L, 429, "BUDGET");
                    var report = storage.findByPid(pid);
                    require(report != null && tenant.equals(report.getTenantId()), 404, "UNAVAILABLE");
                    var trial = new DatasetEngine.Trial(report.getCode(),
                            json.readTree(report.getDsl()), input.parameters(), null, null);
                    items.add(execute(pid, report.getVersion(), trial, rules));
                    continue;
                } catch (Problem error) {
                    if (error.status == 429) failure = "BUDGET";
                    if (error.status == 422) failure = "TRIAL_FAILED";
                } catch (Exception ignored) {
                    // Isolate a damaged definition without returning internal errors.
                }
                items.add(new Inspection(pid, null, 0, null, List.of(), null, rules.revision(), failure));
            }
            return ApiResponse.success(items);
        } finally {
            slots.release();
        }
    }

    @ExceptionHandler(Problem.class)
    ResponseEntity<ApiResponse<Void>> problem(Problem error) {
        return ResponseEntity.status(error.status).cacheControl(CacheControl.noStore())
                .body(ApiResponse.error(error.status, error.getMessage()));
    }
}
