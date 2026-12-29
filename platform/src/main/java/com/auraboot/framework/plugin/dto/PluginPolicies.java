package com.auraboot.framework.plugin.dto;

import java.math.BigDecimal;
import java.util.*;

/** Pure, side-effect-free rules. Never interpret plugin text as Java or SpEL. */
public final class PluginPolicies {
    private PluginPolicies() {}

    public record PluginPolicyRule(String ruleCode, String field, String operator, BigDecimal threshold,
                       String onMatch, String otherwise, String ruleContent, String ruleContentFile) {
        public boolean matches(Map<String, Object> facts) {
            if (!(facts.get(field) instanceof Number value))
                throw new IllegalArgumentException("Missing numeric fact " + field);
            int cmp = new BigDecimal(value.toString()).compareTo(threshold);
            return switch (operator) {
                case "gt" -> cmp > 0;
                case "gte" -> cmp >= 0;
                case "lt" -> cmp < 0;
                case "lte" -> cmp <= 0;
                case "eq" -> cmp == 0;
                default -> throw new IllegalArgumentException("Unknown numeric operator");
            };
        }
    }

    public record PluginSlaWarning(String threshold, String action, String recipients) {}
    public record PluginSlaConfig(String slaKey, String name, String targetType, String targetKey, String deadlineMode,
                      String deadlineValue, List<PluginSlaWarning> warningRules, Boolean enabled,
                      Boolean businessCalendar, String suspendPolicy, Map<String,Object> ruleBinding) {}

    public static int minutes(String value) {
        int n = Integer.parseInt(value);
        if (n < 1 || n > 5256000) throw new IllegalArgumentException("Duration outside supported range");
        return n;
    }

    private static boolean blank(String s) { return s == null || s.isBlank(); }

    public static List<String> errors(PluginManifest manifest) {
        List<String> errors = new ArrayList<>();
        Map<String, PluginPolicyRule> rules = new HashMap<>();
        Set<String> keys = new HashSet<>();
        for (PluginPolicyRule r : Optional.ofNullable(manifest.getRules()).orElse(List.of())) {
            if (r == null || blank(r.ruleCode()) || rules.putIfAbsent(r.ruleCode(),r) != null) {
                errors.add("rules: unique ruleCode required");
                continue;
            }
            if (r.ruleContentFile() != null) errors.add(r.ruleCode() + ": inline DRL using plugin build first");
            if (r.ruleContent() != null) {
                if (blank(r.ruleContent()) || r.operator()!=null || r.field()!=null || r.threshold()!=null ||
                    r.onMatch()!=null || r.otherwise()!=null) errors.add(r.ruleCode()+": ambiguous DRL rule");
            } else if (blank(r.field()) || blank(r.operator()) || !Set.of("gte","gt","lt","lte","eq").contains(r.operator())
                    || r.threshold()==null || blank(r.onMatch()) || blank(r.otherwise())) {
                errors.add(r.ruleCode()+": invalid numeric rule");
            }
        }
        for (PluginSlaConfig s : Optional.ofNullable(manifest.getSlaConfigs()).orElse(List.of())) {
            if (s == null || blank(s.slaKey()) || !keys.add(s.slaKey()) || blank(s.targetType()) ||
                    blank(s.targetKey()) || blank(s.name()) || blank(s.deadlineValue())) {
                errors.add("slaConfigs: unique slaKey, name, target and deadline required");
                continue;
            }
            if (Boolean.TRUE.equals(s.businessCalendar()) || s.ruleBinding()!=null || s.suspendPolicy()!=null)
                errors.add(s.slaKey()+": calendars, suspension and decision bindings require the BPM package importer");
            try {
                if ("DURATION".equals(s.deadlineMode())) minutes(s.deadlineValue());
                else if ("RULE".equals(s.deadlineMode())) {
                    PluginPolicyRule r = rules.get(s.deadlineValue());
                    if (r == null || r.ruleContent()!=null) throw new IllegalArgumentException();
                    minutes(r.onMatch());
                    minutes(r.otherwise());
                } else throw new IllegalArgumentException();
            } catch (IllegalArgumentException ex) {
                errors.add(s.slaKey()+": expected DURATION in minutes or a RULE yielding minutes");
            }
            for (PluginSlaWarning w : Optional.ofNullable(s.warningRules()).orElse(List.of())) {
                if (w == null || blank(w.action()) || blank(w.threshold()) || !w.threshold().matches("([1-9][0-9]?|100)%"))
                    errors.add(s.slaKey()+": invalid warning threshold or action");
            }
        }
        return errors;
    }
}
