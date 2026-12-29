package com.auraboot.framework.rag.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Set;

/** Advisory only. A positive verdict needs a literal citation from the generator's visible evidence. */
public record EvaluationJudgment(String model, String verdict, String reason, String citation) {
    static EvaluationJudgment unavailable() {
        return new EvaluationJudgment("", "unavailable", "", "");
    }

    static EvaluationJudgment parse(ObjectMapper json, String model, String response, List<String> evidence)
            throws com.fasterxml.jackson.core.JsonProcessingException {
        var result = json.reader().with(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
                .readTree(response);
        if (result == null || !result.isObject()) return unavailable();
        String verdict = result.path("verdict").asText("");
        String reason = result.path("reason").asText("").strip();
        String citation = result.path("citation").asText("").strip();
        if (!Set.of("supported","contradiction","incomplete","insufficient").contains(verdict)
                || !result.path("reason").isTextual() || reason.isEmpty() || reason.length()>400
                || citation.length()>500 || (!"insufficient".equals(verdict) && citation.length()<2)
                || (!citation.isEmpty() && evidence.stream().noneMatch(s -> s.contains(citation))))
            return unavailable();
        return new EvaluationJudgment(model,verdict,reason,citation);
    }
}
