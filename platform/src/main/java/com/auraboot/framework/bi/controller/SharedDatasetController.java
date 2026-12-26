package com.auraboot.framework.bi.controller;

import static com.auraboot.framework.permission.constants.MetaPermission.REPORT_DEFINITION_MANAGE;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.bi.report.dataset.SemanticDrill;
import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.auraboot.framework.bi.report.runtime.SharedDatasets;
import com.auraboot.framework.bi.report.runtime.SharedDatasets.*;
import com.auraboot.framework.bi.service.ReportAggregateQueryService;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.meta.dto.AggregateQueryRequest;
import com.auraboot.framework.meta.entity.NamedQuery;
import com.auraboot.framework.meta.mapper.NamedQueryMapper;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.engine.PermissionEvaluator;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.semantic.entity.AbSemanticMetric;
import com.auraboot.framework.semantic.mapper.AbSemanticMetricMapper;
import com.auraboot.framework.semantic.mapper.AbSemanticModelMapper;
import com.auraboot.framework.semantic.parser.SemanticYamlParser;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import lombok.RequiredArgsConstructor;

import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

import java.util.*;

@RestController
@RequiredArgsConstructor
@RequestMapping("/api/report-datasets")
public class SharedDatasetController {
    private final SharedDatasets catalog;
    private final SemanticDrill drill;

    @PostMapping("/semantic/drill")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<SemanticDrill.DrillResult>> drill(
            @RequestBody SemanticDrill.DrillRequest input) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(drill.explore(input)));
    }

    private final NamedQueryService named;
    private final NamedQueryMapper queryGrants;
    private final PermissionEvaluator permissions;
    private final AbSemanticMetricMapper metrics;
    private final AbSemanticModelMapper models;
    private final SemanticYamlParser parser;
    private final ReportAggregateQueryService aggregates;

    @ExceptionHandler(Problem.class)
    ResponseEntity<ApiResponse<Void>> fail(Problem e) {
        return ResponseEntity.status(e.status)
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.error(e.status, e.getMessage()));
    }

    @ExceptionHandler(ReportCompiler.Failure.class)
    ResponseEntity<ApiResponse<Void>> invalid(ReportCompiler.Failure e) {
        return fail(new Problem(422, e.error.code() + " " + e.error.pointer()));
    }

    @ExceptionHandler(org.springframework.dao.ConcurrencyFailureException.class)
    ResponseEntity<ApiResponse<Void>> conflict() {
        return fail(new Problem(409, "REVISION_CONFLICT"));
    }

    @GetMapping
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<List<Entry>> list(@RequestParam(required = false) String code) {
        return ApiResponse.success(catalog.list(code));
    }

    private final UserPermissionService userPermissions;

    public record ExplorationFields(List<JsonNode> fields, List<String> grain, List<String> issues) {}

    @GetMapping("/explore/published")
    @RequirePermission(MetaPermission.REPORT_ANALYSIS_EXPLORE)
    public ApiResponse<SourcePage> explorationSources(
            @RequestParam(defaultValue = "") String query,
            @RequestParam(defaultValue = "all") String filter,
            @RequestParam(defaultValue = "") String code,
            @RequestParam(defaultValue = "") String cursor,
            @RequestParam(defaultValue = "8") int size) {
        return readableCatalog(query, filter, code, cursor, size);
    }

    @GetMapping("/business")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<SourcePage> businessSources(
            @RequestParam(defaultValue = "") String query,
            @RequestParam(defaultValue = "all") String filter,
            @RequestParam(defaultValue = "") String code,
            @RequestParam(defaultValue = "") String cursor,
            @RequestParam(defaultValue = "8") int size) {
        return readableCatalog(query, filter, code, cursor, size);
    }

    @PostMapping("/{code}/{revision}/certification")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<Integer> certifyDataset(@PathVariable String code, @PathVariable int revision,
            @RequestBody DatasetCertification decision) {
        return ApiResponse.success(catalog.certify(code, revision, decision));
    }

    private ApiResponse<SourcePage> readableCatalog(
            String query, String filter, String code, String cursor, int size) {
        var decisions = new HashMap<List<String>, Boolean>();
        var member = MetaContext.getCurrentMemberId();
        return ApiResponse.success(
                catalog.discover(
                        codes -> {
                            var grants =
                                    codes.isEmpty()
                                            ? List.<NamedQuery>of()
                                            : queryGrants.selectList(
                                                    new QueryWrapper<NamedQuery>()
                                                            .select(
                                                                    "code",
                                                                    "resource_code",
                                                                    "action_code",
                                                                    "status",
                                                                    "connector_pid")
                                                            .in("code", codes)
                                                            .eq("status", "published")
                                                            .isNull("connector_pid"));
                            return SourceGrants.forRequest(
                                    grants,
                                    (resource, action) ->
                                            decisions.computeIfAbsent(
                                                    List.of(resource, action),
                                                    k ->
                                                            permissions.canAction(
                                                                    member, resource, action)),
                                    () ->
                                            decisions.computeIfAbsent(
                                                    List.of("semantic"),
                                                    k ->
                                                            userPermissions.hasPermission(
                                                                    MetaContext.getCurrentUserId(),
                                                                    MetaPermission
                                                                            .META_SEMANTIC_USE)));
                        },
                        query,
                        filter,
                        code,
                        cursor,
                        size));
    }

    @GetMapping("/explore/{code}/{revision}/check")
    @RequirePermission(MetaPermission.REPORT_ANALYSIS_EXPLORE)
    public ApiResponse<ExplorationFields> fields(@PathVariable String code, @PathVariable int revision) {
        var check = catalog.publishedCheck(code, revision);
        return ApiResponse.success(new ExplorationFields(check.fields(), check.grain(), check.issues()));
    }

    @GetMapping("/published")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<List<Entry>> published() {
        return ApiResponse.success(catalog.published());
    }

    @GetMapping("/{code}/{revision}/check")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<Check> publishedCheck(
            @PathVariable String code, @PathVariable int revision) {
        return ApiResponse.success(catalog.publishedCheck(code, revision));
    }

    @GetMapping("/{code}/{revision}")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<Recipe> get(@PathVariable String code, @PathVariable int revision) {
        return ApiResponse.success(catalog.get(code, revision));
    }

    @PostMapping("/preflight")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<Check> preview(
            @RequestBody Recipe input, @RequestParam(required = false) Integer through) {
        return ApiResponse.success(catalog.preflight(input, through));
    }

    @PostMapping
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<Integer> change(@RequestBody Change input) {
        return ApiResponse.success(catalog.change(input));
    }

    public record Column(String id, String type, boolean sortable) {}

    public record Metric(String code, String version, Map<String, String> labels) {}

    @Schema(name = "SharedDatasetSource")
    public record Source(
            String code, String title, String version, List<Column> fields, List<Metric> metrics) {}

    @GetMapping("/queries")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<List<Source>> queries() {
        return ApiResponse.success(readableQueries());
    }

    private List<Source> readableQueries() {
        var result = new ArrayList<Source>();
        for (var q : named.findEnabled()) {
            if (!"published".equalsIgnoreCase(q.getStatus())
                    || q.getConnectorPid() != null
                    || q.getResourceCode() == null
                    || q.getActionCode() == null
                    || !permissions.canAction(
                            MetaContext.getCurrentMemberId(),
                            q.getResourceCode(),
                            q.getActionCode())) continue;
            result.add(
                    new Source(
                            q.getCode(),
                            q.getTitle(),
                            String.valueOf(q.getCurrentVersion()),
                            List.of(),
                            List.of()));
        }
        return result;
    }

    @GetMapping("/queries/{code}")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<Source> query(@PathVariable String code) {
        var q = named.describeExecution(code).definition();
        if (!"published".equalsIgnoreCase(q.getStatus())
                || q.getConnectorPid() != null
                || q.getResourceCode() == null
                || q.getActionCode() == null
                || !permissions.canAction(
                        MetaContext.getCurrentMemberId(), q.getResourceCode(), q.getActionCode()))
            throw new Problem(403, "QUERY_UNAVAILABLE");
        return ApiResponse.success(
                new Source(
                        code,
                        q.getTitle(),
                        String.valueOf(q.getCurrentVersion()),
                        q.getFields().stream()
                                .map(
                                        f ->
                                                new Column(
                                                        f.getFieldCode(),
                                                        f.getDataType(),
                                                        Boolean.TRUE.equals(f.getSortable())))
                                .toList(),
                        List.of()));
    }

    @GetMapping("/semantic")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<List<Source>> semantic() {
        var tenant = MetaContext.getCurrentTenantId();
        var result = new ArrayList<Source>();
        var all = models.listActiveByTenant(tenant);
        if (all.isEmpty()) return ApiResponse.success(result);
        var q = new AggregateQueryRequest();
        q.setSemanticModelCode(all.getFirst().getCode());
        q.setLimit(1);
        aggregates.validateAccess(q);
        var byModel =
                metrics.activeReportCatalog(tenant).stream()
                        .collect(
                                java.util.stream.Collectors.groupingBy(
                                        AbSemanticMetric::getSemanticModelPid));
        for (var m : all) {
            var yaml = parser.parse(m.getYamlSource());
            var fields =
                    yaml.getDimensions().stream()
                            .map(
                                    d ->
                                            new Column(
                                                    d.getCode(),
                                                    "time".equals(d.getType()) ? "date" : "string",
                                                    true))
                            .toList();
            Map<String, Map<String, String>> labels = new HashMap<>();
            yaml.getMetrics().forEach(metric -> labels.put(metric.getCode(), metric.getLabel()));
            var active =
                    byModel.getOrDefault(m.getPid(), List.of()).stream()
                            .filter(
                                    x ->
                                            "simple".equalsIgnoreCase(x.getMetricType())
                                                    || "ratio".equalsIgnoreCase(x.getMetricType()))
                            .map(
                                    x ->
                                            new Metric(
                                                    x.getCode(),
                                                    x.getVersion(),
                                                    labels.get(x.getCode())))
                            .toList();
            if (!active.isEmpty())
                result.add(new Source(m.getCode(), m.getCode(), m.getVersion(), fields, active));
        }
        return ApiResponse.success(result);
    }
}
