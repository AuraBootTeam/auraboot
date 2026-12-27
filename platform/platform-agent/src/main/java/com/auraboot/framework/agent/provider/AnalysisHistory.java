package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.permission.engine.PermissionEvaluator;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;

import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.time.Duration;
import java.util.*;

/** Owner-scoped temporary materializations. A key alone never authorizes access. */
@Service
@RequiredArgsConstructor
class AnalysisHistory {
    private static final Duration TTL = Duration.ofMinutes(30);
    private final Optional<StringRedisTemplate> cache;
    private final ObjectMapper json;
    private final MetaModelService models;
    private final PermissionEvaluator permissions;

    record Snapshot(
            String id,
            String parent,
            String session,
            Map<String, Object> plan,
            Map<String, String> versions,
            Map<String, Object> receipt,
            List<?> rows,
            List<String> ids) {}

    private String prefix() {
        return "agent:analysis:"
                + Objects.requireNonNull(MetaContext.getCurrentTenantId())
                + ":"
                + Objects.requireNonNull(MetaContext.getCurrentUserId())
                + ":"
                + Objects.requireNonNull(MetaContext.getCurrentMemberId())
                + ":";
    }

    private String latest(String session, String model) {
        return prefix()
                + "last:"
                + UUID.nameUUIDFromBytes(session.getBytes(java.nio.charset.StandardCharsets.UTF_8))
                + ":"
                + model;
    }

    Map<String, String> versions(Set<String> codes) {
        var versions = new TreeMap<String, String>();
        for (String code : codes) {
            var model = models.findByCode(code);
            if (model == null || model.getPid() == null) throw unavailable();
            versions.put(
                    code, model.getPid() + "/" + model.getVersion() + "/" + model.getUpdatedAt());
        }
        return versions;
    }

    Snapshot load(String id, String session, String model) {
        return read(id, session, model, session == null);
    }

    Snapshot forAction(String id) {
        return read(id, null, null, false);
    }

    private Snapshot read(String id, String session, String model, boolean exporting) {
        var store = cache.orElseThrow(RelatedRecordQuery::unavailable).opsForValue();
        if (session != null) {
            if (id == null) id = store.get(latest(session, model));
            else if (id.matches("[1-9][0-9]{0,5}"))
                id = store.get(latest(session, model) + ":index:" + id);
        }
        if (id == null || !id.matches("[a-f0-9]{32}")) throw unavailable();
        Snapshot s;
        try {
            s = json.readValue(store.get(prefix() + id), Snapshot.class);
        } catch (Exception stale) {
            throw unavailable();
        }
        if (!id.equals(s.id())
                || session != null
                        && (!session.equals(s.session()) || !model.equals(s.plan().get("page")))
                || !s.versions().equals(versions(s.versions().keySet()))) throw unavailable();
        if (exporting) {
            for (String code : s.versions().keySet()) {
                if (!permissions.canAction(MetaContext.getCurrentMemberId(), code, "export"))
                    throw unavailable();
            }
        }
        return s;
    }

    boolean downloadable(Set<String> codes) {
        return codes.stream()
                .allMatch(
                        code ->
                                permissions.canAction(
                                        MetaContext.getCurrentMemberId(), code, "export"));
    }

    void save(
            String session,
            String parent,
            Map<String, Object> plan,
            Set<String> codes,
            Map<String, Object> result,
            List<?> rows,
            List<String> ids) {
        if (cache.isEmpty() || session.isBlank()) return;
        var id = UUID.randomUUID().toString().replace("-", "");
        var store = cache.get().opsForValue();
        var latest = latest(session, (String) plan.get("page"));
        var sequence = store.increment(latest + ":sequence");
        cache.get().expire(latest + ":sequence", TTL.plusMinutes(1));
        result.put("sequence", Objects.requireNonNull(sequence));
        var snapshot = new Snapshot(id, parent, session, plan, versions(codes), result, rows, ids);
        String payload;
        try {
            payload = json.writeValueAsString(snapshot);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw unavailable();
        }
        if (payload.length() > 2000000) {
            result.remove("sequence");
            return;
        }
        store.set(prefix() + id, payload, TTL);
        store.set(latest + ":index:" + sequence, id, TTL);
        store.set(latest, id, TTL);
        result.put("analysisId", id);
        result.put("downloadable", downloadable(codes));
        if (parent != null) result.put("previousId", parent);
    }
}
