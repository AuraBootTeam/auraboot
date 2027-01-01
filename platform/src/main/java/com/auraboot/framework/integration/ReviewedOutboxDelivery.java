package com.auraboot.framework.integration;

import com.auraboot.framework.meta.mapper.OutboxEventMapper;
import com.auraboot.framework.meta.service.impl.OutboxWorkerImpl;
import com.auraboot.framework.plugin.extension.integration.ReliableEventConsumerExtension;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Supplier;

/**
 * Opt-in bounded poll of one reviewed source on a single transaction manager. The host must
 * bind mapper, consumers and delivery executor to the same writer. Only synchronous,
 * rollback-safe consumers are eligible. No legacy dispatch, independent I/O or external effects.
 */
public final class ReviewedOutboxDelivery {
    public record Contract(long tenant, String source, List<String> types, List<String> consumers, String strictPrefix) {
        public Contract(long tenant, String source, String type, List<String> consumers) {
            this(tenant, source, List.of(type), consumers, null);
        }
        public Contract {
            types = List.copyOf(types);
            consumers = List.copyOf(consumers);
            if (types.isEmpty() || types.size()>16 || types.stream().anyMatch(t -> !canonical(t))
                    || types.stream().distinct().count()!=types.size() || (types.size()>1 && strictPrefix==null))
                throw new IllegalArgumentException("Invalid event types");
            if (strictPrefix != null && !strictPrefix.matches("ab-strict/v1/[A-Za-z0-9._:/-]{1,128}/"))
                throw new IllegalArgumentException("Invalid strict prefix");
            if (tenant<=0 || !canonical(source) || consumers.isEmpty() || consumers.size()>32
                    || consumers.stream().anyMatch(c -> !canonical(c))
                    || consumers.stream().distinct().count()!=consumers.size())
                throw new IllegalArgumentException("Invalid outbox contract");
        }
        /** Earlier hosts cannot express a prefix or a set of event types in their approval. */
        public String type() {
            if (strictPrefix!=null) throw new IllegalStateException("Scoped outbox approval required");
            return types.getFirst();
        }

        private static boolean canonical(String value) {
            return value!=null && value.matches("[A-Za-z0-9._:/-]{1,128}");
        }
    }

    public enum Result { EMPTY, DELIVERED, DEAD_LETTERED }
    private final Contract contract;
    private final List<ReliableEventConsumerExtension> consumers;
    private final OutboxEventMapper mapper;
    private final ObjectMapper json;
    private final ReliableEventDeliveryExecutor executor;
    private final TransactionTemplate transaction;

    public ReviewedOutboxDelivery(Contract contract, List<ReliableEventConsumerExtension> consumers,
                                  OutboxEventMapper mapper, ObjectMapper json, ReliableEventDeliveryExecutor executor,
                                  DataSourceTransactionManager manager) {
        this.contract = Objects.requireNonNull(contract);
        this.consumers = List.copyOf(consumers);
        this.mapper = Objects.requireNonNull(mapper);
        this.json = Objects.requireNonNull(json);
        this.executor = Objects.requireNonNull(executor);
        transaction = new TransactionTemplate(manager);
        transaction.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        transaction.setTimeout(5);
        validateConsumers();
    }

    public Contract contract() { return contract; }

    private void validateConsumers() {
        if (!contract.consumers.equals(consumers.stream().map(ReliableEventConsumerExtension::consumerCode).toList())
                || consumers.stream().anyMatch(c -> contract.types.stream().anyMatch(t -> !c.supports(t))))
            throw new IllegalStateException("Outbox consumer set changed");
    }

    /** Prepare outside locks, then verify on the writer before each commit. Failure leaves
     * the event leased for recovery, never counts a second failure on an ambiguous commit. */
    public Result poll(UUID incarnation, Supplier<Runnable> prepare) {
        if (TransactionSynchronizationManager.isActualTransactionActive())
            throw new IllegalStateException("Outbox poll cannot join a caller transaction");
        validateConsumers();
        String token=UUID.randomUUID().toString();
        Runnable claimProof=Objects.requireNonNull(prepare.get());
        var event=transaction.execute(status -> {
            var row=mapper.claimReviewed(contract.tenant,contract.source,contract.types,incarnation.toString(),token,contract.strictPrefix);
            claimProof.run();
            if (row!=null && !"failed".equals(row.getStatus())
                    && mapper.countActiveDeliveryLease(contract.tenant,row.getEventId(),token)!=1)
                throw new IllegalStateException("Unconfirmed outbox claim");
            return row;
        });
        if (event==null) return Result.EMPTY;
        if ("failed".equals(event.getStatus())) return Result.DEAD_LETTERED;
        var envelope=OutboxWorkerImpl.toEnvelope(event,json);
        if (envelope.tenantId()!=contract.tenant || !contract.source.equals(envelope.source())
                || !contract.types.contains(envelope.eventType())
                || (contract.strictPrefix!=null && !envelope.orderingKey().startsWith(contract.strictPrefix)) || !"1.0".equals(envelope.schemaVersion()))
            throw new IllegalStateException("Unexpected outbox claim");
        for (var consumer : consumers) {
            validateConsumers();
            executor.deliverGuarded(envelope,consumer,token,Objects.requireNonNull(prepare.get()));
        }
        Runnable completeProof=Objects.requireNonNull(prepare.get());
        transaction.executeWithoutResult(status -> {
            if (mapper.lockActiveDeliveryLease(contract.tenant,envelope.eventId(),token)==null)
                throw new IllegalStateException("Outbox lease lost before completion");
            for (String code : contract.consumers)
                if (mapper.appliedReceipt(contract.tenant,envelope.eventId(),code)!=1)
                    throw new IllegalStateException("Missing outbox receipt");
            completeProof.run();
            if (mapper.markReviewedDelivered(event.getId(),token)!=1)
                throw new IllegalStateException("Outbox completion rejected");
        });
        return Result.DELIVERED;
    }
}
