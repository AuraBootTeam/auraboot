package com.auraboot.framework.notification.wechat.official;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.auth.dao.entity.AuthIdentity;
import com.auraboot.framework.notification.entity.NotificationSendLog;
import com.auraboot.framework.notification.mapper.NotificationSendLogMapper;
import com.auraboot.framework.notification.service.NotificationDeliveryPlanResolver;
import com.auraboot.framework.notification.service.NotificationDeliveryPlanResolver.Plan;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/** The source worker records an intent in its transaction. The network worker owns one fenced attempt. */
@Service
public class WechatOfficialDelivery {
    private static final Logger LOG = LoggerFactory.getLogger(WechatOfficialDelivery.class);
    private static final String CHANNEL = "wechat_official";
    private static final DateTimeFormatter OCCURRED_AT = DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss")
            .withZone(ZoneId.of("Asia/Shanghai"));

    private final WechatOfficialNotificationProperties properties;
    private final WechatOfficialIdentity identities;
    private final WechatOfficialClient client;
    private final NotificationSendLogMapper ledger;
    private final List<NotificationDeliveryPlanResolver> resolvers;
    private final TransactionTemplate transaction;
    private final TransactionTemplate serializable;
    private final ObjectMapper json = new ObjectMapper().enable(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS);

    public WechatOfficialDelivery(WechatOfficialNotificationProperties properties, WechatOfficialIdentity identities,
            WechatOfficialClient client, NotificationSendLogMapper ledger,
            List<NotificationDeliveryPlanResolver> resolvers, PlatformTransactionManager transactions) {
        this.properties = properties;
        this.identities = identities;
        this.client = client;
        this.ledger = ledger;
        this.resolvers = List.copyOf(resolvers);
        transaction = new TransactionTemplate(transactions);
        transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        serializable = new TransactionTemplate(transactions);
        serializable.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        serializable.setIsolationLevel(TransactionDefinition.ISOLATION_SERIALIZABLE);
    }

    record Snapshot(String recipientIdentity, String sourceVersion, String officialApp, String miniApp,
                    String template, String page, Map<String, String> fields) {}
    record Prepared(Snapshot snapshot, AuthIdentity identity) {}

    public boolean supports(long tenant, String sourceType) {
        return properties.isEnabled() && properties.getTenantId() == tenant
                && properties.getRoutes().containsKey(sourceType);
    }

    public void validateRoutes(boolean workerEnabled, Map<Long, Set<String>> bindings) {
        if (properties.isEnabled() && (!workerEnabled
                || !bindings.getOrDefault(properties.getTenantId(), Set.of())
                        .containsAll(properties.getRoutes().keySet()))) {
            throw new IllegalArgumentException("WECHAT_OFFICIAL_ROUTES_NOT_REGISTERED");
        }
    }

    public boolean enqueue(Plan plan) {
        if (!supports(plan.tenantId(), plan.sourceType()) || !Objects.equals(MetaContext.getCurrentTenantId(), plan.tenantId())) {
            return false;
        }
        if (plan.occurredAt().isBefore(properties.getNotBefore())) return true;
        if (!org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive())
            throw new IllegalStateException("NOTIFICATION_TRANSACTION_REQUIRED");
        String key = key(plan.tenantId(), plan.reference());
        if (ledger.findChannelIntent(plan.tenantId(), key, CHANNEL) != null) return true;
        var prepared = prepare(plan);
        if (prepared.isEmpty()) return false;
        var snapshot = prepared.get().snapshot();

        NotificationSendLog row = new NotificationSendLog();
        row.setTenantId(plan.tenantId());
        row.setChannel(CHANNEL);
        row.setRecipient(plan.recipientUserPid());
        row.setDeliveryKey(key);
        row.setResolutionReference(plan.reference());
        row.setRequestSnapshot(encode(snapshot));
        row.setRequestHash(hash(row.getRequestSnapshot()));
        row.setConfigurationHash(hash(plan.configurationVersion()));
        row.setStatus("pending");
        ledger.insertDurableIntent(row);
        return true;
    }

    private Optional<Prepared> prepare(Plan plan) {
        if (!supports(plan.tenantId(), plan.sourceType()) || plan.miniProgramPath() == null
                || plan.occurredAt().isBefore(properties.getNotBefore())) return Optional.empty();
        var route = properties.getRoutes().get(plan.sourceType());
        var fields = new TreeMap<String, String>();
        for (var field : route.fields().entrySet()) {
            String value = switch (field.getValue()) {
                case "occurredAt" -> OCCURRED_AT.format(plan.occurredAt());
                default -> plan.fields().get(field.getValue());
            };
            if (value == null || value.isBlank() || value.length() > 200 || value.chars().anyMatch(Character::isISOControl))
                return Optional.empty();
            fields.put(field.getKey(), value);
        }
        return identities.find(plan.tenantId(), plan.recipientUserPid()).map(identity -> new Prepared(
                new Snapshot(identity.getPid(), plan.configurationVersion(), properties.getAppId(),
                        properties.getMiniAppId(), route.templateId(), plan.miniProgramPath(), fields), identity));
    }

    @Scheduled(fixedDelayString = "${aura.notification.wechat-official.poll-ms:1500}")
    public void dispatch() {
        if (!properties.isEnabled()) return;
        long tenant = properties.getTenantId();
        var prior = MetaContext.snapshot();
        try {
            MetaContext.setContext(tenant, 0L, "notification-runtime", "notification-runtime");
            for (String key : ledger.dueChannelIntents(tenant, 20, CHANNEL)) {
                try {
                    attempt(tenant, key);
                } catch (RuntimeException failure) {
                    LOG.error("Service-account notification worker failed for tenant {} and delivery {} ({})",
                            tenant, key, failure.getClass().getSimpleName());
                }
            }
        } finally {
            MetaContext.clear();
            MetaContext.restore(prior);
        }
    }

    private void attempt(long tenant, String key) {
        transaction.executeWithoutResult(status -> ledger.expireChannelIntent(tenant, key, CHANNEL));
        var stored = ledger.findChannelIntent(tenant, key, CHANNEL);
        if (stored == null || !"pending".equals(stored.getStatus())) return;
        Prepared current = revalidate(tenant, stored).orElse(null);
        WechatOfficialClient.Result outcome = null;
        if (current == null) {
            outcome = notAttempted("WECHAT_OFFICIAL_SOURCE_UNAVAILABLE");
        } else if (!hash(encode(current.snapshot())).equals(stored.getRequestHash())) {
            outcome = notAttempted("WECHAT_OFFICIAL_SOURCE_CHANGED");
        } else {
            try {
                var follower = client.follower(current.identity().getOpenid());
                if (!follower.following() || !Objects.equals(follower.unionId(), current.identity().getUnionid()))
                    outcome = notAttempted("WECHAT_OFFICIAL_FOLLOWER_UNVERIFIED");
            } catch (IllegalStateException unavailable) {
                // A failed eligibility read never reserves a send attempt. Leave the intent for a later read.
                return;
            }
        }
        String fence = UUID.randomUUID().toString();
        Integer claimed = transaction.execute(status -> ledger.claimChannelIntent(tenant, key, stored.getRequestHash(), fence, CHANNEL));
        if (!Objects.equals(claimed, 1)) return;
        WechatOfficialClient.Result result = outcome != null ? outcome : client.send(current.identity().getOpenid(),
                current.snapshot().template(), current.snapshot().page(), stored.getDeliveryKey().substring(0, 48),
                current.snapshot().fields());
        Integer finished = transaction.execute(status -> ledger.finishChannelIntent(tenant, key, stored.getRequestHash(),
                fence, result.status(), result.code(), result.reason(), CHANNEL));
        if (!Objects.equals(finished, 1)) throw new IllegalStateException("NOTIFICATION_ATTEMPT_FENCE_LOST");
    }

    private Optional<Prepared> revalidate(long tenant, NotificationSendLog stored) {
        try {
            return java.util.Objects.requireNonNull(serializable.execute(
                    status -> resolve(tenant, stored.getResolutionReference()).flatMap(this::prepare)));
        } catch (IllegalArgumentException invalid) {
            return Optional.empty();
        }
    }

    private Optional<Plan> resolve(long tenant, String reference) {
        if (resolvers.stream().anyMatch(r -> r.getClass().getClassLoader() != getClass().getClassLoader())) return Optional.empty();
        var found = resolvers.stream().map(r -> r.resolve(tenant, reference)).flatMap(Optional::stream).toList();
        return found.size() == 1 ? Optional.of(found.getFirst()) : Optional.empty();
    }

    private static WechatOfficialClient.Result notAttempted(String reason) {
        return new WechatOfficialClient.Result("not_attempted", null, reason);
    }
    private String encode(Snapshot snapshot) {
        try { return json.writeValueAsString(snapshot); }
        catch (com.fasterxml.jackson.core.JsonProcessingException error) {
            throw new IllegalArgumentException("WECHAT_OFFICIAL_SNAPSHOT_INVALID");
        }
    }
    private static String key(long tenant, String ref) {
        return hash(tenant + "\n" + ref + "\n" + CHANNEL);
    }
    private static String hash(String value) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8))); }
        catch (NoSuchAlgorithmException error) { throw new IllegalStateException("SHA-256 unavailable", error); }
    }
}
