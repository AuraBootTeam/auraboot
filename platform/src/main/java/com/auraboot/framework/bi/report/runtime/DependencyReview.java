package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.fasterxml.jackson.databind.JsonNode;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;

@Service
@RequiredArgsConstructor
public class DependencyReview {
    private final JdbcTemplate db;
    private final RunSecurity security;

    public record DependencyDecision(String report, int version, String repairToken) {}

    public record DependencyRef(String code, String version) {}

    public record DependencyResult(
            List<DependencyRef> draft,
            List<DependencyRef> indexed,
            List<DependencyRef> published,
            List<DependencyRef> available,
            String state,
            String token) {}

    // Independent of both the generated column and the trigger projection.
    static List<DependencyRef> extract(JsonNode doc) {
        var refs = new LinkedHashSet<DependencyRef>();
        if (!doc.path("datasets").isArray()) return null;
        for (var dataset : doc.path("datasets")) {
            var src = dataset.path("source");
            switch (src.path("kind").asText()) {
                case "shared" -> {
                    var version = src.path("version");
                    if (!src.path("code").isTextual()
                            || src.path("code").asText().isBlank()
                            || !version.isIntegralNumber()
                            || !version.canConvertToInt()
                            || version.intValue() <= 0) return null;
                    refs.add(new DependencyRef(src.path("code").asText(), version.asText()));
                }
                case "analysis", "model", "semantic", "namedQuery", "dataset" -> {}
                default -> {
                    return null;
                }
            }
        }
        return List.copyOf(refs);
    }

    @Transactional
    public DependencyResult review(DependencyDecision input) {
        var a = actor();
        var pid = input.report();
        boolean apply = input.repairToken() != null;
        var reports =
                db.queryForList(
                        """
                select version,dsl::text,expected_refs::text from ab_report
                where tenant_id=? and pid=? and not deleted_flag
                """
                                + (apply ? " for update" : ""),
                        a.tenantId(),
                        pid);
        require(reports.size() == 1, 404, "UNKNOWN_REPORT");
        var row = reports.getFirst();
        require(((Number) row.get("version")).intValue() == input.version(), 409, "STALE_REPORT");
        var body = (String) row.get("dsl");
        var draft = extract(security.parse(body, JsonNode.class));
        var expected = new HashSet<DependencyRef>();
        for (var pair : security.parse((String) row.get("expected_refs"), JsonNode.class))
            expected.add(new DependencyRef(pair.get(0).asText(), pair.get(1).asText()));
        var indexed =
                db.query(
                        """
                select source_code,source_version from ab_report_source_ref
                where tenant_id=? and report_pid=? order by 1,2
                """,
                        (r, i) -> new DependencyRef(r.getString(1), r.getString(2)),
                        a.tenantId(),
                        pid);
        var published =
                db.queryForList(
                        """
                select dsl::text from ab_report_publication where tenant_id=? and env_id=? and report_pid=?
                order by generation desc limit 1
                """,
                        String.class,
                        a.tenantId(),
                        env(a),
                        pid);
        var prior =
                published.isEmpty()
                        ? List.<DependencyRef>of()
                        : extract(security.parse(published.getFirst(), JsonNode.class));
        if (draft == null || prior == null || !expected.equals(new HashSet<>(draft))) {
            require(!apply, 409, "UNKNOWN_DEPENDENCY");
            return new DependencyResult(List.of(), indexed, List.of(), List.of(), "unknown", null);
        }
        var codes = new TreeSet<String>();
        for (var refs : List.of(draft, indexed, prior)) for (var ref : refs) codes.add(ref.code());
        var live =
                codes.isEmpty()
                        ? List.<DependencyRef>of()
                        : db.query(
                                """
                select distinct on(code) code,case when action='WITHDRAW' then '-' else revision::text end
                from ab_report_dataset_revision where tenant_id=? and env_id=? and action<>'DRAFT'
                and code in (select jsonb_array_elements_text(?::jsonb)) order by code,revision desc
                """,
                                (r, i) -> new DependencyRef(r.getString(1), r.getString(2)),
                                a.tenantId(),
                                env(a),
                                security.encode(codes));
        if (expected.equals(new HashSet<>(indexed)))
            return new DependencyResult(draft, indexed, prior, live, "aligned", null);
        var token =
                hash(
                        security.encode(
                                List.of(
                                        a.tenantId(),
                                        env(a),
                                        a.memberId(),
                                        pid,
                                        input.version(),
                                        hash(body),
                                        indexed,
                                        live,
                                        prior)));
        if (!apply) return new DependencyResult(draft, indexed, prior, live, "drift", token);
        require(token.equals(input.repairToken()), 409, "STALE_DEPENDENCY");
        db.update(
                "delete from ab_report_source_ref where tenant_id=? and report_pid=?",
                a.tenantId(),
                pid);
        db.update(
                """
                insert into ab_report_source_ref(tenant_id,report_pid,source_code,source_version)
                select tenant_id,pid,pair->>0,pair->>1 from ab_report
                cross join lateral jsonb_array_elements(expected_refs) pair where tenant_id=? and pid=?
                """,
                a.tenantId(),
                pid);
        db.update(
                """
                insert into ab_report_directory_event(tenant_id,env_id,member_id,action,report_pid,detail)
                values (?,?,?,'REF_REPAIR',?,?::jsonb)
                """,
                a.tenantId(),
                env(a),
                a.memberId(),
                pid,
                security.encode(
                        Map.of("version", input.version(), "before", indexed, "after", draft)));
        return new DependencyResult(draft, draft, prior, live, "repaired", null);
    }
}
