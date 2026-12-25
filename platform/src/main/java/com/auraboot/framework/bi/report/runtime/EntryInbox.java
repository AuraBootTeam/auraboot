package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;
import static com.auraboot.framework.permission.constants.MetaPermission.*;

import com.auraboot.framework.permission.service.UserPermissionService;

import io.swagger.v3.oas.annotations.media.Schema;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;

import java.time.*;
import java.util.*;

@Service
@RequiredArgsConstructor
public class EntryInbox {
    private final JdbcTemplate db;
    private final ReportPublications publications;
    private final ReportEntries entries;
    private final UserPermissionService permissions;

    @Schema(name = "ReportEntryInboxItem")
    public record Item(
            String pid,
            String title,
            int generation,
            int revision,
            String period,
            UUID entryId,
            int entryRevision,
            String state,
            boolean locked,
            Instant updated,
            LocalDate due,
            int reminders) {}

    @Schema(name = "ReportEntryInboxPage")
    public record Page(List<Item> items, boolean more) {}

    private record Candidate(String pid, String period, UUID id, Instant updated) {}

    // Include assignments before the first save. Only the encrypted roster can prove membership.
    private static final String MINE =
            """
select report_pid,generation,period,id,updated_at from ab_report_entry
where tenant_id=? and env_id=? and owner_id=?
union all
select d.report_pid,d.generation,d.period,null::uuid,d.created_at
from ab_report_entry_event d
where d.tenant_id=? and d.env_id=? and d.action='DISPATCH' and not exists (
 select 1 from ab_report_entry e where e.tenant_id=d.tenant_id and e.env_id=d.env_id
 and e.report_pid=d.report_pid and e.generation=d.generation and e.period=d.period and e.owner_id=?)
""";
    private static final String REVIEW =
            """
select report_pid,generation,period,id,updated_at from ab_report_entry
where tenant_id=? and env_id=? and owner_id<>? and state='PENDING'
""";

    // Each OPEN runs in its own normal entry transaction. Denied candidates produce no summary.
    public Page list(String kind, String query, int offset) {
        var a = actor();
        require(
                Set.of("mine", "review").contains(kind)
                        && query.length() <= 120
                        && offset >= 0
                        && offset <= 100000,
                422,
                "TASK_FILTER");
        boolean review = kind.equals("review");
        require(
                permissions.hasPermission(
                        a.userId(), review ? REPORT_FILL_REVIEW : REPORT_FILL_SUBMIT),
                403,
                "ENTRY_DENIED");
        var term = query.strip().toLowerCase(Locale.ROOT);
        var reports = new HashMap<String, ReportPublications.Reader>();
        for (var report : publications.catalog(null)) {
            if (report.fill()
                    && report.place().entry()
                    && report.title().toLowerCase(Locale.ROOT).contains(term))
                reports.put(report.pid(), report);
        }
        if (reports.isEmpty()) return new Page(List.of(), false);
        var args = new ArrayList<Object>(List.of(a.tenantId(), env(a), a.memberId()));
        if (!review) args.addAll(List.of(a.tenantId(), env(a), a.memberId()));
        args.add(
                String.join(
                        ",",
                        reports.values().stream()
                                .map(r -> r.pid() + ":" + r.generation())
                                .toList()));
        args.add(offset);
        var candidates =
                db.query(
                        "select report_pid,period,id,updated_at from ("
                                + (review ? REVIEW : MINE)
                                + """
) c where (report_pid || ':' || generation::text)=any(string_to_array(?,','))
order by updated_at desc,report_pid,period,id limit 21 offset ?
""",
                        (rs, i) ->
                                new Candidate(
                                        rs.getString(1),
                                        rs.getString(2),
                                        rs.getObject(3, UUID.class),
                                        rs.getTimestamp(4).toInstant()),
                        args.toArray());
        var items = new ArrayList<Item>();
        for (var c : candidates.stream().limit(20).toList()) {
            var r = reports.get(c.pid);
            try {
                var view =
                        entries.execute(
                                new ReportEntries.Request(
                                        r.pid(),
                                        r.generation(),
                                        r.revision(),
                                        c.period,
                                        "OPEN",
                                        c.id,
                                        null,
                                        0,
                                        null,
                                        null,
                                        null,
                                        null));
                var current = view.current();
                var budget = view.budget();
                if (!eligible(review, c.period, current, budget)) continue;
                items.add(
                        new Item(
                                c.pid,
                                r.title(),
                                r.generation(),
                                r.revision(),
                                c.period,
                                current == null ? null : current.id(),
                                current == null ? 0 : current.revision(),
                                current == null ? "NEW" : current.state(),
                                view.locked(),
                                current == null ? c.updated : current.updated(),
                                budget == null ? null : budget.due(),
                                budget == null ? 0 : budget.reminders()));
            } catch (Problem p) {
                if (!Set.of(403, 404, 409).contains(p.status)) throw p;
            } catch (AccessDeniedException denied) {
                // A model or record grant changed after the catalog was read.
            }
        }
        return new Page(items, candidates.size() > 20);
    }

    static boolean eligible(
            boolean review, String period, ReportEntries.Item current, AnnualBudget.Panel budget) {
        if (review) return current != null && !current.own() && "PENDING".equals(current.state());
        if (period.length() == 4 && (budget == null || !budget.assigned())) return false;
        return current == null ? budget != null && budget.assigned() : current.own();
    }
}
