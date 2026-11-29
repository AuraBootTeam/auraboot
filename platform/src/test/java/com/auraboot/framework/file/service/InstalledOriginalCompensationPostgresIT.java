package com.auraboot.framework.file.service;

import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.file.dao.mapper.InstalledOriginalCompensationMapper;
import com.auraboot.framework.file.dao.mapper.FileMapper;
import org.apache.ibatis.mapping.Environment;
import org.apache.ibatis.session.Configuration;
import org.apache.ibatis.session.SqlSessionFactoryBuilder;
import org.mybatis.spring.SqlSessionTemplate;
import org.mybatis.spring.transaction.SpringManagedTransactionFactory;
import com.auraboot.framework.file.service.InstalledOriginalCompensation.*;
import com.auraboot.framework.infrastructure.storage.*;
import com.auraboot.framework.infrastructure.storage.local.LocalStorageProvider;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.*;
import java.net.URLClassLoader;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import javax.sql.DataSource;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.*;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import static org.junit.jupiter.api.Assertions.*;

/** Real PostgreSQL/Flyway schema and local bytes; business command authority is a separate scope contract. */
@EnabledIfEnvironmentVariable(named="ORIGINAL_COMPENSATION_POSTGRES",matches="true")
@Timeout(60)
class InstalledOriginalCompensationPostgresIT {
    static final byte[] BYTES="{\"qualified\":true}".getBytes(java.nio.charset.StandardCharsets.UTF_8);
    static final long TENANT=771029L;
    DataSource source;JdbcTemplate jdbc;DataSourceTransactionManager manager;TransactionTemplate producer;
    InstalledOriginalCompensationState state;LocalStorageProvider storage;Path root;
    @BeforeEach void setup() throws Exception {
        source=database();jdbc=new JdbcTemplate(source);manager=new DataSourceTransactionManager(source);state=mapperState(source,manager);
        producer=new TransactionTemplate(manager);producer.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
        assertEquals(1,jdbc.queryForObject("SELECT count(*) FROM public.ab_flyway_schema_history WHERE version='20261129160000' AND success",Integer.class));
        assertEquals(1,jdbc.queryForObject("SELECT count(*) FROM public.ab_flyway_schema_history WHERE version='20261129220000' AND success",Integer.class));
        String evidence=System.getenv("ORIGINAL_COMPENSATION_EVIDENCE_DIR");assertNotNull(evidence);
        Path parent=Path.of(evidence);assertTrue(parent.isAbsolute());assertFalse(Files.isSymbolicLink(parent));
        root=parent.resolve(UniqueIdGenerator.generate());Files.createDirectories(root);storage=provider(root);
    }
    static InstalledOriginalCompensationState mapperState(DataSource source,DataSourceTransactionManager transactions) {
        var configuration=new Configuration(new Environment("owned-original-compensation",new SpringManagedTransactionFactory(),source));
        configuration.addMapper(InstalledOriginalCompensationMapper.class);
        var session=new SqlSessionTemplate(new SqlSessionFactoryBuilder().build(configuration));
        return new InstalledOriginalCompensationState(session.getMapper(InstalledOriginalCompensationMapper.class),source,transactions);
    }
    static DataSource database() {
        String url=System.getenv("TEST_DATABASE_URL");assertNotNull(url);var address=java.net.URI.create(url.substring(5));
        assertEquals("127.0.0.1",address.getHost());assertTrue(address.getPath().matches("/aura_original_compensation_[a-z0-9_]+"));
        return new DriverManagerDataSource(url,System.getenv("TEST_DATABASE_USERNAME"),System.getenv("TEST_DATABASE_PASSWORD"));
    }
    static LocalStorageProvider provider(Path root) {
        var properties=new StorageProperties();properties.getLocal().setBasePath(root.toString());return new LocalStorageProvider(properties);
    }
    static Ownership ownership() throws Exception {
        return new Ownership(TENANT,"owned-journal-installation","requests",UniqueIdGenerator.generate(),"test.generated-original.v1","control",
                "sha256:"+HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(BYTES)),BYTES.length);
    }
    Ticket ticket(Ownership purpose) {
        return new Ticket(purpose,state.currentOwner(),UniqueIdGenerator.generate(),"local",storage.compensationNamespaceIdentity().orElseThrow());
    }
    Ticket aborted() throws Exception {
        Ownership purpose=ownership();
        return producer.execute(status->{var ticket=ticket(purpose);state.reserve(ticket);upload(storage,ticket);status.setRollbackOnly();return ticket;});
    }
    static void upload(StorageProvider provider,Ticket ticket) {
        provider.upload(ticket.key(),new ByteArrayInputStream(BYTES),BYTES.length,"application/json");
    }
    QualifiedStorage qualified(StorageProvider provider) {
        return new QualifiedStorage() {
            public boolean matches(Ticket ticket){return provider.type().getCode().equals(ticket.storageType()) && provider.compensationNamespaceIdentity().filter(ticket.namespace()::equals).isPresent();}
            public void reclaim(Ticket ticket){assertTrue(matches(ticket));provider.deleteCompensatedOriginal(ticket.key(),ticket.namespace());}
        };
    }
    InstalledOriginalCompensationState fresh(){return mapperState(source,new DataSourceTransactionManager(source));}
    void insertFile(Ticket ticket,String filePid,boolean retained) {
        jdbc.update("INSERT INTO public.ab_file (id,pid,tenant_id,file_name,original_name,file_size,mime_type,storage_type,local_path,created_by,status,retention_locked) "
                +"VALUES (?,?,?,?,?,?,?,?,?,0,'success',?)",com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),
                filePid,TENANT,ticket.key(),"output.json",BYTES.length,"application/json","local",root.resolve(ticket.key()).toString(),retained);
    }
    Relation attach(Ticket ticket) {
        var relation=new Relation("artifacts",UniqueIdGenerator.generate(),"original");state.attach(ticket,relation);
        jdbc.update("INSERT INTO public.ab_file_relation (id,tenant_id,file_id,entity_type,entity_id,field_name,relation_type) "
                +"SELECT ?,tenant_id,id::text,?,?,?,'attachment' FROM public.ab_file WHERE tenant_id=? AND pid=?",UUID.randomUUID().toString(),relation.model(),relation.recordPid(),relation.field(),TENANT,ticket.filePid());return relation;
    }
    @Test void independentlyCommittedReservationSurvivesProducerRollbackAndServiceRecreation() throws Exception {
        Ticket ticket=aborted();assertTrue(storage.exists(ticket.key()));assertTrue(fresh().pending(null,100).contains(ticket));
        var outcome=fresh().reconcile(ticket,qualified(provider(root)));assertEquals("reclaimed",outcome.state());assertFalse(storage.exists(ticket.key()));
        assertEquals("reclaimed",jdbc.queryForObject("SELECT state FROM public.ab_installed_original_compensation WHERE file_pid=?",String.class,ticket.filePid()));
    }
    @Test void sharedOriginalRetainsAllThreeDurableRelationWitnessesAfterCommit() throws Exception {
        Ownership purpose=ownership();
        Ticket ticket=producer.execute(status->{var current=ticket(purpose);state.reserve(current);upload(storage,current);insertFile(current,current.filePid(),true);
            for(int i=0;i<3;i++)attach(current);return current;});
        assertEquals(3,jdbc.queryForObject("SELECT jsonb_array_length(relation_witnesses) FROM public.ab_installed_original_compensation WHERE file_pid=?",Integer.class,ticket.filePid()));
        var outcome=fresh().reconcile(ticket,qualified(provider(root)));
        assertEquals("retained",outcome.state());assertTrue(storage.exists(ticket.key()));
    }
    @Test void missingMiddleSharedRelationRequiresReviewAndNeverDeletesTheCommittedOriginal() throws Exception {
        Ownership purpose=ownership();var witnesses=new ArrayList<Relation>();
        Ticket ticket=producer.execute(status->{var current=ticket(purpose);state.reserve(current);upload(storage,current);insertFile(current,current.filePid(),true);
            for(int i=0;i<3;i++)witnesses.add(attach(current));return current;});
        jdbc.update("DELETE FROM public.ab_file_relation WHERE tenant_id=? AND entity_id=?",TENANT,witnesses.get(1).recordPid());
        var outcome=fresh().reconcile(ticket,qualified(provider(root)));
        assertEquals("review",outcome.state());assertEquals("committed-witness-mismatch",outcome.result());assertTrue(storage.exists(ticket.key()));
    }
    @Test void rolledBackSharedOriginalReclaimsOnePhysicalObjectAfterAllRelationsDisappear() throws Exception {
        Ownership purpose=ownership();
        Ticket ticket=producer.execute(status->{var current=ticket(purpose);state.reserve(current);upload(storage,current);insertFile(current,current.filePid(),true);
            for(int i=0;i<3;i++)attach(current);status.setRollbackOnly();return current;});
        assertEquals(3,jdbc.queryForObject("SELECT jsonb_array_length(relation_witnesses) FROM public.ab_installed_original_compensation WHERE file_pid=?",Integer.class,ticket.filePid()));
        assertEquals(0,jdbc.queryForObject("SELECT count(*) FROM public.ab_file WHERE tenant_id=? AND pid=?",Integer.class,TENANT,ticket.filePid()));
        var outcome=fresh().reconcile(ticket,qualified(provider(root)));
        assertEquals("reclaimed",outcome.state());assertFalse(storage.exists(ticket.key()));
    }
    @Test void duplicateSharedWitnessCannotReplaceOrDuplicateTheFirstRelation() throws Exception {
        Ownership purpose=ownership();
        Ticket ticket=producer.execute(status->{var current=ticket(purpose);state.reserve(current);upload(storage,current);insertFile(current,current.filePid(),true);
            var witness=attach(current);assertThrows(SecurityException.class,()->state.attach(current,witness));return current;});
        assertEquals(1,jdbc.queryForObject("SELECT jsonb_array_length(relation_witnesses) FROM public.ab_installed_original_compensation WHERE file_pid=?",Integer.class,ticket.filePid()));
        assertEquals("retained",fresh().reconcile(ticket,qualified(provider(root))).state());
    }
    @Test void rootRollbackAfterFileAndRelationWorkRemovesRowsAndReclaimsOnlyItsOriginal() throws Exception {
        Ownership purpose=ownership();
        var witness=new java.util.concurrent.atomic.AtomicReference<Relation>();
        Ticket ticket=producer.execute(status->{var current=ticket(purpose);state.reserve(current);upload(storage,current);
            insertFile(current,current.filePid(),true);witness.set(attach(current));status.setRollbackOnly();return current;});
        assertEquals(0,jdbc.queryForObject("SELECT count(*) FROM public.ab_file WHERE pid=?",Integer.class,ticket.filePid()));
        assertEquals(0,jdbc.queryForObject("SELECT count(*) FROM public.ab_file_relation WHERE tenant_id=? AND entity_type=? AND entity_id=? AND field_name=?",Integer.class,TENANT,witness.get().model(),witness.get().recordPid(),witness.get().field()));
        assertEquals("reclaimed",new InstalledOriginalCompensation(null,fresh(),storage).reconcile(ticket).state());assertFalse(storage.exists(ticket.key()));
    }
    @Test void completionHooksRecoverOnFreshTransactionsBeforeProducerResourceCleanup() throws Exception {
        for(boolean commit:List.of(false,true)) {
            Ownership purpose=ownership();var completed=new java.util.concurrent.atomic.AtomicReference<InstalledOriginalCompensationState.Outcome>();
            Ticket ticket=producer.execute(status->{var current=ticket(purpose);state.reserve(current);upload(storage,current);
                insertFile(current,current.filePid(),true);attach(current);
                org.springframework.transaction.support.TransactionSynchronizationManager.registerSynchronization(
                    new org.springframework.transaction.support.TransactionSynchronization(){@Override public void afterCompletion(int result){
                        completed.set(new InstalledOriginalCompensation(null,state,storage).reconcile(current));
                    }});
                if(!commit)status.setRollbackOnly();return current;
            });
            assertNotNull(completed.get());assertEquals(commit?"retained":"reclaimed",completed.get().state());assertEquals(commit,storage.exists(ticket.key()));
        }
    }
    @Test void committedFileAndExactRelationAreRetained() throws Exception {
        Ownership purpose=ownership();
        Ticket ticket=producer.execute(status->{var current=ticket(purpose);state.reserve(current);upload(storage,current);insertFile(current,current.filePid(),true);attach(current);return current;});
        assertEquals("retained",fresh().reconcile(ticket,qualified(storage)).state());assertArrayEquals(BYTES,Files.readAllBytes(root.resolve(ticket.key())));
        assertEquals("terminal",fresh().reconcile(ticket,qualified(storage)).result());
    }
    @Test void activeOwnerIsProtectedUntilItsPhysicalTransactionEnds() throws Exception {
        Ownership purpose=ownership();
        Ticket ticket=producer.execute(status->{var current=ticket(purpose);state.reserve(current);upload(storage,current);
            assertEquals("transaction-active",fresh().reconcile(current,qualified(storage)).result());assertTrue(storage.exists(current.key()));
            assertEquals(current.owner(),state.currentOwner());
            var config=new Configuration(new Environment("owned-original-file-mapper",new SpringManagedTransactionFactory(),source));config.addMapper(FileMapper.class);
            var files=new SqlSessionTemplate(new SqlSessionFactoryBuilder().build(config)).getMapper(FileMapper.class);
            assertEquals(files.currentOriginalStorageConnectionIdentity(),state.currentConnectionIdentity());
            assertEquals(current.owner().xid(),files.currentPhysicalTransactionIdentity());
            status.setRollbackOnly();return current;});
        assertEquals("reclaimed",fresh().reconcile(ticket,qualified(storage)).state());
    }
    @Test void committedMissingWitnessIsReviewedAndNeverDeleted() throws Exception {
        Ownership purpose=ownership();
        Ticket ticket=producer.execute(status->{var current=ticket(purpose);state.reserve(current);upload(storage,current);return current;});
        assertEquals("committed-witness-mismatch",fresh().reconcile(ticket,qualified(storage)).result());assertTrue(storage.exists(ticket.key()));
    }
    @Test void abortedKeyReferencedByAFileIsNeverDeleted() throws Exception {
        Ticket ticket=aborted();insertFile(ticket,UniqueIdGenerator.generate(),false);
        assertEquals("aborted-file-reference-present",fresh().reconcile(ticket,qualified(storage)).result());assertTrue(storage.exists(ticket.key()));
    }
    @Test void replacingTheStorageDirectoryCannotRedirectCleanup() throws Exception {
        Ticket ticket=aborted();Path retained=root.resolveSibling(root.getFileName()+"-retained");Files.move(root,retained);Files.createDirectory(root);
        assertEquals("resource-identity-mismatch",fresh().reconcile(ticket,qualified(storage)).result());
        assertArrayEquals(BYTES,Files.readAllBytes(retained.resolve(ticket.key())));assertFalse(Files.exists(root.resolve(ticket.key())));
    }
    @Test void cleanupUnlinksOnlyTheOwnedKeyAndNeverAFollowedSymbolicLink() throws Exception {
        Ticket ticket=aborted();Path protectedFile=root.resolve("protected-original.json");Files.write(protectedFile,BYTES);
        Files.delete(root.resolve(ticket.key()));Files.createSymbolicLink(root.resolve(ticket.key()),protectedFile);
        assertEquals("reclaimed",fresh().reconcile(ticket,qualified(storage)).state());assertArrayEquals(BYTES,Files.readAllBytes(protectedFile));
        assertFalse(Files.exists(root.resolve(ticket.key()),LinkOption.NOFOLLOW_LINKS));
    }
    @Test void providerFailureRemainsDurableAndLaterExplicitRecoveryCanFinish() throws Exception {
        Ticket ticket=aborted();QualifiedStorage real=qualified(storage);
        var failed=new QualifiedStorage(){public boolean matches(Ticket t){return real.matches(t);}public void reclaim(Ticket t){throw new UncheckedIOException(new IOException("owned injected deletion failure"));}};
        assertEquals("storage-cleanup-failed",fresh().reconcile(ticket,failed).result());assertTrue(storage.exists(ticket.key()));assertTrue(fresh().pending(null,100).contains(ticket));
        assertEquals("reclaimed",fresh().reconcile(ticket,real).state());assertFalse(storage.exists(ticket.key()));
    }
    @Test void aProviderCannotAcknowledgeCleanupWithoutRemovingTheOwnedObject() throws Exception {
        Ticket ticket=aborted();var properties=new StorageProperties();properties.getLocal().setBasePath(root.toString());
        var broken=new LocalStorageProvider(properties){@Override public void deleteCompensatedOriginal(String key,String namespace){ /* Inject external early-success behavior. */ }};
        var recovery=new InstalledOriginalCompensation(null,fresh(),broken);
        assertEquals("storage-cleanup-failed",recovery.reconcile(ticket).result());assertTrue(storage.exists(ticket.key()));
        assertEquals("reclaimed",new InstalledOriginalCompensation(null,fresh(),storage).reconcile(ticket).state());assertFalse(storage.exists(ticket.key()));
    }
    @Test void unknownFutureTransactionIdentityIsPreservedWithoutDeletion() throws Exception {
        Ticket original=aborted();String future=jdbc.queryForObject("SELECT (pg_snapshot_xmax(pg_current_snapshot())::text::numeric+1000000)::text",String.class);
        jdbc.update("UPDATE public.ab_installed_original_compensation SET owner_xid=?::xid8 WHERE file_pid=?",future,original.filePid());
        var altered=new Ticket(original.ownership(),new OwnerTransaction(future,original.owner().cluster(),original.owner().databaseOid()),original.filePid(),original.storageType(),original.namespace());
        assertEquals("transaction-unknown",fresh().reconcile(altered,qualified(storage)).result());assertTrue(storage.exists(original.key()));
    }
    @Test void restoredForeignDatabaseIdentityIsReviewedBeforeTransactionLookup() throws Exception {
        Ticket original=aborted();String foreign=original.owner().cluster().equals("1")?"2":"1";
        jdbc.update("UPDATE public.ab_installed_original_compensation SET cluster_id=? WHERE file_pid=?",foreign,original.filePid());
        var altered=new Ticket(original.ownership(),new OwnerTransaction(original.owner().xid(),foreign,original.owner().databaseOid()),original.filePid(),original.storageType(),original.namespace());
        assertEquals("resource-identity-mismatch",fresh().reconcile(altered,qualified(storage)).result());assertTrue(storage.exists(original.key()));
    }
    @Test void concurrentRecoverySkipsTheExactLockedReservation() throws Exception {
        Ticket ticket=aborted();var entered=new CountDownLatch(1);var release=new CountDownLatch(1);var deletes=new AtomicInteger();var executor=Executors.newSingleThreadExecutor();
        try {
            QualifiedStorage real=qualified(storage);var blocking=new QualifiedStorage(){public boolean matches(Ticket t){return real.matches(t);}public void reclaim(Ticket t){
                entered.countDown();try{if(!release.await(5,TimeUnit.SECONDS))throw new IllegalStateException("owned recovery release missing");}catch(InterruptedException e){Thread.currentThread().interrupt();throw new IllegalStateException(e);}deletes.incrementAndGet();real.reclaim(t);}};
            var first=executor.submit(()->fresh().reconcile(ticket,blocking));assertTrue(entered.await(5,TimeUnit.SECONDS));
            assertEquals("busy-or-missing",fresh().reconcile(ticket,qualified(storage)).result());assertTrue(storage.exists(ticket.key()));
            release.countDown();assertEquals("reclaimed",first.get(5,TimeUnit.SECONDS).state());assertEquals(1,deletes.get());assertFalse(storage.exists(ticket.key()));
        } finally {release.countDown();executor.shutdownNow();assertTrue(executor.awaitTermination(5,TimeUnit.SECONDS));}
    }
    @Test void explicitMaintenanceBatchIsBoundedAndReturnsItsExactCursor() throws Exception {
        Ticket ticket=aborted();char[] cursor=ticket.filePid().toCharArray();String alphabet="0123456789ABCDEFGHJKMNPQRSTVWXYZ";
        for(int i=cursor.length-1;i>=0;i--){int position=alphabet.indexOf(cursor[i]);if(position>0){cursor[i]=alphabet.charAt(position-1);break;}cursor[i]='Z';}
        var batch=new InstalledOriginalCompensation(null,fresh(),storage).reconcilePending(new String(cursor),1);
        assertEquals(1,batch.outcomes().size());assertEquals(ticket.filePid(),batch.outcomes().getFirst().filePid());
        assertEquals("reclaimed",batch.outcomes().getFirst().state());assertEquals(ticket.filePid(),batch.nextCursor());assertFalse(storage.exists(ticket.key()));
    }
    @Test void callerTicketCannotChangeThePersistedOwnerOrEscapeTheBatchBound() throws Exception {
        Ticket original=aborted();var forged=new Ticket(original.ownership(),new OwnerTransaction("1",original.owner().cluster(),original.owner().databaseOid()),original.filePid(),original.storageType(),original.namespace());
        assertThrows(SecurityException.class,()->fresh().reconcile(forged,qualified(storage)));assertTrue(storage.exists(original.key()));
        assertThrows(IllegalArgumentException.class,()->fresh().pending(null,101));assertThrows(IllegalArgumentException.class,()->fresh().pending("../foreign",1));
        assertEquals("reclaimed",fresh().reconcile(original,qualified(storage)).state());
    }
    @Test void abruptJvmExitBeforeCommitLosesNoReservationAndReclaimsTheOriginal() throws Exception {crash("rollback");}
    @Test void abruptJvmExitAfterCommitRetainsTheOriginalWithoutCompletionHooks() throws Exception {crash("commit");}
    @Test void abruptJvmExitDuringStorageLeavesARecoverablePartialOriginal() throws Exception {crash("partial");}
    void crash(String mode) throws Exception {
        boolean commit="commit".equals(mode);
        Path receipt=root.resolve("crash-ticket.json"),log=root.resolve("child.log");
        var child=new ProcessBuilder(Path.of(System.getProperty("java.home"),"bin","java").toString(),"-Xms32m","-Xmx128m","-Djacoco-agent.destfile="+root.resolve("child-coverage.exec"),"-Djacoco-agent.append=false","-cp",classpath(),
                CrashProducer.class.getName(),root.toString(),receipt.toString(),mode).redirectErrorStream(true).redirectOutput(log.toFile()).start();
        try {assertTrue(child.waitFor(20,TimeUnit.SECONDS));assertEquals(17,child.exitValue(),"Owned crash child must halt at its declared point; inspect retained child.log");}
        finally {if(child.isAlive()){child.destroyForcibly();assertTrue(child.waitFor(5,TimeUnit.SECONDS));}}
        Ticket ticket=new ObjectMapper().readValue(receipt.toFile(),Ticket.class);assertTrue(storage.exists(ticket.key()));
        if("partial".equals(mode))assertEquals(1,Files.size(root.resolve(ticket.key())));
        long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);String transaction;
        do {transaction=jdbc.queryForObject("SELECT pg_xact_status(?::xid8)",String.class,ticket.owner().xid());
            if(!"in progress".equals(transaction))break;Thread.sleep(10);
        }while(System.nanoTime()<deadline);
        assertEquals(commit?"committed":"aborted",transaction,"Observe the crashed producer's exact physical transaction before recovery");
        var outcome=fresh().reconcile(ticket,qualified(provider(root)));assertEquals(commit?"retained":"reclaimed",outcome.state());assertEquals(commit,storage.exists(ticket.key()));
    }
    static String classpath() throws Exception {
        var paths=new LinkedHashSet<>(Arrays.asList(System.getProperty("java.class.path").split(File.pathSeparator)));
        for(ClassLoader loader=InstalledOriginalCompensationPostgresIT.class.getClassLoader();loader!=null;loader=loader.getParent())
            if(loader instanceof URLClassLoader urls)for(var url:urls.getURLs())if("file".equals(url.getProtocol()))paths.add(Path.of(url.toURI()).toString());
        return String.join(File.pathSeparator,paths);
    }
    /** Deliberately un-packaged process; halt skips finally, Spring callbacks and JVM shutdown hooks. */
    public static class CrashProducer {
        public static void main(String[] args) throws Exception {
            var fixture=new InstalledOriginalCompensationPostgresIT();fixture.source=database();fixture.jdbc=new JdbcTemplate(fixture.source);
            fixture.manager=new DataSourceTransactionManager(fixture.source);fixture.state=mapperState(fixture.source,fixture.manager);
            fixture.root=Path.of(args[0]);fixture.storage=provider(fixture.root);
            var definition=new org.springframework.transaction.support.DefaultTransactionDefinition();definition.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
            var transaction=fixture.manager.getTransaction(definition);var ticket=fixture.ticket(ownership());fixture.state.reserve(ticket);
            new ObjectMapper().writeValue(Path.of(args[1]).toFile(),ticket);
            if("partial".equals(args[2])) {
                fixture.storage.upload(ticket.key(),new InputStream(){boolean sent;
                    public int read(){throw new UnsupportedOperationException("Bounded block reads required");}
                    public int read(byte[] bytes,int offset,int length){if(sent){Runtime.getRuntime().halt(17);return -1;}bytes[offset]='{';sent=true;return 1;}
                },BYTES.length,"application/json");
                throw new AssertionError("Owned partial storage must halt before returning");
            }
            upload(fixture.storage,ticket);
            if("commit".equals(args[2])){fixture.insertFile(ticket,ticket.filePid(),true);fixture.attach(ticket);fixture.manager.commit(transaction);}
            Runtime.getRuntime().halt(17);
        }
    }
}
