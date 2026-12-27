package com.auraboot.framework.meta.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.mapper.CommandDefinitionMapper;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.transaction.CommandTransactionIsolationPolicy;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.context.annotation.Lazy;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Optional create-command invariant. Only published metadata names models and fields. */
@Service
public class QuantityGapGuard {
    private final CommandDefinitionMapper definitions;
    private final DynamicDataService data;
    private final UserPermissionService permissions;
    private final ObjectMapper mapper;

    private final MetaModelService metadata;
    private final DynamicDataMapper locks;

    public QuantityGapGuard(CommandDefinitionMapper definitions, @Lazy DynamicDataService data,
                            @Lazy UserPermissionService permissions, ObjectMapper mapper,
                            @Lazy MetaModelService metadata, DynamicDataMapper locks) {
        this.definitions = definitions;
        this.data = data;
        this.permissions = permissions;
        this.mapper = mapper;
        this.metadata = metadata;
        this.locks = locks;
    }

    public static final class DuplicateRequest extends IllegalStateException {
        public DuplicateRequest() { super("BUSINESS_REQUEST_EXISTS"); }
    }

    public record Revision(Map<String,Object> input, String summary, boolean needed) {}

    public Revision preview(String command, Map<String,Object> input) {
        var definition = definitions.findCurrentByCode(command);
        if (definition == null || definition.getExecutionConfig() == null) return null;
        try {
            Map<String,Object> config = mapper.readValue(definition.getExecutionConfig(), new TypeReference<>() {});
            return evaluate(config, definition.getModelCode(), input, false);
        } catch (JsonProcessingException invalid) {
            throw new IllegalStateException("Invalid command configuration", invalid);
        }
    }

    public static boolean enabled(Map<?,?> config) {
        return config != null && config.get("handlerParams") instanceof Map<?,?> params
                && params.containsKey("quantityGap");
    }

    public void enforce(Map<String,Object> config, String model, Map<String,Object> input) {
        CommandTransactionIsolationPolicy.assertActive(config);
        if (evaluate(config, model, input, true) != null) {
            throw new IllegalStateException("Availability changed. Review the latest quantity before submitting.");
        }
    }

    private Revision evaluate(Map<String,Object> config, String model, Map<String,Object> input, boolean lock) {
        if (!enabled(config)) return null;
        if (!"create".equals(config.get("type")) || !CommandTransactionIsolationPolicy.requiresSerializable(config))
            throw new IllegalArgumentException("Quantity checks require a serializable create command");
        var spec = (Map<?,?>) ((Map<?,?>) config.get("handlerParams")).get("quantityGap");
        String source = field(spec,"source");
        String key = field(spec,"businessKey");
        Long user = MetaContext.getCurrentUserId();
        for (String permission : List.of("model." + model + ".create", "model." + model + ".read",
                "model." + source + ".read")) {
            if (user == null || !permissions.hasPermission(user, permission))
                throw new AccessDeniedException("Permission to perform this action was revoked.");
        }
        if (!rows(model, key, input.get(key)).isEmpty())
            throw new DuplicateRequest();
        var stock = rows(source, field(spec,"match"), input.get(field(spec,"item")));
        if (stock.size() != 1) throw new IllegalArgumentException("Select one unambiguous stock item.");
        if (lock) {
            // Lock only a row already returned by the scoped read. A concurrent update before
            // this lock aborts the serializable transaction instead of committing stale facts.
            String table = metadata.getModelDefinition(source).orElseThrow().getTableName();
            Object pid = stock.get(0).get("pid");
            if (!(pid instanceof String id) || id.isBlank()
                    || locks.selectRecordWriterTargetsForUpdate(table, "pid", "source_pid",
                    Map.of("tenant_id", MetaContext.getCurrentTenantId(), "pid", id)).size() != 1)
                throw new IllegalStateException("Source record is no longer available");
        }
        return compare(spec, input, stock.get(0).get(field(spec,"available")));
    }

    private List<Map<String,Object>> rows(String model, String field, Object value) {
        if (!(value instanceof String text) || text.isBlank() || !text.equals(text.strip()))
            throw new IllegalArgumentException("A business identifier is required");
        var condition = QueryCondition.builder().fieldName(field).operator(QueryCondition.Operator.EQ).value(text).build();
        var page = data.list(model, DynamicQueryRequest.builder().pageNum(1).pageSize(2)
                .conditions(List.of(condition)).build());
        if (page.getRecords() == null || page.getTotal() != page.getRecords().size()
                || page.getRecords().stream().anyMatch(row -> !text.equals(row.get(field))))
            throw new IllegalStateException("Business identifier is not unique or not accessible");
        return page.getRecords();
    }

    private static String field(Map<?,?> spec, String key) {
        if (spec.get(key) instanceof String name && name.matches("[a-zA-Z][a-zA-Z0-9_]*")) return name;
        throw new IllegalArgumentException("Invalid quantity rule field " + key);
    }

    static Revision compare(Map<?,?> spec, Map<String,Object> input, Object available) {
        String quantity = field(spec,"quantity");
        int demand = integer(input.get(field(spec,"demand")));
        int proposed = integer(input.get(quantity));
        int current = integer(available);
        if (demand <= 0 || proposed <= 0 || proposed > demand || current < 0)
            throw new IllegalArgumentException("Invalid quantity");
        int gap = Math.max(0, demand - current);
        if (gap == proposed) return null;
        String summary = "需求 " + demand + "，可用量 " + (demand - proposed) + " → " + current
                + "，申请数量 " + proposed + " → " + gap;
        var revised = new LinkedHashMap<>(input);
        revised.put(quantity, gap);
        revised.put(field(spec,"reason"), summary);
        return new Revision(revised, summary, gap > 0);
    }

    private static int integer(Object value) {
        return new BigDecimal(String.valueOf(value)).intValueExact();
    }
}
