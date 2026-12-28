package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.EntryRows.*;
import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;
import static com.auraboot.framework.permission.constants.MetaPermission.*;

import com.auraboot.framework.meta.service.*;
import com.auraboot.framework.meta.service.impl.DynamicDataQueryScope;
import com.auraboot.framework.meta.service.impl.FieldWriteAuthorizationSupport;
import com.auraboot.framework.permission.engine.PermissionEvaluator;
import com.auraboot.framework.permission.service.BusinessCommandRecordAuthorization;
import com.auraboot.framework.permission.service.FieldPermissionService;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

import java.time.*;
import java.util.*;

@Service
@RequiredArgsConstructor
public class ReportEntries {
    private final BusinessCommandRecordAuthorization authorization;
    private final JdbcTemplate db;
    private final RunSecurity security;
    private final EntryWorkflow workflow;
    private final UserPermissionService permissions;
    private final DynamicDataService records;
    private final PermissionEvaluator models;
    private final MetaModelService metadata;
    private final EntryVocabulary vocabulary;
    private final DataPermissionEngine policies;
    private final FieldPermissionService fields;
    private final FieldMaskService masks;

    @Schema(name = "ReportEntriesRequest")
    public record Request(
            String pid,
            int generation,
            int revision,
            String period,
            String action,
            UUID id,
            UUID requestId,
            int expected,
            Map<String, List<Row>> rows,
            String taskId,
            String comment,
            AnnualBudget.Dispatch dispatch) {}

    @Schema(name = "ReportEntriesItem")
    public record Item(UUID id, int revision, String state, boolean own, Instant updated) {}

    @Schema(name = "ReportEntriesEvent")
    public record Event(String action, int revision, Instant time) {}

    @Schema(name = "ReportEntriesView")
    public record View(
            Form form,
            boolean submit,
            boolean review,
            boolean locked,
            List<Item> items,
            Item current,
            Map<String, List<Row>> rows,
            List<Event> history,
            String workflowInstance,
            EntryWorkflow.Phase workflowPhase,
            String reviewComment,
            AnnualBudget.Panel budget,
            List<AnnualBudget.Archive> archives) {}

    static String transition(String before, String action, boolean review) {
        return switch (action) {
            case "SAVE", "SUBMIT" -> {
                require(Set.of("NEW", "DRAFT", "REJECTED").contains(before), 409, "ENTRY_STATE");
                yield action.equals("SAVE") ? "DRAFT" : review ? "PENDING" : "POSTED";
            }
            case "WITHDRAW", "APPROVE", "REJECT" -> {
                require("PENDING".equals(before), 409, "ENTRY_STATE");
                yield action.equals("WITHDRAW")
                        ? "DRAFT"
                        : action.equals("APPROVE") ? "APPROVED" : "REJECTED";
            }
            case "RECOVER" -> {
                require(review && "PENDING".equals(before), 409, "ENTRY_STATE");
                yield "DRAFT";
            }
            case "POST" -> {
                require("APPROVED".equals(before), 409, "ENTRY_STATE");
                yield "POSTED";
            }
            case "REOPEN" -> {
                require("POSTED".equals(before), 409, "ENTRY_STATE");
                yield "DRAFT";
            }
            default -> throw new Problem(422, "ENTRY_ACTION");
        };
    }

    private Map<String, String> access(JsonNode doc, Form form) {
        var dictionaries = new HashMap<String, com.auraboot.framework.meta.dto.DictDataResult>();
        var auth = new FieldWriteAuthorizationSupport(metadata, fields, policies);
        Map<String, String> names = new LinkedHashMap<>();
        for (var dataset : doc.path("datasets")) {
            String ds = dataset.path("id").asText();
            if (!form.fields().containsKey(ds)) continue;
            String model = dataset.at("/source/modelCode").asText();
            require(models.canAction(actor().memberId(), model, "read"), 403, "ENTRY_READ");
            var domain = metadata.findByCodeOrThrow(model);
            var keys = form.fields().get(ds).keySet();
            require(
                    domain.getSourceType() == null
                            || "physical".equalsIgnoreCase(domain.getSourceType()),
                    422,
                    "ENTRY_MODEL");
            var definitions = metadata.getModelFields(model);
            EntryAccess.requireUnmasked(
                    policies,
                    masks,
                    actor().tenantId(),
                    actor().userId(),
                    model,
                    definitions,
                    keys);
            require(
                    definitions.stream().map(f -> f.getCode()).toList().containsAll(keys)
                            && auth.nonWritableInputKeys(model, keys).isEmpty(),
                    403,
                    "ENTRY_FIELDS");
            vocabulary.bind(form, ds, model, domain.getPid(), dictionaries, actor().tenantId());
            names.put(ds, model);
        }
        require(names.size() == form.fields().size(), 422, "ENTRY_MODEL");
        return names;
    }

    private String stamp(String model, String pid, Set<String> keys) {
        var data = records.getById(model, pid);
        require(data != null, 409, "ENTRY_CHANGED");
        var snapshot = new TreeMap<String, Object>();
        for (var field : keys) snapshot.put(field, data.get(field));
        for (var key : List.of("row_version", "updated_at"))
            if (data.containsKey(key)) snapshot.put(key, data.get(key));
        return hash(security.encode(snapshot));
    }

    // Only structured, bound field identifiers may refine a row failure. Never parse exception text.
    static Problem businessFailure(Throwable failure, int table, int row, Set<String> fields) {
        String path = "ENTRY_BUSINESS/" + table + "/" + row;
        for (int depth = 0; failure != null && depth < 12; depth++, failure = failure.getCause()) {
            Object field = null;
            if (failure instanceof com.auraboot.framework.meta.exception.ValidationException validation) {
                var result = validation.getValidationResult();
                if (result != null && result.getExtraInfo() != null) {
                    var info = result.getExtraInfo();
                    field = info.getOrDefault("fieldCode", info.get("field"));
                }
            } else if (failure instanceof org.postgresql.util.PSQLException postgres
                    && postgres.getServerErrorMessage() != null) {
                field = postgres.getServerErrorMessage().getColumn();
            } else if (failure instanceof com.auraboot.framework.meta.exception.TemporalParseException temporal) {
                field = temporal.getField();
            }
            if (field instanceof String code && fields.contains(code))
                return new Problem(422, path + "/" + (new ArrayList<>(fields).indexOf(code) + 1));
        }
        return new Problem(422, path);
    }

    Map<String, Target> apply(
            Form form,
            Map<String, String> names,
            Map<String, List<Row>> rows,
            Map<String, Target> old) {
        // One repeatable-read document, one actor and connection. Share only guard
        // configuration. The data service still evaluates every record and invalidates
        // data-derived filters after mutations. Authorization edits are blocked in scope.
        try (var ignored = DynamicDataQueryScope.open()) {
            return authorization.withReadProjectionSnapshot(
                    () -> writeRows(form, names, rows, old));
        }
    }

    private Map<String, Target> writeRows(
            Form form,
            Map<String, String> names,
            Map<String, List<Row>> rows,
            Map<String, Target> old) {
        // Keys only resolve against encrypted, server-owned targets. A browser cannot select a
        // model PID.
        var targets = new LinkedHashMap<String, Target>();
        var pending = new LinkedHashMap<>(old);
        for (var e : old.entrySet()) {
            var ds = e.getKey().split(":", 2)[0];
            var target = e.getValue();
            require(
                    target.model().equals(names.get(ds))
                            && target.stamp()
                                    .equals(
                                            stamp(
                                                    target.model(),
                                                    target.pid(),
                                                    form.fields().get(ds).keySet())),
                    409,
                    "ENTRY_CHANGED");
        }
        for (var table : rows.entrySet())
            for (var row : table.getValue()) pending.remove(table.getKey() + ":" + row.key());
        for (var target : new ArrayList<>(pending.values()).reversed()) {
            require(
                    models.canAction(actor().memberId(), target.model(), "delete"),
                    403,
                    "ENTRY_DELETE");
            records.delete(target.model(), target.pid());
        }
        int ti = 0;
        for (var table : rows.entrySet()) {
            ti++;
            int ri = 0;
            String model = names.get(table.getKey());
            for (var row : table.getValue()) {
                String key = table.getKey() + ":" + row.key();
                Target target = old.get(key);
                var data = new LinkedHashMap<>(row.values());
                require(
                        models.canAction(
                                actor().memberId(), model, target == null ? "create" : "update"),
                        403,
                        "ENTRY_WRITE");
                ri++;
                try {
                    String pid;
                    if (target == null) {
                        var result = records.create(model, data);
                        pid = Objects.toString(result.get("pid"), "");
                        require(!pid.isBlank(), 422, "ENTRY_TARGET");
                    } else {
                        pid = target.pid();
                        records.update(model, pid, data);
                    }
                    targets.put(
                            key, new Target(model, pid, stamp(model, pid, row.values().keySet())));
                } catch (org.springframework.dao.DataIntegrityViolationException
                        | com.auraboot.framework.meta.exception.TemporalParseException
                        | com.auraboot.framework.meta.exception.MetaServiceException ex) {
                    throw businessFailure(ex, ti, ri, form.fields().get(table.getKey()).keySet());
                }
            }
        }
        return targets;
    }

    private static final String FILTER =
            "tenant_id=? and env_id=? and report_pid=? and generation=? and period=?";
    private static final String PERIOD = "tenant_id=? and env_id=? and report_pid=? and period=?";

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 45)
    public View execute(Request req) {
        return execute(req, false);
    }

    // A new repeatable-read transaction can see a concurrently committed request.
    // Do not re-execute writes or start a second workflow on the conflict path.
    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 45, readOnly = true)
    public View replay(Request req) {
        return execute(req, true);
    }

    private View execute(Request req, boolean replay) {
        require(
                req != null
                        && req.pid != null
                        && req.generation > 0
                        && req.revision > 0
                        && req.action != null
                        && req.period != null
                        && req.period.matches("[0-9]{4}(-(0[1-9]|1[0-2]))?"),
                422,
                "ENTRY_INPUT");
        var a = actor();
        long tenant = a.tenantId(), environment = env(a), member = a.memberId();
        var cmd = new Command(req.pid, req.revision, Map.of(), null, req.generation);
        security.scope(cmd, false, false);
        var publication = ReportPublications.resolve(db, cmd, true);
        require(
                ((ReportDirectory.Access) publication.get("directory")).place().entry(),
                403,
                "DIRECTORY_DENIED");
        var doc = security.parse((String) publication.get("body"), JsonNode.class);
        require(doc.has("fill"), 422, "ENTRY_DISABLED");
        require(
                security.sourceStamp(tenant, security.references(doc))
                        .equals(publication.get("source_stamp")),
                409,
                "DEPENDENCY_CHANGED");
        boolean submit = permissions.hasPermission(a.userId(), REPORT_FILL_SUBMIT);
        boolean review = permissions.hasPermission(a.userId(), REPORT_FILL_REVIEW);
        String action = req.action;

        boolean campaign = Set.of("DISPATCH", "REMIND", "EXTEND", "SEAL").contains(action);

        boolean read = action.equals("OPEN"),
                moderate = Set.of("APPROVE", "REJECT").contains(action),
                periodAction = campaign || Set.of("LOCK", "UNLOCK").contains(action);
        require(
                read ? (submit || review) : (moderate || periodAction ? review : submit),
                403,
                "ENTRY_DENIED");
        Form form = describe(doc);
        var names = access(doc, form);

        Object[] period = {tenant, environment, req.pid, req.period};
        if (!read && !replay) {
            require(req.requestId != null && req.expected >= 0, 422, "ENTRY_INPUT");
            db.update(
                    "insert into ab_report_period(tenant_id,env_id,report_pid,period)"
                            + " values(?,?,?,?) on conflict do nothing",
                    period);
        }
        var locks =
                db.queryForList(
                        "select locked from ab_report_period where "
                                + PERIOD
                                + (read || replay ? "" : " for update"),
                        Boolean.class,
                        period);
        boolean locked = !locks.isEmpty() && locks.getFirst();
        var access = new EntryAccess(records);
        var budget = new AnnualBudget(db, records, security, tenant, environment, req, access);
        boolean assignedPeriod = campaign || req.period.length() == 4 || budget.version() > 0;
        if ("DISPATCH".equals(action) && !replay && budget.version() == 0) {
            require(
                    !Boolean.TRUE.equals(
                            db.queryForObject(
                                    "select exists(select 1 from ab_report_entry where "
                                            + PERIOD
                                            + " and generation=?)",
                                    Boolean.class,
                                    tenant,
                                    environment,
                                    req.pid,
                                    req.period,
                                    req.generation)),
                    409,
                    "PERIOD_ALREADY_STARTED");
        }
        if (assignedPeriod && !review) budget.authorize(member);
        if (assignedPeriod && budget.sealed()) locked = true;
        UUID selected = req.id;
        Object[] scoped = {
            tenant, environment, req.pid, req.generation, req.period, req.id, member, req.id
        };
        String clause = " and case when ?::uuid is null then owner_id=? else id=? end";

        var existing =
                db.queryForList(
                        "select id,owner_id,state,revision,body from ab_report_entry where "
                                + FILTER
                                + clause
                                + (read || replay ? "" : " for update"),
                        scoped);
        require(req.id == null || !existing.isEmpty(), 404, "ENTRY_MISSING");
        var current = existing.isEmpty() ? null : existing.getFirst();
        boolean own = current == null || member == ((Number) current.get("owner_id")).longValue();
        if (!periodAction)
            require(
                    own
                            ? (!moderate && (submit || current == null))
                            : (review && (read || moderate)),
                    403,
                    "ENTRY_OWNER");
        String state = current == null ? "NEW" : (String) current.get("state");
        if (assignedPeriod && read && !own && "PENDING".equals(state))
            budget.authorize(((Number) current.get("owner_id")).longValue());
        require(own || !"DRAFT".equals(state), 403, "ENTRY_PRIVATE");
        int rev = current == null ? 0 : ((Number) current.get("revision")).intValue();
        if (current != null) selected = (UUID) current.get("id");
        if (selected == null && !read && !periodAction) selected = UUID.randomUUID();
        Body body =
                current == null || periodAction
                        ? new Body(Map.of(), Map.of())
                        : security.parse(
                                security.open(
                                        tenant,
                                        selected,
                                        "entry-" + rev,
                                        (String) current.get("body")),
                                Body.class);
        access.requireRows(body);
        if (!read) {
            var fingerprint = hash(security.encode(req));
            var prior =
                    db.queryForList(
                            "select fingerprint from ab_report_entry_event where tenant_id=? and"
                                    + " request_id=? and actor_id=?",
                            String.class,
                            tenant,
                            req.requestId,
                            member);
            require(!replay || !prior.isEmpty(), 409, "ENTRY_REVISION");
            if (!prior.isEmpty())
                require(prior.getFirst().equals(fingerprint), 409, "ENTRY_REPLAY");
            else {
                String encrypted = null;
                if (periodAction) {
                    if (campaign
                            || (assignedPeriod && action.equals("UNLOCK") && budget.sealed())) {
                        if (action.equals("DISPATCH"))
                            require(
                                    models.canAction(member, "org_employee", "read")
                                            && models.canAction(member, "org_department", "read"),
                                    403,
                                    "BUDGET_DIRECTORY");
                        encrypted = budget.change(req, form, locked);
                    }
                    locked = action.equals("LOCK") || action.equals("SEAL");
                    require(req.id == null, 422, "ENTRY_INPUT");
                    db.update(
                            "update ab_report_period set locked=? where " + PERIOD,
                            locked,
                            tenant,
                            environment,
                            req.pid,
                            req.period);
                } else {
                    require(!locked, 409, "ENTRY_LOCKED");
                    if (assignedPeriod) {
                        budget.authorize(
                                current == null
                                        ? member
                                        : ((Number) current.get("owner_id")).longValue());
                        // Mark this period as changed so concurrent seal and revision transactions
                        // conflict.
                        db.update(
                                "update ab_report_period set locked=locked where " + PERIOD,
                                period);
                    }
                    require(req.expected == rev, 409, "ENTRY_REVISION");
                    if (action.equals("RECOVER"))
                        require(
                                own
                                        && form.config().has("workflowKey")
                                        && req.id != null
                                        && req.rows == null
                                        && req.taskId == null
                                        && req.comment == null,
                                422,
                                "ENTRY_WORKFLOW_RECOVERY");
                    String next =
                            transition(state, action, form.config().path("review").asBoolean());
                    if (action.equals("SAVE") || action.equals("SUBMIT"))
                        body =
                                new Body(
                                        validate(form, req.rows, action.equals("SAVE")),
                                        body.targets());
                    if (form.config().has("workflowKey")
                            && !action.equals("SAVE")
                            && !action.equals("REOPEN")) {
                        String key = form.config().path("workflowKey").asText();
                        var flow = body.workflow();
                        require(
                                    workflow.canExecute(),
                                    403,
                                    "ENTRY_WORKFLOW_DENIED");
                        if (action.equals("SUBMIT")) {
                            flow = workflow.start(key, selected, rev + 1, req.pid, req.period);
                        } else {
                            require(
                                    flow != null && flow.key().equals(key),
                                    409,
                                    "ENTRY_WORKFLOW_CONFLICT");
                            if (moderate) {
                                flow =
                                        workflow.decide(
                                                flow,
                                                req.taskId,
                                                action.equals("APPROVE"),
                                                req.comment);
                                next = flow.decision();
                            } else if (action.equals("RECOVER")) {
                                workflow.recover(flow);
                                flow = null;
                            } else if (action.equals("WITHDRAW")) {
                                workflow.withdraw(flow);
                                flow = null;
                            } else if (action.equals("POST")) {
                                require(
                                        "APPROVED".equals(flow.decision()) && flow.task() != null,
                                        409,
                                        "ENTRY_WORKFLOW_INACTIVE");
                            }
                        }
                        body = new Body(body.rows(), body.targets(), flow);
                    }
                    if (next.equals("POSTED")) {
                        var values = validate(form, body.rows(), false);
                        body =
                                new Body(
                                        values,
                                        apply(form, names, values, body.targets()),
                                        body.workflow());
                    }
                    rev++;
                    String plain = security.encode(body);
                    require(plain.length() <= 1000000, 413, "ENTRY_SIZE");
                    encrypted = security.protect(tenant, selected, "entry-" + rev, plain);
                    if (current == null)
                        db.update(
                                "insert into"
                                    + " ab_report_entry(tenant_id,env_id,report_pid,generation,period,owner_id,id,revision,state,body)"
                                    + " values(?,?,?,?,?,?,?,?,?,?)",
                                tenant,
                                environment,
                                req.pid,
                                req.generation,
                                req.period,
                                member,
                                selected,
                                rev,
                                next,
                                encrypted);
                    else
                        require(
                                db.update(
                                                "update ab_report_entry set"
                                                    + " revision=?,state=?,body=?,updated_at=now()"
                                                    + " where tenant_id=? and id=? and revision=?",
                                                rev,
                                                next,
                                                encrypted,
                                                tenant,
                                                selected,
                                                rev - 1)
                                        == 1,
                                409,
                                "ENTRY_REVISION");
                }
                db.update(
                        "insert into"
                            + " ab_report_entry_event(tenant_id,env_id,report_pid,generation,period,actor_id,request_id,fingerprint,entry_id,revision,action,snapshot)"
                            + " values(?,?,?,?,?,?,?,?,?,?,?,?)",
                        tenant,
                        environment,
                        req.pid,
                        req.generation,
                        req.period,
                        member,
                        req.requestId,
                        fingerprint,
                        periodAction ? null : selected,
                        periodAction ? (encrypted == null ? 0 : budget.version()) : rev,
                        action,
                        encrypted);
            }
        }
        var items =
                db.query(
                        "select id,revision,state,owner_id,updated_at from ab_report_entry where "
                                + FILTER
                                + " and (owner_id=? or (? and state<>'DRAFT')) order by updated_at"
                                + " desc limit 300",
                        (rs, n) ->
                                new Item(
                                        (UUID) rs.getObject(1),
                                        rs.getInt(2),
                                        rs.getString(3),
                                        rs.getLong(4) == member,
                                        rs.getTimestamp(5).toInstant()),
                        tenant,
                        environment,
                        req.pid,
                        req.generation,
                        req.period,
                        member,
                        review);
        UUID id = periodAction ? null : selected;
        Item item = items.stream().filter(i -> i.id.equals(id)).findFirst().orElse(null);
        var history =
                db.query(
                        "select action,revision,created_at from ab_report_entry_event where "
                                + FILTER
                                + " and (entry_id=? or entry_id is null) order by created_at desc"
                                + " limit 100",
                        (rs, n) ->
                                new Event(
                                        rs.getString(1),
                                        rs.getInt(2),
                                        rs.getTimestamp(3).toInstant()),
                        tenant,
                        environment,
                        req.pid,
                        req.generation,
                        req.period,
                        id);
        var panel = assignedPeriod ? budget.view(member, review) : null;
        return new View(
                form,
                submit,
                review,
                locked,
                items,
                item,
                body.rows(),
                history,
                body.workflow() == null ? null : body.workflow().instance(),
                item != null
                                && item.own()
                                && "PENDING".equals(item.state())
                                && body.workflow() != null
                                && workflow.canExecute()
                        ? workflow.phase(body.workflow())
                        : null,
                body.workflow() == null ? null : body.workflow().comment(),
                panel,
                assignedPeriod && review ? budget.history(panel) : List.of());
    }
}
