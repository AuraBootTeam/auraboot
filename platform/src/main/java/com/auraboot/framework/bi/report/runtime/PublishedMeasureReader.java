package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.actor;

import com.auraboot.framework.bi.report.dataset.DatasetEngine;
import com.auraboot.framework.bi.service.ReportStorageService;
import com.fasterxml.jackson.databind.JsonNode;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/** Read an unmodified publication through the BI reader's own
 * audience, source stamp and dataset engine. Never read a draft or accept a query. */
@Service
@RequiredArgsConstructor
public class PublishedMeasureReader {
    private final ReportPublications publications;
    private final RunSecurity security;
    private final ReportStorageService storage;
    private final DatasetEngine engine;
    private final JdbcTemplate db;

    public record Measure(String title, int generation, int revision, String label, String unit) {}
    public record Reading(Measure measure, String value) {}

    private List<ReportPublications.Reader> visible(String title) {
        var user = actor();
        if (!security.readerPermission(user.userId(), user.memberId(), false)) {
            return List.of();
        }
        var page = publications.page("all", title, "", false, false, "", 12);
        if (!title.isEmpty() && page.next() != null && !page.next().isBlank()) {
            return List.of();
        }
        return page.items().stream().map(ReportPublications.LibraryItem::report)
                .filter(r -> title.isEmpty() || title.equals(r.title())).toList();
    }

    private JsonNode published(ReportPublications.Reader reader) {
        var cmd = new RunProtocol.Command(reader.pid(), reader.revision(), Map.of(), null, reader.generation());
        security.capture(cmd, "view");
        return security.parse((String) ReportPublications.resolve(db, cmd, true).get("body"), JsonNode.class);
    }

    // All measures must be exposed. Hidden formulas, parameters and auxiliary datasets remain excluded.
    static Measure describe(ReportPublications.Reader reader, JsonNode doc, String model, Set<String> fields) {
        var visible = describeAll(reader, doc, model, fields);
        return visible.size() == 1 ? visible.getFirst() : null;
    }

    static List<Measure> describeAll(ReportPublications.Reader reader, JsonNode doc, String model, Set<String> fields) {
        var source = doc.at("/datasets/0/source");
        if (!"cellGrid".equals(doc.at("/layout/kind").asText()) || doc.has("sheets")
                || !doc.path("parameters").isEmpty() || doc.path("datasets").size() != 1
                || !"model".equals(source.path("kind").asText()) || !model.equals(source.path("modelCode").asText())
                || !doc.path("measures").isArray() || doc.path("measures").size() > 8) return List.of();
        var declared = new java.util.HashSet<String>();
        for (var field : doc.at("/datasets/0/fields")) {
            var key = field.path("id").asText();
            if (!fields.contains(key) || !declared.add(key)) return List.of();
        }
        var visible = new java.util.HashSet<String>();
        for (var cell : doc.at("/layout/cells")) {
            var content = cell.path("content");
            switch (content.path("kind").asText()) {
                case "measure" -> visible.add(content.path("measure").asText());
                case "text", "dimension" -> { }
                default -> { return List.of(); }
            }
        }
        var result = new java.util.ArrayList<Measure>();
        var labels = new java.util.HashSet<String>();
        for (var metric : doc.path("measures")) {
            String id = metric.path("id").asText();
            String label = metric.path("label").asText();
            if (id.isBlank() || !visible.remove(id) || label.isBlank() || !labels.add(label)
                    || !"aggregate".equals(metric.path("kind").asText())
                    || !Set.of("sum", "count", "avg", "max", "min").contains(metric.path("op").asText())
                    || !declared.contains(metric.path("field").asText())) return List.of();
            result.add(new Measure(reader.title(), reader.generation(), reader.revision(),
                    label, metric.at("/format/unit").asText("")));
        }
        return visible.isEmpty() ? List.copyOf(result) : List.of();
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 15)
    public List<Measure> discover(String model, Set<String> fields) {
        return visible("").stream().filter(r -> !r.fill()).flatMap(r -> describeAll(r, published(r), model, fields).stream()).toList();
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 20)
    public Reading read(String model, Set<String> fields, String title) {
        var all = readAll(model, fields, title);
        return all.size() == 1 ? all.getFirst() : null;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 20)
    public List<Reading> readAll(String model, Set<String> fields, String title) {
        if (title == null || title.isBlank() || title.length() > 128) {
            return List.of();
        }
        var matches = visible(title);
        if (matches.size() != 1 || matches.getFirst().fill()) {
            return List.of();
        }
        var reader = matches.getFirst();
        var doc = published(reader);
        var measures = describeAll(reader, doc, model, fields);
        if (measures.isEmpty()) {
            return List.of();
        }
        var entity = storage.findByPid(reader.pid());
        if (entity == null || !Objects.equals(entity.getTenantId(), actor().tenantId())) {
            return List.of();
        }
        var preview = engine.calculate(new DatasetEngine.Trial(entity.getCode(), doc, Map.of(), null, null)).preview();
        if (preview.sources().stream().noneMatch(s -> s.rows() > 0)) return List.of();
        var readings = new java.util.ArrayList<Reading>();
        for (int i = 0; i < measures.size(); i++) {
            var value = preview.totals().get(doc.path("measures").get(i).path("id").asText());
            if (value == null) return List.of();
            readings.add(new Reading(measures.get(i), value.stripTrailingZeros().toPlainString()));
        }
        return List.copyOf(readings);
    }
}
