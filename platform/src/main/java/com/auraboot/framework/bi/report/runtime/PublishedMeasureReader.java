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

/** Read an unmodified, single-measure publication through the BI reader's own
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

    // Restrict reuse to an exposed aggregate with no hidden formulas, parameters or auxiliary datasets.
    static Measure describe(ReportPublications.Reader reader, JsonNode doc, String model, Set<String> fields) {
        var source = doc.at("/datasets/0/source");
        var metric = doc.at("/measures/0");
        if (!"cellGrid".equals(doc.at("/layout/kind").asText()) || doc.has("sheets")
                || !doc.path("parameters").isEmpty() || doc.path("datasets").size() != 1
                || !"model".equals(source.path("kind").asText()) || !model.equals(source.path("modelCode").asText())
                || doc.path("measures").size() != 1 || !"aggregate".equals(metric.path("kind").asText())
                || !Set.of("sum", "count", "avg", "max", "min").contains(metric.path("op").asText())
                || metric.path("label").asText().isBlank()) {
            return null;
        }
        for (var field : doc.at("/datasets/0/fields")) {
            if (!fields.contains(field.path("id").asText())) {
                return null;
            }
        }
        boolean exposed = false;
        for (var cell : doc.at("/layout/cells")) {
            var content = cell.path("content");
            if ("measure".equals(content.path("kind").asText())
                    && metric.path("id").equals(content.path("measure"))) {
                exposed = true;
            } else if (!Set.of("dimension", "text").contains(content.path("kind").asText())) {
                return null;
            }
        }
        if (!exposed) {
            return null;
        }
        return new Measure(reader.title(), reader.generation(), reader.revision(),
                metric.path("label").asText(), metric.at("/format/unit").asText(""));
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 15)
    public List<Measure> discover(String model, Set<String> fields) {
        return visible("").stream().filter(r -> !r.fill()).map(r -> describe(r, published(r), model, fields))
                .filter(Objects::nonNull).toList();
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 20)
    public Reading read(String model, Set<String> fields, String title) {
        if (title == null || title.isBlank() || title.length() > 128) {
            return null;
        }
        var matches = visible(title);
        if (matches.size() != 1 || matches.getFirst().fill()) {
            return null;
        }
        var reader = matches.getFirst();
        var doc = published(reader);
        var measure = describe(reader, doc, model, fields);
        if (measure == null) {
            return null;
        }
        var entity = storage.findByPid(reader.pid());
        if (entity == null || !Objects.equals(entity.getTenantId(), actor().tenantId())) {
            return null;
        }
        var preview = engine.calculate(new DatasetEngine.Trial(entity.getCode(), doc, Map.of(), null, null)).preview();
        var value = preview.totals().get(doc.at("/measures/0/id").asText());
        if (value == null || preview.sources().stream().noneMatch(s -> s.rows() > 0)) {
            return null;
        }
        return new Reading(measure, value.stripTrailingZeros().toPlainString());
    }
}
