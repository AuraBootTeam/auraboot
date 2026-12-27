package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.dao.entity.ReportEntity;
import com.auraboot.framework.bi.report.dataset.*;
import com.auraboot.framework.bi.service.ReportStorageService;
import com.auraboot.framework.versioning.service.VersionHistoryService;
import com.fasterxml.jackson.databind.JsonNode;

import lombok.RequiredArgsConstructor;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

import java.math.BigDecimal;
import java.util.*;

@Service
@RequiredArgsConstructor
public class AnalysisConversion {
    private final AnalysisDrafts drafts;
    private final RunSecurity security;
    private final DatasetEngine engine;
    private final ReportStorageService storage;
    private final VersionHistoryService history;

    public record Conversion(
            JsonNode source,
            JsonNode target,
            UUID draftId,
            int revision,
            UUID attempt,
            String token) {}

    public record Tuple(List<Object> key, Map<String, String> values) {}

    public record Ledger(List<Tuple> rows, Map<String, String> totals) {}

    public record Comparison(
            Ledger before, Ledger after, String verdict, String token, String pid) {}

    static String decimal(BigDecimal n) {
        return n == null ? null : n.stripTrailingZeros().toPlainString();
    }

    private static Map<String, String> values(Map<String, BigDecimal> raw) {
        Map<String, String> out = new TreeMap<>();
        raw.forEach((k, v) -> out.put(k, decimal(v)));
        return out;
    }

    private Ledger block(JsonNode doc) {
        BlockFacts.requireExploration(doc);
        var facts = engine.blocks(new DatasetEngine.Trial("Explore", doc, Map.of(), null, null));
        var table = doc.at("/layout/blocks/0");
        var rows = facts.groups(table.path("dataset").asText(), BlockFacts.previewAxes(table));
        return new Ledger(
                rows.entrySet().stream()
                        .map(r -> new Tuple(r.getKey(), values(r.getValue())))
                        .toList(),
                values(facts.preview().totals()));
    }

    private Ledger grid(JsonNode doc) {
        require(
                "cellGrid".equals(doc.at("/layout/kind").asText())
                        && !doc.at("/layout").has("tabs"),
                422,
                "CONVERSION_LAYOUT");
        var preview =
                engine.calculate(new DatasetEngine.Trial("Explore", doc, Map.of(), null, null))
                        .preview();
        var measures = new HashMap<String, String>();
        for (var c : doc.at("/layout/cells"))
            if ("measure".equals(c.at("/content/kind").asText()))
                measures.put(c.path("id").asText(), c.at("/content/measure").asText());
        var rows = new LinkedHashMap<List<Object>, Map<String, String>>();
        var totals = new TreeMap<String, String>();
        for (var cell : preview.instances()) {
            var id = measures.get(cell.id());
            if (id == null) continue;
            require(cell.column().isEmpty(), 422, "CONVERSION_AXES");
            var row =
                    cell.row().isEmpty()
                            ? totals
                            : rows.computeIfAbsent(cell.row(), k -> new TreeMap<>());
            require(!row.containsKey(id), 422, "DUPLICATE_CELL");
            row.put(id, cell.value() == null ? null : decimal(new BigDecimal(cell.value())));
        }
        return new Ledger(
                rows.entrySet().stream().map(r -> new Tuple(r.getKey(), r.getValue())).toList(),
                totals);
    }

    static String verdict(Ledger before, Ledger after) {
        if (!before.totals().equals(after.totals())) return "TOTAL";
        if (before.rows().size() != after.rows().size()) return "COUNT";
        var left = new LinkedHashMap<List<Object>, Map<String, String>>();
        var right = new LinkedHashMap<List<Object>, Map<String, String>>();
        for (var row : before.rows())
            if (left.put(row.key(), row.values()) != null) return "DUPLICATE";
        for (var row : after.rows())
            if (right.put(row.key(), row.values()) != null) return "DUPLICATE";
        if (!left.keySet().equals(right.keySet())) return "KEY";
        if (!left.equals(right)) return "VALUE";
        return before.rows().equals(after.rows()) ? "MATCH" : "ORDER";
    }

    // Preview and save independently re-read both projections under the caller's current grants.
    // The token binds the observed values, not the transaction id, so unchanged data can be
    // confirmed.
    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 60)
    public Comparison convert(Conversion c) {
        var a = actor();
        require(security.mayInspectDefinition(), 403, "MANAGE");
        var source = c.source();
        var target = c.target();
        require(
                c.attempt() != null
                        && source != null
                        && target != null
                        && source.path("datasets").equals(target.path("datasets"))
                        && source.path("measures").equals(target.path("measures"))
                        && source.path("analysisOrder").equals(target.path("analysisOrder"))
                        && source.path("analysisBuckets").equals(target.path("analysisBuckets"))
                        && source.path("title").equals(target.path("title"))
                        && source.path("policy").equals(target.path("policy"))
                        && !source.at("/datasets/0/source").has("analysisId"),
                422,
                "CONVERSION_BINDINGS");
        boolean block = "block".equals(target.at("/layout/kind").asText());
        if (c.draftId() != null) {
            var p = drafts.open(true, c.draftId(), c.revision()).proposal();
            require(
                    p.source().equals(source) && p.mode().equals(block ? "block" : "grid"),
                    409,
                    "PROPOSAL_CHANGED");
        }
        var before = block(source);
        var after = block ? block(target) : grid(target);
        var result = verdict(before, after);
        var token =
                hash(
                        security.encode(
                                Arrays.asList(
                                        a.tenantId(),
                                        env(a),
                                        a.memberId(),
                                        source,
                                        target,
                                        c.attempt(),
                                        c.draftId(),
                                        c.revision(),
                                        before,
                                        after)));
        if (c.token() == null) return new Comparison(before, after, result, token, null);
        require(token.equals(c.token()), 409, "RESULT_CHANGED");
        require(result.equals("MATCH") || result.equals("ORDER"), 409, "RESULT_MISMATCH");
        var report = new ReportEntity();
        report.setTenantId(a.tenantId());
        String code =
                "explore_"
                        + hash(a.tenantId() + "/" + env(a) + "/" + a.memberId() + "/" + c.attempt())
                                .substring(0, 32);
        require(storage.findByCode(a.tenantId(), code) == null, 409, "ALREADY_SAVED");
        report.setCode(code);
        report.setTitle(target.path("title").asText());
        report.setCreatedBy(a.userId());
        report.setUpdatedBy(a.userId());
        report.setDsl(security.encode(target));
        var pid = storage.create(report).getPid();
        history.recordVersion("report", pid, "create", null);
        if (c.draftId() != null) drafts.accept(c.draftId(), c.revision(), pid);
        return new Comparison(before, after, result, token, pid);
    }
}
