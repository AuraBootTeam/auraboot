package com.auraboot.framework.bi.controller;

import com.auraboot.framework.meta.entity.NamedQuery;
import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;
import java.util.function.*;

/**
 * The caller supplies only the current tenant's referenced definitions. Never reuse across
 * requests.
 */
final class SourceGrants {
    private record Grant(String resource, String action) {}

    static Predicate<JsonNode> forRequest(
            List<NamedQuery> definitions,
            BiPredicate<String, String> authorize,
            BooleanSupplier semantic) {
        var queries = new HashMap<String, Grant>();
        var decisions = new HashMap<Grant, Boolean>();
        for (var query : definitions) {
            if (!"published".equals(query.getStatus())
                    || query.getConnectorPid() != null
                    || query.getResourceCode() == null
                    || query.getActionCode() == null) continue;
            queries.put(query.getCode(), new Grant(query.getResourceCode(), query.getActionCode()));
        }
        return source -> {
            var kind = source.path("kind").asText();
            if ("semantic".equals(kind)) {
                return decisions.computeIfAbsent(
                        new Grant(null, null), ignored -> semantic.getAsBoolean());
            }
            var grant =
                    switch (kind) {
                        case "model" -> new Grant(source.path("modelCode").asText(), "read");
                        case "namedQuery" -> queries.get(source.path("queryCode").asText());
                        default -> null;
                    };
            return grant != null
                    && !grant.resource.isBlank()
                    && !grant.action.isBlank()
                    && decisions.computeIfAbsent(grant, g -> authorize.test(g.resource, g.action));
        };
    }
}
