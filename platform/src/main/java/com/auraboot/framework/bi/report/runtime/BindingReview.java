package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.report.dataset.DatasetEngine.*;
import com.auraboot.framework.bi.service.ReportStorageService;
import com.auraboot.framework.versioning.service.VersionHistoryService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import lombok.RequiredArgsConstructor;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

import java.util.*;
import java.util.function.Function;

@Service
@RequiredArgsConstructor
public class BindingReview {
    private final ReportStorageService storage;
    private final SharedDatasets catalog;
    private final RunSecurity security;
    private final VersionHistoryService history;

    public record Upgrade(
            String pid,
            int revision,
            String code,
            int target,
            List<Map<String, JsonNode>> cases,
            String confirm) {}

    public record Pair(Preview before, Preview after) {}

    public record Review(List<Pair> comparisons, String proof) {}

    static void validate(JsonNode doc, List<Map<String, JsonNode>> cases) {
        require(
                cases != null
                        && !cases.isEmpty()
                        && cases.size() <= 8
                        && new HashSet<>(cases).size() == cases.size(),
                422,
                "PARAMETER_CASES");
        var allowed = new HashSet<String>();
        doc.path("parameters").forEach(p -> allowed.add(p.path("id").asText()));
        for (var values : cases) {
            require(values != null && allowed.containsAll(values.keySet()), 422, "PARAMETER_CASE");
            for (var p : doc.path("parameters")) {
                var v = values.getOrDefault(p.path("id").asText(), p.path("default"));
                if (p.path("required").asBoolean())
                    require(
                            v != null
                                    && !v.isMissingNode()
                                    && !v.isNull()
                                    && !(v.isTextual() && v.asText().isBlank())
                                    && !(v.isContainerNode() && v.isEmpty()),
                            422,
                            "PARAMETER_REQUIRED");
            }
        }
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 90)
    public Review check(Upgrade u, Function<Trial, Preview> preview) {
        var user = actor();
        var draft = storage.lockDraft(user.tenantId(), u.pid());
        require(draft != null && u.revision() == draft.getVersion(), 409, "STALE_DRAFT");
        var before = security.parse(draft.getDsl(), JsonNode.class);
        validate(before, u.cases());
        var head =
                catalog.list(u.code()).stream()
                        .filter(e -> !"DRAFT".equals(e.action()))
                        .findFirst();
        require(
                head.isPresent()
                        && head.get().revision() == u.target()
                        && !"WITHDRAW".equals(head.get().action()),
                409,
                "STALE_RELEASE");
        var check = catalog.publishedCheck(u.code(), u.target());
        require(check.issues().isEmpty(), 422, "QUALITY_FAILED");
        JsonNode after = before.deepCopy();
        boolean changed = false;
        for (var ds : after.path("datasets")) {
            var source = ds.path("source");
            if (!"shared".equals(source.path("kind").asText())
                    || !source.path("code").asText().equals(u.code())
                    || source.path("version").asInt() == u.target()) continue;
            require(
                    security.encode(check.grain()).equals(security.encode(ds.path("grain"))),
                    422,
                    "GRAIN_CHANGED");
            for (var f : ds.path("fields"))
                require(
                        check.fields().stream()
                                .anyMatch(
                                        g ->
                                                g.path("id").equals(f.path("id"))
                                                        && g.path("type").equals(f.path("type"))
                                                        && (f.path("nullable").asBoolean()
                                                                || !g.path("nullable")
                                                                        .asBoolean())),
                        422,
                        "FIELD_CHANGED");
            ((ObjectNode) source).put("version", u.target());
            ((ObjectNode) ds)
                    .set("fields", security.parse(security.encode(check.fields()), JsonNode.class));
            changed = true;
        }
        require(changed, 409, "NO_UPGRADE");
        var pairs = new ArrayList<Pair>();
        for (var params : u.cases()) {
            pairs.add(
                    new Pair(
                            preview.apply(new Trial(draft.getCode(), before, params, null, null)),
                            preview.apply(new Trial(draft.getCode(), after, params, null, null))));
        }
        String proof =
                hash(
                        security.encode(
                                List.of(
                                        user.tenantId(),
                                        env(user),
                                        user.memberId(),
                                        u.pid(),
                                        u.revision(),
                                        after,
                                        u.cases(),
                                        pairs)));
        if (u.confirm() != null) {
            require(proof.equals(u.confirm()), 409, "RESULT_CHANGED");
            draft.setDsl(security.encode(after));
            draft.setVersion(u.revision() + 1);
            draft.setUpdatedBy(user.userId());
            require(storage.update(draft), 409, "STALE_DRAFT");
            history.recordVersion("report", u.pid(), "update", null);
        }
        return new Review(pairs, proof);
    }
}
