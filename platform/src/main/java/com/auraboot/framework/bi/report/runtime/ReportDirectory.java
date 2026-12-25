package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowCallbackHandler;

import java.util.*;

public final class ReportDirectory {
    private ReportDirectory() {}

    public record Place(
            String folder,
            int revision,
            boolean export,
            boolean entry,
            boolean schedule,
            boolean print,
            boolean share) {}

    record Access(Place place, boolean visible, String stamp) {}

    static final Access ROOT = new Access(new Place("", 0, true, true, true, true, true), true, "");

    static Set<String> validateSubjects(JdbcTemplate db, String kind, String subject) {
        String sql =
                switch (kind) {
                    case "user" ->
                            "select count(*) from ab_tenant_member m join ab_user u on"
                                    + " u.id=m.user_id where m.tenant_id=? and u.pid=? and not"
                                    + " u.deleted_flag and not m.deleted_flag and"
                                    + " m.status='active'";
                    case "role" ->
                            "select count(*) from ab_role where tenant_id=? and code=? and not"
                                    + " deleted_flag and status='active'";
                    case "department", "department_tree" ->
                            "select count(*) from mt_org_department where tenant_id=? and pid=?"
                                + " and not deleted_flag and"
                                + " coalesce(lower(org_dept_status),'active')='active'";
                    default -> null;
                };
        String[] subjects = subject.split(",", -1);
        require(subjects.length <= 20, 422, "SUBJECT");
        var unique = new LinkedHashSet<String>();
        for (String raw : subjects) {
            String value = raw.strip();
            require(
                    unique.add(value)
                            && value.length() <= 100
                            && (sql == null
                                    ? "all".equals(kind) && value.isEmpty()
                                    : !value.isEmpty()
                                            && db.queryForObject(
                                                            sql,
                                                            Integer.class,
                                                            actor().tenantId(),
                                                            value)
                                                    > 0),
                    422,
                    "SUBJECT");
        }
        return unique;
    }

    static Map<String, Access> load(JdbcTemplate db, String pid) {
        return load(db, pid, actor().memberId());
    }

    static Map<String, Access> load(JdbcTemplate db, String pid, long member) {
        var a = actor();
        var rows = new HashMap<String, Access>();
        var identities = new HashMap<String, Set<String>>();
        db.query(
                """
select d.report_pid,d.folder,d.revision,f.folder ancestor,f.revision rule,f.kind,f.subject,
f.allow_export,f.allow_entry,f.allow_schedule,f.allow_print,f.allow_share,array_to_string(f.additional_subjects,',') extra
from ab_report_directory d left join ab_report_folder f on d.tenant_id=f.tenant_id and d.env_id=f.env_id
and (d.folder=f.folder or starts_with(d.folder,f.folder||'/'))
where d.tenant_id=? and d.env_id=? and (?::text is null or d.report_pid=?)
order by d.report_pid,length(f.folder)
""",
                (RowCallbackHandler)
                        r -> {
                            String id = r.getString(1),
                                    folder = r.getString(2),
                                    kind = r.getString("kind");
                            int revision = r.getInt(3);
                            Access prev =
                                    rows.getOrDefault(
                                            id,
                                            new Access(
                                                    new Place(
                                                            folder, revision, true, true, true,
                                                            true, true),
                                                    true,
                                                    "d" + revision));
                            if (kind == null) {
                                rows.put(id, prev);
                                return;
                            }
                            var p = prev.place();
                            var allowed =
                                    kind.equals("all")
                                            ? Set.<String>of()
                                            : identities.computeIfAbsent(
                                                    kind, k -> subjects(db, k, member));
                            String extra = r.getString("extra");
                            boolean granted =
                                    kind.equals("all")
                                            || allowed.contains(r.getString("subject"))
                                            || (extra != null
                                                    && !extra.isEmpty()
                                                    && Arrays.stream(extra.split(","))
                                                            .anyMatch(allowed::contains));
                            rows.put(
                                    id,
                                    new Access(
                                            new Place(
                                                    folder,
                                                    revision,
                                                    p.export() && r.getBoolean("allow_export"),
                                                    p.entry() && r.getBoolean("allow_entry"),
                                                    p.schedule() && r.getBoolean("allow_schedule"),
                                                    p.print() && r.getBoolean("allow_print"),
                                                    p.share() && r.getBoolean("allow_share")),
                                            prev.visible() && granted,
                                            prev.stamp()
                                                    + "/"
                                                    + r.getString("ancestor")
                                                    + ":"
                                                    + r.getInt("rule")));
                        },
                a.tenantId(),
                env(a),
                pid,
                pid);
        return rows;
    }

    static Set<String> subjects(JdbcTemplate db, String kind) {
        return subjects(db, kind, actor().memberId());
    }

    static Set<String> subjects(JdbcTemplate db, String kind, long member) {
        var a = actor();
        String sql =
                switch (kind) {
                    case "role" ->
                            """
select r.code from ab_user_role u join ab_role r on r.id=u.role_id and r.tenant_id=u.tenant_id
where u.tenant_id=? and u.member_id=? and not u.deleted_flag and not r.deleted_flag and r.status='active' and u.status='active'
and (u.effective_date is null or u.effective_date<=current_date)
and (u.expiry_date is null or u.expiry_date>=current_date)
""";
                    case "user" ->
                            """
select u.pid from ab_tenant_member m join ab_user u on u.id=m.user_id where m.tenant_id=? and m.id=?
and m.status='active' and not m.deleted_flag and not u.deleted_flag
""";
                    case "department" -> "select d.pid " + MEMBERSHIP;
                    case "department_tree" -> TREE;
                    default -> throw new IllegalStateException();
                };
        return new HashSet<>(db.queryForList(sql, String.class, a.tenantId(), member));
    }

    private static final String MEMBERSHIP =
            """
from ab_tenant_member m join mt_org_employee e on m.tenant_id=e.tenant_id
and (e.id=m.employee_id or (m.employee_id is null and e.org_emp_member_id=m.pid))
join mt_org_department d on d.tenant_id=m.tenant_id and d.pid=e.org_emp_dept_id
where m.tenant_id=? and m.id=? and m.status='active' and not m.deleted_flag and not e.deleted_flag and not d.deleted_flag
and coalesce(lower(e.org_emp_status),'active') in ('active','employed','on_job')
and coalesce(lower(d.org_dept_status),'active')='active'
""";

    // Only a complete active path to a root qualifies. Invalid branches fail independently.
    private static final String TREE =
            """
with recursive lineage(tenant_id, parent, visited) as (
select d.tenant_id,d.org_dept_parent_id::text,array[d.pid::text]
"""
                    + MEMBERSHIP
                    + """
union all
select l.tenant_id,d.org_dept_parent_id::text,l.visited || d.pid::text
from lineage l join mt_org_department d on d.tenant_id=l.tenant_id and d.pid=l.parent
where not d.deleted_flag and coalesce(lower(d.org_dept_status),'active')='active'
and not d.pid=any(l.visited) and cardinality(l.visited)<128
)
select distinct unnest(visited) from lineage where nullif(parent,'') is null
""";
}
