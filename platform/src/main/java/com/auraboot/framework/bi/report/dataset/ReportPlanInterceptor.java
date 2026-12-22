package com.auraboot.framework.bi.report.dataset;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.ibatis.executor.statement.StatementHandler;
import org.apache.ibatis.plugin.*;
import org.apache.ibatis.session.ResultHandler;
import org.springframework.stereotype.Component;

import java.sql.*;
import java.util.*;

/** Observe a successfully executed, bound dynamic SELECT. Never accept client SQL or re-run it. */
@Component
@Intercepts(@Signature(type = StatementHandler.class, method = "query",
        args = {Statement.class, ResultHandler.class}))
public class ReportPlanInterceptor implements Interceptor {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Set<String> TYPES = Set.of("Seq Scan", "Index Scan", "Index Only Scan",
            "Bitmap Heap Scan", "Bitmap Index Scan", "Sort", "Incremental Sort", "Limit",
            "Merge Join", "Nested Loop", "Hash Join", "Hash", "Aggregate", "Group", "Unique",
            "WindowAgg", "Gather", "Gather Merge", "Append", "Result", "Materialize", "Memoize");

    @Override
    public Object intercept(Invocation invocation) throws Throwable {
        var result = invocation.proceed();
        if (!ReportAudit.active()) return result;
        var handler = (StatementHandler) invocation.getTarget();
        var bound = handler.getBoundSql();
        if (!(bound.getParameterObject() instanceof Map<?, ?> args)
                || !args.containsKey("sql") || !args.containsKey("params")) return result;
        var sql = bound.getSql().strip();
        if (!sql.regionMatches(true, 0, "SELECT", 0, 6) || sql.contains(";")) return result;
        var sample = ReportAudit.planning();
        if (sample == null) return result;
        long start = System.nanoTime();
        try {
            var connection = ((Statement) invocation.getArgs()[0]).getConnection();
            if (connection.getAutoCommit()
                    || !"PostgreSQL".equals(connection.getMetaData().getDatabaseProductName()))
                return result;
            var point = connection.setSavepoint();
            try (var stmt = connection.prepareStatement("EXPLAIN (FORMAT JSON) " + sql)) {
                stmt.setQueryTimeout(2);
                handler.getParameterHandler().setParameters(stmt);
                try (var rows = stmt.executeQuery()) {
                    if (rows.next()) {
                        var nodes = new ArrayList<ReportAudit.Operator>();
                        summarize(JSON.readTree(rows.getString(1)).at("/0/Plan"), 0, nodes);
                        sample.plan = List.copyOf(nodes);
                    }
                }
            } catch (Exception failed) {
                connection.rollback(point);
            } finally {
                connection.releaseSavepoint(point);
            }
        } finally {
            sample.planTime = System.nanoTime() - start;
        }
        return result;
    }

    static void summarize(JsonNode plan, int depth, List<ReportAudit.Operator> nodes) {
        if (depth > 16 || nodes.size() >= 64 || !plan.has("Node Type")) return;
        var kind = plan.path("Node Type").asText();
        nodes.add(new ReportAudit.Operator(TYPES.contains(kind) ? kind : "Other",
                depth, plan.path("Plan Rows").asLong(), plan.path("Total Cost").asDouble()));
        for (var child : plan.path("Plans")) summarize(child, depth + 1, nodes);
    }
}
