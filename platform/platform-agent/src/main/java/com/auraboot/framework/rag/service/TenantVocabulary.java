package com.auraboot.framework.rag.service;

import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.rag.config.SynonymConfig;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import java.util.*;

@Service
@RequiredArgsConstructor
public class TenantVocabulary {
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;

    public record VocabularyVersion(int revision, Map<String,List<String>> entries, String publishedAt, String author) {}
    public record VocabularyPublication(int expectedRevision, Map<String,List<String>> entries) {}

    public List<VocabularyVersion> history(long tenantId, int limit) {
        return jdbc.query("""
                select revision, entries::text, created_at, created_by from ab_rag_vocabulary
                where tenant_id=? order by revision desc limit ?
                """, (rs,n) -> {
            try {
                return new VocabularyVersion(rs.getInt(1), json.readValue(rs.getString(2), new TypeReference<>() {}),
                        rs.getTimestamp(3).toInstant().toString(), rs.getString(4));
            } catch (JsonProcessingException e) {
                throw new IllegalStateException("Cannot read vocabulary revision", e);
            }
        }, tenantId, limit);
    }

    public VocabularyVersion current(long tenantId) {
        var rows = history(tenantId, 1);
        return rows.isEmpty() ? new VocabularyVersion(0, Map.of(), "", "") : rows.getFirst();
    }

    public VocabularyVersion publish(long tenantId, long userId, VocabularyPublication request) {
        if (request == null || request.expectedRevision() < 0 || request.expectedRevision() == Integer.MAX_VALUE)
            throw new BusinessException("Invalid revision");
        var validation = new SynonymConfig();
        try {
            validation.setIndustry(request.entries());
        } catch (IllegalArgumentException e) {
            throw new BusinessException("Invalid vocabulary. Use 2–40 character terms and at most 16 aliases per concept.");
        }
        Set<String> words = new HashSet<>();
        for (var entry : validation.getIndustry().entrySet()) {
            var aliases = new ArrayList<>(entry.getValue());
            aliases.add(entry.getKey());
            for (String term : aliases) {
                if (!term.equals(term.strip()) || !words.add(term.toLowerCase(Locale.ROOT)))
                    throw new BusinessException("Duplicate or untrimmed vocabulary term");
            }
        }
        try {
            // Append only if the client saw the latest revision. The primary key also covers concurrent writers.
            var saved = jdbc.query("""
                    insert into ab_rag_vocabulary(tenant_id, revision, entries, created_by)
                    select ?, ?, ?::jsonb, ?
                    where ? = (select coalesce(max(revision),0) from ab_rag_vocabulary where tenant_id=?)
                    on conflict do nothing returning revision, created_at
                    """, (rs,n) -> new VocabularyVersion(rs.getInt(1),validation.getIndustry(),
                    rs.getTimestamp(2).toInstant().toString(), Long.toString(userId)),
                    tenantId, request.expectedRevision()+1, json.writeValueAsString(validation.getIndustry()),
                    userId, request.expectedRevision(), tenantId);
            if (saved.isEmpty()) throw new BusinessException("Vocabulary changed. Reload before publishing.");
            return saved.getFirst();
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Cannot serialize vocabulary", e);
        }
    }
}
