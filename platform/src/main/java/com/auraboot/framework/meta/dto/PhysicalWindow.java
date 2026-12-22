package com.auraboot.framework.meta.dto;

import java.util.*;

/**
 * Server-only plan over a tenant-, domain- and row-scoped SELECT. Return canonical records for
 * normal grant projection, never the raw ranking or matching columns.
 */
public final class PhysicalWindow {
    private final NamedQueryOptions options;
    private final Set<String> fields;
    private final Directory directory;
    private boolean applied;
    private final Set<String> pageIds = new HashSet<>();

    public boolean onPage(String pid) {
        return pageIds.contains(pid);
    }

    private Set<String> masked = Set.of();

    public Set<String> masked() {
        return masked;
    }

    public record Directory(
            boolean roots,
            String search,
            int page,
            List<String> selected,
            String afterLabel,
            String afterValue) {
        public Directory(boolean roots, String search, int page, List<String> selected) {
            this(roots, search, page, selected, null, null);
        }
    }

    public PhysicalWindow(NamedQueryOptions options, Set<String> fields) {
        this.options = Objects.requireNonNull(options);
        this.fields = Set.copyOf(fields);
        this.directory = null;
    }

    public PhysicalWindow(Directory directory) {
        this.options = null;
        this.directory = Objects.requireNonNull(directory);
        this.fields = Set.of("org_dept_parent_id", "org_dept_name");
    }

    public Set<String> fields() {
        return fields;
    }

    public boolean applied() {
        return applied;
    }

    public boolean supports(ModelDefinition model, Collection<String> masked) {
        if (directory != null && !"org_department".equals(model.getCode())) return false;
        this.masked = Set.copyOf(masked);
        if (model.getFields() == null || !Collections.disjoint(fields, this.masked)) return false;
        var plain = new HashSet<String>();
        for (var field : model.getFields()) {
            if (field.getCode().startsWith("__ab_")) return false;
            if (!field.isTransientField()
                    && !field.isComputedReadonly()
                    && !field.isJsonbVirtual()
                    && field.getCode().equals(field.getColumnName())) {
                plain.add(field.getCode());
            }
        }
        return plain.containsAll(fields);
    }

    public String wrap(String scoped, Map<String, Object> params) {
        if (directory != null) return departments(scoped, params);
        var ranked = options.wrap("SELECT * FROM ab_source", fields, params, true);
        return """
                SELECT * FROM (
                  WITH ab_source AS (%s), ab_window AS (SELECT r.*, (SELECT min(__ab_auth_tenant) FROM ab_source) AS tenant_id FROM (%s) r)
                  SELECT s.*, (w.ab_fallback OR w.ab_ambiguous) AS __ab_retry
                  FROM ab_window w LEFT JOIN ab_source s ON s.__ab_auth_pid = w.ab_pick
                  ORDER BY convert_to(w.ab_label,'UTF8'),convert_to(w.ab_value,'UTF8')
                ) AS ab_authorized_options
                """
                .formatted(scoped, ranked);
    }

    private String departments(String scoped, Map<String, Object> params) {
        params.put("ab_directory_search", directory.search());
        boolean seek = directory.afterValue() != null;
        params.put("ab_directory_skip", seek ? 0 : Math.multiplyExact(directory.page(), 20));
        if (seek) {
            params.put("ab_last_name", directory.afterLabel());
            params.put("ab_last_pid", directory.afterValue());
        }
        var pinned =
                new StringJoiner(",", directory.page() < 0 ? "__ab_auth_pid IN (" : "v.k IN (", ")")
                        .setEmptyValue("FALSE");
        for (int i = 0; i < directory.selected().size(); i++) {
            params.put("ab_selected_" + i, directory.selected().get(i));
            pinned.add("#{params.ab_selected_" + i + "}");
        }
        if (directory.page() < 0)
            return "SELECT * FROM (" + scoped + ") AS parents WHERE " + pinned;
        return """
                SELECT * FROM (
                  WITH ab_source AS (%s), visible AS (
                    SELECT __ab_auth_pid AS k, org_dept_name AS n, __ab_auth_tenant AS tenant_id FROM ab_source
                    WHERE org_dept_name IS NOT NULL %s
                  ), hits AS (
                    SELECT k,tenant_id FROM visible WHERE strpos(lower(n),lower(#{params.ab_directory_search}))>0 %s
                    ORDER BY convert_to(n,'UTF8'),convert_to(k,'UTF8')
                    LIMIT 21 OFFSET #{params.ab_directory_skip}
                  )
                  SELECT s.*, (v.k IN (SELECT k FROM hits)) AS __ab_hit FROM ab_source s JOIN visible v ON v.k=s.__ab_auth_pid
                  WHERE v.k IN (SELECT k FROM hits) OR %s
                ) AS ab_directory
                """
                .formatted(
                        scoped,
                        directory.roots()
                                ? ""
                                : "AND NULLIF(btrim(org_dept_parent_id::text),'') IS NOT NULL",
                        seek
                                ? "AND (convert_to(n,'UTF8'),convert_to(k,'UTF8')) >"
                                      + " (convert_to(#{params.ab_last_name},'UTF8'),convert_to(#{params.ab_last_pid},'UTF8'))"
                                : "",
                        pinned);
    }

    public boolean accept(List<Map<String, Object>> rows) {
        if (directory == null) {
            if (rows.isEmpty() || !Boolean.FALSE.equals(rows.getFirst().get("__ab_retry")))
                return false;
            rows.forEach(row -> row.remove("__ab_retry"));
            if (rows.getFirst().get("__ab_auth_pid") == null) rows.clear();
        } else if (directory.page() >= 0) {
            // Keep pinned labels separate even on direct OFFSET requests. Remove
            // the internal marker before passing the canonical row to the grant engine.
            for (var row : rows) {
                if (Boolean.TRUE.equals(row.remove("__ab_hit")))
                    pageIds.add(Objects.toString(row.get("__ab_auth_pid")));
            }
        }
        // The mapper omits SQL NULLs. Restore declared columns before grant projection
        // so an authorized root NULL remains distinguishable from a denied field.
        for (var row : rows) for (String name : fields) row.putIfAbsent(name, null);
        applied = true;
        return true;
    }
}
