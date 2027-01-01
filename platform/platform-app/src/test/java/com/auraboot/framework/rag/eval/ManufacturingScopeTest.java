package com.auraboot.framework.rag.eval;

import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.service.KnowledgeScope;
import org.junit.jupiter.api.Test;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

/** Deterministic eligibility contract. Scoring retrieval ranks and live answers requires the separate replay. */
class ManufacturingScopeTest {
    private List<String[]> read(String name) throws IOException {
        var file = getClass().getResourceAsStream("/rag-eval/manufacturing/" + name + ".tsv");
        try (var reader = new BufferedReader(new InputStreamReader(Objects.requireNonNull(file), StandardCharsets.UTF_8))) {
            return reader.lines().map(line -> line.split("\t", -1)).toList();
        }
    }

    @Test
    void preservesAllRequiredEvidenceAndExcludesIncompatibleCandidates() throws IOException {
        List<RetrievalResult> docs = read("docs").stream()
                .map(row -> RetrievalResult.builder().documentPid(row[0]).content(row[1]).build()).toList();
        assertThat(docs).hasSize(28);
        Set<String> ids = new HashSet<>();
        int answerable = 0;
        for (String[] q : read("questions")) {
            assertThat(q).hasSize(5);
            assertThat(ids.add(q[0])).isTrue();
            var scope = new KnowledgeScope(q[4]);
            var rows = scope.filter(docs);
            var actual = rows.stream().map(RetrievalResult::getDocumentPid).toList();
            assertThat(actual).as(q[0]).doesNotContain("D02");
            if (!"-".equals(q[2])) {
                answerable++;
                List<String> expected = Arrays.asList(q[2].split(","));
                assertThat(actual).as(q[0]).containsAll(expected);
                if (Set.of("近码", "范围").contains(q[1])) {
                    assertThat(actual).as(q[0]).containsExactlyElementsOf(expected);
                }
                String excerpt = scope.sourceExcerpt(rows);
                if ("口语".equals(q[1]) || q[4].contains("客户") && "跨文档".equals(q[1])) {
                    assertThat(excerpt).as(q[0]).isNotNull();
                }
                if (excerpt != null) assertThat(excerpt).as(q[0]).containsPattern(Pattern.compile(q[3], Pattern.DOTALL));
            } else if (Set.of("33", "34", "35", "36", "38").contains(q[0])) {
                assertThat(actual).as(q[0]).isEmpty();
            }
        }
        assertThat(ids).hasSize(46);
        assertThat(answerable).isEqualTo(32);
    }
}
