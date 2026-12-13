package com.auraboot.framework.notification.sourcebinding;

import com.auraboot.framework.notification.service.NotificationDeliveryPlanResolver;
import com.auraboot.framework.plugin.extension.DataPage;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.annotation.PostConstruct;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** Host-owned locator resolver. A locator is not an authorization token. */
@Component
public final class RegisteredSourcePlanResolver implements NotificationDeliveryPlanResolver {
    private final HostSourceBindingProperties properties;
    private final SourceBindingReader reader;
    private final ImportedNotificationMetadataValidator validator;
    private final Clock clock;
    private List<SourceBindingTypes.Binding> registered = List.of();
    @Autowired
    RegisteredSourcePlanResolver(HostSourceBindingProperties p, ImportedNotificationMetadataReader r, ImportedNotificationMetadataValidator v) {
        this(p,(SourceBindingReader) r, v);
    }
    RegisteredSourcePlanResolver(HostSourceBindingProperties p, SourceBindingReader r, ImportedNotificationMetadataValidator v) {
        this(p, r, v, Clock.systemUTC());
    }
    RegisteredSourcePlanResolver(HostSourceBindingProperties p, SourceBindingReader r,
                                 ImportedNotificationMetadataValidator v, Clock clock) {
        properties = p;
        reader = r;
        validator = v;
        this.clock = Objects.requireNonNull(clock);
    }
    @PostConstruct
    void initialize() {
        if (!properties.isEnabled()) return;
        Set<String> keys = new HashSet<>();
        for (var b : properties.getBindings()) SourceBindingTypes.require(keys.add(b.tenantId() + ":" + b.code()));
        registered = List.copyOf(properties.getBindings());
    }
    List<SourceBindingTypes.Binding> registeredBindings() {
        return registered;
    }
    List<SourceBindingTypes.Binding> bindings(long tenant) {
        return registered.stream().filter(b -> b.tenantId() == tenant).toList();
    }
    @Override
    public Optional<Plan> resolve(long tenant, String reference) {
        if (registered.isEmpty() || reference == null || !reference.startsWith("ns1.")) return Optional.empty();
        var l = SourceBindingCanonical.locator(reference);
        var binding = bindings(tenant).stream().filter(b -> b.code().equals(l.binding())).findFirst();
        if (binding.isEmpty()) return Optional.empty();
        return plan(binding.get(), l.source()).stream().filter(p -> p.reference().equals(reference)).findFirst();
    }
    void validate(SourceBindingTypes.Binding b) {
        SourceBindingTypes.require(TransactionSynchronizationManager.isActualTransactionActive() && Integer.valueOf(org.springframework.transaction.TransactionDefinition.ISOLATION_SERIALIZABLE).equals(TransactionSynchronizationManager.getCurrentTransactionIsolationLevel()));
        validator.validate(b, reader);
    }
    boolean matchesCreatedSource(SourceBindingTypes.Binding binding, String sourcePid) {
        validate(binding);
        var rule = reader.rule(binding.tenantId(), binding.ruleId());
        if (!"EVENT".equals(rule.path("trigger_type").asText())) return false;
        checkRule(binding, rule);
        JsonNode trigger = rule.path("trigger_config");
        if (trigger.isTextual()) trigger = SourceBindingCanonical.parse(trigger.textValue());
        if (!"created".equals(trigger.path("event").asText())) return false;
        var source = reader.record(binding, binding.source().entity().modelCode(), sourcePid);
        return source != null && matches(source, binding.source().entity().equals());
    }

    List<Plan> plan(SourceBindingTypes.Binding b, String sourcePid) {
        return plan(b, sourcePid, null);
    }

    List<Plan> plan(SourceBindingTypes.Binding b, String sourcePid, Instant sourceNotBefore) {
        validate(b);
        Map<String, Object> source = record(b, b.source().entity(), sourcePid);
        Instant occurred = instant(source.get(b.source().occurredAtField()));
        if (sourceNotBefore != null && occurred.isBefore(sourceNotBefore)) return List.of();
        String owner = string(source, b.source().ownerField());
        SourceBindingTypes.require(bindings(b.tenantId()).stream().filter(other -> other.source().entity().modelCode().equals(b.source().entity().modelCode()) && matches(source, other.source().entity().equals())).count() == 1);
        Map<String, Object> ownerRow = record(b, b.owner(), owner);
        List<String> targetPids = targets(source.get(b.source().targets().listField()));
        List<Map<String, Object>> targets = new ArrayList<>();
        for (String pid : targetPids) {
            var row = record(b, b.source().targets().entity(), pid);
            SourceBindingTypes.require(owner.equals(string(row, b.source().targets().ownerField())));
            targets.add(row);
        }
        JsonNode rule = reader.rule(b.tenantId(), b.ruleId());
        checkRule(b, rule);
        JsonNode template = reader.template(b.tenantId(), b.templateCode());
        checkTemplate(b, template);
        boolean ownerMembers = "SOURCE_OWNER_MEMBERS".equals(rule.path("recipient_type").asText());
        List<Long> users = ownerMembers ? ownerMembers(b, owner) : users(rule.path("recipient_field").asText());
        List<String> userPids = new ArrayList<>();
        List<Map<String, Object>> proofs = new ArrayList<>();
        for (long user : users) {
            String userPid = reader.userPid(b.tenantId(), user);
            SourceBindingTypes.pid(userPid);
            userPids.add(userPid);
            Map<String, Object> filters = filters(b.principal().entity().equals());
            SourceBindingTypes.require(!filters.containsKey(b.principal().principalField()) && !filters.containsKey(b.principal().ownerField()));
            filters.put(b.principal().principalField(), userPid);
            // All active links of this user are counted BEFORE checking their owner.
            DataPage page = reader.page(b, b.principal().entity().modelCode(), filters, 1, 2);
            SourceBindingTypes.require(page.page() == 1 && page.size() == 2 && page.total() == 1 && page.records().size() == 1);
            var link = record(b, b.principal().entity(), string(page.records().getFirst(), "pid"));
            SourceBindingTypes.require(userPid.equals(string(link, b.principal().principalField())) && owner.equals(string(link, b.principal().ownerField())));
            var verified = record(b, b.verification().entity(), string(link, b.principal().verificationField()));
            SourceBindingTypes.require(owner.equals(string(verified, b.verification().ownerField())));
            proofs.add(link);
            proofs.add(verified);
        }
        // The host clock is checked after resolving all facts, both for enqueue and delayed consume.
        // Time itself is not part of the immutable envelope configuration hash.
        var deadline = b.source().targets().deadline();
        if (deadline != null) {
            Instant now = clock.instant();
            for (Map<String, Object> row : targets) {
                SourceBindingTypes.require(instant(row.get(deadline.fieldCode())).isAfter(now));
            }
        }
        var child = b.source().targets().remainingChild();
        if (child != null) {
            var date = child.dateDeadline();
            if (date == null) {
                for (String targetPid : targetPids) requireRemainingChild(b, child, targetPid);
            } else {
                Object raw = source.get(date.sourceDatesField());
                JsonNode dates = raw instanceof String text ? SourceBindingCanonical.parse(text) : SourceBindingCanonical.tree(raw);
                SourceBindingTypes.require(dates.isObject() && dates.size() == targetPids.size());
                LocalDate today = clock.instant().atZone(ZoneId.of(date.zoneId())).toLocalDate();
                for (String targetPid : targetPids) {
                    JsonNode expected = dates.path(targetPid);
                    SourceBindingTypes.require(expected.isTextual());
                    LocalDate current = requireRemainingChild(b, child, targetPid);
                    SourceBindingTypes.require(current != null && !current.isBefore(today) && current.toString().equals(expected.textValue()));
                }
            }
        }
        JsonNode semanticRule = rule.deepCopy();
        ((com.fasterxml.jackson.databind.node.ObjectNode) semanticRule).remove(List.of("send_count", "last_evaluated_at", "created_at", "updated_at"));
        JsonNode semanticTemplate = template.deepCopy();
        ((com.fasterxml.jackson.databind.node.ObjectNode) semanticTemplate).remove("created_at");
        var context = Map.of("binding", b, "rule", semanticRule, "template", semanticTemplate,
                "source", semantic(source), "owner", semantic(ownerRow), "targets", targets.stream().map(this::semantic).toList());
        String fixedVersion = ownerMembers ? null : version(context, proofs);
        String title = render(template.path("subject_template").asText(""), b, source, targetPids.size());
        String body = render(template.path("body_template").asText(), b, source, targetPids.size());
        SourceBindingTypes.require(!title.isBlank() && title.length() <= 256 && !body.isBlank());
        String path = b.miniProgramLink() == null ? null : b.miniProgramLink().path(targetPids);
        Map<String, String> fields = new HashMap<>();
        b.variableToSourceField().forEach((name, field) -> {
            if (source.get(field) != null) fields.put(name, renderFact(source, field));
        });
        List<Plan> plans = new ArrayList<>();
        for (int i = 0; i < users.size(); i++) {
            String version = ownerMembers ? version(context, proofs.subList(i * 2, i * 2 + 2)) : fixedVersion;
            plans.add(new Plan(b.tenantId(), SourceBindingCanonical.reference(b.code(), sourcePid, users.get(i)),
                    userPids.get(i), version, b.code(), sourcePid, occurred, title, body, path, fields));
        }
        return List.copyOf(plans);
    }
    private String version(Map<String, ?> context, List<Map<String, Object>> proofs) {
        var facts = new HashMap<String, Object>(context);
        facts.put("proofs", proofs.stream().map(this::semantic).toList());
        return SourceBindingCanonical.hash(facts);
    }

    private List<Long> ownerMembers(SourceBindingTypes.Binding binding, String owner) {
        var principal = binding.principal();
        var predicates = filters(principal.entity().equals());
        SourceBindingTypes.require(predicates.put(principal.ownerField(), owner) == null
                && !predicates.containsKey(principal.principalField()));
        int size = 500;
        var page = reader.page(binding, principal.entity().modelCode(), predicates, 1, size);
        SourceBindingTypes.require(page.page() == 1 && page.size() == size && page.total() <= size && page.total() == page.records().size());
        var users = new ArrayList<Long>(page.records().size());
        var seen = new HashSet<Long>();
        for (var row : page.records()) {
            String pid = SourceBindingTypes.pid(string(row, principal.principalField()));
            var link = record(binding, principal.entity(), string(row, "pid"));
            SourceBindingTypes.require(owner.equals(string(link, principal.ownerField()))
                    && pid.equals(string(link, principal.principalField())));
            var activeUser = reader.activeUserId(binding.tenantId(), pid);
            if (activeUser.isEmpty()) continue;
            long user = activeUser.getAsLong();
            SourceBindingTypes.require(user > 0 && seen.add(user));
            users.add(user);
        }
        return List.copyOf(users);
    }

    /** Traverse the entire approved relation even after finding a positive balance. */
    private LocalDate requireRemainingChild(SourceBindingTypes.Binding binding,
                                       SourceBindingTypes.RemainingChild child, String parentPid) {
        Map<String, Object> predicates = filters(child.entity().equals());
        SourceBindingTypes.require(!predicates.containsKey(child.parentField()));
        predicates.put(child.parentField(), parentPid);
        long total = -1;
        Set<String> seen = new HashSet<>();
        String previous = null;
        boolean remaining = false;
        LocalDate earliest = null;
        int size = 100;
        for (int pageNumber = 1; ; pageNumber++) {
            DataPage page = reader.page(binding, child.entity().modelCode(), predicates, pageNumber, size);
            SourceBindingTypes.require(page.page() == pageNumber && page.size() == size
                    && page.total() > 0 && page.total() <= child.maxRows());
            if (total == -1) total = page.total();
            SourceBindingTypes.require(page.total() == total);
            long expected = Math.min(size, total - (long) (pageNumber - 1) * size);
            SourceBindingTypes.require(expected > 0 && page.records().size() == expected);
            for (Map<String, Object> scanned : page.records()) {
                String pid = string(scanned, "pid");
                SourceBindingTypes.pid(pid);
                SourceBindingTypes.require(seen.add(pid) && (previous == null || previous.compareTo(pid) < 0));
                previous = pid;
                SourceBindingTypes.require(scanned.get("tenant_id") instanceof Number tenant
                        && tenant.longValue() == binding.tenantId()
                        && parentPid.equals(string(scanned, child.parentField())) && matches(scanned, child.entity().equals()));
                Map<String, Object> row = record(binding, child.entity(), pid);
                SourceBindingTypes.require(parentPid.equals(string(row, child.parentField())));
                BigDecimal ordered = exactDecimal(row.get(child.orderedField()));
                BigDecimal submitted = exactDecimal(row.get(child.submittedField()));
                SourceBindingTypes.require(submitted.compareTo(ordered) <= 0);
                if (ordered.compareTo(submitted) > 0) {
                    remaining = true;
                    if (child.dateDeadline() != null) {
                        LocalDate date = localDate(row.get(child.dateDeadline().dateField()));
                        if (date != null && (earliest == null || date.isBefore(earliest))) earliest = date;
                    }
                }
            }
            if (seen.size() == total) break;
        }
        SourceBindingTypes.require(remaining);
        return earliest;
    }
    private LocalDate localDate(Object value) {
        if (value == null) return null;
        try {
            return LocalDate.parse(value.toString());
        } catch (DateTimeParseException invalid) {
            return null;
        }
    }
    private BigDecimal exactDecimal(Object value) {
        SourceBindingTypes.require(value instanceof BigDecimal || value instanceof String
                || value instanceof java.math.BigInteger || value instanceof Byte || value instanceof Short
                || value instanceof Integer || value instanceof Long);
        if (value instanceof BigDecimal decimal) {
            SourceBindingTypes.require(decimal.signum() >= 0 && decimal.precision() <= 128
                    && Math.abs((long) decimal.scale()) <= 128);
            return decimal;
        }
        String text = value.toString();
        SourceBindingTypes.require(text.length() <= 128
                && text.matches("[+-]?[0-9]+(?:\\.[0-9]+)?"));
        BigDecimal decimal = new BigDecimal(text);
        SourceBindingTypes.require(decimal.signum() >= 0 && decimal.precision() <= 128 && decimal.scale() <= 128);
        return decimal;
    }
    private Map<String, Object> semantic(Map<String, Object> row) {
        var result = new TreeMap<>(row);
        for (String k : List.of("created_at", "updated_at", "changed_at", "row_version")) result.remove(k);
        return result;
    }
    private Map<String, Object> record(SourceBindingTypes.Binding b, SourceBindingTypes.Entity entity, String pid) {
        var row = reader.record(b, entity.modelCode(), pid);
        SourceBindingTypes.require(row != null && pid.equals(row.get("pid")) && row.get("tenant_id") instanceof Number n && n.longValue() == b.tenantId() && row instanceof SourceBindingReader.LiveRecord && matches(row, entity.equals()));
        return row;
    }
    static boolean matches(Map<String, Object> row, List<SourceBindingTypes.Exact> equals) {
        return equals.stream().allMatch(e -> Objects.equals(e.value().raw(), row.get(e.fieldCode())));
    }
    static Map<String, Object> filters(List<SourceBindingTypes.Exact> equals) {
        Map<String, Object> result = new HashMap<>();
        equals.forEach(e -> result.put(e.fieldCode(), e.value().raw()));
        return result;
    }
    private Instant instant(Object value) {
        if (value instanceof Instant i) return i;
        if (value instanceof java.time.OffsetDateTime d) return d.toInstant();
        if (value instanceof java.time.ZonedDateTime d) return d.toInstant();
        if (value instanceof java.sql.Timestamp t) return t.toInstant();
        SourceBindingTypes.require(value instanceof String);
        return Instant.parse((String) value);
    }
    private String string(Map<String, Object> row, String field) {
        Object value = row.get(field);
        SourceBindingTypes.require(value instanceof String && !((String) value).isBlank());
        return(String) value;
    }
    private List<String> targets(Object value) {
        JsonNode n = value instanceof String s ? SourceBindingCanonical.parse(s) : SourceBindingCanonical.tree(value);
        SourceBindingTypes.require(n.isArray() && !n.isEmpty() && n.size() <= 500);
        List<String> result = new ArrayList<>();
        for (var x : n) {
            SourceBindingTypes.require(x.isTextual());
            result.add(SourceBindingTypes.pid(x.textValue()));
        }
        SourceBindingTypes.require(result.stream().distinct().count() == result.size());
        return List.copyOf(result);
    }
    static List<Long> users(String value) {
        SourceBindingTypes.require(value != null && value.matches("[1-9][0-9]*(,[1-9][0-9]*){0,499}"));
        try {
            List<Long> list = Arrays.stream(value.split(",")).map(Long::parseLong).toList();
            SourceBindingTypes.require(list.stream().distinct().count() == list.size());
            return list;
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("NOTIFICATION_SOURCE_USERS_INVALID");
        }
    }
    private void checkRule(SourceBindingTypes.Binding b, JsonNode r) {
        SourceBindingTypes.require(r.path("id").longValue() == b.ruleId() && r.path("tenant_id").longValue() == b.tenantId() && r.path("enabled").asBoolean(false) && r.has("deleted_flag") && !r.path("deleted_flag").asBoolean(true) && "IN_APP".equals(r.path("action_channel").asText()) && b.templateCode().equals(r.path("action_template_code").asText()) && b.source().entity().modelCode().equals(r.path("condition_model_code").asText()));
        String recipientType = r.path("recipient_type").asText();
        SourceBindingTypes.require("SPECIFIC_USERS".equals(recipientType)
                || "SOURCE_OWNER_MEMBERS".equals(recipientType) && r.path("recipient_field").asText("").isBlank());
        JsonNode filters = r.path("condition_filter");
        if (filters.isTextual()) filters = SourceBindingCanonical.parse(filters.textValue());
        SourceBindingTypes.require(filters.isArray());
        Map<String, Object> parsed = new HashMap<>();
        for (var f : filters) {
            SourceBindingTypes.require(f.isObject() && f.size() == 3 && "EQ".equals(f.path("operator").asText()) && f.has("fieldName") &&(f.path("value").isTextual() || f.path("value").isBoolean()));
            Object value = f.path("value").isBoolean() ? f.path("value").booleanValue() : f.path("value").textValue();
            SourceBindingTypes.require(parsed.put(f.path("fieldName").asText(), value) == null);
        }
        SourceBindingTypes.require(parsed.equals(filters(b.source().entity().equals())));
        JsonNode trigger = r.path("trigger_config");
        if (trigger.isTextual()) trigger = SourceBindingCanonical.parse(trigger.textValue());
        SourceBindingTypes.require(trigger.isObject());
        String type = r.path("trigger_type").asText();
        if ("EVENT".equals(type)) {
            SourceBindingTypes.require(trigger.size() == 2 && b.source().entity().modelCode().equals(trigger.path("modelCode").asText()) && Set.of("created", "updated", "deleted").contains(trigger.path("event").asText()));
        } else {
            SourceBindingTypes.require("SCHEDULED".equals(type) && trigger.size() == 3 && Set.of("hourly", "daily", "weekly").contains(trigger.path("schedule").asText()) && trigger.path("hour").isIntegralNumber() && trigger.path("hour").intValue() >= 0 && trigger.path("hour").intValue()<24 && trigger.path("minute").isIntegralNumber() && trigger.path("minute").intValue() >= 0 && trigger.path("minute").intValue()<60);
        }
    }
    private void checkTemplate(SourceBindingTypes.Binding b, JsonNode t) {
        SourceBindingTypes.require(t.path("tenant_id").longValue() == b.tenantId() && b.templateCode().equals(t.path("code").asText()) && t.path("enabled").asBoolean(false));
        JsonNode channels = t.path("channels");
        if (channels.isNull() || channels.isMissingNode()) SourceBindingTypes.require("IN_APP".equals(t.path("channel").asText()));
        else {
            if (channels.isTextual()) channels = SourceBindingCanonical.parse(channels.textValue());
            SourceBindingTypes.require(channels.isArray() && channels.size() == 1 && "in_app".equals(channels.get(0).asText()));
        }
    }
    private String render(String template, SourceBindingTypes.Binding b, Map<String, Object> source, int count) {
        SourceBindingTypes.require(template != null && template.length() <= 32768);
        Matcher m = Pattern.compile("\\$\\{([A-Za-z_][A-Za-z0-9_]*)}").matcher(template);
        StringBuilder out = new StringBuilder();
        while (m.find()) {
            String field = b.variableToSourceField().get(m.group(1));
            SourceBindingTypes.require(field != null);
            m.appendReplacement(out, Matcher.quoteReplacement(renderFact(source, field)));
        }
        m.appendTail(out);
        SourceBindingTypes.require(out.indexOf("${")<0 && out.indexOf("{{")<0);
        return out.toString();
    }
    private String renderFact(Map<String, Object> source, String field) {
        Object value = source.get(field);
        return value instanceof Instant || value instanceof java.time.OffsetDateTime || value instanceof java.time.ZonedDateTime
                || value instanceof java.sql.Timestamp ? instant(value).toString() : string(source, field);
    }
}
