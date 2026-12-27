package com.auraboot.framework.agent.nlmodeling;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Normalizes obsolete dynamic-model permission prefixes in LLM-generated resources. */
final class NlModelingPermissionConformance {

    private static final String LEGACY_PREFIX = "dynamic.";
    private static final String CANONICAL_PREFIX = "model.";

    private NlModelingPermissionConformance() {
    }

    static void canonicalizeDefinitionCode(Map<String, Object> permission) {
        canonicalizeMapValue(permission, "code");
    }

    static void bindCrudPermissions(List<Map<String, Object>> commands, List<Map<String, Object>> pages) {
        if (commands != null) for (var command : commands) {
            if (!(command.get("modelCode") instanceof String model) || model.isBlank()) continue;
            String op = String.valueOf(command.get("type")).toLowerCase(java.util.Locale.ROOT);
            if (!List.of("create", "update", "delete").contains(op)) continue;
            if (command.get("permissions") == null || List.of().equals(command.get("permissions"))) {
                command.put("permissions", List.of("model." + model + "." + op));
            }
        }
        if (pages != null) for (var page : pages) {
            if (page.get("modelCode") instanceof String model && !model.isBlank()) {
                bindButtons(page.get("blocks"), model);
            }
        }
    }

    @SuppressWarnings("unchecked")
    private static void bindButtons(Object node, String model) {
        if (node instanceof List<?> list) {
            list.forEach(item -> bindButtons(item, model));
        } else if (node instanceof Map<?, ?> map) {
            if (map.get("buttons") instanceof List<?> buttons) {
                for (Object raw : buttons) {
                    if (!(raw instanceof Map<?, ?> button) || button.containsKey("permissionCode")
                            || button.containsKey("permissionCodes")) continue;
                    String op = switch (String.valueOf(button.get("action"))) {
                        case "create" -> "create";
                        case "edit", "update" -> "update";
                        case "delete" -> "delete";
                        default -> null;
                    };
                    if (op != null) ((Map<String, Object>) button).put("permissionCode", "model." + model + "." + op);
                }
            }
            map.values().forEach(value -> bindButtons(value, model));
        }
    }

    /** Normalize permission-bearing values recursively without rewriting ordinary resource codes. */
    @SuppressWarnings("unchecked")
    static void canonicalizeReferences(Object node) {
        if (node instanceof Map<?, ?> rawMap) {
            Map<String, Object> map = (Map<String, Object>) rawMap;
            canonicalizeMapValue(map, "permissionCode");
            if (map.get("permissions") instanceof List<?> permissions) {
                List<Object> normalized = new ArrayList<>(permissions.size());
                for (Object permission : permissions) {
                    normalized.add(permission instanceof String code ? canonicalCode(code) : permission);
                }
                map.put("permissions", normalized);
            }
            map.values().forEach(NlModelingPermissionConformance::canonicalizeReferences);
        } else if (node instanceof List<?> list) {
            list.forEach(NlModelingPermissionConformance::canonicalizeReferences);
        }
    }

    private static void canonicalizeMapValue(Map<String, Object> map, String key) {
        if (map.get(key) instanceof String code) {
            map.put(key, canonicalCode(code));
        }
    }

    private static String canonicalCode(String code) {
        return code.startsWith(LEGACY_PREFIX)
                ? CANONICAL_PREFIX + code.substring(LEGACY_PREFIX.length()) : code;
    }
}

