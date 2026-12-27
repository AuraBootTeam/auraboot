package com.auraboot.framework.bi.service.impl;

import com.auraboot.framework.bi.dao.entity.ReportEntity;
import com.auraboot.framework.bi.dto.ReportExportFile;
import com.auraboot.framework.bi.dto.ReportExportRequest;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.service.ReportExportService;
import com.auraboot.framework.bi.service.ReportStorageService;
import com.auraboot.framework.branding.BrandingIdentity;
import com.auraboot.framework.branding.BrandingProvider;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.ValidationException;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.dto.AuditTrailEvent;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.SortField;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.exception.PermissionDeniedException;
import com.auraboot.framework.meta.dto.NamedQueryTestRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.auraboot.framework.meta.service.impl.AuditTrailService;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.PDPageContentStream.AppendMode;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.font.PDFont;
import org.apache.pdfbox.pdmodel.font.PDType0Font;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellStyle;
import org.apache.poi.ss.usermodel.Font;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.ss.util.WorkbookUtil;
import org.apache.poi.xddf.usermodel.chart.AxisCrosses;
import org.apache.poi.xddf.usermodel.chart.AxisPosition;
import org.apache.poi.xddf.usermodel.chart.BarDirection;
import org.apache.poi.xddf.usermodel.chart.ChartTypes;
import org.apache.poi.xddf.usermodel.chart.XDDFBarChartData;
import org.apache.poi.xddf.usermodel.chart.XDDFCategoryAxis;
import org.apache.poi.xddf.usermodel.chart.XDDFChartData;
import org.apache.poi.xddf.usermodel.chart.XDDFDataSource;
import org.apache.poi.xddf.usermodel.chart.XDDFDataSourcesFactory;
import org.apache.poi.xddf.usermodel.chart.XDDFNumericalDataSource;
import org.apache.poi.xddf.usermodel.chart.XDDFValueAxis;
import org.apache.poi.xssf.usermodel.XSSFChart;
import org.apache.poi.xssf.usermodel.XSSFClientAnchor;
import org.apache.poi.xssf.usermodel.XSSFDrawing;
import org.apache.poi.xssf.usermodel.XSSFSheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.springframework.stereotype.Service;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.util.StringUtils;

import java.awt.Color;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Report Designer export renderer backed by the canonical report-definition store.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ReportExportServiceImpl implements ReportExportService {

    private static final String XLSX_CONTENT_TYPE =
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    private static final String PDF_CONTENT_TYPE = "application/pdf";
    private static final String JSON_CONTENT_TYPE = "application/json";
    private static final float PDF_MARGIN = 48f;
    private static final float PDF_POINTS_PER_MM = 72f / 25.4f;
    private static final float PDF_LINE_HEIGHT = 15f;
    private static final String DATA_SOURCE_STATIC = "static";
    private static final String DATA_SOURCE_MODEL = "model";
    private static final String DATA_SOURCE_TABLE = "table";
    private static final String DATA_SOURCE_NAMED_QUERY = "namedQuery";
    private static final String DATA_SOURCE_API = "api";
    private static final int DEFAULT_EXPORT_ROW_LIMIT = 1000;
    private static final int MAX_EXPORT_ROW_LIMIT = 1000;
    private static final Set<String> CANONICAL_API_DATA_SOURCE_ENDPOINTS = Set.of(
            "/api/datasource/list",
            "/api/datasources/list"
    );
    private static final Set<String> DATA_SOURCE_CONTROL_PARAMS = Set.of(
            "datasourceId",
            "dataSourceId",
            "format",
            "maxItems",
            "limit",
            "page",
            "pageNum",
            "pageSize",
            "size",
            "valueField",
            "labelField",
            "searchField",
            "keyword",
            "reportingCurrency"
    );

    private final com.auraboot.framework.behavior.service.AnalyticsReportUsageService analyticsReportUsage;
    private final com.auraboot.framework.bi.service.ReportAggregateQueryService aggregateQueries;
    private final ObjectMapper objectMapper;
    private final DynamicDataService dynamicDataService;
    private final NamedQueryService namedQueryService;
    private final ReportStorageService reportStorageService;
    private final AuditTrailService auditTrailService;
    private final ReportRenderClient reportRenderClient;
    private final BrandingProvider brandingProvider;
    private final UserPermissionService userPermissionService;

    @Override
    public ReportExportFile exportExcel(ReportExportRequest request) {
        if (request == null || !StringUtils.hasText(request.getReportPid())) {
            throw new ValidationException(ResponseCode.CommonValidationFailed, "reportPid is required");
        }

        Map<String, Object> reportDsl = loadReportDsl(request.getReportPid());
        String title = stringValue(reportDsl.get("title"), "report");

        try (Workbook workbook = new XSSFWorkbook(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            CellStyle titleStyle = createTitleStyle(workbook);
            CellStyle headerStyle = createHeaderStyle(workbook);
            Map<String, List<Map<String, Object>>> dataSets = resolveDataSets(ReportParameterBindings.apply(reportDsl, request.getParameters()));
            int renderedBlocks = renderBody(workbook, reportDsl, dataSets, titleStyle, headerStyle);

            if (renderedBlocks == 0) {
                Sheet sheet = workbook.createSheet("Report");
                sheet.createRow(0).createCell(0).setCellValue(
                        "No exportable data blocks found in this report.");
                sheet.autoSizeColumn(0);
            }

            applyWorkbookBranding(workbook);
            workbook.write(output);
            ReportExportFile file = new ReportExportFile(
                    output.toByteArray(), safeFilename(title) + ".xlsx", XLSX_CONTENT_TYPE);
            recordExportAudit(request.getReportPid(), "EXPORT_EXCEL", "excel", file.getFilename());
        analyticsReportUsage.exported(request.getReportPid(), objectMapper.valueToTree(ReportParameterBindings.apply(reportDsl, request.getParameters())), request.getUsageId(), "excel");
            return file;
        } catch (ValidationException | AccessDeniedException e) {
            throw e;
        } catch (Exception e) {
            log.error("Failed to export report as Excel: reportPid={}", request.getReportPid(), e);
            throw new ValidationException(
                    ResponseCode.CommonValidationFailed, "Excel export failed");
        }
    }

    @Override
    public ReportExportFile exportPdf(ReportExportRequest request) {
        if (request == null || !StringUtils.hasText(request.getReportPid())) {
            throw new ValidationException(ResponseCode.CommonValidationFailed, "reportPid is required");
        }

        Map<String, Object> reportDsl = loadReportDsl(request.getReportPid());
        String title = stringValue(reportDsl.get("title"), "report");
        Map<String, List<Map<String, Object>>> dataSets = resolveDataSets(ReportParameterBindings.apply(reportDsl, request.getParameters()));

        byte[] pdfBytes = applyPdfBranding(renderPdf(reportDsl, dataSets, title), title);
        ReportExportFile file = new ReportExportFile(pdfBytes, safeFilename(title) + ".pdf", PDF_CONTENT_TYPE);
        recordExportAudit(request.getReportPid(), "EXPORT_PDF", "pdf", file.getFilename());
        analyticsReportUsage.exported(request.getReportPid(), objectMapper.valueToTree(ReportParameterBindings.apply(reportDsl, request.getParameters())), request.getUsageId(), "pdf");
        return file;
    }

    @Override
    public ReportExportFile exportMarkdown(ReportExportRequest request) {
        return exportTextArtifact(request, false);
    }

    @Override
    public ReportExportFile exportHtml(ReportExportRequest request) {
        return exportTextArtifact(request, true);
    }

    private ReportExportFile exportTextArtifact(ReportExportRequest request, boolean html) {
        if (request == null || !StringUtils.hasText(request.getReportPid())) {
            throw new ValidationException(ResponseCode.CommonValidationFailed, "reportPid is required");
        }
        Map<String, Object> reportDsl = loadReportDsl(request.getReportPid());
        Map<String, Object> appliedDsl = ReportParameterBindings.apply(reportDsl, request.getParameters());
        Map<String, List<Map<String, Object>>> dataSets = resolveDataSets(appliedDsl);
        String title = stringValue(reportDsl.get("title"), "report");
        String format = html ? "html" : "markdown";
        byte[] bytes;
        if (html) {
            bytes = reportRenderClient.renderHtml(reportDsl, dataSets);
        } else {
            bytes = renderMarkdown(reportDsl, dataSets, title).getBytes(StandardCharsets.UTF_8);
        }
        ReportExportFile file = new ReportExportFile(bytes, safeFilename(title) + (html ? ".html" : ".md"),
                html ? "text/html;charset=UTF-8" : "text/markdown;charset=UTF-8");
        recordExportAudit(request.getReportPid(), html ? "EXPORT_HTML" : "EXPORT_MARKDOWN", format, file.getFilename());
        analyticsReportUsage.exported(request.getReportPid(), objectMapper.valueToTree(appliedDsl), request.getUsageId(), format);
        return file;
    }

    /** Markdown keeps table structure; PDF's flattened display lines are not a serialization format. */
    @SuppressWarnings("unchecked")
    private String renderMarkdown(Map<String, Object> dsl, Map<String, List<Map<String, Object>>> dataSets,
                                  String title) {
        StringBuilder out = new StringBuilder("# ").append(escapeMarkdown(title)).append("\n\n");
        if (dsl.get("body") instanceof List<?> body) {
            for (Object entry : body) {
                if (!(entry instanceof Map<?, ?> raw)) continue;
                Map<String, Object> block = (Map<String, Object>) raw;
                String type = stringValue(block.get("blockType"), "");
                String heading = stringValue(block.get("title"), "");
                // Only user-facing, explicit titles become headings, never implementation types.
                switch (type) {
                    case "rich-text" -> {
                        appendMarkdownHeading(out, heading, 2);
                        for (String paragraph : stringValue(block.get("content"), "").split("\\R")) {
                            if (StringUtils.hasText(paragraph)) out.append(escapeMarkdown(paragraph)).append("\n\n");
                        }
                    }
                    case "table", "grouped-table" -> {
                        appendMarkdownHeading(out, heading, 2);
                        List<Map<String, Object>> rows = rowsForBlock(block, dataSets);
                        List<ReportColumn> columns = resolveColumns(block, rows);
                        String groupField = "grouped-table".equals(type)
                                ? stringValue(block.get("groupByField"), "") : "";
                        if (StringUtils.hasText(groupField)) {
                            for (var group : groupRows(rows, groupField).entrySet()) {
                                appendMarkdownHeading(out, group.getKey(), 3);
                                appendMarkdownDataTable(out, columns, group.getValue(), block, "groupSubtotal");
                            }
                            List<String> total = reportSummaryValues(block.get("grandTotal"), columns, rows);
                            if (!total.isEmpty()) appendMarkdownTable(out, columns.stream().map(ReportColumn::label).toList(), List.of(total));
                        } else appendMarkdownDataTable(out, columns, rows, block, "summary");
                    }
                    case "cross-tab" -> {
                        appendMarkdownHeading(out, heading, 2);
                        CrossTabProjection projection = crossTabProjection(block, rowsForBlock(block, dataSets));
                        List<String> header = new ArrayList<>(List.of(reportAxisLabel(block)));
                        header.addAll(projection.columns());
                        if (projection.showRowTotal()) header.add(stringValue(block.get("totalLabel"), "Total"));
                        List<List<String>> values = new ArrayList<>();
                        for (String row : projection.rows()) {
                            List<String> cells = new ArrayList<>(List.of(row));
                            for (String column : projection.columns()) cells.add(formatConfiguredNumber(projection.value(row, column), block.get("format")));
                            if (projection.showRowTotal()) cells.add(formatConfiguredNumber(projection.rowTotal(row), block.get("format")));
                            values.add(cells);
                        }
                        if (projection.showColumnTotal()) {
                            List<String> cells = new ArrayList<>(List.of(stringValue(block.get("totalLabel"), "Total")));
                            for (String column : projection.columns()) cells.add(formatConfiguredNumber(projection.columnTotal(column), block.get("format")));
                            if (projection.showRowTotal()) cells.add(formatConfiguredNumber(projection.grandTotal(), block.get("format")));
                            values.add(cells);
                        }
                        appendMarkdownTable(out, header, values);
                    }
                    case "chart" -> {
                        appendMarkdownHeading(out, heading, 2);
                        appendMarkdownTable(out, List.of("Category", "Value"),
                                aggregateChartMetrics(block, rowsForBlock(block, dataSets)).stream()
                                        .map(metric -> List.of(metric.label(), formatExportValue(metric.value()))).toList());
                    }
                    case "stat-card" -> {
                        appendMarkdownHeading(out, heading, 2);
                        String label = stringValue(block.get("label"), "");
                        if (StringUtils.hasText(label)) out.append(escapeMarkdown(label)).append(": ");
                        out.append(escapeMarkdown(formatConfiguredNumber(((Number)aggregateStat(block, rowsForBlock(block, dataSets))).doubleValue(), block.get("format"))))
                                .append("\n\n");
                    }
                    case "barcode", "watermark", "page-header", "page-footer" -> {
                        ReportTextArtifact artifact = textArtifactForBlock(block, dataSets);
                        if (artifact != null) {
                            appendMarkdownHeading(out, heading, 2);
                            out.append(escapeMarkdown(artifact.value())).append("\n\n");
                        }
                    }
                    default -> { /* Unknown visual blocks have no established Markdown semantics. */ }
                }
            }
        }
        return out.append(escapeMarkdown(brandingProvider.current().generatedByText())).append("\n").toString();
    }

    private void appendMarkdownHeading(StringBuilder out, String title, int level) {
        if (StringUtils.hasText(title)) out.append("#".repeat(level)).append(' ')
                .append(escapeMarkdown(title)).append("\n\n");
    }

    private void appendMarkdownDataTable(StringBuilder out, List<ReportColumn> columns,
                                         List<Map<String, Object>> rows, Map<String, Object> block, String summaryKey) {
        List<String> headers = columns.stream().map(column -> Boolean.FALSE.equals(block.get("showHeader"))
                ? "" : column.label()).toList();
        List<List<String>> values = new ArrayList<>(rows.stream().map(row -> columns.stream()
                .map(column -> formatColumnValue(row.get(column.field()), column)).toList()).toList());
        List<String> summary = reportSummaryValues(block.get(summaryKey), columns, rows);
        if (!summary.isEmpty()) values.add(summary);
        appendMarkdownTable(out, headers, values);
    }

    /** Summary rows retain the configured field, aggregation, label and value format in text exports. */
    private List<String> reportSummaryValues(Object value, List<ReportColumn> columns,
                                            List<Map<String, Object>> rows) {
        if (!(value instanceof Map<?, ?> summary) || !Boolean.TRUE.equals(summary.get("enabled")) || columns.isEmpty()) return List.of();
        List<?> configured = summary.get("columns") instanceof List<?> list ? list : List.of();
        List<String> result = new ArrayList<>();
        for (int index = 0; index < columns.size(); index++) {
            ReportColumn column = columns.get(index);
            Map<?, ?> selected = configured.stream().filter(Map.class::isInstance).map(Map.class::cast)
                    .filter(item -> column.field().equals(item.get("field"))).findFirst().orElse(null);
            if (selected == null) {
                result.add(index == 0 ? stringValue(summary.get("label"), "Total") : "");
                continue;
            }
            List<Double> numbers = rows.stream().map(row -> summaryNumber(row.get(column.field()))).toList();
            double aggregate = switch (stringValue(selected.get("aggregation"), "sum")) {
                case "sum" -> numbers.stream().mapToDouble(Double::doubleValue).sum();
                case "avg" -> numbers.stream().mapToDouble(Double::doubleValue).average().orElse(0);
                case "count" -> rows.size();
                case "min" -> numbers.stream().mapToDouble(Double::doubleValue).min().orElse(0);
                case "max" -> numbers.stream().mapToDouble(Double::doubleValue).max().orElse(0);
                default -> 0;
            };
            result.add(formatConfiguredNumber(aggregate, stringValue(selected.get("format"), column.format())));
        }
        return result;
    }

    private double summaryNumber(Object value) {
        if (value instanceof Number number) return Double.isFinite(number.doubleValue()) ? number.doubleValue() : 0;
        try {
            double parsed = Double.parseDouble(stringValue(value, "0"));
            return Double.isFinite(parsed) ? parsed : 0;
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    private String formatColumnValue(Object value, ReportColumn column) {
        return value instanceof Number number ? formatConfiguredNumber(number.doubleValue(), column.format()) : formatExportValue(value);
    }

    private String reportAxisLabel(Map<String, Object> block) {
        String row = stringValue(block.get("rowLabel"), "");
        String column = stringValue(block.get("columnLabel"), "");
        return !row.isEmpty() && !column.isEmpty() ? row + " / " + column : !row.isEmpty() ? row : !column.isEmpty() ? column : "Category";
    }

    private String formatConfiguredNumber(double value, Object format) {
        return switch (stringValue(format, "")) {
            case "currency" -> String.format(Locale.US, "¥%,.2f", value);
            case "percent" -> String.format(Locale.US, "%.1f%%", value * 100);
            case "number" -> java.text.NumberFormat.getNumberInstance(Locale.US).format(value);
            default -> formatExportValue(value);
        };
    }

    private void appendMarkdownTable(StringBuilder out, List<String> headers, List<List<String>> rows) {
        if (headers.isEmpty()) return;
        appendMarkdownRow(out, headers);
        out.append("| ").append(String.join(" | ", java.util.Collections.nCopies(headers.size(), "---")))
                .append(" |\n");
        for (List<String> row : rows) appendMarkdownRow(out, row);
        out.append('\n');
    }

    private void appendMarkdownRow(StringBuilder out, List<String> cells) {
        List<String> escaped = cells.stream().map(value -> String.join("<br>",
                java.util.Arrays.stream(value.split("\\R", -1)).map(this::escapeMarkdown).toList())).toList();
        // Only cell contents are escaped; delimiters and the separator remain GFM syntax.
        out.append("| ").append(String.join(" | ", escaped)).append(" |\n");
    }

    private String escapeMarkdown(String value) {
        // Source values are data, never executable HTML or model-authored links.
        return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("\\", "\\\\").replace("`", "\\`").replace("*", "\\*")
                .replace("_", "\\_").replace("[", "\\[").replace("]", "\\]")
                .replace("#", "\\#").replace("!", "\\!").replace("|", "\\|")
                .replace("\r", " ").replace("\n", " ");
    }

    /**
     * Phase 3 (DDR-2026-06-21): render the report to a real WYSIWYG PDF (vector
     * charts + running header/footer/watermark) via the Node renderer, falling
     * back to the legacy PDFBox text export when the renderer is unavailable or
     * fails — logged, never silent.
     */
    private byte[] renderPdf(Map<String, Object> reportDsl,
                             Map<String, List<Map<String, Object>>> dataSets,
                             String title) {
        try {
            byte[] rendered = reportRenderClient.renderPdf(reportDsl, dataSets);
            if (rendered != null && rendered.length > 0) {
                return rendered;
            }
        } catch (ReportRenderException e) {
            log.error("Configured report renderer failed; refusing a layout-degraded export", e);
            throw new ValidationException(ResponseCode.CommonValidationFailed, "Report renderer failed; PDF was not generated");
        }
        return renderPdfWithPdfBox(reportDsl, dataSets, title);
    }

    private byte[] renderPdfWithPdfBox(Map<String, Object> reportDsl,
                                       Map<String, List<Map<String, Object>>> dataSets,
                                       String title) {
        try (PDDocument document = new PDDocument(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            List<PdfLine> lines = renderPdfLines(reportDsl, dataSets, title);
            writePdfLines(document, lines, resolvePdfPageSize(reportDsl), resolvePdfMargins(reportDsl));
            document.save(output);
            return output.toByteArray();
        } catch (ValidationException | AccessDeniedException e) {
            throw e;
        } catch (Exception e) {
            log.error("Failed to export report as PDF: title={}", title, e);
            throw new ValidationException(ResponseCode.CommonValidationFailed, "PDF export failed");
        }
    }

    private void applyWorkbookBranding(Workbook workbook) {
        BrandingIdentity branding = brandingProvider.current();
        if (workbook instanceof XSSFWorkbook xssfWorkbook) {
            var coreProperties = xssfWorkbook.getProperties().getCoreProperties();
            coreProperties.setCreator(branding.platformName());
            coreProperties.setDescription(branding.generatedByText());
        }
        for (int index = 0; index < workbook.getNumberOfSheets(); index++) {
            workbook.getSheetAt(index).getFooter().setCenter(branding.generatedByText());
        }
    }

    private byte[] applyPdfBranding(byte[] pdfBytes, String title) {
        BrandingIdentity branding = brandingProvider.current();
        try (PDDocument document = PDDocument.load(pdfBytes);
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            float fontSize = 8f;
            PDFont font = new PdfFonts(document).forText(branding.generatedByText(), false);
            float textWidth = font.getStringWidth(branding.generatedByText())
                    / 1000f * fontSize;
            for (PDPage page : document.getPages()) {
                float x = Math.max(8f, (page.getMediaBox().getWidth() - textWidth) / 2f);
                try (PDPageContentStream content = new PDPageContentStream(
                        document, page, AppendMode.APPEND, true, true)) {
                    content.beginText();
                    content.setFont(font, fontSize);
                    content.setNonStrokingColor(Color.GRAY);
                    content.newLineAtOffset(x, 10f);
                    content.showText(branding.generatedByText());
                    content.endText();
                }
            }
            document.save(output);
            return output.toByteArray();
        } catch (Exception e) {
            log.error("Failed to apply Community branding to PDF: title={}", title, e);
            throw new ValidationException(
                    ResponseCode.CommonValidationFailed,
                    "PDF branding failed");
        }
    }

    @Override
    public ReportExportFile exportJson(ReportExportRequest request) {
        if (request == null || !StringUtils.hasText(request.getReportPid())) {
            throw new ValidationException(ResponseCode.CommonValidationFailed, "reportPid is required");
        }

        Map<String, Object> reportDsl = loadReportDsl(request.getReportPid());
        String title = stringValue(reportDsl.get("title"), "report");

        try {
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("format", "auraboot.report.export.v1");
            payload.put("reportPid", request.getReportPid());
            payload.put("reportDsl", reportDsl);
            payload.put("dataSets", resolveDataSets(ReportParameterBindings.apply(reportDsl, request.getParameters())));
            byte[] bytes = objectMapper.writerWithDefaultPrettyPrinter().writeValueAsBytes(payload);
            ReportExportFile file = new ReportExportFile(
                    bytes, safeFilename(title) + ".report.json", JSON_CONTENT_TYPE);
            recordExportAudit(request.getReportPid(), "EXPORT_JSON", "json", file.getFilename());
        analyticsReportUsage.exported(request.getReportPid(), objectMapper.valueToTree(ReportParameterBindings.apply(reportDsl, request.getParameters())), request.getUsageId(), "json");
            return file;
        } catch (ValidationException | AccessDeniedException e) {
            throw e;
        } catch (Exception e) {
            log.error("Failed to export report as JSON: reportPid={}", request.getReportPid(), e);
            throw new ValidationException(ResponseCode.CommonValidationFailed, "JSON export failed");
        }
    }

    /**
     * Emit a tamper-evident audit trail record for a SUCCESSFUL report export (B6 / Q15 — report
     * actions were previously invisible to the audit subsystem). Export is the highest-value report
     * audit: it captures sensitive-data egress (who exported which report, when, in which format).
     *
     * <p>ADDITIVE: this only records an audit event alongside a completed export; the export output
     * itself is unchanged. Tenant + actor are sourced from {@link MetaContext} exactly as the sibling
     * {@code ReportScheduleServiceImpl} does (set on every authenticated request by the tenant
     * interceptor) — the export controller runs synchronously on the request thread.
     *
     * @param reportPid the exported report's pid (used as {@code entityPid})
     * @param operationType {@code EXPORT_PDF} / {@code EXPORT_EXCEL} / {@code EXPORT_JSON}
     * @param format        the export format (recorded in {@code metadata})
     * @param filename      the generated output filename (recorded in {@code metadata})
     */
    private void recordExportAudit(String reportPid, String operationType, String format, String filename) {
        ObjectNode metadata = objectMapper.createObjectNode();
        metadata.put("format", format);
        metadata.put("filename", filename);
        auditTrailService.recordAudit(AuditTrailEvent.builder()
                .tenantId(MetaContext.getCurrentTenantId())
                .eventType("REPORT_EXPORT")
                .entityType("report")
                .entityPid(reportPid)
                .operationType(operationType)
                .actorId(MetaContext.getCurrentUserId())
                .metadata(metadata)
                .build());
    }

    /** Read a report definition under the current tenant; there is no secondary store. */
    private Map<String, Object> loadReportDsl(String reportPid) {
        ReportEntity report = reportStorageService.findByPid(reportPid);
        if (report == null || !java.util.Objects.equals(MetaContext.getCurrentTenantId(), report.getTenantId())) {
            throw new BusinessException(ResponseCode.NOT_FOUND, "Report not found");
        }
        if (!StringUtils.hasText(report.getDsl())) {
            throw new ValidationException(ResponseCode.CommonValidationFailed, "Report DSL not found");
        }
        try {
            Map<String, Object> dsl = objectMapper.readValue(report.getDsl(), new TypeReference<Map<String, Object>>() {});
            requireDataSourceReadPermissions(dsl);
            return dsl;
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new ValidationException(ResponseCode.SystemError, "Stored report DSL is invalid");
        }
    }

    /** Enforce the same source-read boundaries used by preview APIs before querying any source. */
    private void requireDataSourceReadPermissions(Map<String, Object> reportDsl) {
        Object rawSources = reportDsl.get("dataSources");
        if (!(rawSources instanceof Map<?, ?> sources)) return;
        for (Object rawSource : sources.values()) {
            if (!(rawSource instanceof Map<?, ?> source)) continue;
            if ("aggregate".equals(source.get("type"))) {
                aggregateQueries.validateAccess(readAggregateQuery(toStringObjectMap(source)));
                continue;
            }
            if (DATA_SOURCE_NAMED_QUERY.equals(source.get("type")) || DATA_SOURCE_API.equals(source.get("type"))) {
                requireReadPermission("data.datasource.read");
                continue;
            }
            if (!(DATA_SOURCE_MODEL.equals(source.get("type")) || DATA_SOURCE_TABLE.equals(source.get("type")))) continue;
            Map<String, Object> dataSource = toStringObjectMap(source);
            String modelCode = stringValue(firstPresent(dataSource, "modelCode", "model", "entityCode"), "");
            if (!modelCode.matches("[a-zA-Z][a-zA-Z0-9_]*")) {
                throw new ValidationException(ResponseCode.CommonValidationFailed, "Invalid report model code");
            }
            requireReadPermission("model." + modelCode + ".read");
        }
    }

    private void requireReadPermission(String permission) {
        Long userId = MetaContext.getCurrentUserId();
        if (userId == null || !userPermissionService.hasPermission(userId, permission)) {
            throw new PermissionDeniedException(ResponseCode.PermissionDenied, permission,
                    "You do not have permission to read this report data source.");
        }
    }

    @SuppressWarnings("unchecked")
    private List<PdfLine> renderPdfLines(Map<String, Object> reportDsl,
                                         Map<String, List<Map<String, Object>>> dataSets,
                                         String title) {
        List<PdfLine> lines = new ArrayList<>();
        lines.add(PdfLine.heading(title));

        Object bodyObject = reportDsl.get("body");
        if (!(bodyObject instanceof List<?> body) || body.isEmpty()) {
            lines.add(PdfLine.text("No exportable data blocks found in this report."));
            return lines;
        }

        int renderedBlocks = 0;
        for (Object blockObject : body) {
            if (!(blockObject instanceof Map<?, ?> rawBlock)) {
                continue;
            }

            Map<String, Object> block = (Map<String, Object>) rawBlock;
            String blockType = stringValue(block.get("blockType"), "");
            String blockTitle = stringValue(block.get("title"), blockType.isBlank() ? "Block" : blockType);
            switch (blockType) {
                case "table" -> {
                    appendTablePdfLines(lines, block, dataSets, blockTitle);
                    renderedBlocks++;
                }
                case "grouped-table" -> {
                    appendGroupedTablePdfLines(lines, block, dataSets, blockTitle);
                    renderedBlocks++;
                }
                case "cross-tab" -> {
                    appendCrossTabPdfLines(lines, block, dataSets, blockTitle);
                    renderedBlocks++;
                }
                case "stat-card" -> {
                    lines.add(PdfLine.subheading(blockTitle));
                    lines.add(PdfLine.text(stringValue(block.get("label"), blockTitle) + ": "
                            + formatConfiguredNumber(((Number)aggregateStat(block, rowsForBlock(block, dataSets))).doubleValue(), block.get("format"))));
                    renderedBlocks++;
                }
                case "rich-text" -> {
                    lines.add(PdfLine.subheading(blockTitle));
                    String content = stringValue(block.get("content"), "");
                    for (String paragraph : content.split("\\R")) {
                        if (StringUtils.hasText(paragraph)) {
                            lines.add(PdfLine.text(paragraph));
                        }
                    }
                    renderedBlocks++;
                }
                case "chart" -> {
                    appendChartPdfLines(lines, block, dataSets, blockTitle);
                    renderedBlocks++;
                }
                case "barcode", "watermark", "page-header", "page-footer" -> {
                    ReportTextArtifact artifact = textArtifactForBlock(block, dataSets);
                    if (artifact != null) {
                        lines.add(PdfLine.text(artifact.label() + ": " + artifact.value()));
                        renderedBlocks++;
                    }
                }
                default -> {
                    // Unknown visual blocks need richer export semantics before they can be claimed as DONE.
                }
            }
        }

        if (renderedBlocks == 0) {
            lines.add(PdfLine.text("No exportable data blocks found in this report."));
        }
        return lines;
    }

    private void appendTablePdfLines(List<PdfLine> lines,
                                     Map<String, Object> block,
                                     Map<String, List<Map<String, Object>>> dataSets,
                                     String blockTitle) {
        lines.add(PdfLine.subheading(blockTitle));
        List<Map<String, Object>> rows = rowsForBlock(block, dataSets);
        List<ReportColumn> columns = resolveColumns(block, rows);
        if (!columns.isEmpty()) {
            lines.add(PdfLine.text(columns.stream().map(ReportColumn::label).toList()));
        }
        if (rows.isEmpty()) {
            lines.add(PdfLine.text("No data rows"));
            return;
        }
        for (Map<String, Object> row : rows) {
            List<String> values = columns.stream()
                    .map(column -> formatColumnValue(row.get(column.field()), column))
                    .toList();
            lines.add(PdfLine.text(values));
        }
        List<String> summary = reportSummaryValues(block.get("summary"), columns, rows);
        if (!summary.isEmpty()) lines.add(PdfLine.text(summary));
    }

    private void appendGroupedTablePdfLines(List<PdfLine> lines,
                                            Map<String, Object> block,
                                            Map<String, List<Map<String, Object>>> dataSets,
                                            String blockTitle) {
        lines.add(PdfLine.subheading(blockTitle));
        List<Map<String, Object>> rows = rowsForBlock(block, dataSets);
        List<ReportColumn> columns = resolveColumns(block, rows);
        if (!columns.isEmpty() && !Boolean.FALSE.equals(block.get("showHeader"))) {
            lines.add(PdfLine.text(columns.stream().map(ReportColumn::label).toList()));
        }
        if (rows.isEmpty()) {
            lines.add(PdfLine.text("No data rows"));
            return;
        }

        String groupByField = stringValue(block.get("groupByField"), "");
        if (!StringUtils.hasText(groupByField)) {
            appendTablePdfLines(lines, block, dataSets, blockTitle);
            return;
        }

        for (Map.Entry<String, List<Map<String, Object>>> group : groupRows(rows, groupByField).entrySet()) {
            lines.add(PdfLine.text(reportGroupLabel(columns, groupByField, group.getKey(), group.getValue().size())));
            for (Map<String, Object> row : group.getValue()) {
                List<String> values = columns.stream()
                        .map(column -> formatColumnValue(row.get(column.field()), column))
                        .toList();
                lines.add(PdfLine.text(values));
            }
            List<String> subtotal = reportSummaryValues(block.get("groupSubtotal"), columns, group.getValue());
            if (!subtotal.isEmpty()) lines.add(PdfLine.text(subtotal));
        }
        List<String> total = reportSummaryValues(block.get("grandTotal"), columns, rows);
        if (!total.isEmpty()) lines.add(PdfLine.text(total));
    }

    private void appendCrossTabPdfLines(List<PdfLine> lines,
                                        Map<String, Object> block,
                                        Map<String, List<Map<String, Object>>> dataSets,
                                        String blockTitle) {
        lines.add(PdfLine.subheading(blockTitle));
        CrossTabProjection projection = crossTabProjection(block, rowsForBlock(block, dataSets));
        if (projection.rows().isEmpty() || projection.columns().isEmpty()) {
            lines.add(PdfLine.text("No data rows"));
            return;
        }

        List<String> header = new ArrayList<>();
        header.add(block.containsKey("rowLabel") || block.containsKey("columnLabel") ? reportAxisLabel(block) : projection.rowField() + " \\ " + projection.columnField());
        header.addAll(projection.columns());
        if (projection.showRowTotal()) {
            header.add(stringValue(block.get("totalLabel"), "Total"));
        }
        lines.add(PdfLine.text(header));

        for (String rowKey : projection.rows()) {
            List<String> values = new ArrayList<>();
            values.add(rowKey);
            for (String columnKey : projection.columns()) {
                values.add(formatConfiguredNumber(projection.value(rowKey, columnKey), block.get("format")));
            }
            if (projection.showRowTotal()) {
                values.add(formatConfiguredNumber(projection.rowTotal(rowKey), block.get("format")));
            }
            lines.add(PdfLine.text(values));
        }

        if (projection.showColumnTotal()) {
            List<String> values = new ArrayList<>();
            values.add(stringValue(block.get("totalLabel"), "Total"));
            for (String columnKey : projection.columns()) {
                values.add(formatConfiguredNumber(projection.columnTotal(columnKey), block.get("format")));
            }
            if (projection.showRowTotal()) {
                values.add(formatConfiguredNumber(projection.grandTotal(), block.get("format")));
            }
            lines.add(PdfLine.text(values));
        }
    }

    private void appendChartPdfLines(List<PdfLine> lines,
                                     Map<String, Object> block,
                                     Map<String, List<Map<String, Object>>> dataSets,
                                     String blockTitle) {
        lines.add(PdfLine.subheading(blockTitle));
        List<ReportMetric> metrics = aggregateChartMetrics(block, rowsForBlock(block, dataSets));
        if (metrics.isEmpty()) {
            lines.add(PdfLine.text("No chart data"));
            return;
        }
        lines.add(PdfLine.text(List.of("Category", "Value")));
        for (ReportMetric metric : metrics) {
            lines.add(PdfLine.text(List.of(metric.label(), formatExportValue(metric.value()))));
        }
    }

    private void writePdfLines(PDDocument document,
                               List<PdfLine> lines,
                               PDRectangle pageSize,
                               PdfMargins margins) throws java.io.IOException {
        PdfFonts fonts = new PdfFonts(document);
        PDPage page = new PDPage(pageSize);
        document.addPage(page);
        PDPageContentStream content = new PDPageContentStream(document, page);
        float y = pageSize.getHeight() - margins.top();
        float availableWidth = Math.max(72f, pageSize.getWidth() - margins.left() - margins.right());
        try {
            for (PdfLine line : lines) {
                PDFont font = fonts.forText(line.text(), line.bold());
                for (String wrappedLine : wrapPdfLine(line.text(), font, line.fontSize(), availableWidth)) {
                    if (y < margins.bottom()) {
                        content.close();
                        page = new PDPage(pageSize);
                        document.addPage(page);
                        content = new PDPageContentStream(document, page);
                        y = pageSize.getHeight() - margins.top();
                    }
                    content.beginText();
                    content.setFont(font, line.fontSize());
                    content.newLineAtOffset(margins.left(), y);
                    content.showText(wrappedLine);
                    content.endText();
                    y -= line.lineHeight();
                }
            }
        } finally {
            content.close();
        }
    }

    private List<String> wrapPdfLine(String line, PDFont font, float fontSize, float availableWidth)
            throws java.io.IOException {
        List<String> result = new ArrayList<>();
        for (String paragraph : stringValue(line, "").replace("\t", "    ").split("\\R", -1)) {
            StringBuilder current = new StringBuilder();
            float width = 0;
            for (int offset = 0; offset < paragraph.length();) {
                int codePoint = paragraph.codePointAt(offset);
                String glyph = new String(Character.toChars(codePoint));
                float glyphWidth = font.getStringWidth(glyph) / 1000f * fontSize;
                if (!current.isEmpty() && width + glyphWidth > availableWidth) {
                    result.add(current.toString());
                    current.setLength(0);
                    width = 0;
                }
                current.append(glyph);
                width += glyphWidth;
                offset += Character.charCount(codePoint);
            }
            result.add(current.toString());
        }
        return result;
    }

    /** Fonts belong to one PDF document; embed only the glyphs used by that document. */
    private static final class PdfFonts {
        private final PDDocument document;
        private final Map<Boolean, PDFont> unicodeFonts = new HashMap<>();

        private PdfFonts(PDDocument document) {
            this.document = document;
        }

        private PDFont forText(String text, boolean bold) throws java.io.IOException {
            if (text == null || text.codePoints().allMatch(codePoint -> codePoint < 128)) {
                return bold ? PDType1Font.HELVETICA_BOLD : PDType1Font.HELVETICA;
            }
            PDFont font = unicodeFonts.get(bold);
            if (font == null) {
                String resource = "/fonts/report/NotoSansSC-" + (bold ? "Bold" : "Regular") + ".ttf";
                try (var stream = ReportExportServiceImpl.class.getResourceAsStream(resource)) {
                    if (stream == null) {
                        throw new java.io.IOException("Report PDF font resource is missing: " + resource);
                    }
                    font = PDType0Font.load(document, stream, true);
                }
                unicodeFonts.put(bold, font);
            }
            return font;
        }
    }

    @SuppressWarnings("unchecked")
    private PDRectangle resolvePdfPageSize(Map<String, Object> reportDsl) {
        Object pageObject = reportDsl.get("page");
        Map<String, Object> page = pageObject instanceof Map<?, ?> rawPage
                ? (Map<String, Object>) rawPage
                : Map.of();
        String size = stringValue(page.get("size"), "A4").toUpperCase(Locale.ROOT);
        PDRectangle rectangle = switch (size) {
            case "A3" -> PDRectangle.A3;
            case "LETTER" -> PDRectangle.LETTER;
            case "LEGAL" -> PDRectangle.LEGAL;
            default -> PDRectangle.A4;
        };
        String orientation = stringValue(page.get("orientation"), "portrait").toLowerCase(Locale.ROOT);
        if ("landscape".equals(orientation)) {
            return new PDRectangle(rectangle.getHeight(), rectangle.getWidth());
        }
        return rectangle;
    }

    @SuppressWarnings("unchecked")
    private PdfMargins resolvePdfMargins(Map<String, Object> reportDsl) {
        Object pageObject = reportDsl.get("page");
        Map<String, Object> page = pageObject instanceof Map<?, ?> rawPage
                ? (Map<String, Object>) rawPage
                : Map.of();
        Object marginObject = page.get("margin");
        if (!(marginObject instanceof Map<?, ?> rawMargin)) {
            return PdfMargins.defaultMargins();
        }

        Map<String, Object> margin = (Map<String, Object>) rawMargin;
        return new PdfMargins(
                marginMmToPoints(margin.get("top")),
                marginMmToPoints(margin.get("right")),
                marginMmToPoints(margin.get("bottom")),
                marginMmToPoints(margin.get("left"))
        );
    }

    private float marginMmToPoints(Object value) {
        if (value == null) {
            return PDF_MARGIN;
        }
        if (value instanceof Number number) {
            return Math.max(0f, number.floatValue() * PDF_POINTS_PER_MM);
        }
        try {
            return Math.max(0f, Float.parseFloat(value.toString()) * PDF_POINTS_PER_MM);
        } catch (NumberFormatException ignored) {
            return PDF_MARGIN;
        }
    }

    @SuppressWarnings("unchecked")
    private int renderBody(Workbook workbook,
                           Map<String, Object> reportDsl,
                           Map<String, List<Map<String, Object>>> dataSets,
                           CellStyle titleStyle,
                           CellStyle headerStyle) {
        Object bodyObject = reportDsl.get("body");
        if (!(bodyObject instanceof List<?> body)) {
            return 0;
        }

        int renderedBlocks = 0;
        List<ReportTextArtifact> textArtifacts = new ArrayList<>();
        for (Object blockObject : body) {
            if (!(blockObject instanceof Map<?, ?> rawBlock)) {
                continue;
            }
            Map<String, Object> block = (Map<String, Object>) rawBlock;
            String blockType = stringValue(block.get("blockType"), "");
            switch (blockType) {
                case "table" -> {
                    writeTableSheet(workbook, block, dataSets, titleStyle, headerStyle);
                    renderedBlocks++;
                }
                case "grouped-table" -> {
                    writeGroupedTableSheet(workbook, block, dataSets, titleStyle, headerStyle);
                    renderedBlocks++;
                }
                case "cross-tab" -> {
                    writeCrossTabSheet(workbook, block, dataSets, titleStyle, headerStyle);
                    renderedBlocks++;
                }
                case "stat-card" -> {
                    writeStatCardSheet(workbook, block, dataSets, titleStyle, headerStyle);
                    renderedBlocks++;
                }
                case "rich-text" -> {
                    writeRichTextSheet(workbook, block, titleStyle);
                    renderedBlocks++;
                }
                case "chart" -> {
                    writeChartSheet(workbook, block, dataSets, titleStyle, headerStyle);
                    renderedBlocks++;
                }
                case "barcode", "watermark", "page-header", "page-footer" -> {
                    ReportTextArtifact artifact = textArtifactForBlock(block, dataSets);
                    if (artifact != null) {
                        textArtifacts.add(artifact);
                    }
                }
                default -> {
                    // Unknown visual blocks need richer export semantics before they can be claimed as DONE.
                }
            }
        }
        if (!textArtifacts.isEmpty()) {
            writeTextArtifactsSheet(workbook, textArtifacts, titleStyle);
            renderedBlocks++;
        }
        return renderedBlocks;
    }

    private Map<String, List<Map<String, Object>>> resolveDataSets(Map<String, Object> reportDsl) {
        try {
            return loadDataSets(reportDsl);
        } catch (ValidationException | AccessDeniedException e) {
            throw e;
        } catch (RuntimeException e) {
            log.error("Failed to load report export data", e);
            throw new ValidationException(ResponseCode.CommonValidationFailed, "Report data could not be loaded");
        }
    }

    @SuppressWarnings("unchecked")
    private Map<String, List<Map<String, Object>>> loadDataSets(Map<String, Object> reportDsl) {
        Object dataSourcesObject = reportDsl.get("dataSources");
        if (!(dataSourcesObject instanceof Map<?, ?> dataSources)) {
            return Map.of();
        }

        Map<String, List<Map<String, Object>>> result = new HashMap<>();
        for (Map.Entry<?, ?> entry : dataSources.entrySet()) {
            if (!(entry.getKey() instanceof String key) || !(entry.getValue() instanceof Map<?, ?> rawDataSource)) {
                continue;
            }
            Map<String, Object> dataSource = (Map<String, Object>) rawDataSource;
            result.put(key, resolveDataSourceRows(dataSource));
        }
        return result;
    }

    private List<Map<String, Object>> resolveDataSourceRows(Map<String, Object> dataSource) {
        String type = stringValue(dataSource.get("type"), "");
        Object inlineRows = firstPresent(dataSource, "data", "rows", "records");
        if (!StringUtils.hasText(type) && inlineRows != null) {
            return normalizeRows(inlineRows);
        }

        return switch (type) {
            case "aggregate" -> aggregateQueries.execute(readAggregateQuery(dataSource)).getRows();
            case DATA_SOURCE_STATIC -> normalizeRows(inlineRows);
            case DATA_SOURCE_MODEL, DATA_SOURCE_TABLE -> resolveModelRows(dataSource);
            case DATA_SOURCE_NAMED_QUERY -> {
                String queryCode = stringValue(firstPresent(dataSource, "queryCode", "code", "namedQueryCode"), "");
                yield resolveNamedQueryRows(queryCode, dataSource, dataSourceParams(dataSource));
            }
            case DATA_SOURCE_API -> resolveApiRows(dataSource);
            default -> throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Unsupported report dataSource type: " + type);
        };
    }

    private com.auraboot.framework.meta.dto.AggregateQueryRequest readAggregateQuery(Map<String, Object> source) {
        if (!(source.get("aggregateQuery") instanceof Map<?, ?>)) {
            throw new ValidationException(ResponseCode.CommonValidationFailed, "Report aggregateQuery is required");
        }
        return objectMapper.convertValue(source.get("aggregateQuery"),
                com.auraboot.framework.meta.dto.AggregateQueryRequest.class);
    }

    private List<Map<String, Object>> resolveModelRows(Map<String, Object> dataSource) {
        String modelCode = stringValue(firstPresent(dataSource, "modelCode", "model", "entityCode"), "");
        if (!StringUtils.hasText(modelCode)) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Report model dataSource requires modelCode");
        }

        Map<String, Object> params = dataSourceParams(dataSource);
        DynamicQueryRequest request = DynamicQueryRequest.builder().countMode(DynamicQueryRequest.CountMode.exact)
                .pageNum(1)
                .pageSize(resolveRowLimit(dataSource, params))
                .keyword(stringValue(firstPresent(dataSource, "keyword"), null))
                .conditions(resolveModelConditions(dataSource, params))
                .sortFields(resolveModelSort(dataSource))
                .extraParams(removeControlParams(params))
                .build();
        PaginationResult<Map<String, Object>> result = dynamicDataService.list(modelCode, request);
        return completeExportRows(result, resolveRowLimit(dataSource, params));
    }

    private List<Map<String, Object>> resolveNamedQueryRows(String queryCode,
                                                           Map<String, Object> dataSource,
                                                           Map<String, Object> params) {
        if (!StringUtils.hasText(queryCode)) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Report namedQuery dataSource requires queryCode");
        }

        NamedQueryTestRequest request = new NamedQueryTestRequest();
        request.setPage(1);
        request.setSize(resolveRowLimit(dataSource, params));
        request.setExecuteQuery(true);
        request.setParameters(removeControlParams(params));
        PaginationResult<Map<String, Object>> result = namedQueryService.executeQuery(queryCode, request);
        return completeExportRows(result, resolveRowLimit(dataSource, params));
    }

    private List<Map<String, Object>> resolveApiRows(Map<String, Object> dataSource) {
        String endpoint = stringValue(firstPresent(dataSource, "endpoint", "url"), "");
        if (!StringUtils.hasText(endpoint)) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Report api dataSource requires endpoint");
        }

        String endpointPath = endpointPath(endpoint);
        if (!CANONICAL_API_DATA_SOURCE_ENDPOINTS.contains(endpointPath)) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Report api dataSource export supports only /api/datasource/list");
        }

        Map<String, Object> params = new LinkedHashMap<>(endpointQueryParams(endpoint));
        params.putAll(dataSourceParams(dataSource));
        String datasourceId = stringValue(firstPresent(params, "datasourceId", "dataSourceId"), "");
        if (!datasourceId.startsWith("nq:") || datasourceId.length() <= 3) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Report api dataSource export requires datasourceId=nq:{queryCode}");
        }
        return resolveNamedQueryRows(datasourceId.substring(3), dataSource, params);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> dataSourceParams(Map<String, Object> dataSource) {
        Object paramsObject = firstPresent(dataSource, "params", "parameters", "query");
        if (!(paramsObject instanceof Map<?, ?> rawParams)) {
            return Map.of();
        }
        return new LinkedHashMap<>(toStringObjectMap((Map<Object, Object>) rawParams));
    }

    private Map<String, Object> removeControlParams(Map<String, Object> params) {
        Map<String, Object> result = new LinkedHashMap<>();
        for (Map.Entry<String, Object> entry : params.entrySet()) {
            if (!DATA_SOURCE_CONTROL_PARAMS.contains(entry.getKey())) {
                result.put(entry.getKey(), entry.getValue());
            }
        }
        return result;
    }

    private List<QueryCondition> resolveModelConditions(Map<String, Object> dataSource,
                                                        Map<String, Object> params) {
        Object filters = firstPresent(dataSource, "filters", "conditions");
        if (filters == null && params != null) {
            filters = firstPresent(params, "filters", "conditions");
        }
        if (filters == null) {
            return null;
        }

        try {
            List<QueryCondition> conditions;
            if (filters instanceof String filterText) {
                if (!StringUtils.hasText(filterText)) {
                    return null;
                }
                conditions = objectMapper.readValue(filterText, new TypeReference<List<QueryCondition>>() {});
            } else if (filters instanceof List<?>) {
                conditions = ((List<?>) filters).stream().map(this::reportModelCondition).toList();
            } else if (filters instanceof Map<?, ?>) {
                QueryCondition condition = reportModelCondition(filters);
                conditions = List.of(condition);
            } else {
                throw new IllegalArgumentException("unsupported filters payload");
            }
            return conditions.isEmpty() ? null : conditions;
        } catch (Exception e) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Report model dataSource filters must be a QueryCondition array");
        }
    }

    /** Translate the report DSL field binding into the dynamic query contract. */
    private QueryCondition reportModelCondition(Object filter) {
        Map<String, Object> binding = objectMapper.convertValue(filter,
                new TypeReference<LinkedHashMap<String, Object>>() {});
        Object reportField = binding.remove("field");
        if (reportField != null) {
            Object queryField = binding.putIfAbsent("fieldName", reportField);
            if (queryField != null && !queryField.equals(reportField)) {
                throw new IllegalArgumentException("Conflicting report filter fields");
            }
        }
        return objectMapper.convertValue(binding, QueryCondition.class);
    }

    private List<SortField> resolveModelSort(Map<String, Object> dataSource) {
        Object raw = dataSource.get("sortBy");
        if (raw == null) return null;
        if (!(raw instanceof List<?> entries) || entries.size() > 5) {
            throw new ValidationException(ResponseCode.CommonValidationFailed, "Report sortBy supports up to 5 fields");
        }
        List<SortField> fields = new ArrayList<>();
        java.util.Set<String> seen = new java.util.HashSet<>();
        for (Object entry : entries) {
            if (!(entry instanceof Map<?, ?> sort)) {
                throw new ValidationException(ResponseCode.CommonValidationFailed, "Invalid report sort entry");
            }
            String field = stringValue(sort.get("field"), "");
            String order = stringValue(sort.get("order"), "");
            if (!field.matches("[a-zA-Z_][a-zA-Z0-9_]*") || !seen.add(field.toLowerCase(java.util.Locale.ROOT))
                    || !("asc".equals(order) || "desc".equals(order))) {
                throw new ValidationException(ResponseCode.CommonValidationFailed, "Invalid or duplicate report sort field or direction");
            }
            fields.add(SortField.builder().fieldName(field)
                    .direction("asc".equals(order) ? SortField.SortDirection.ASC : SortField.SortDirection.DESC)
                    .priority(fields.size()).build());
        }
        return fields.isEmpty() ? null : fields;
    }

    private List<Map<String, Object>> completeExportRows(
            PaginationResult<Map<String, Object>> result, int limit) {
        if (result == null || result.getTotal() == null || result.getRecords() == null) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Report query did not provide a complete result count");
        }
        if (result.getTotal() > limit) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Report result exceeds the export limit of " + limit + " rows. Narrow the report filters.");
        }
        List<Map<String, Object>> rows = normalizeRows(result.getRecords());
        if (result.getTotal() != rows.size()) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Report query returned incomplete rows. Export was cancelled.");
        }
        return rows;
    }

    private int resolveRowLimit(Map<String, Object> dataSource, Map<String, Object> params) {
        Object rawLimit = firstPresent(dataSource, "maxItems", "limit", "pageSize", "size");
        if (rawLimit == null && params != null) {
            rawLimit = firstPresent(params, "maxItems", "limit", "pageSize", "size");
        }
        if (rawLimit == null) {
            return DEFAULT_EXPORT_ROW_LIMIT;
        }
        try {
            int parsed = Integer.parseInt(rawLimit.toString());
            if (parsed < 1 || parsed > MAX_EXPORT_ROW_LIMIT) {
                throw new ValidationException(ResponseCode.CommonValidationFailed,
                        "Report row limit must be between 1 and " + MAX_EXPORT_ROW_LIMIT);
            }
            return parsed;
        } catch (NumberFormatException e) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Report dataSource row limit must be a number");
        }
    }

    private String endpointPath(String endpoint) {
        URI uri = URI.create(endpoint);
        if (uri.isAbsolute()) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Report api dataSource export requires a relative endpoint");
        }
        return uri.getPath();
    }

    private Map<String, Object> endpointQueryParams(String endpoint) {
        URI uri = URI.create(endpoint);
        String rawQuery = uri.getRawQuery();
        if (!StringUtils.hasText(rawQuery)) {
            return Map.of();
        }

        Map<String, Object> params = new LinkedHashMap<>();
        for (String pair : rawQuery.split("&")) {
            if (!StringUtils.hasText(pair)) {
                continue;
            }
            String[] keyValue = pair.split("=", 2);
            String key = URLDecoder.decode(keyValue[0], StandardCharsets.UTF_8);
            if (StringUtils.hasText(key)) {
                String value = keyValue.length > 1
                        ? URLDecoder.decode(keyValue[1], StandardCharsets.UTF_8)
                        : "";
                params.put(key, value);
            }
        }
        return params;
    }

    private void writeTableSheet(Workbook workbook,
                                 Map<String, Object> block,
                                 Map<String, List<Map<String, Object>>> dataSets,
                                 CellStyle titleStyle,
                                 CellStyle headerStyle) {
        String title = stringValue(block.get("title"), "Table");
        List<Map<String, Object>> rows = rowsForBlock(block, dataSets);
        List<ReportColumn> columns = resolveColumns(block, rows);
        Sheet sheet = workbook.createSheet(uniqueSheetName(workbook, title));

        int rowIndex = 0;
        if (StringUtils.hasText(title)) {
            Row titleRow = sheet.createRow(rowIndex++);
            Cell titleCell = titleRow.createCell(0);
            titleCell.setCellValue(title);
            titleCell.setCellStyle(titleStyle);
        }

        boolean showHeader = !Boolean.FALSE.equals(block.get("showHeader"));
        if (showHeader && !columns.isEmpty()) {
            Row headerRow = sheet.createRow(rowIndex++);
            for (int i = 0; i < columns.size(); i++) {
                Cell cell = headerRow.createCell(i);
                cell.setCellValue(columns.get(i).label());
                cell.setCellStyle(headerStyle);
            }
        }

        for (Map<String, Object> rowData : rows) {
            Row row = sheet.createRow(rowIndex++);
            for (int i = 0; i < columns.size(); i++) {
                writeCell(row.createCell(i), rowData.get(columns.get(i).field()));
            }
        }

        if (rows.isEmpty()) {
            Row emptyRow = sheet.createRow(rowIndex);
            emptyRow.createCell(0).setCellValue("No data rows");
        }

        for (int i = 0; i < Math.max(columns.size(), 1); i++) {
            sheet.autoSizeColumn(i);
        }
    }

    private void writeGroupedTableSheet(Workbook workbook,
                                        Map<String, Object> block,
                                        Map<String, List<Map<String, Object>>> dataSets,
                                        CellStyle titleStyle,
                                        CellStyle headerStyle) {
        String title = stringValue(block.get("title"), "Grouped Table");
        List<Map<String, Object>> rows = rowsForBlock(block, dataSets);
        List<ReportColumn> columns = resolveColumns(block, rows);
        String groupByField = stringValue(block.get("groupByField"), "");
        if (!StringUtils.hasText(groupByField)) {
            writeTableSheet(workbook, block, dataSets, titleStyle, headerStyle);
            return;
        }

        Sheet sheet = workbook.createSheet(uniqueSheetName(workbook, title));
        int rowIndex = 0;
        Row titleRow = sheet.createRow(rowIndex++);
        Cell titleCell = titleRow.createCell(0);
        titleCell.setCellValue(title);
        titleCell.setCellStyle(titleStyle);

        if (!Boolean.FALSE.equals(block.get("showHeader")) && !columns.isEmpty()) {
            Row headerRow = sheet.createRow(rowIndex++);
            for (int i = 0; i < columns.size(); i++) {
                Cell cell = headerRow.createCell(i);
                cell.setCellValue(columns.get(i).label());
                cell.setCellStyle(headerStyle);
            }
        }

        if (rows.isEmpty()) {
            sheet.createRow(rowIndex).createCell(0).setCellValue("No data rows");
        } else {
            for (Map.Entry<String, List<Map<String, Object>>> group : groupRows(rows, groupByField).entrySet()) {
                Row groupRow = sheet.createRow(rowIndex++);
                Cell groupCell = groupRow.createCell(0);
                groupCell.setCellValue(reportGroupLabel(columns, groupByField, group.getKey(), group.getValue().size()));
                groupCell.setCellStyle(headerStyle);

                for (Map<String, Object> rowData : group.getValue()) {
                    Row row = sheet.createRow(rowIndex++);
                    for (int i = 0; i < columns.size(); i++) {
                        writeCell(row.createCell(i), rowData.get(columns.get(i).field()));
                    }
                }
            }
        }

        for (int i = 0; i < Math.max(columns.size(), 1); i++) {
            sheet.autoSizeColumn(i);
        }
    }

    private void writeCrossTabSheet(Workbook workbook,
                                    Map<String, Object> block,
                                    Map<String, List<Map<String, Object>>> dataSets,
                                    CellStyle titleStyle,
                                    CellStyle headerStyle) {
        String title = stringValue(block.get("title"), "Cross Tab");
        CrossTabProjection projection = crossTabProjection(block, rowsForBlock(block, dataSets));
        Sheet sheet = workbook.createSheet(uniqueSheetName(workbook, title));
        int rowIndex = 0;

        Row titleRow = sheet.createRow(rowIndex++);
        Cell titleCell = titleRow.createCell(0);
        titleCell.setCellValue(title);
        titleCell.setCellStyle(titleStyle);

        if (projection.rows().isEmpty() || projection.columns().isEmpty()) {
            sheet.createRow(rowIndex).createCell(0).setCellValue("No data rows");
            sheet.autoSizeColumn(0);
            return;
        }

        Row headerRow = sheet.createRow(rowIndex++);
        Cell firstHeaderCell = headerRow.createCell(0);
        firstHeaderCell.setCellValue(projection.rowField() + " \\ " + projection.columnField());
        firstHeaderCell.setCellStyle(headerStyle);
        for (int i = 0; i < projection.columns().size(); i++) {
            Cell cell = headerRow.createCell(i + 1);
            cell.setCellValue(projection.columns().get(i));
            cell.setCellStyle(headerStyle);
        }
        if (projection.showRowTotal()) {
            Cell totalCell = headerRow.createCell(projection.columns().size() + 1);
            totalCell.setCellValue("Total");
            totalCell.setCellStyle(headerStyle);
        }

        for (String rowKey : projection.rows()) {
            Row row = sheet.createRow(rowIndex++);
            row.createCell(0).setCellValue(rowKey);
            for (int i = 0; i < projection.columns().size(); i++) {
                writeCell(row.createCell(i + 1), projection.value(rowKey, projection.columns().get(i)));
            }
            if (projection.showRowTotal()) {
                writeCell(row.createCell(projection.columns().size() + 1), projection.rowTotal(rowKey));
            }
        }

        if (projection.showColumnTotal()) {
            Row totalRow = sheet.createRow(rowIndex);
            Cell labelCell = totalRow.createCell(0);
            labelCell.setCellValue("Total");
            labelCell.setCellStyle(headerStyle);
            for (int i = 0; i < projection.columns().size(); i++) {
                writeCell(totalRow.createCell(i + 1), projection.columnTotal(projection.columns().get(i)));
            }
            if (projection.showRowTotal()) {
                writeCell(totalRow.createCell(projection.columns().size() + 1), projection.grandTotal());
            }
        }

        int columnCount = projection.columns().size() + (projection.showRowTotal() ? 2 : 1);
        for (int i = 0; i < columnCount; i++) {
            sheet.autoSizeColumn(i);
        }
    }

    private void writeStatCardSheet(Workbook workbook,
                                    Map<String, Object> block,
                                    Map<String, List<Map<String, Object>>> dataSets,
                                    CellStyle titleStyle,
                                    CellStyle headerStyle) {
        String title = stringValue(block.get("title"), "Stat Card");
        Sheet sheet = workbook.createSheet(uniqueSheetName(workbook, title));

        Row titleRow = sheet.createRow(0);
        Cell titleCell = titleRow.createCell(0);
        titleCell.setCellValue(title);
        titleCell.setCellStyle(titleStyle);

        Row headerRow = sheet.createRow(1);
        Cell metricHeader = headerRow.createCell(0);
        metricHeader.setCellValue("Metric");
        metricHeader.setCellStyle(headerStyle);
        Cell valueHeader = headerRow.createCell(1);
        valueHeader.setCellValue("Value");
        valueHeader.setCellStyle(headerStyle);

        Row valueRow = sheet.createRow(2);
        valueRow.createCell(0).setCellValue(stringValue(block.get("label"), title));
        writeCell(valueRow.createCell(1), aggregateStat(block, rowsForBlock(block, dataSets)));
        sheet.autoSizeColumn(0);
        sheet.autoSizeColumn(1);
    }

    private void writeRichTextSheet(Workbook workbook, Map<String, Object> block, CellStyle titleStyle) {
        String title = stringValue(block.get("title"), "Rich Text");
        Sheet sheet = workbook.createSheet(uniqueSheetName(workbook, title));
        Row titleRow = sheet.createRow(0);
        Cell titleCell = titleRow.createCell(0);
        titleCell.setCellValue(title);
        titleCell.setCellStyle(titleStyle);

        String content = stringValue(block.get("content"), "");
        int rowIndex = 1;
        for (String paragraph : content.split("\\R")) {
            if (StringUtils.hasText(paragraph)) {
                sheet.createRow(rowIndex++).createCell(0).setCellValue(paragraph);
            }
        }
        if (rowIndex == 1) {
            sheet.createRow(rowIndex).createCell(0).setCellValue("No rich text content");
        }
        sheet.autoSizeColumn(0);
    }

    private void writeChartSheet(Workbook workbook,
                                 Map<String, Object> block,
                                 Map<String, List<Map<String, Object>>> dataSets,
                                 CellStyle titleStyle,
                                 CellStyle headerStyle) {
        String title = stringValue(block.get("title"), "Chart Data");
        Sheet sheet = workbook.createSheet(uniqueSheetName(workbook, title));
        Row titleRow = sheet.createRow(0);
        Cell titleCell = titleRow.createCell(0);
        titleCell.setCellValue(title);
        titleCell.setCellStyle(titleStyle);

        Row headerRow = sheet.createRow(1);
        Cell categoryHeader = headerRow.createCell(0);
        categoryHeader.setCellValue("Category");
        categoryHeader.setCellStyle(headerStyle);
        Cell valueHeader = headerRow.createCell(1);
        valueHeader.setCellValue("Value");
        valueHeader.setCellStyle(headerStyle);

        List<ReportMetric> metrics = aggregateChartMetrics(block, rowsForBlock(block, dataSets));
        if (metrics.isEmpty()) {
            sheet.createRow(2).createCell(0).setCellValue("No chart data");
        } else {
            int rowIndex = 2;
            for (ReportMetric metric : metrics) {
                Row row = sheet.createRow(rowIndex++);
                row.createCell(0).setCellValue(metric.label());
                writeCell(row.createCell(1), metric.value());
            }
            // Phase 3 (DDR-2026-06-21): embed a real native chart over the data
            // (XSSF/XDDF) so Excel exports show a visualization, not just a data sheet.
            addNativeChart(sheet, block, title, 2, 1 + metrics.size());
        }
        sheet.autoSizeColumn(0);
        sheet.autoSizeColumn(1);
    }

    /**
     * Draw a native Excel chart (bar / line / pie, matching the block's chartType) over the
     * Category/Value data already written to this sheet. No-op when the sheet is not an
     * {@code XSSFSheet}. The data range is column A (categories) + B (values), rows
     * {@code firstDataRow..lastDataRow}.
     */
    private void addNativeChart(Sheet sheet, Map<String, Object> block, String title,
                                int firstDataRow, int lastDataRow) {
        if (!(sheet instanceof XSSFSheet xssfSheet) || lastDataRow < firstDataRow) {
            return;
        }
        String chartType = stringValue(block.get("chartType"), "bar").toLowerCase(Locale.ROOT);

        XSSFDrawing drawing = xssfSheet.createDrawingPatriarch();
        // anchor to the right of the data: cols D..N, rows 1..19
        XSSFClientAnchor anchor = drawing.createAnchor(0, 0, 0, 0, 3, 1, 14, 19);
        XSSFChart chart = drawing.createChart(anchor);
        chart.setTitleText(title);
        chart.setTitleOverlay(false);

        XDDFDataSource<String> categories = XDDFDataSourcesFactory.fromStringCellRange(
                xssfSheet, new CellRangeAddress(firstDataRow, lastDataRow, 0, 0));
        XDDFNumericalDataSource<Double> values = XDDFDataSourcesFactory.fromNumericCellRange(
                xssfSheet, new CellRangeAddress(firstDataRow, lastDataRow, 1, 1));

        if ("pie".equals(chartType)) {
            XDDFChartData data = chart.createData(ChartTypes.PIE, null, null);
            data.setVaryColors(true);
            data.addSeries(categories, values).setTitle(title, null);
            chart.plot(data);
            return;
        }

        XDDFCategoryAxis bottomAxis = chart.createCategoryAxis(AxisPosition.BOTTOM);
        XDDFValueAxis leftAxis = chart.createValueAxis(AxisPosition.LEFT);
        leftAxis.setCrosses(AxisCrosses.AUTO_ZERO);

        ChartTypes type = switch (chartType) {
            case "line", "area" -> ChartTypes.LINE;
            default -> ChartTypes.BAR;
        };
        XDDFChartData data = chart.createData(type, bottomAxis, leftAxis);
        data.setVaryColors(false);
        XDDFChartData.Series series = data.addSeries(categories, values);
        series.setTitle(title, null);
        if (data instanceof XDDFBarChartData bar) {
            bar.setBarDirection(BarDirection.COL);
        }
        chart.plot(data);
    }

    private void writeTextArtifactsSheet(Workbook workbook,
                                         List<ReportTextArtifact> artifacts,
                                         CellStyle titleStyle) {
        Sheet sheet = workbook.createSheet(uniqueSheetName(workbook, "Report Text"));
        Row titleRow = sheet.createRow(0);
        Cell titleCell = titleRow.createCell(0);
        titleCell.setCellValue("Report Text");
        titleCell.setCellStyle(titleStyle);

        for (int i = 0; i < artifacts.size(); i++) {
            ReportTextArtifact artifact = artifacts.get(i);
            Row row = sheet.createRow(i + 1);
            row.createCell(0).setCellValue(artifact.label());
            row.createCell(1).setCellValue(artifact.value());
        }
        sheet.autoSizeColumn(0);
        sheet.autoSizeColumn(1);
    }

    @SuppressWarnings("unchecked")
    private List<ReportColumn> resolveColumns(Map<String, Object> block, List<Map<String, Object>> rows) {
        Object columnsObject = block.get("columns");
        List<ReportColumn> columns = new ArrayList<>();
        if (columnsObject instanceof List<?> rawColumns) {
            for (Object columnObject : rawColumns) {
                if (columnObject instanceof Map<?, ?> rawColumn) {
                    Map<String, Object> column = (Map<String, Object>) rawColumn;
                    String field = stringValue(column.get("field"), "");
                    if (StringUtils.hasText(field)) {
                        columns.add(new ReportColumn(field, stringValue(column.get("label"), field), stringValue(column.get("format"), "")));
                    }
                }
            }
        }

        if (!columns.isEmpty() || rows.isEmpty()) {
            return columns;
        }

        Set<String> fields = new LinkedHashSet<>(rows.get(0).keySet());
        for (String field : fields) {
            columns.add(new ReportColumn(field, field, ""));
        }
        return columns;
    }

    private String reportGroupLabel(List<ReportColumn> columns, String field, String key, int count) {
        String label = columns.stream().filter(column -> column.field().equals(field) && !column.label().equals(field))
                .map(ReportColumn::label).findFirst().orElse("");
        return (label.isEmpty() ? "" : label + ": ") + key + " (" + count + ")";
    }

    private Map<String, List<Map<String, Object>>> groupRows(List<Map<String, Object>> rows, String groupByField) {
        Map<String, List<Map<String, Object>>> groups = new LinkedHashMap<>();
        for (Map<String, Object> row : rows) {
            String groupKey = stringValue(row.get(groupByField), "Other");
            groups.computeIfAbsent(groupKey, ignored -> new ArrayList<>()).add(row);
        }
        return groups;
    }

    private CrossTabProjection crossTabProjection(Map<String, Object> block, List<Map<String, Object>> rows) {
        String rowField = stringValue(block.get("rowField"), "Row");
        String columnField = stringValue(block.get("columnField"), "Column");
        String valueField = stringValue(block.get("valueField"), "");
        String aggregation = stringValue(block.get("aggregation"), "sum").toLowerCase(Locale.ROOT);
        boolean showRowTotal = !Boolean.FALSE.equals(block.get("showRowTotal"));
        boolean showColumnTotal = !Boolean.FALSE.equals(block.get("showColumnTotal"));

        Set<String> rowKeys = new LinkedHashSet<>();
        Set<String> columnKeys = new LinkedHashSet<>();
        Map<String, List<Double>> values = new HashMap<>();
        for (Map<String, Object> row : rows) {
            String rowKey = stringValue(row.get(rowField), "Other");
            String columnKey = stringValue(row.get(columnField), "Other");
            Object rawValue = row.get(valueField);
            double value = rawValue instanceof Number number ? number.doubleValue() : 0d;
            rowKeys.add(rowKey);
            columnKeys.add(columnKey);
            values.computeIfAbsent(rowKey + "\u0000" + columnKey, ignored -> new ArrayList<>()).add(value);
        }

        List<String> sortedRows = rowKeys.stream().sorted().toList();
        List<String> sortedColumns = columnKeys.stream().sorted().toList();
        Map<String, Double> aggregated = new HashMap<>();
        for (Map.Entry<String, List<Double>> entry : values.entrySet()) {
            aggregated.put(entry.getKey(), aggregateNumbers(entry.getValue(), aggregation));
        }
        return new CrossTabProjection(rowField, columnField, sortedRows, sortedColumns,
                aggregated, showRowTotal, showColumnTotal);
    }

    private List<ReportMetric> aggregateChartMetrics(Map<String, Object> block, List<Map<String, Object>> rows) {
        String categoryField = stringValue(block.get("categoryField"), "");
        String valueField = stringValue(block.get("valueField"), "");
        String aggregation = stringValue(block.get("aggregation"), "sum").toLowerCase(Locale.ROOT);
        if (!StringUtils.hasText(categoryField)) {
            return List.of();
        }

        Map<String, List<Double>> grouped = new HashMap<>();
        for (Map<String, Object> row : rows) {
            String category = stringValue(row.get(categoryField), "Other");
            Object rawValue = row.get(valueField);
            double value = rawValue instanceof Number number ? number.doubleValue() : 0d;
            grouped.computeIfAbsent(category, ignored -> new ArrayList<>()).add(value);
        }

        return grouped.entrySet().stream()
                .map(entry -> new ReportMetric(entry.getKey(), aggregateNumbers(entry.getValue(), aggregation)))
                .sorted((left, right) -> left.label().compareTo(right.label()))
                .toList();
    }

    private double aggregateNumbers(List<Double> values, String aggregation) {
        if (values.isEmpty()) {
            return 0d;
        }
        return switch (aggregation) {
            case "avg" -> values.stream().mapToDouble(Double::doubleValue).average().orElse(0d);
            case "count" -> values.size();
            case "min" -> values.stream().mapToDouble(Double::doubleValue).min().orElse(0d);
            case "max" -> values.stream().mapToDouble(Double::doubleValue).max().orElse(0d);
            default -> values.stream().mapToDouble(Double::doubleValue).sum();
        };
    }

    private List<Map<String, Object>> rowsForBlock(Map<String, Object> block,
                                                   Map<String, List<Map<String, Object>>> dataSets) {
        String dataSource = stringValue(block.get("dataSource"), "");
        if (!StringUtils.hasText(dataSource)) {
            return List.of();
        }
        return dataSets.getOrDefault(dataSource, List.of());
    }

    private Object aggregateStat(Map<String, Object> block, List<Map<String, Object>> rows) {
        String aggregation = stringValue(block.get("aggregation"), "count").toLowerCase(Locale.ROOT);
        String valueField = stringValue(block.get("valueField"), "");
        if ("count".equals(aggregation)) {
            return rows.size();
        }

        List<Double> values = rows.stream()
                .map(row -> row.get(valueField))
                .filter(Number.class::isInstance)
                .map(Number.class::cast)
                .map(Number::doubleValue)
                .toList();
        if (values.isEmpty()) {
            return 0;
        }

        return switch (aggregation) {
            case "avg" -> values.stream().mapToDouble(Double::doubleValue).average().orElse(0);
            case "min" -> values.stream().mapToDouble(Double::doubleValue).min().orElse(0);
            case "max" -> values.stream().mapToDouble(Double::doubleValue).max().orElse(0);
            default -> values.stream().mapToDouble(Double::doubleValue).sum();
        };
    }

    private ReportTextArtifact textArtifactForBlock(Map<String, Object> block,
                                                    Map<String, List<Map<String, Object>>> dataSets) {
        String blockType = stringValue(block.get("blockType"), "");
        String label = switch (blockType) {
            case "page-header" -> "Page Header";
            case "page-footer" -> "Page Footer";
            case "watermark" -> "Watermark";
            case "barcode" -> "Barcode";
            default -> "";
        };
        if (!StringUtils.hasText(label)) {
            return null;
        }

        String value = switch (blockType) {
            case "barcode" -> resolveBarcodeValue(block, rowsForBlock(block, dataSets));
            case "watermark" -> stringValue(block.get("text"), "");
            default -> stringValue(firstPresent(block, "content", "text", "title"), "");
        };
        if (!StringUtils.hasText(value)) {
            return null;
        }
        return new ReportTextArtifact(label, value);
    }

    private String resolveBarcodeValue(Map<String, Object> block, List<Map<String, Object>> rows) {
        String staticValue = stringValue(block.get("staticValue"), "");
        if (StringUtils.hasText(staticValue)) {
            return staticValue;
        }
        String field = stringValue(block.get("field"), "");
        if (!StringUtils.hasText(field) || rows.isEmpty()) {
            return "";
        }
        return stringValue(rows.get(0).get(field), "");
    }

    private List<Map<String, Object>> normalizeRows(Object rowsObject) {
        if (rowsObject instanceof Map<?, ?> rowsMap) {
            Object nestedRows = firstPresent(toStringObjectMap(rowsMap), "records", "rows", "data");
            if (nestedRows != null && nestedRows != rowsObject) {
                return normalizeRows(nestedRows);
            }
            return List.of(new LinkedHashMap<>(toStringObjectMap(rowsMap)));
        }
        if (!(rowsObject instanceof List<?> rows)) {
            return List.of();
        }

        List<Map<String, Object>> result = new ArrayList<>();
        for (Object row : rows) {
            if (row instanceof Map<?, ?> rawRow) {
                result.add(new LinkedHashMap<>(toStringObjectMap(rawRow)));
            }
        }
        return result;
    }

    private Map<String, Object> toStringObjectMap(Map<?, ?> rawMap) {
        Map<String, Object> result = new LinkedHashMap<>();
        rawMap.forEach((key, value) -> {
            if (key != null) {
                result.put(key.toString(), value);
            }
        });
        return result;
    }

    private Object firstPresent(Map<String, Object> map, String... keys) {
        for (String key : keys) {
            if (map.containsKey(key)) {
                return map.get(key);
            }
        }
        return null;
    }

    private void writeCell(Cell cell, Object value) {
        if (value == null) {
            cell.setBlank();
        } else if (value instanceof Number number) {
            cell.setCellValue(number.doubleValue());
        } else if (value instanceof Boolean bool) {
            cell.setCellValue(bool);
        } else {
            cell.setCellValue(value.toString());
        }
    }

    private CellStyle createTitleStyle(Workbook workbook) {
        CellStyle style = workbook.createCellStyle();
        Font font = workbook.createFont();
        font.setBold(true);
        font.setFontHeightInPoints((short) 14);
        style.setFont(font);
        return style;
    }

    private CellStyle createHeaderStyle(Workbook workbook) {
        CellStyle style = workbook.createCellStyle();
        Font font = workbook.createFont();
        font.setBold(true);
        style.setFont(font);
        return style;
    }

    private String stringValue(Object value, String fallback) {
        if (value == null) {
            return fallback;
        }
        String text = value.toString().trim();
        return text.isEmpty() ? fallback : text;
    }

    private String formatExportValue(Object value) {
        if (value instanceof Number number) {
            double doubleValue = number.doubleValue();
            if (Math.rint(doubleValue) == doubleValue) {
                return Long.toString(Math.round(doubleValue));
            }
            return Double.toString(doubleValue);
        }
        return stringValue(value, "");
    }

    private String uniqueSheetName(Workbook workbook, String preferredName) {
        String baseName = WorkbookUtil.createSafeSheetName(stringValue(preferredName, "Report"));
        if (baseName.length() > 31) {
            baseName = baseName.substring(0, 31);
        }
        String candidate = baseName;
        int suffix = 2;
        while (workbook.getSheet(candidate) != null) {
            String postfix = " " + suffix++;
            int maxBaseLength = Math.max(1, 31 - postfix.length());
            candidate = baseName.substring(0, Math.min(baseName.length(), maxBaseLength)) + postfix;
        }
        return candidate;
    }

    private String safeFilename(String title) {
        String candidate = stringValue(title, "report").replaceAll("[\\\\/:*?\"<>|]+", "_").trim();
        return candidate.isEmpty() ? "report" : candidate;
    }

    private record ReportColumn(String field, String label, String format) {
    }

    private record ReportMetric(String label, double value) {
    }

    private record ReportTextArtifact(String label, String value) {
    }

    private record CrossTabProjection(String rowField,
                                      String columnField,
                                      List<String> rows,
                                      List<String> columns,
                                      Map<String, Double> values,
                                      boolean showRowTotal,
                                      boolean showColumnTotal) {
        double value(String rowKey, String columnKey) {
            return values.getOrDefault(rowKey + "\u0000" + columnKey, 0d);
        }

        double rowTotal(String rowKey) {
            return columns.stream().mapToDouble(columnKey -> value(rowKey, columnKey)).sum();
        }

        double columnTotal(String columnKey) {
            return rows.stream().mapToDouble(rowKey -> value(rowKey, columnKey)).sum();
        }

        double grandTotal() {
            return rows.stream().mapToDouble(this::rowTotal).sum();
        }
    }

    private record PdfLine(String text, boolean bold, float fontSize, float lineHeight) {
        static PdfLine heading(String text) {
            return new PdfLine(text, true, 16f, PDF_LINE_HEIGHT + 6f);
        }

        static PdfLine subheading(String text) {
            return new PdfLine(text, true, 12f, PDF_LINE_HEIGHT + 3f);
        }

        static PdfLine text(String text) {
            return new PdfLine(text, false, 10f, PDF_LINE_HEIGHT);
        }

        static PdfLine text(List<String> cells) {
            return text(String.join(" | ", cells));
        }
    }

    private record PdfMargins(float top, float right, float bottom, float left) {
        static PdfMargins defaultMargins() {
            return new PdfMargins(PDF_MARGIN, PDF_MARGIN, PDF_MARGIN, PDF_MARGIN);
        }
    }
}
