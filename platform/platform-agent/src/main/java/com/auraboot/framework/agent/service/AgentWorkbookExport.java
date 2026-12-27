package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.provider.ToolDefinition;
import com.auraboot.framework.agent.port.ToolDiscoveryPort;
import net.sf.jsqlparser.util.TablesNamesFinder;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.DataExportRequest;
import com.auraboot.framework.meta.dto.NamedQueryDataExportRequest;
import com.auraboot.framework.meta.mapper.NamedQueryMapper;
import com.auraboot.framework.meta.service.impl.ExportTaskService;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.service.UserPermissionService;
import java.io.IOException;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.springframework.stereotype.Service;

/** A declaration binds one published report. No SQL, filters, owner or storage paths in model inputs. */
@Service
@RequiredArgsConstructor
public class AgentWorkbookExport {
    static final String REPORT = "published_query_xlsx";
    private static final Pattern TITLE = Pattern.compile("《([^《》\\r\\n]{1,100})》");
    static final String TYPE = "named_query_xlsx";
    static boolean isWorkbook(String type) {
        return TYPE.equals(type) || REPORT.equals(type) || ModelWorkbookExport.TYPE.equals(type);
    }

    static final String PREFIX = "xlsx:";
    private static final Pattern NAME = Pattern.compile("xlsx:([A-Za-z0-9_]{1,59})");
    private static final Pattern DOWNLOAD = Pattern.compile("/api/meta/named-queries/export-tasks/([A-Za-z0-9_-]+)/download");
    private final NamedQueryMapper queries;
    private final UserPermissionService permissions;
    private final ExportTaskService exports;

    ToolDefinition resolve(Long tenant, Long user, String name) {
        var match = NAME.matcher(name);
        if (!match.matches() || !MetaContext.exists() || tenant == null || user == null
                || !tenant.equals(MetaContext.getCurrentTenantId()) || !user.equals(MetaContext.getCurrentUserId())
                || !permissions.hasPermission(user, MetaPermission.QUERY_READ)) return null;
        var query = queries.findByCode(match.group(1));
        if (query == null || !tenant.equals(query.getTenantId()) || !"published".equals(query.getStatus())
                || !match.group(1).equals(query.getCode())) return null;
        return ToolDefinition.builder().toolCode(name).sourceCode(name).toolType(TYPE).providerCode("dsl")
                .toolName(query.getTitle()).operationKind("export").riskLevel("L1").confirmationPolicy("none")
                .requiredPermissions(Set.of(MetaPermission.QUERY_READ))
                .description("Generate a private Excel workbook for the current user (up to 10000 rows). Report: " + query.getTitle())
                .parameterSchema(Map.of("type", "object", "properties", Map.of(), "additionalProperties", false)).build();
    }

    /** Resolve exactly one published, fixed report. SQL comes only from the governed query catalog. */
    public ToolDiscoveryPort.ToolDef report(Long tenant, String message) {
        if (!MetaContext.exists() || tenant == null || !tenant.equals(MetaContext.getCurrentTenantId())) return null;
        var user = MetaContext.getCurrentUserId();
        if (user == null || !permissions.hasPermission(user, MetaPermission.QUERY_READ)) return null;
        var match = TITLE.matcher(message);
        if (!match.find()) return null;
        String title = match.group(1);
        if (match.find()) return null;
        var candidates = queries.findByTitlePattern(title).stream()
                .filter(q -> tenant.equals(q.getTenantId()) && title.equals(q.getTitle()) && "published".equals(q.getStatus()))
                .toList();
        if (candidates.size() != 1) return null;
        var query = candidates.get(0);
        String source = PREFIX + query.getCode();
        if (query.isConnectorType() || query.getFromSql() == null || !NAME.matcher(source).matches()) return null;
        String sql = query.getFromSql().replace("#{params.tenantId}", "1");
        if (sql.contains("#{") || sql.contains("${")) return null;
        try {
            var tables = TablesNamesFinder.findTables(sql);
            if (tables.size() < 2) return null;
            for (var table : tables) {
                if (!table.matches("mt_[a-zA-Z0-9_]+")
                        || !permissions.hasPermission(user, "model." + table.substring(3) + ".read")) return null;
            }
        } catch (net.sf.jsqlparser.JSQLParserException invalidReport) {
            return null;
        }
        return new ToolDiscoveryPort.ToolDef(source, title,
                "Export this entire published report to a private Excel file. No additional filters are supported.",
                Map.of("type", "object", "properties", Map.of("report", Map.of("type", "string", "enum", java.util.List.of(title))),
                        "required", java.util.List.of("report"), "additionalProperties", false),
                false, REPORT, source, false, true, "L1", "user_confirmation");
    }

    boolean allowed(Long tenant, AgentToolDefinition tool, Map<String, Object> input) {
        String source = tool.getSourceCode();
        if (REPORT.equals(tool.getToolType())) {
            if (input == null || input.size() != 1 || !(input.get("report") instanceof String title)
                    || title.contains("《") || title.contains("》")) return false;
            var current = report(tenant, "《" + title + "》");
            return current != null && current.sourceCode().equals(source)
                    && (source.equals(tool.getName()) || source.replace(':', '_').equals(tool.getName()));
        }
        return (input == null || input.isEmpty()) && source != null && NAME.matcher(source).matches()
                && (source.equals(tool.getName()) || source.replace(':', '_').equals(tool.getName()))
                && MetaContext.exists() && resolve(tenant, MetaContext.getCurrentUserId(), source) != null;
    }

    Map<String, Object> create(String name) throws IOException {
        var request = new NamedQueryDataExportRequest();
        request.setUseDisplayHeaders(true);
        request.setFormat(DataExportRequest.ExportFormat.EXCEL);
        var result = exports.exportSync(name.substring(PREFIX.length()), request);
        if (result == null || !Boolean.TRUE.equals(result.getSuccess()) || result.getDownloadUrl() == null) {
            throw new IOException("Missing workbook receipt");
        }
        var match = DOWNLOAD.matcher(result.getDownloadUrl());
        if (!match.matches()) throw new IOException("Unexpected workbook resolver");
        return verify(name, match.group(1));
    }

    Map<String, Object> verify(String name, String pid) throws IOException {
        String model = name.startsWith(ModelWorkbookExport.PREFIX) ? name.substring(ModelWorkbookExport.PREFIX.length()) : null;
        var task = exports.getTaskStatus(pid);
        if (task == null || !"completed".equals(task.getStatus()) || !pid.equals(task.getPid())
                || task.getTotalRows() == null
                || (model != null ? !("model:" + model).equals(task.getQueryCode())
                    : !name.equals(PREFIX + task.getQueryCode())
                        || !("/api/meta/named-queries/export-tasks/" + pid + "/download").equals(task.getDownloadUrl()))) {
            throw new IOException("Workbook is unavailable");
        }
        var artifact = model == null ? exports.openArtifact(pid) : exports.openModelArtifact(pid, model);
        if (artifact == null) throw new IOException("Workbook is inaccessible");
        try (var content = artifact.content()) {
            if (!".xlsx".equals(artifact.extension()) || artifact.size() <= 0 || content == null
                    || task.getFileSize() == null || task.getFileSize() != artifact.size()) {
                throw new IOException("Invalid workbook artifact");
            }
            // exportSync generates a single sheet with a header. Check the stored copy, not just metadata.
            try (var workbook = new XSSFWorkbook(content)) {
                if (workbook.getNumberOfSheets() != 1 || workbook.getSheetAt(0).getRow(0) == null
                        || workbook.getSheetAt(0).getPhysicalNumberOfRows() - 1L != task.getTotalRows()) {
                    throw new IOException("Workbook row count does not match export receipt");
                }
            } catch (org.apache.poi.UnsupportedFileFormatException | org.apache.poi.ooxml.POIXMLException invalid) {
                throw new IOException("Invalid workbook content", invalid);
            }
        }
        if (model != null) {
            return Map.of("success", true, "exportTaskPid", pid, "rows", task.getTotalRows(),
                    "format", "xlsx", "modelCode", model, "downloadUrl", "/api/dynamic/" + model + "/exports/" + pid + "/download");
        }
        return Map.of("success", true, "exportTaskPid", pid, "rows", task.getTotalRows(),
                "format", "xlsx", "downloadUrl", task.getDownloadUrl());
    }
}
