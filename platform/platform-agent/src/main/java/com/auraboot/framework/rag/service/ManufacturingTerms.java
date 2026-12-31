package com.auraboot.framework.rag.service;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.*;

/** Lexical hints only. Aliases never replace original identifiers or source text. */
record ManufacturingTerms(List<String> anchors, Map<String, List<String>> groups) {
    private static final Map<String, List<String>> DEFAULTS = load();

    private static Map<String, List<String>> load() {
        Map<String, List<String>> values = new LinkedHashMap<>();
        var stream = ManufacturingTerms.class.getResourceAsStream("/aurabot/manufacturing-terms.txt");
        try (var reader = new BufferedReader(new InputStreamReader(Objects.requireNonNull(stream), StandardCharsets.UTF_8))) {
            for (String line : reader.lines().toList()) {
                if (line.isBlank() || line.startsWith("#")) continue;
                List<String> words = List.of(line.strip().split(" +"));
                values.put(words.getFirst(), words);
            }
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return Collections.unmodifiableMap(values);
    }

    static ManufacturingTerms from(String question) {
        return from(question, Map.of());
    }

    static ManufacturingTerms from(String question, Map<String, List<String>> overrides) {
        Map<String, List<String>> dictionary = DEFAULTS;
        if (overrides != null && !overrides.isEmpty()) {
            dictionary = new LinkedHashMap<>(DEFAULTS);
            for (var entry : overrides.entrySet()) {
                if (entry.getValue().isEmpty()) dictionary.remove(entry.getKey());
                else {
                    var names = new ArrayList<>(List.of(entry.getKey()));
                    names.addAll(entry.getValue());
                    dictionary.put(entry.getKey(), names);
                }
            }
        }
        Map<String, List<String>> selected = new LinkedHashMap<>();
        // Longest matching phrase consumes its span. Nested aliases do not count twice.
        String remaining = question.toLowerCase(Locale.ROOT);
        while (selected.size() < 8) {
            String best = "", key = "";
            for (var group : dictionary.entrySet()) {
                if (selected.containsKey(group.getKey())) continue;
                for (String alias : group.getValue()) {
                    String term = alias.toLowerCase(Locale.ROOT);
                    if (term.length() > best.length() && remaining.contains(term)) {
                        best = term;
                        key = group.getKey();
                    }
                }
            }
            if (best.isEmpty()) break;
            selected.put(key, dictionary.get(key));
            remaining = remaining.replace(best, " ");
        }
        return new ManufacturingTerms(List.copyOf(selected.keySet()), Map.copyOf(selected));
    }

    String expand(String original) {
        if (anchors.isEmpty()) return original;
        return original + " " + String.join(" ", anchors.stream().flatMap(k -> groups.get(k).stream())
                .distinct().limit(40).toList());
    }

    double coverage(String text) {
        if (anchors.isEmpty() || text == null) return 0;
        String content = text.toLowerCase(Locale.ROOT);
        return anchors.stream().filter(k -> groups.get(k).stream()
                .anyMatch(v -> content.contains(v.toLowerCase(Locale.ROOT)))).count() / (double) anchors.size();
    }

    boolean supportedBy(String text) {
        return anchors.size() >= 2 && coverage(text) == 1;
    }
}
