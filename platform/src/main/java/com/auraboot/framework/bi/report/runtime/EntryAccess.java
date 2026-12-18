package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.meta.dto.FieldDefinition;
import com.auraboot.framework.meta.exception.MetaRecordNotFoundException;
import com.auraboot.framework.meta.service.*;

import org.springframework.security.access.AccessDeniedException;

import java.util.*;

// Request-local decisions. Recheck stored references under the current reader's scope.
final class EntryAccess {
    record RecordRef(String model, String pid) {}

    private final DynamicDataService records;
    private final Map<RecordRef, Boolean> decisions = new HashMap<>();

    EntryAccess(DynamicDataService records) {
        this.records = records;
    }

    static void requireUnmasked(
            DataPermissionEngine policies,
            FieldMaskService masks,
            long tenant,
            long user,
            String model,
            List<FieldDefinition> definitions,
            Set<String> keys) {
        var aliases = new HashSet<>(keys);
        for (var field : definitions)
            if (keys.contains(field.getCode()) && field.getColumnName() != null)
                aliases.add(field.getColumnName());
        var rules = policies.getFieldMaskRules(tenant, model, user);
        require(
                rules != null
                        && rules.stream().noneMatch(rule -> aliases.contains(rule.getFieldCode())),
                403,
                "ENTRY_FIELDS");
        for (var context : List.of("detail", "list", "export")) {
            var configs = masks.getEffectiveConfigs(model, user, context);
            require(
                    configs != null
                            && configs.stream()
                                    .noneMatch(config -> aliases.contains(config.getFieldCode())),
                    403,
                    "ENTRY_FIELDS");
        }
    }

    private boolean readable(RecordRef ref) {
        try {
            return records.getById(ref.model, ref.pid) != null;
        } catch (AccessDeniedException | MetaRecordNotFoundException denied) {
            return false;
        }
    }

    boolean visible(Collection<RecordRef> refs) {
        return refs != null
                && refs.stream().allMatch(ref -> decisions.computeIfAbsent(ref, this::readable));
    }

    void requireRows(EntryRows.Body body) {
        require(visible(references(body)), 403, "ENTRY_ROWS");
    }

    static List<RecordRef> references(EntryRows.Body body) {
        return body.targets().values().stream()
                .map(t -> new RecordRef(t.model(), t.pid()))
                .toList();
    }
}
