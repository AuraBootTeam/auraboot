package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import com.auraboot.framework.bi.dao.entity.ReportEntity;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;
import java.util.function.Function;

/** Structural compilation only. The client never receives data sources or executable specs. */
public final class ReportCompilation {
    public record Preview(
            String mode,
            String digest,
            String ir,
            int steps,
            int edges,
            int stages,
            String sourceId,
            Diagnostic diagnostic) {}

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
            doc = ReportContract.unpack(input);
            var bound = bindDocument(code, doc, lookup);
            var plan = bound.plan();
            var digest = bound.digest();
            return new Preview(
                    plan.mode(),
                    digest,
                    plan.version(),
                    plan.steps().size(),
                    plan.steps().stream().mapToInt(s -> s.inputs().size()).sum(),
                    schedule(plan).size(),
                    null,
                    null);
        } catch (Failure ex) {
            String ptr = ex.error.pointer();
            while (!ptr.isEmpty() && !doc.at(ptr).has("id"))
                ptr = ptr.substring(0, ptr.lastIndexOf('/'));
            return new Preview(null, null, null, 0, 0, 0, str(doc.at(ptr), "id"), ex.error);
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

    private static boolean modern(JsonNode d) {
        return d.has("layout")
                || d.has("format")
                || d.has("datasets")
                || d.has("measures")
                || (d.has("version") && !str(d, "version").equals("1.0.0"))
                || (d.has("$schema") && !str(d, "$schema").equals("auraboot://schemas/report/v1"));
    }

    public static void validateWrite(
            ReportEntity report, ReportEntity existing, Function<String, ReportEntity> lookup) {
        var d = parse(report.getDsl());
        if (!modern(d)) {
            if (existing != null && modern(parse(existing.getDsl())))
                throw new BusinessException(ResponseCode.BadParam, "LOSSY_DOWNGRADE");
            return;
        }
        if (d.has("format"))
            throw new BusinessException(ResponseCode.BadParam, "UNPACK_TEMPLATE_FIRST");
        var result = preview(report.getCode(), d, lookup);
        if (result.diagnostic() != null)
            throw new BusinessException(
                    ResponseCode.BadParam,
                    result.diagnostic().code() + " " + result.diagnostic().pointer());
    }
}
