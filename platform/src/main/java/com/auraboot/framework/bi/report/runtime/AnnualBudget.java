package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.EntryRows.*;
import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.meta.service.DynamicDataService;

import org.springframework.jdbc.core.JdbcTemplate;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.*;

/** Annual assignment and sealing snapshots share the entry transaction and period mutex. */
public final class AnnualBudget {
    public record Dispatch(
            List<String> employees,
            LocalDate due,
            String dataset,
            String field,
            String controlTotal) {}

    record Department(String pid, String name) {}

    record Owner(long member, String employee, String name, List<Department> path) {}

    record Assignment(
            List<Owner> owners,
            LocalDate due,
            String dataset,
            String field,
            int reminders,
            Map<Long, Integer> notified,
            String controlTotal) {
        Assignment(
                List<Owner> owners,
                LocalDate due,
                String dataset,
                String field,
                int reminders,
                Map<Long, Integer> notified) {
            this(owners, due, dataset, field, reminders, notified, null);
        }
    }

    public record Progress(String name, List<String> departments, String state, String amount) {}

    public record Total(List<String> departments, int posted, int expected, String amount) {}

    public record Panel(
            LocalDate due,
            String dataset,
            String field,
            int reminders,
            boolean assigned,
            boolean sealed,
            int version,
            List<Progress> tasks,
            List<Total> totals,
            String controlTotal,
            String difference) {
        Panel(
                LocalDate due,
                String dataset,
                String field,
                int reminders,
                boolean assigned,
                boolean sealed,
                int version,
                List<Progress> tasks,
                List<Total> totals) {
            this(
                    due, dataset, field, reminders, assigned, sealed, version, tasks, totals, null,
                    null);
        }
    }

    record Snapshot(
            int version, Assignment assignment, Panel seal, List<EntryAccess.RecordRef> sources) {}

    private static final String FILTER =
            "tenant_id=? and env_id=? and report_pid=? and generation=? and period=?";
    private final JdbcTemplate db;
    private final DynamicDataService records;
    private final RunSecurity security;
    private final long tenant;
    private final Object[] scope;
    private Snapshot latest;
    private final EntryAccess access;

    AnnualBudget(
            JdbcTemplate db,
            DynamicDataService records,
            RunSecurity security,
            long tenant,
            long env,
            ReportEntries.Request request,
            EntryAccess access) {
        this.access = access;
        this.db = db;
        this.records = records;
        this.security = security;
        this.tenant = tenant;
        scope = new Object[] {tenant, env, request.pid(), request.generation(), request.period()};
        var events =
                db.queryForList(
                        "select request_id,revision,snapshot from ab_report_entry_event where "
                                + FILTER
                                + " and entry_id is null and snapshot is not null order by revision"
                                + " desc limit 1",
                        scope);
        if (!events.isEmpty()) {
            var event = events.getFirst();
            latest = decode(event);
        }
    }

    public record BudgetDifference(
            List<String> departments, String previous, String current, String delta) {}

    public record Archive(
            int generation, int version, List<Total> totals, List<BudgetDifference> differences) {}

    // The active publication was authorized by ReportEntries. Never cross an audience
    // change or withdrawal, even if the old audience was subsequently restored.
    List<Archive> history(Panel current) {
        if (current == null) return List.of();
        var rows =
                db.queryForList(
                        """
select e.generation,e.request_id,e.revision,e.snapshot
from ab_report_entry_event e
join ab_report_publication p using (tenant_id,env_id,report_pid,generation)
join ab_report_publication live on live.tenant_id=p.tenant_id and live.env_id=p.env_id
 and live.report_pid=p.report_pid and live.generation=?
where e.tenant_id=? and e.env_id=? and e.report_pid=? and e.period=?
 and e.action='SEAL' and e.entry_id is null and p.generation<=live.generation
 and p.action<>'WITHDRAW' and p.source_stamp=live.source_stamp
 and p.dsl::jsonb->'datasets'=live.dsl::jsonb->'datasets'
 and p.dsl::jsonb#>'{fill,tables}'=live.dsl::jsonb#>'{fill,tables}'
 and p.dsl::jsonb#>>'{policy,currency}' is not distinct from live.dsl::jsonb#>>'{policy,currency}'
 and not exists(select 1 from ab_report_publication x where x.tenant_id=p.tenant_id
 and x.env_id=p.env_id and x.report_pid=p.report_pid and x.generation>p.generation
 and (x.action='WITHDRAW' or x.audience is distinct from p.audience))
order by e.generation desc,e.revision desc limit 10
""",
                        scope[3],
                        tenant,
                        scope[1],
                        scope[2],
                        scope[4]);
        var archives = new ArrayList<Archive>();
        for (var row : rows) {
            var old = decode(row);
            if (old.seal != null
                    && old.assignment.dataset.equals(current.dataset)
                    && old.assignment.field.equals(current.field)
                    && access.visible(old.sources))
                archives.add(
                        new Archive(
                                ((Number) row.get("generation")).intValue(),
                                old.version,
                                old.seal.totals,
                                compare(old.assignment, old.seal, latest.assignment, current)));
        }
        return archives;
    }

    private static Map<List<String>, Total> byPath(Assignment assignment, Panel panel) {
        var out = new LinkedHashMap<List<String>, Total>();
        for (var owner : assignment.owners) {
            var path = owner.path.stream().map(Department::pid).toList();
            for (int i = 0; i <= path.size(); i++) {
                var key = path.subList(0, i);
                if (!out.containsKey(key)) out.put(key, panel.totals.get(out.size()));
            }
        }
        require(out.size() == panel.totals.size(), 409, "BUDGET_SNAPSHOT");
        return out;
    }

    static List<BudgetDifference> compare(
            Assignment before, Panel old, Assignment after, Panel current) {
        var left = byPath(before, old);
        var right = byPath(after, current);
        var paths = new LinkedHashSet<>(left.keySet());
        paths.addAll(right.keySet());
        var changes = new ArrayList<BudgetDifference>();
        for (var path : paths) {
            var a = left.get(path);
            var b = right.get(path);
            String previous = a == null ? null : a.amount, now = b == null ? null : b.amount;
            var delta =
                    new BigDecimal(now == null ? "0" : now)
                            .subtract(new BigDecimal(previous == null ? "0" : previous));
            changes.add(
                    new BudgetDifference(
                            b == null ? a.departments : b.departments,
                            previous,
                            now,
                            delta.toPlainString()));
        }
        return changes;
    }

    private Snapshot decode(Map<String, Object> event) {
        return security.parse(
                security.open(
                        tenant,
                        (UUID) event.get("request_id"),
                        "budget-" + event.get("revision"),
                        (String) event.get("snapshot")),
                Snapshot.class);
    }

    private static final String PEOPLE =
            """
            select m.id as member,e.pid,e.org_emp_dept_id as dept from ab_tenant_member m
            join mt_org_employee e on m.tenant_id=e.tenant_id and
            (m.employee_id=e.id or (m.employee_id is null and e.org_emp_member_id=m.pid))
            join mt_org_department d on d.tenant_id=e.tenant_id and d.pid=e.org_emp_dept_id
            where m.tenant_id=? and m.status='active' and not m.deleted_flag and not e.deleted_flag
            and not d.deleted_flag and coalesce(lower(d.org_dept_status),'active')='active'
            and coalesce(lower(e.org_emp_status),'active') in ('active','employed','on_job')
            """;

    private Owner owner(String code) {
        require(code != null && !code.isBlank() && code.length() <= 100, 422, "BUDGET_EMPLOYEE");
        var matches =
                db.queryForList(PEOPLE + " and e.org_emp_code=? limit 2", tenant, code.trim());
        require(matches.size() == 1, 422, "BUDGET_EMPLOYEE");
        var match = matches.getFirst();
        String pid = (String) match.get("pid");
        var emp = records.getById("org_employee", pid);
        require(
                emp != null
                        && emp.get("org_emp_name") != null
                        && code.trim().equals(emp.get("org_emp_code")),
                403,
                "BUDGET_DIRECTORY");
        String dept = (String) match.get("dept");
        var path = new ArrayList<Department>();
        Set<String> visited = new HashSet<>();
        while (dept != null && !dept.isBlank()) {
            require(visited.add(dept) && visited.size() <= 16, 422, "BUDGET_TREE");
            var d = records.getById("org_department", dept);
            require(d != null && d.get("org_dept_name") != null, 403, "BUDGET_DIRECTORY");
            path.addFirst(new Department(dept, d.get("org_dept_name").toString()));
            dept = (String) d.get("org_dept_parent_id");
        }
        return new Owner(
                ((Number) match.get("member")).longValue(),
                pid,
                emp.get("org_emp_name").toString(),
                path);
    }

    private final Map<Long, Boolean> active = new HashMap<>();

    private boolean assigned(long member) {
        if (latest == null) return false;
        if (!active.containsKey(member)) {
            var owners = latest.assignment.owners.stream().filter(o -> o.member == member).toList();
            if (owners.isEmpty()) return false;
            checkAssignments(owners);
        }
        return Boolean.TRUE.equals(active.get(member));
    }

    private record Identity(long member, String employee) {}

    // Resolve all requested employees and their active ancestry in one statement.
    private void checkAssignments(List<Owner> owners) {
        require(!owners.isEmpty() && owners.size() <= 100, 403, "BUDGET_ASSIGNMENT");
        var args = new ArrayList<Object>();
        args.add(tenant);
        for (var owner : owners) args.add(owner.employee);
        args.add(tenant);
        args.add(tenant);
        var rows =
                db.queryForList(
                        "with recursive people as ("
                                + PEOPLE
                                + " and e.pid in ("
                                + String.join(",", Collections.nCopies(owners.size(), "?"))
                                + ")), "
                                + """
chain as (
  select p.member,p.pid as employee,d.pid,d.org_dept_parent_id as parent,1 as depth
  from people p join mt_org_department d on d.tenant_id=? and d.pid=p.dept and not d.deleted_flag
  where coalesce(lower(d.org_dept_status),'active')='active'
  union all
  select c.member,c.employee,d.pid,d.org_dept_parent_id,c.depth+1 from chain c
  join mt_org_department d on d.pid=c.parent and d.tenant_id=?
  where not d.deleted_flag and coalesce(lower(d.org_dept_status),'active')='active' and c.depth<16
)
select member,employee,pid,parent from chain order by depth desc
""",
                        args.toArray());
        active.putAll(checkPaths(owners, rows));
    }

    static Map<Long, Boolean> checkPaths(List<Owner> owners, List<Map<String, Object>> rows) {
        Map<Identity, List<Map<String, Object>>> paths = new HashMap<>();
        for (var row : rows) {
            var id =
                    new Identity(
                            ((Number) row.get("member")).longValue(), (String) row.get("employee"));
            paths.computeIfAbsent(id, ignored -> new ArrayList<>()).add(row);
        }
        Map<Long, Boolean> results = new HashMap<>();
        for (var owner : owners) {
            var path = paths.getOrDefault(new Identity(owner.member, owner.employee), List.of());
            results.put(owner.member, owner.path.size() <= 16 && matchesPath(owner.path, path));
        }
        return results;
    }

    private void validateAssignments(Assignment a) {
        checkAssignments(a.owners);
        for (var owner : a.owners)
            require(Boolean.TRUE.equals(active.get(owner.member)), 403, "BUDGET_ASSIGNMENT");
    }

    static boolean matchesPath(List<Department> path, List<Map<String, Object>> rows) {
        if (path.isEmpty()
                || path.size() != rows.size()
                || !Objects.toString(rows.getFirst().get("parent"), "").isBlank()) return false;
        for (int i = 0; i < path.size(); i++)
            if (!path.get(i).pid.equals(rows.get(i).get("pid"))) return false;
        return true;
    }

    void authorize(long member) {
        require(assigned(member), 403, "BUDGET_ASSIGNMENT");
    }

    int version() {
        return latest == null ? 0 : latest.version;
    }

    boolean sealed() {
        return latest != null && latest.seal != null;
    }

    String change(ReportEntries.Request req, Form form, boolean locked) {
        require(req.expected() == version(), 409, "ENTRY_REVISION");
        Assignment a = latest == null ? null : latest.assignment;
        int next = version() + 1;
        Panel frozen = null;
        var sources = new ArrayList<EntryAccess.RecordRef>();
        switch (req.action()) {
            case "DISPATCH" -> {
                var input = req.dispatch();
                require(a == null && !locked, 409, "BUDGET_EXISTS");
                require(
                        input != null
                                && input.employees != null
                                && !input.employees.isEmpty()
                                && input.employees.size() <= 100
                                && input.due != null
                                && input.dataset != null
                                && input.field != null
                                && form.config().path("review").asBoolean(),
                        422,
                        "BUDGET_INPUT");
                var field = form.fields().getOrDefault(input.dataset, Map.of()).get(input.field);
                require(
                        field != null
                                && Set.of("integer", "decimal")
                                        .contains(field.path("type").asText()),
                        422,
                        "BUDGET_FIELD");
                var owners = input.employees.stream().map(this::owner).toList();
                require(
                        owners.stream().map(Owner::member).distinct().count() == owners.size(),
                        422,
                        "BUDGET_DUPLICATE");
                require(
                        input.controlTotal == null
                                || input.controlTotal.matches("-?[0-9]{1,32}([.][0-9]{1,12})?"),
                        422,
                        "BUDGET_CONTROL");
                a =
                        new Assignment(
                                owners,
                                input.due,
                                input.dataset,
                                input.field,
                                0,
                                Map.of(),
                                input.controlTotal);
                validateAssignments(a);
            }
            case "EXTEND" -> {
                require(a != null && !locked, 409, "BUDGET_INACTIVE");
                validateAssignments(a);
                require(
                        req.dispatch() != null
                                && req.dispatch().due != null
                                && req.dispatch().due.isAfter(a.due),
                        422,
                        "BUDGET_DUE");
                a =
                        new Assignment(
                                a.owners,
                                req.dispatch().due,
                                a.dataset,
                                a.field,
                                a.reminders,
                                a.notified,
                                a.controlTotal);
            }
            case "REMIND" -> {
                require(a != null && !locked, 409, "BUDGET_INACTIVE");
                validateAssignments(a);
                var tasks = progress(a, sources);
                Map<Long, Integer> counts = new TreeMap<>(a.notified);
                for (int i = 0; i < tasks.size(); i++)
                    if (!tasks.get(i).state.equals("POSTED"))
                        counts.merge(a.owners.get(i).member, 1, Integer::sum);
                require(!counts.equals(a.notified), 409, "BUDGET_COMPLETE");
                a =
                        new Assignment(
                                a.owners,
                                a.due,
                                a.dataset,
                                a.field,
                                a.reminders + 1,
                                counts,
                                a.controlTotal);
            }
            case "SEAL" -> {
                require(a != null && !locked, 409, "BUDGET_INACTIVE");
                validateAssignments(a);
                var rows = progress(a, sources);
                require(
                        rows.stream().allMatch(p -> p.state.equals("POSTED")),
                        409,
                        "BUDGET_PENDING");
                frozen = panel(a, rows, false, true, next);
                require(
                        frozen.difference == null
                                || new BigDecimal(frozen.difference).signum() == 0,
                        409,
                        "BUDGET_UNBALANCED");
            }
            case "UNLOCK" -> require(sealed() && locked, 409, "BUDGET_INACTIVE");
            default -> throw new Problem(422, "ENTRY_ACTION");
        }
        latest = new Snapshot(next, a, frozen, frozen == null ? List.of() : sources);
        return security.protect(tenant, req.requestId(), "budget-" + next, security.encode(latest));
    }

    private List<Progress> progress(Assignment a, List<EntryAccess.RecordRef> sources) {
        Map<Long, Map<String, Object>> entries = new HashMap<>();
        for (var r :
                db.queryForList(
                        "select owner_id,id,state,revision,body from ab_report_entry where "
                                + FILTER,
                        scope)) entries.put(((Number) r.get("owner_id")).longValue(), r);
        List<Progress> tasks = new ArrayList<>();
        for (var o : a.owners) {
            var r = entries.get(o.member);
            String state = r == null ? "NEW" : (String) r.get("state");
            String amount = null;
            if (state.equals("POSTED")) {
                var body =
                        security.parse(
                                security.open(
                                        tenant,
                                        (UUID) r.get("id"),
                                        "entry-" + r.get("revision"),
                                        (String) r.get("body")),
                                Body.class);
                access.requireRows(body);
                sources.addAll(EntryAccess.references(body));
                amount =
                        body.rows().get(a.dataset).stream()
                                .map(row -> row.values().get(a.field))
                                .filter(Objects::nonNull)
                                .map(v -> new BigDecimal(v.toString()))
                                .reduce(BigDecimal.ZERO, BigDecimal::add)
                                .toPlainString();
            }
            tasks.add(new Progress(o.name, names(o.path), state, amount));
        }
        return tasks;
    }

    private static List<String> names(List<Department> path) {
        return path.stream().map(Department::name).toList();
    }

    static Panel panel(
            Assignment a, List<Progress> rows, boolean assigned, boolean sealed, int version) {
        Map<List<Department>, Total> totals = new LinkedHashMap<>();
        for (int i = 0; i < rows.size(); i++) {
            var path = a.owners.get(i).path;
            var amount = rows.get(i).amount;
            for (int depth = 0; depth <= path.size(); depth++) {
                var key = path.subList(0, depth);
                var prev = totals.getOrDefault(key, new Total(names(key), 0, 0, "0"));
                totals.put(
                        key,
                        new Total(
                                prev.departments,
                                prev.posted + (amount == null ? 0 : 1),
                                prev.expected + 1,
                                amount == null
                                        ? prev.amount
                                        : new BigDecimal(prev.amount)
                                                .add(new BigDecimal(amount))
                                                .toPlainString()));
            }
        }
        return new Panel(
                a.due,
                a.dataset,
                a.field,
                a.reminders,
                assigned,
                sealed,
                version,
                rows,
                List.copyOf(totals.values()),
                a.controlTotal,
                a.controlTotal == null || totals.isEmpty()
                        ? null
                        : new BigDecimal(totals.get(List.of()).amount)
                                .subtract(new BigDecimal(a.controlTotal))
                                .toPlainString());
    }

    Panel view(long member, boolean review) {
        if (latest == null) return null;
        var a = latest.assignment;
        boolean own = assigned(member);
        if (!review)
            return own
                    ? new Panel(
                            a.due,
                            a.dataset,
                            a.field,
                            a.notified.getOrDefault(member, 0),
                            true,
                            sealed(),
                            version(),
                            List.of(),
                            List.of())
                    : null;
        if (sealed()) require(access.visible(latest.sources), 403, "ENTRY_ROWS");
        return sealed()
                ? panel(a, latest.seal.tasks, own, true, version())
                : panel(a, progress(a, new ArrayList<>()), own, false, version());
    }
}
