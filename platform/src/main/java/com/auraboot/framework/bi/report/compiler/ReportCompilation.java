package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import com.auraboot.framework.bi.dao.entity.ReportEntity;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import java.util.*;
import java.util.function.Function;

/** Structural compilation only. The client never receives data sources or executable specs. */
public final class ReportCompilation {
    @Schema(name = "ReportCompilationPreview")
    public record Preview(
            String mode,
            String digest,
            String ir,
            int steps,
            int edges,
            int stages,
            String sourceId,
            Diagnostic diagnostic,
            Inspection inspection) {}

    /** Indices only. Never send step names, executable specs or bound child plans. */
    @Schema(name = "ReportPlanNode")
    public record Node(String operation, int sourceIndex, int stage, List<Integer> inputs) {}

    @Schema(name = "ReportPlanInspection")
    public record Inspection(
            long bindMicros,
            long scheduleMicros,
            List<Integer> widths,
            boolean truncated,
            List<Node> nodes) {}

    static Inspection inspect(
            Plan plan, List<Stage> stages, int edges, long bindMicros, long scheduleMicros) {
        var widths = stages.stream().map(stage -> stage.tasks().size()).toList();
        // An incomplete graph could incorrectly imply that an edit has no dependents.
        if (plan.steps().size() > 4096 || edges > 32768)
            return new Inspection(bindMicros, scheduleMicros, widths, true, List.of());
        var index = new HashMap<String, Integer>();
        var levels = new HashMap<String, Integer>();
        for (var stage : stages)
            for (var task : stage.tasks()) levels.put(task.step(), stage.level());
        var nodes = new ArrayList<Node>();
        for (var step : plan.steps()) {
            var pointer = step.pointer();
            int source =
                    step.op() == Op.LAYOUT
                            ? -1
                            : Integer.parseInt(pointer.substring(pointer.lastIndexOf('/') + 1));
            nodes.add(
                    new Node(
                            step.op().name(),
                            source,
                            levels.get(step.id()),
                            step.inputs().stream().map(index::get).toList()));
            index.put(step.id(), index.size());
        }
        return new Inspection(bindMicros, scheduleMicros, widths, false, List.copyOf(nodes));
    }

    private final Function<String, ReportEntity> lookup;
    private final Map<String, String> children = new TreeMap<>();
    private final Map<String, JsonNode> parameters = new HashMap<>();
    private final Set<String> active = new HashSet<>();

    private ReportCompilation(Function<String, ReportEntity> lookup) {
        this.lookup = lookup;
    }

    public record Bound(Plan plan, String digest) {}

    public static Bound bindDocument(
            String code, JsonNode doc, Function<String, ReportEntity> lookup) {
        var compiler = new ReportCompilation(lookup);
        var plan = compiler.bind(code, doc);
        var digest =
                compiler.children.isEmpty()
                        ? plan.digest()
                        : hash(List.of(plan.digest(), compiler.children));
        return new Bound(plan, digest);
    }

    public static Preview preview(
            String code, JsonNode input, Function<String, ReportEntity> lookup) {
        JsonNode doc = input;
        try {
            long start = System.nanoTime();
            doc = ReportContract.unpack(input);
            var bound = bindDocument(code, doc, lookup);
            var plan = bound.plan();
            var digest = bound.digest();
            long boundAt = System.nanoTime();
            var stages = schedule(plan);
            long scheduledAt = System.nanoTime();
            int edges = plan.steps().stream().mapToInt(s -> s.inputs().size()).sum();
            return new Preview(
                    plan.mode(),
                    digest,
                    plan.version(),
                    plan.steps().size(),
                    edges,
                    stages.size(),
                    null,
                    null,
                    inspect(
                            plan,
                            stages,
                            edges,
                            (boundAt - start) / 1000,
                            (scheduledAt - boundAt) / 1000));
        } catch (Failure ex) {
            String ptr = ex.error.pointer();
            while (!ptr.isEmpty() && !doc.at(ptr).has("id"))
                ptr = ptr.substring(0, ptr.lastIndexOf('/'));
            return new Preview(null, null, null, 0, 0, 0, str(doc.at(ptr), "id"), ex.error, null);
        }
    }

    private Plan bind(String code, JsonNode doc) {
        active.add(code);
        var plan = compile(doc);
        for (var step : plan.steps()) {
            if (step.op() != Op.CHILD) continue;
            var spec = step.spec().path("content");
            String ref = str(spec, "reportCode");
            require(!active.contains(ref), "CHILD_CYCLE", step.pointer());
            require(active.size() < 16 && children.size() < 128, "CHILD_LIMIT", step.pointer());
            var report = lookup.apply(ref);
            require(
                    report != null
                            && Objects.equals(
                                    report.getVersion(), spec.path("revision").intValue()),
                    "CHILD_REVISION",
                    step.pointer());
            if (!children.containsKey(ref)) {
                try {
                    var source = parse(report.getDsl());
                    var child = bind(ref, source);
                    parameters.put(ref, source.path("parameters"));
                    children.put(ref, child.digest());
                } catch (Failure e) {
                    throw new Failure(e.error.code(), "child", step.pointer(), List.of(ref));
                }
            }
            var targets = new HashSet<String>();
            var required = new HashSet<String>();
            for (var param : parameters.get(ref)) {
                targets.add(str(param, "id"));
                if (param.path("required").asBoolean() && !param.has("default"))
                    required.add(str(param, "id"));
            }
            for (var binding : spec.path("bindings")) {
                String name = str(binding, "parameter");
                require(targets.contains(name), "CHILD_PARAMETER", step.pointer());
                required.remove(name);
            }
            require(required.isEmpty(), "CHILD_PARAMETER", step.pointer());
        }
        active.remove(code);
        return plan;
    }

    private static JsonNode parse(String body) {
        try {
            return JSON.readTree(body == null ? "{}" : body);
        } catch (JsonProcessingException ex) {
            throw new BusinessException(ResponseCode.BadParam, "Invalid report JSON", ex);
        }
    }

    public static void validateWrite(
            ReportEntity report, ReportEntity existing, Function<String, ReportEntity> lookup) {
        var d = parse(report.getDsl());
        if (!d.has("workbookProof") && existing != null && existing.getDsl() != null
                && existing.getDsl().contains("workbookProof") && parse(existing.getDsl()).has("workbookProof"))
            throw new BusinessException(ResponseCode.BadParam, "WORKBOOK_ARCHIVE_REQUIRED");
        if (!"2.1.0".equals(str(d, "version")))
            throw new BusinessException(ResponseCode.BadParam, "REPORT_VERSION_REQUIRED");
        if (d.has("format"))
            throw new BusinessException(ResponseCode.BadParam, "UNPACK_TEMPLATE_FIRST");
        var result = preview(report.getCode(), d, lookup);
        if (result.diagnostic() != null)
            throw new BusinessException(
                    ResponseCode.BadParam,
                    result.diagnostic().code() + " " + result.diagnostic().pointer());
    }
}
