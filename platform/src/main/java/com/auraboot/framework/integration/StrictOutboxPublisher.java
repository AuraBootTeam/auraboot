package com.auraboot.framework.integration;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.OutboxEventMapper;
import com.auraboot.framework.plugin.extension.integration.IntegrationEventEnvelope;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.Objects;

/**
 * Explicit producer for new strict streams. Use the business transaction manager and its
 * mapper. Never signal the legacy poller. Callers must retry the entire business transaction
 * on a serialization conflict, or wait for the missing upstream position before retrying a gap.
 */
public final class StrictOutboxPublisher {
    public enum Mode { LOCAL, UPSTREAM }
    public record Append(long position, boolean inserted) {}

    private final ReliableIntegrationAccessorImpl codec;
    private final OutboxEventMapper mapper;
    private final TransactionTemplate required;

    public StrictOutboxPublisher(ReliableIntegrationAccessorImpl codec, OutboxEventMapper mapper,
                                 DataSourceTransactionManager manager) {
        this.codec=Objects.requireNonNull(codec);
        this.mapper=Objects.requireNonNull(mapper);
        required=new TransactionTemplate(manager);
        required.setPropagationBehavior(TransactionDefinition.PROPAGATION_MANDATORY);
    }

    /** LOCAL requires a zero placeholder. UPSTREAM starts at one and cannot skip positions. */
    public Append append(IntegrationEventEnvelope envelope, Mode mode) {
        return required.execute(status -> {
            if (TransactionSynchronizationManager.isCurrentTransactionReadOnly()
                    || !Long.valueOf(envelope.tenantId()).equals(MetaContext.getCurrentTenantId()))
                throw new SecurityException("Strict publication requires the tenant's writable transaction");
            if (!IntegrationEventEnvelope.VERSION_1.equals(envelope.schemaVersion())
                    || !envelope.orderingKey().matches("ab-strict/v1/[A-Za-z0-9._:/-]{1,256}")
                    || mode==null || (mode==Mode.LOCAL)!=(envelope.sequence()==0))
                throw new IllegalArgumentException("Invalid strict ordering contract");
            var event=codec.strictEvent(envelope);
            var source=envelope.source();
            String namespace="";
            if (source.startsWith("open-platform/")) {
                String[] parts=source.split("/",3);
                if (parts.length!=3 || parts[1].isBlank() || parts[1].length()>128 || parts[2].isBlank())
                    throw new IllegalArgumentException("Missing installation namespace");
                namespace=parts[1];
            }
            long tenant=envelope.tenantId();
            String key=envelope.orderingKey();
            var stream=mapper.lockStream(tenant,namespace,key,mode.name());
            if (stream==null) {
                mapper.openStream(tenant,namespace,key,mode.name());
                stream=mapper.lockStream(tenant,namespace,key,mode.name());
                if (stream==null) throw new IllegalStateException("Existing stream requires review");
            }
            Long previous=mapper.priorPosition(tenant,envelope.eventId(),stream.id());
            long next=previous==null ? Math.incrementExact(stream.tail()) : previous;
            if (mode==Mode.UPSTREAM && next!=envelope.sequence())
                throw new IllegalArgumentException("Unexpected upstream position, expected "+next);
            event.setStrictStreamId(stream.id());
            event.setEventSequence(next);
            if (previous!=null) {
                if (mapper.countMatchingEnvelope(event)!=1)
                    throw new IllegalArgumentException("RELIABLE_ENVELOPE_CONFLICT");
                return new Append(previous,false);
            }
            if (mapper.insertEnvelopeIfAbsent(event)!=1)
                throw new IllegalArgumentException("RELIABLE_ENVELOPE_CONFLICT");
            return new Append(next,true);
        });
    }
}
