package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;
import static com.auraboot.framework.bi.report.dataset.ReportSpool.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.meta.dto.NamedQueryDataExportRequest;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.fasterxml.jackson.databind.*;

import lombok.RequiredArgsConstructor;

import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

import java.util.*;
import java.util.function.Consumer;

/** A retry always starts a fresh authorized snapshot and compares the complete prefix. */
@Service
@RequiredArgsConstructor
class ReportDetailSource {
    private final DatasetEngine engine;
    private final NamedQueryService named;
    private final UserPermissionService permissions;
    private final ObjectMapper json;

    boolean allowed() {
        Long user = MetaContext.getCurrentUserId();
        for (String code :
                List.of(
                        MetaPermission.REPORT_DEFINITION_MANAGE,
                        MetaPermission.REPORT_EXPORT_EXECUTE,
                        MetaPermission.QUERY_READ))
            if (user == null || !permissions.hasPermission(user, code)) return false;
        return true;
    }

    void authorize() {
        if (!allowed()) throw new AccessDeniedException("Report detail export denied");
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public Request bind(String pid, String dataset, Map<String, JsonNode> parameters) {
        authorize();
        var def = engine.definition(pid);
        var ds = definition(def, dataset);
        parameters(def.doc().path("parameters"), parameters);
        var fingerprint =
                named.describeExecution(ds.at("/source/queryCode").asText()).fingerprint();
        return new Request(
                pid,
                dataset,
                parameters,
                hash(def.binding().digest() + "/" + def.revision() + "/" + fingerprint));
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 300)
    public String stream(Request request, Consumer<String> output) {
        authorize();
        var def = engine.definition(request.pid());
        var doc = def.doc();
        var ds = definition(def, request.dataset());
        var params = parameters(doc.path("parameters"), request.parameters());
        var conditions = filters(ds, params);
        var source = ds.path("source");
        String code = source.path("queryCode").asText();
        var catalog = named.describeExecution(code);
        check(
                request.binding()
                        .equals(
                                hash(
                                        def.binding().digest()
                                                + "/"
                                                + def.revision()
                                                + "/"
                                                + catalog.fingerprint())),
                "EXPORT_REVISION");
        var fields = names(ds.path("fields"), "id");
        var grain = names(ds.path("grain"), null);
        check(!grain.isEmpty() && !fields.isEmpty() && fields.size() <= 128, "DETAIL_FIELDS");
        var query = new NamedQueryDataExportRequest();
        query.setParameters(DatasetReader.arguments(source, params));
        query.setFields(fields);
        query.setLimit(Math.min(2000000, doc.at("/execution/maxExport").asInt(50000)));
        var projection =
                new Consumer<Map<String, Object>>() {
                    List<Object> previous;

                    public void accept(Map<String, Object> raw) {
                        check(raw != null, "DETAIL_ROW");
                        Map<String, Object> row = new LinkedHashMap<>();
                        for (var f : ds.path("fields")) {
                            String id = f.path("id").asText();
                            Object v = raw.get(id);
                            check(v != null || f.path("nullable").asBoolean(), "DETAIL_FIELD");
                            row.put(id, typed(v, f.path("type").asText()));
                        }
                        var key = DatasetReducer.key(row, grain);
                        check(!key.equals(previous), "DUPLICATE_GRAIN");
                        previous = key;
                        for (var filter : conditions) if (!filter.accepts(row)) return;
                        try {
                            output.accept(json.writeValueAsString(row));
                        } catch (com.fasterxml.jackson.core.JsonProcessingException ex) {
                            throw new IllegalStateException(ex);
                        }
                    }
                };
        var evidence =
                named.streamReport(
                        code,
                        query,
                        new NamedQueryService.ReportStream(
                                grain, catalog.fingerprint(), projection));
        return hash(
                def.binding().digest()
                        + "/"
                        + def.revision()
                        + "/"
                        + catalog.fingerprint()
                        + "/"
                        + evidence);
    }

    private JsonNode definition(DatasetEngine.Definition def, String dataset) {
        check(names(def.doc().at("/policy/formats"), null).contains("json"), "REPORT_FORMAT");
        var ds =
                def.binding().plan().steps().stream()
                        .filter(s -> s.op() == ReportCompiler.Op.READ)
                        .map(ReportCompiler.Step::spec)
                        .filter(s -> dataset.equals(s.path("id").asText()))
                        .findFirst()
                        .orElse(null);
        check(ds != null && "namedQuery".equals(ds.at("/source/kind").asText()), "DETAIL_SOURCE");
        return ds;
    }
}
