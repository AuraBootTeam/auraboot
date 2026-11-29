package com.auraboot.framework.file.service;

import com.auraboot.framework.file.service.InstalledOriginalCompensation.*;
import java.sql.SQLException;
import com.auraboot.framework.file.dao.mapper.InstalledOriginalCompensationMapper;
import java.util.*;
import javax.sql.DataSource;
import org.springframework.jdbc.datasource.DataSourceUtils;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Durable independent records; transaction outcome is read from PostgreSQL, never inferred from age. */
@Service
public class InstalledOriginalCompensationState {
    private final DataSource source;
    private final InstalledOriginalCompensationMapper mapper;
    private final TransactionTemplate independent;
    public InstalledOriginalCompensationState(InstalledOriginalCompensationMapper mapper,DataSource source,PlatformTransactionManager transactions) {
        this.mapper=mapper;this.source=source;independent=new TransactionTemplate(transactions);
        independent.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        independent.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);independent.setTimeout(30);
    }
    public record Outcome(String filePid,String state,String result) { }
    /** Runs on the producing physical connection, before suspension for the independent reservation. */
    private void requireProducerConnection() {
        if(!TransactionSynchronizationManager.isActualTransactionActive() || !TransactionSynchronizationManager.isSynchronizationActive()
                || TransactionSynchronizationManager.isCurrentTransactionReadOnly())throw new SecurityException("Writable original transaction required");
        var connection=DataSourceUtils.getConnection(source);
        try {
            if(!DataSourceUtils.isConnectionTransactional(connection,source) || connection.getAutoCommit() || connection.isReadOnly())
                throw new SecurityException("Physical original transaction required");
        }catch(SQLException failure){throw new IllegalStateException("Cannot verify physical original connection",failure);}
        finally{DataSourceUtils.releaseConnection(connection,source);}
    }
    public OwnerTransaction currentOwner() {
        requireProducerConnection();var row=mapper.physicalOwner();
        return new OwnerTransaction(text(row,"xid"),text(row,"cluster"),text(row,"databaseOid"));
    }
    public String currentConnectionIdentity() {requireProducerConnection();return text(mapper.physicalOwner(),"connection");}
    public void reserve(Ticket ticket) {
        independent.executeWithoutResult(status->{
            requireDatabase(ticket);
            if(references(ticket)>0)throw new SecurityException("Original file identity already exists");
            if(mapper.reserve(ticket)!=1)
                throw new IllegalStateException("Original compensation was not reserved");
        });
    }
    public void attach(Ticket ticket,Relation relation) {
        independent.executeWithoutResult(status->{
            requireDatabase(ticket);var row=locked(ticket,false);
            if(row==null || !"pending".equals(row.get("state")))throw new SecurityException("Original reservation is unavailable");
            var witnessed=relations(row);
            if(witnessed.size()>=16 || witnessed.contains(relation))throw new SecurityException("Original relation is already witnessed or exceeds its bound");
            if(mapper.attach(ticket,relation)!=1)
                throw new IllegalStateException("Original relation was not witnessed");
        });
    }
    public List<Ticket> pending(String afterFilePid,int limit) {
        if(limit<1 || limit>100 || afterFilePid!=null && !afterFilePid.matches("[0-7][0-9A-HJKMNP-TV-Z]{25}"))throw new IllegalArgumentException("Bounded original recovery cursor required");
        return independent.execute(status->mapper.pending(afterFilePid==null?"":afterFilePid,limit).stream().map(this::ticket).toList());
    }
    public Outcome reconcile(Ticket expected,QualifiedStorage storage) {
        return independent.execute(status->{
            var row=locked(expected,true);if(row==null)return new Outcome(expected.filePid(),"pending","busy-or-missing");
            Ticket ticket=ticket(row);String existing=(String)row.get("state");
            if(!"pending".equals(existing))return new Outcome(ticket.filePid(),existing,"terminal");
            if(!databaseMatches(ticket) || !storage.matches(ticket))return outcome(ticket,"review","resource-identity-mismatch");
            String transaction=mapper.transactionStatus(ticket.owner().xid());
            if(transaction==null)return outcome(ticket,"pending","transaction-unknown");
            if("in progress".equals(transaction))return outcome(ticket,"pending","transaction-active");
            if("committed".equals(transaction)) {
                boolean retained=retained(ticket,row);
                return outcome(ticket,retained?"retained":"review",retained?"committed-retained":"committed-witness-mismatch");
            }
            if(!"aborted".equals(transaction))return outcome(ticket,"review","transaction-status-invalid");
            if(references(ticket)>0)return outcome(ticket,"review","aborted-file-reference-present");
            try {storage.reclaim(ticket);}
            catch(SecurityException changed){return outcome(ticket,"review","storage-identity-changed");}
            catch(RuntimeException failed){return outcome(ticket,"pending","storage-cleanup-failed");}
            return outcome(ticket,"reclaimed","aborted-original-reclaimed");
        });
    }
    private Map<String,Object> locked(Ticket expected,boolean skipLocked) {
        var row=mapper.lock(expected.ownership().tenantId(),expected.filePid(),skipLocked);
        if(row==null || row.isEmpty())return null;
        if(!expected.equals(ticket(row)))throw new SecurityException("Original reservation identity changed");return row;
    }
    private boolean databaseMatches(Ticket ticket) {
        var row=mapper.databaseIdentity();
        return row!=null && ticket.owner().cluster().equals(row.get("cluster_id")) && ticket.owner().databaseOid().equals(row.get("database_oid"));
    }
    private void requireDatabase(Ticket ticket){if(!databaseMatches(ticket))throw new SecurityException("Original database identity changed");}
    private long references(Ticket ticket) {
        Long count=mapper.fileReferences(ticket.filePid(),ticket.key());
        if(count==null)throw new IllegalStateException("Original file references are unavailable");return count;
    }
    private boolean retained(Ticket ticket,Map<String,Object> row) {
        try {
            var witnesses=relations(row);
            return !witnesses.isEmpty() && witnesses.stream().allMatch(relation->Objects.equals(
                    mapper.retainedWitness(ticket,relation.model(),relation.recordPid(),relation.field()),1L));
        } catch(SecurityException invalid){return false;}
    }
    private List<Relation> relations(Map<String,Object> row) {
        String raw=text(row,"relation_witnesses");
        if(raw.length()>16384)throw new SecurityException("Original relation witnesses exceed their bound");
        try {
            var values=new com.fasterxml.jackson.databind.ObjectMapper().readerFor(Relation[].class)
                    .with(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS).<Relation[]>readValue(raw);
            if(values==null || values.length>16 || Arrays.stream(values).anyMatch(Objects::isNull)
                    || new HashSet<>(Arrays.asList(values)).size()!=values.length)
                throw new SecurityException("Exact distinct original relation witnesses required");
            var result=List.of(values);
            if(result.isEmpty() != (row.get("relation_model")==null) || !result.isEmpty()
                    && !result.getFirst().equals(new Relation(text(row,"relation_model"),text(row,"relation_record"),text(row,"relation_field"))))
                throw new SecurityException("Original relation witness compatibility changed");
            return result;
        } catch(com.fasterxml.jackson.core.JsonProcessingException malformed) {
            throw new SecurityException("Original relation witnesses are invalid");
        }
    }
    private Outcome outcome(Ticket ticket,String state,String result) {
        if(mapper.outcome(ticket,state,result)!=1)throw new IllegalStateException("Original recovery fence changed");
        return new Outcome(ticket.filePid(),state,result);
    }
    private Ticket ticket(Map<String,Object> row) {
        var p=new Ownership(((Number)row.get("tenant_id")).longValue(),text(row,"installation_pid"),text(row,"root_model"),text(row,"root_pid"),
                text(row,"contract_id"),text(row,"output_key"),text(row,"expected_sha256"),((Number)row.get("expected_size")).longValue());
        var owner=new OwnerTransaction(text(row,"owner_xid"),text(row,"cluster_id"),text(row,"database_oid"));
        var ticket=new Ticket(p,owner,text(row,"file_pid"),text(row,"storage_type"),text(row,"storage_namespace"));
        if(!ticket.key().equals(row.get("storage_key")))throw new SecurityException("Original storage key changed");return ticket;
    }
    private static String text(Map<String,Object> row,String key){Object value=row.get(key);if(!(value instanceof String s))throw new SecurityException("Original reservation field unavailable");return s;}
}
