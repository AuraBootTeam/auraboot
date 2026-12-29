package com.auraboot.framework.aurabot.service;

import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Turn-local coverage. Discovery of separate branches must not silently produce a partial final query. */
final class SetPlanCoverage {
    private final Set<String> branches = new LinkedHashSet<>();
    private final Set<String> explicitChoices = new LinkedHashSet<>();
    private final Set<String> requestedObjects = new LinkedHashSet<>();
    private final Set<String> timelines = new LinkedHashSet<>();
    private final Map<String, String> timelineObjects = new java.util.LinkedHashMap<>();
    private boolean started;
    private final Set<String> inspectedChildren = new LinkedHashSet<>();
    private final Set<String> namedChildren = new LinkedHashSet<>();
    private boolean rootInspected;
    private Map<?,?> childFields = Map.of();
    private Map<?,?> rootFields = Map.of();

    // An explicit authorized "relationship.field" is equivalent to the two separate arguments.
    // Never infer a relationship from a bare field or overwrite a conflicting path.
    Map<?,?> normalizeDeadline(Map<?,?> plan) {
        if (plan.containsKey("settlement") || !(plan.get("completed") instanceof String field)
                || rootFields.containsKey(field)) return plan;
        var matches = inspectedChildren.stream()
                .filter(path -> field.startsWith(path + ".") && childFields.get(path) instanceof Map<?,?> columns
                        && columns.containsKey(field.substring(path.length() + 1))).toList();
        if (matches.size() != 1) return plan;
        String path = matches.getFirst();
        var result = new java.util.LinkedHashMap<Object,Object>(plan);
        result.put("settlement",path);
        result.put("completed",field.substring(path.length() + 1));
        return result;
    }

    static int horizon(String question) {
        if (question == null || !question.matches("(?s).*(缺料|短缺|供应风险|缺货|断供|库存风险|供货风险|交付风险|供应保障|产能不足).*")) return 0;
        var match = java.util.regex.Pattern.compile("(?:未来|接下来|今后)\\s*([0-9]{1,3}|两|一|三|四|七|十四)\\s*个?(天|周)").matcher(question);
        if (!match.find()) return 0;
        int count = switch (match.group(1)) {
            case "一" -> 1;
            case "两" -> 2;
            case "三" -> 3;
            case "四" -> 4;
            case "七" -> 7;
            case "十四" -> 14;
            default -> Integer.parseInt(match.group(1));
        };
        int days = count * ("周".equals(match.group(2)) ? 7 : 1);
        return days <= 90 && !match.find() ? days : 0;
    }

    static boolean deadlineRequest(String question) {
        return question != null && question.matches("(?s).*(持续关注|持续监控|持续跟踪|盯住|帮我盯|持续留意).*")
                && question.matches("(?s).*(逾期|到期|超期|没还|未还|没收回|未结清|未履约).*");
    }

    Map<String,Object> deadlineCorrection(Map<?,?> plan,String question) {
        if (!deadlineRequest(question) || !rootInspected)
            return Map.of("success",true,"outcome","definitions","instruction","Send overview:true alone before proposing a deadline.");
        var missing = new LinkedHashSet<>(List.of("due","quantity","completed","state","active","action"));
        if (plan.containsKey("extension") || question.matches("(?s).*(延期|续期|续借).*"))
            missing.addAll(List.of("extension","decision","approved","revised"));
        if (question.matches("(?s).*(降序|从高到低).*")) missing.add("priority");
        missing.removeIf(key -> plan.get(key) instanceof String value && !value.isBlank());
        var required = new LinkedHashSet<>(namedChildren);
        for (var key : List.of("action","settlement","extension")) {
            if (plan.get(key) instanceof String path) {
                if (!inspectedChildren.contains(path)) missing.add(key);
                required.remove(path);
            }
        }
        if (plan.get("settlement") instanceof String path && plan.get("completed") instanceof String field
                && field.startsWith(path + ".")) {
            return Map.of("success", true, "outcome", "definitions", "instruction",
                    "No data queried. Use the bare field label from the settlement inspection for completed. "
                            + "Keep the relationship in settlement only. Resend the full deadline plan.");
        }
        if (missing.isEmpty() && required.isEmpty()) return null;
        return Map.of("success",true,"outcome","definitions","missing",missing,"relations",required,
                "instruction","Use the overview. For additive details, set settlement to the exact child path and completed to the numeric field label on that child. Resend the full deadline including action, or ask if ambiguous.");
    }

    static boolean membershipOnly(String question) {
        return question != null && question.matches("(?is).*(哪些|筛选.{0,40}(?:没有|不存在|未见|存在)|\\bwhich\\b).*")
                && !question.matches("(?is).*(指标|统计|合计|汇总|总额|总数|平均|最大|最小|排名|排序|前\\s*\\d+|分组|几笔|多少|笔数|数量|总金额"
                        + "|至少\\s*\\d+|\\b(count|rank|sum|avg|average|total|top|group by|max|min)\\b).*");
    }

    private boolean anchored;

    void relatedRead() {
        anchored = true;
    }

    boolean allows(String name) {
        if (anchored) return "platform_related_records".equals(name);
        return !started || "platform_filter_set".equals(name);
    }

    void observe(Map<String, Object> input, Map<String, Object> result, String question) {
        started = true;
        if (!"definitions".equals(result.get("outcome")) || question == null) return;
        // A missing edge (including an invisible target) cannot be replaced with
        // a similarly named field on a nearer object.
        if (input.get("inspect") instanceof List<?> inspected) {
            if (inspected.isEmpty() && result.get("next") instanceof List<?> children) {
                rootInspected = true;
                if (result.get("children") instanceof Map<?,?> definitions) {
                    childFields = definitions;
                    if (result.get("fields") instanceof Map<?,?> fields) rootFields = fields;
                    for (Object child : children)
                        if (child instanceof String key && definitions.get(key) instanceof Map<?,?>) inspectedChildren.add(key);
                }
                for (var child : children) if (child instanceof String path && question.contains(label(path)))
                    namedChildren.add(path);
            }
            if (inspected.size()==1 && inspected.getFirst() instanceof String path && result.containsKey("fields"))
                inspectedChildren.add(path);
            for (Object step : inspected) {
                String name = label(step);
                if (name.length() >= 2 && question.contains(name)) requestedObjects.add(name);
            }
        }
        if (result.get("level") instanceof Number n && n.intValue() > 0
                && input.get("inspect") instanceof List<?> path && !path.isEmpty()) {
            // Inspecting a terminal object name after its timeline must not require
            // a second, unrelated rule. Keep the explicit caption mandatory.
            if (!timelineObjects.containsValue(path.getFirst()) || !timelines.contains(path.getFirst()))
                branches.add(label(path.getFirst()));
            if (path.size() == 1 && path.getFirst() instanceof String first
                    && Boolean.TRUE.equals(result.get("terminalTimeline"))) timelines.add(first);
            if (n.intValue() == 1 && path.size() == 1 && path.getFirst() instanceof String step
                    && timelines.contains(step) && result.get("object") instanceof String object
                    && List.of().equals(result.get("next"))) {
                timelineObjects.put(step, object);
            }
        }
        if (result.get("timelines") instanceof List<?> options) {
            options.stream().filter(String.class::isInstance).map(String.class::cast).forEach(timelines::add);
            var mentioned = options.stream().map(String::valueOf).filter(question::contains).toList();
            if (mentioned.size() == 1) branches.add(mentioned.getFirst());
        }
        if (result.get("fields") instanceof Map<?, ?> fields) {
            for (Object field : fields.values()) {
                if (!(field instanceof java.util.Collection<?> options)) continue;
                for (Object choice : options) {
                    if (choice instanceof String text && text.length() >= 2 && question.contains(text)) {
                        explicitChoices.add(text);
                    }
                }
            }
        }
    }

    Map<String, Object> aggregateCorrection(Map<?, ?> plan, String question) {
        started = true;
        if (membershipOnly(question)) {
            return Map.of("success", true, "outcome", "definitions",
                    "instruction", "Return matching records via rules only. Use match:any for existence and match:none for exclusions.");
        }
        var metrics = plan.get("metrics");
        var problem = correction(metrics);
        if (problem != null || question == null || !(metrics instanceof List<?> list)) return problem;
        return AggregatePlanChecks.validate(plan, question, list);
    }

    private static String label(Object token) {
        return String.valueOf(token).split("（", 2)[0];
    }

    private static Map<String, Object> incompletePath(Map<?, ?> rule, int depth) {
        if (rule.get("filters") instanceof List<?> filters) {
            for (var item : filters) {
                if (item instanceof Map<?, ?> filter && filter.get("level") instanceof Number level
                        && level.intValue() > depth) {
                    return Map.of("success", true, "outcome", "definitions",
                            "pathLength", depth, "requiredLevel", level.intValue(),
                            "instruction", "No rows queried. Your path is shorter than a filter level. "
                                    + "Retry with the full inspected path including all intermediate hops in this rule. "
                                    + "Keep all filters and levels. An incomplete plan does not imply missing objects.");
                }
            }
        }
        return null;
    }

    Map<String, Object> correction(Object requested) {
        if (!(requested instanceof List<?> rules)) return null;
        var missing = new LinkedHashSet<>(branches);
        var objects = new LinkedHashSet<>(requestedObjects);
        var values = new LinkedHashSet<>(explicitChoices);
        for (Object raw : rules) {
            if (!(raw instanceof Map<?, ?> rule)) continue;
            if (rule.get("path") instanceof List<?> path && !path.isEmpty()) {
                if (path.size() > 1 && path.getFirst() instanceof String first && timelines.contains(first)) {
                    return Map.of("success", true, "outcome", "definitions", "terminalPath", List.of(first),
                            "instruction", "No rows queried. Timelines are alternative one-step paths, never a chain. "
                                    + "Inspect the requested timeline alone. Use its exact single-step path and level 1 "
                                    + "for its fields, then resend all rules. If the field is absent, ask for clarification.");
                }
                var issue = incompletePath(rule, path.size());
                if (issue != null) return issue;
                missing.remove(label(path.getFirst()));
                path.forEach(step -> objects.remove(label(step)));
                // An inspected terminal timeline already reaches its authorized object.
                // Do not require a fictitious extra hop or accept a similar field label.
                if (path.size() == 1 && path.getFirst() instanceof String step) {
                    String object = timelineObjects.get(step);
                    if (object != null) objects.remove(object);
                }
            }
            if (rule.get("filters") instanceof List<?> filters) {
                for (Object item : filters) {
                    if (item instanceof Map<?, ?> filter && filter.get("value") instanceof String value) {
                        if (value.isBlank()) return Map.of("success", true, "outcome", "definitions",
                                "instruction", "Blank predicate rejected. For plain existence or absence use filters:[] "
                                        + "and match:any or match:none respectively. No placeholder predicates.");
                        for (String part : value.split("[,，]")) values.remove(part.strip());
                    }
                }
            }
        }
        if (!objects.isEmpty() && timelines.containsAll(objects)) {
            return Map.of("success", true, "outcome", "definitions", "missingObjects", List.copyOf(objects),
                    "instruction", "No rows queried. Use the requested exact timeline caption in missingObjects "
                            + "as a one-step path, not its target object label. Retain all filters and other rules.");
        }
        if (!objects.isEmpty()) return Map.of("success", true, "outcome", "definitions",
                "missingObjects", List.copyOf(objects), "instruction",
                "No records queried. A requested object is missing. Never substitute a different object or field. "
                        + "If there is no visible route, explain that the condition cannot be verified and stop.");
        if (missing.isEmpty() && values.isEmpty()) return null;
        return Map.of("success", true, "outcome", "definitions", "missingBranches", missing.stream().toList(),
                "missingChoices", values.stream().toList(), "instruction",
                "No records queried. Include all requested branches and values in one aggregate or one rules array. "
                        + "Use match=none for exclusions, days for rolling dates. If unclear ask the user.");
    }
}
