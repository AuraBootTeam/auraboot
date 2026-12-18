package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;
import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.auraboot.framework.meta.dto.*;
import com.auraboot.framework.meta.exception.NamedQueryRateLimitException;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.*;
import java.util.*;

/** Single-source numeric group barrier. The SQL adapter supplies mergeable, ordered partials. */
public final class ScaledGroup {
    public record Cost(
            int inputBudget,
            long projectedBytes,
            int inputRows,
            int partialRows,
            int spillRuns,
            long spillBytes) {}

    public record Output(Preparation.Result result, Cost cost) {}

    private static BigDecimal number(Map<String, Object> row, String id) {
        var n = new BigDecimal(row.get(id).toString());
        check(n.precision() <= 512 && Math.abs((long) n.scale()) <= 512, "PREP_PRECISION");
        return n;
    }

    static Output execute(
            NamedQueryService named,
            JsonNode doc,
            JsonNode step,
            boolean preview,
            Integer through) {
        var ds = doc.at("/datasets/0");
        var src = ds.path("source");
        var grain = names(ds.path("grain"), null);
        var fields = new ArrayList<JsonNode>();
        var types = new HashMap<String, String>();
        for (var f : ds.path("fields")) {
            fields.add(f);
            types.put(f.path("id").asText(), f.path("type").asText());
        }
        var empty = new Preparation.Table(fields, grain, List.of());
        var shape =
                Preparation.run(empty, Map.of(), List.of(step), doc.path("policy"), false).table();
        var metric = step.at("/metrics/0");
        String op = metric.path("op").asText(),
                value = metric.path("field").asText(),
                output = metric.path("id").asText();
        require(
                "namedQuery".equals(src.path("kind").asText())
                        && ds.path("filters").isEmpty()
                        && grain.size() == 1
                        && fields.size() == 3
                        && step.path("metrics").size() == 1
                        && shape.grain().size() == 1
                        && !op.equals("distinct"),
                422,
                "PREP_SCALE_SHAPE");
        String key = shape.grain().getFirst(), id = grain.getFirst();
        require(
                !key.equals(id)
                        && "integer".equals(types.get(id))
                        && "integer".equals(types.get(key))
                        && "decimal".equals(types.get(value)),
                422,
                "PREP_SCALE_TYPES");
        boolean nullable =
                fields.stream()
                        .anyMatch(
                                f ->
                                        value.equals(f.path("id").asText())
                                                && f.path("nullable").asBoolean());
        var query = new NamedQueryDataExportRequest();
        query.setFields(List.of(id, key, value));
        query.setParameters(DatasetReader.arguments(src, Map.of()));
        String code = src.path("queryCode").asText();
        var definition = named.describeExecution(code);
        var policy = definition.definition().getPolicy();
        int limit =
                Math.min(
                        Math.min(2000000, doc.at("/execution/maxExport").asInt(2000000)),
                        policy == null || policy.getExportMaxRows() == null
                                ? 50000
                                : policy.getExportMaxRows());
        require(limit > 0, 422, "PREP_INPUT_LIMIT");
        query.setLimit(limit);
        var sample = new ArrayList<Map<String, Object>>();
        int[] stats = {0, 0};
        try (var store =
                new PartialStore(
                        op, Math.min(50000, doc.at("/execution/maxStored").asInt(50000)))) {
            named.streamReport(
                    code,
                    query,
                    new NamedQueryService.ReportStream(
                            grain,
                            definition.fingerprint(),
                            row -> {
                                int n = number(row, "nrows").intValueExact(),
                                        present = number(row, "nvalues").intValueExact();
                                require(
                                        number(row, "invalid").signum() == 0
                                                && (nullable || n == present),
                                        422,
                                        "PREP_1_INVALID_INPUT");
                                var bucket = number(row, "bucket").toBigIntegerExact();
                                var p = new SharedRow.Part(op);
                                p.denominator = BigDecimal.valueOf(present);
                                if (op.equals("count")) p.numerator = p.denominator;
                                else if (present > 0) {
                                    if (op.equals("min") || op.equals("max"))
                                        p.bound = number(row, op.equals("min") ? "lo" : "hi");
                                    else p.numerator = number(row, "total");
                                }
                                if (preview && sample.size() < 10) {
                                    var r = new LinkedHashMap<String, Object>();
                                    r.put(id, number(row, "firstgrain").toBigIntegerExact());
                                    r.put(key, bucket);
                                    r.put(value, present == 0 ? null : number(row, "total"));
                                    sample.add(r);
                                }
                                stats[0] += n;
                                stats[1]++;
                                store.add(bucket, p);
                            },
                            new NamedQueryPartials(id, key, value)));
            var rows = new ArrayList<Map<String, Object>>();
            store.finish()
                    .forEach(
                            (k, p) -> {
                                var row = new SharedRow();
                                row.put(key, k);
                                if (op.equals("sum") && p.denominator.signum() == 0)
                                    row.put(output, null);
                                else row.bind(output, p, false);
                                rows.add(row);
                            });
            var stages = new ArrayList<Preparation.Stage>();
            if (preview)
                stages.add(
                        new Preparation.Stage(
                                0, "source", 0, stats[0], stats[0], fields, grain, sample));
            boolean sourceOnly = Integer.valueOf(0).equals(through);
            if (preview && !sourceOnly)
                stages.add(
                        new Preparation.Stage(
                                1,
                                "group",
                                1,
                                stats[0],
                                rows.size(),
                                shape.fields(),
                                shape.grain(),
                                rows.stream().limit(10).toList()));
            var table =
                    sourceOnly
                            ? new Preparation.Table(fields, grain, sample)
                            : new Preparation.Table(shape.fields(), shape.grain(), rows);
            return new Output(
                    new Preparation.Result(table, stages),
                    new Cost(
                            limit,
                            limit * 3L * 16,
                            stats[0],
                            stats[1],
                            store.runs(),
                            store.bytes()));
        } catch (NamedQueryPartials.SourceLimit ex) {
            throw new Problem(413, "PREP_1_INPUT_LIMIT");
        } catch (NamedQueryRateLimitException ex) {
            throw new Problem(429, "PREP_1_RATE_LIMIT");
        }
    }
}
