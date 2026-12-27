package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.service.UserPermissionService;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;

@EnabledIfEnvironmentVariable(
        named = "REPORT_RUNTIME_TEST_URL",
        matches = "jdbc:postgresql://localhost:[0-9]+/rpt_[a-z0-9_]+")
class RunLedgerPostgresTest {
    private final String schema = "rt_" + UUID.randomUUID().toString().replace("-", "");
    private final String url = System.getenv("REPORT_RUNTIME_TEST_URL");
    private final UUID id = UUID.randomUUID();
    private final Ticket key = new Ticket(1, id);
    private JdbcTemplate db, admin;
    private RuntimeWorker first, second;

    @BeforeEach
    void prepare() throws Exception {
        admin = new JdbcTemplate(new DriverManagerDataSource(url));
        admin.execute("create schema " + schema);
        var ds = new DriverManagerDataSource(url + "?currentSchema=" + schema);
        db = new JdbcTemplate(ds);
        try (var input =
                getClass()
                        .getResourceAsStream(
                                "/db/migration/core/V20261217130000__report_runtime.sql")) {
            db.execute(new String(input.readAllBytes(), StandardCharsets.UTF_8));
        }
        try (var input =
                getClass()
                        .getResourceAsStream(
                                "/db/migration/core/V20261218141000__report_calendar.sql")) {
            db.execute(new String(input.readAllBytes(), StandardCharsets.UTF_8));
        }
        try (var input =
                getClass()
                        .getResourceAsStream(
                                "/db/migration/core/V20261218143000__report_delivery.sql")) {
            db.execute(new String(input.readAllBytes(), StandardCharsets.UTF_8));
        }
        try (var input =
                getClass()
                        .getResourceAsStream(
                                "/db/migration/core/V20261218145000__report_reuse.sql")) {
            db.execute(new String(input.readAllBytes(), StandardCharsets.UTF_8));
        }
        try (var sql =
                getClass()
                        .getResourceAsStream(
                                "/db/migration/core/V20261218162000__report_schedule_dependencies.sql")) {
            db.execute(new String(sql.readAllBytes(), StandardCharsets.UTF_8));
        }
        db.update(
                "insert into"
                    + " ab_report_run(tenant_id,member_id,user_id,env_id,id,report_pid,revision,request_key,fingerprint,scope_hash,request_body,expires_at)"
                    + " values(1,1,1,0,?,'test',1,'k','f','s','e',now()+interval '1 day')",
                id);
        db.update(
                "insert into ab_report_job(tenant_id,id,run_id,format,request_key)"
                        + " values(1,?,?,'pdf','base')",
                id,
                id);
        try (var input = getClass().getResourceAsStream(
                "/db/migration/core/V20261228020000__report_conditions.sql")) {
            db.execute(new String(input.readAllBytes(), StandardCharsets.UTF_8));
        }
        first =
                new RuntimeWorker(
                        db,
                        new TransactionTemplate(new DataSourceTransactionManager(ds)),
                        null,
                        null,
                        null,
                        null,
                        null);
        second =
                new RuntimeWorker(
                        db,
                        new TransactionTemplate(new DataSourceTransactionManager(ds)),
                        null,
                        null,
                        null,
                        null,
                        null);
    }

    @Test
    void manifestOnlyPrunesDeliveredFilesAndRejectsChangedCandidates() {
        db.update("""
                insert into ab_report_subscription(tenant_id,member_id,user_id,env_id,id,report_pid,request_key,
                fingerprint,revision,scope_hash,request_body,format,zone_id,cron,next_at,keep_files,channel)
                values(1,1,1,0,?,'test','s','f',1,'s','e','pdf','UTC','0 0 8 * * *',now(),1,'INBOX')
                """, id);
        db.update("""
                insert into ab_report_job(tenant_id,id,run_id,format,request_key,subscription_id,scheduled_at,state,
                finished_at,delivered_at,byte_count,artifact,checksum)
                select 1,gen_random_uuid(),?,'pdf',i::text,?,now()-i*interval '1 hour','SUCCEEDED',
                now(),now(),120,'payload',i::text from generate_series(1,4) i
                """,id,id);
        var service = new ReportRetention(db,24,7,100,false);
        var firstList = service.prune(1,0,null);
        assertEquals(3,firstList.files().size());
        assertTrue(service.prune(1,1,null).files().isEmpty());
        db.update("update ab_report_subscription set keep_files=3");
        assertThrows(Problem.class,()->service.prune(1,0,firstList.token()));
        var next=service.prune(1,0,null);
        assertEquals(1,next.files().size());
        assertTrue(service.prune(1,0,next.token()).applied());
        assertEquals(3,db.queryForObject("select count(artifact) from ab_report_job",Integer.class));
        assertTrue(service.prune(1,0,null).files().isEmpty());
    }

    @Test
    void compactGrantStampIncludesContentAndIgnoresForeignRows() {
        db.execute("""
                create table ab_tenant(id bigint,deleted_flag boolean,status text);
                create table ab_user(id bigint,deleted_flag boolean,security_version int,
                 is_enabled boolean,is_account_non_expired boolean,is_account_non_locked boolean);
                create table ab_tenant_member(tenant_id bigint,id bigint,user_id bigint,
                 employee_id bigint,permissions text,updated_at int,deleted_flag boolean,status text);
                create table ab_user_role(tenant_id bigint,member_id bigint,role_id bigint,
                 updated_at int,deleted_flag boolean,status text,effective_date date,expiry_date date);
                create table ab_role(tenant_id bigint,id bigint,updated_at int,status text,
                 scope_type text,scope_content text,deleted_flag boolean);
                create table ab_role_permission(tenant_id bigint,id bigint,role_id bigint,
                 conditions text,deleted_flag boolean,effective_date date,expiry_date date);
                create table ab_role_data_scope(tenant_id bigint,id bigint,role_id bigint);
                create table ab_team_member(tenant_id bigint,id bigint,user_id bigint);
                create table ab_field_mask_config(tenant_id bigint,id bigint);
                create table ab_data_permission_policy(tenant_id bigint,id bigint);
                create table ab_data_permission_role_binding(tenant_id bigint,id bigint);
                insert into ab_tenant values (1,false,'active');
                insert into ab_user values (1,false,1,true,true,true);
                insert into ab_tenant_member values (1,1,1,1,'p',1,false,'active');
                insert into ab_user_role values (1,1,3,1,false,'active',null,null);
                insert into ab_role values (1,3,1,'active','scope','value',false);
                insert into ab_role_permission select 1,i,3,'original',false,null,null
                 from generate_series(1,1000) i;
                """);
        java.util.function.Supplier<String> stamp =
                () -> db.queryForObject(RunSecurity.POLICY, String.class, 1L, 1L, 1L);
        String original = stamp.get();
        assertFalse(original.contains("original"));
        assertTrue(original.length() < 1024);
        db.update("insert into ab_role_permission values (2,1001,3,'other',false,null,null)");
        assertEquals(original, stamp.get());
        db.update("update ab_role_permission set conditions='changed' where id=999");
        assertNotEquals(original, stamp.get());
        db.update("update ab_role_permission set conditions='original' where id=999");
        assertEquals(original, stamp.get());
        db.update("update ab_role_permission set expiry_date=current_date-1 where id=999");
        assertNotEquals(original, stamp.get());
    }

    @Test
    void exportDoesNotBlockClaimDuringPolicyReadAndRejectsRevocationBeforeAdmission() {
        var security = org.mockito.Mockito.mock(RunSecurity.class);
        var ledger = new RunLedger(db, security);
        var actor = new MetaContext.Snapshot(1L, 1L, "actor", "user", Set.of(), 1L, null, null, null);
        var command = new Command("test", 1, Map.of(), null, null);
        var input = new Envelope(actor, command, "pdf", Map.of(), "stamp");
        db.update("update ab_report_job set state='SUCCEEDED'");
        db.update("update ab_report_run set checkpoint='sealed',digest=?", hash("plan"));
        org.mockito.Mockito.when(security.open(1L, id, "input", "e")).thenReturn("body");
        org.mockito.Mockito.when(security.parse("body", Envelope.class)).thenReturn(input);
        org.mockito.Mockito.when(security.sourceStamp(1L, input.codes())).thenReturn("stamp");
        org.mockito.Mockito.when(security.scope(command, true, false)).thenAnswer(invocation -> {
            // Use a distinct physical connection outside the admission transaction.
            try (var c = java.sql.DriverManager.getConnection(url);
                    var stmt = c.createStatement();
                    var row = stmt.executeQuery("select pg_try_advisory_xact_lock(" + (1L ^ 0x525054L) + ")")) {
                assertTrue(row.next() && row.getBoolean(1));
            }
            return "s";
        });
        org.mockito.Mockito.when(security.open(1L, id, "plan", "sealed")).thenReturn("plan");
        org.mockito.Mockito.when(security.parse("plan", Seal.class)).thenAnswer(invocation -> {
            db.update("update ab_report_run set revoked=true");
            return new Seal(null, List.of("xlsx"), null, null, null, false);
        });
        var tx = new TransactionTemplate(new DataSourceTransactionManager(db.getDataSource()));
        MetaContext.runWithSnapshot(actor, () -> {
            assertEquals(410, assertThrows(Problem.class,
                    () -> tx.execute(s -> ledger.export(id, "xlsx", "sample"))).status);
            assertEquals(1, db.queryForObject("select count(*) from ab_report_job", Integer.class));
        });
    }

    @Test
    void pointReadsUseBoundedPrimaryKeysWithGenericPlans() {
        db.update("""
                insert into ab_report_run(tenant_id,member_id,user_id,env_id,id,report_pid,revision,
                 request_key,fingerprint,scope_hash,request_body,expires_at)
                select 1,1,1,0,gen_random_uuid(),'test',1,'key'||i,'f','s','e',now()+interval '1 day'
                from generate_series(1,2500) i
                """);
        db.update("""
                insert into ab_report_job(tenant_id,id,run_id,format,request_key)
                select 1,id,id,'pdf','base' from ab_report_run where id<>?
                """, id);
        db.execute("analyze ab_report_run");
        db.execute("analyze ab_report_job");
        db.execute((org.springframework.jdbc.core.ConnectionCallback<Void>) connection -> {
            try (var statement = connection.createStatement()) {
                statement.execute("set plan_cache_mode=force_generic_plan");
                String sql = RunLedger.DOWNLOAD;
                for (int i = 1; i <= 5; i++) sql = sql.replaceFirst("[?]", "@" + i);
                statement.execute("prepare point_read(bigint,bigint,bigint,bigint,uuid) as "
                        + sql.replace('@', '$'));
                try (var rows = statement.executeQuery("explain (analyze,buffers,format json)"
                        + " execute point_read(1,1,1,0,'" + id + "')")) {
                    assertTrue(rows.next());
                    var plan = new com.fasterxml.jackson.databind.ObjectMapper()
                            .readTree(rows.getString(1)).get(0).get("Plan");
                    assertEquals(1, plan.get("Actual Rows").asInt());
                    assertTrue(plan.get("Shared Hit Blocks").asInt()
                            + plan.get("Shared Read Blocks").asInt() < 100, plan::toString);
                } catch (java.io.IOException invalid) {
                    throw new AssertionError(invalid);
                }
            }
            return null;
        });
    }

    @Test
    void pointReadsRespectRunOwnershipAndTenantBoundaries() {
        var ledger = new RunLedger(db, null);
        var actor = new MetaContext.Snapshot(1L, 1L, "actor", "user", Set.of(), 1L, null, null, null);
        MetaContext.runWithSnapshot(actor, () -> {
            assertEquals(id, ledger.status(id).jobId());
            for (String column : List.of("member_id", "user_id", "env_id")) {
                db.update("update ab_report_run set " + column + "=" + column + "+1");
                assertEquals(404, assertThrows(Problem.class, () -> ledger.status(id)).status);
                db.update("update ab_report_run set " + column + "=" + column + "-1");
            }
            assertEquals(id, ledger.status(id).runId());
        });
    }

    @Test
    void downloadTimesAreNumericAndLocaleIndependent() {
        var timing = DownloadTiming.measure(0, 1200000, 1201000, 1203000, 1206000, 1210000);
        assertEquals(
                "authorize;dur=1.200, connection;dur=0.001, query;dur=0.002, verify;dur=0.003,"
                    + " recheck;dur=0.004",
                timing.header());
    }

    @Test
    void downloadRechecksScopeWithoutReopeningTheEnvelope() {
        db.execute("create table ab_report(tenant_id bigint,pid text,version integer,deleted_flag boolean,dsl jsonb)");
        var security = org.mockito.Mockito.mock(RunSecurity.class);
        var ledger = new RunLedger(db, security);
        var actor =
                new MetaContext.Snapshot(1L, 1L, "actor", "user", Set.of(), 1L, null, null, null);
        var command = new Command("test", 1, Map.of(), null, null);
        var input = new Envelope(actor, command, "pdf", Map.of(), "stamp");
        var bytes = "synthetic artifact".getBytes(StandardCharsets.UTF_8);
        db.update(
                "update ab_report_job set"
                    + " state='SUCCEEDED',artifact='encrypted',checksum=?,byte_count=?,finished_at=now()",
                hash(bytes),
                bytes.length);
        org.mockito.Mockito.when(security.open(1L, id, "input", "e")).thenReturn("body");
        org.mockito.Mockito.when(security.parse("body", Envelope.class)).thenReturn(input);
        org.mockito.Mockito.when(security.sourceStamp(1L, input.codes())).thenReturn("stamp");
        org.mockito.Mockito.when(security.scope(command, true, false))
                .thenReturn("s", "s", "s", "changed");
        org.mockito.Mockito.when(security.open(1L, id, "pdf", "encrypted"))
                .thenReturn(Base64.getEncoder().encodeToString(bytes));
        MetaContext.runWithSnapshot(
                actor,
                () -> {
                    var file = ledger.download(id);
                    assertArrayEquals(bytes, file.bytes());
                    assertTrue(file.timing().query() >= 0);
                    org.mockito.Mockito.verify(security).open(1L, id, "input", "e");
                    assertEquals(
                            403, assertThrows(Problem.class, () -> ledger.download(id)).status);
                    org.mockito.Mockito.verify(security, org.mockito.Mockito.times(4))
                            .scope(command, true, false);
                });
    }

    @Test
    void corruptionAndMidReadRevocationNeverReturnBytes() {
        var security = org.mockito.Mockito.mock(RunSecurity.class);
        var ledger = new RunLedger(db, security);
        var actor =
                new MetaContext.Snapshot(1L, 1L, "actor", "user", Set.of(), 1L, null, null, null);
        var command = new Command("test", 1, Map.of(), null, null);
        var input = new Envelope(actor, command, "pdf", Map.of(), "stamp");
        db.update(
                "update ab_report_job set"
                    + " state='SUCCEEDED',artifact='encrypted',checksum=?,byte_count=1,finished_at=now()",
                hash(new byte[] {1}));
        org.mockito.Mockito.when(security.open(1L, id, "input", "e")).thenReturn("body");
        org.mockito.Mockito.when(security.parse("body", Envelope.class)).thenReturn(input);
        org.mockito.Mockito.when(security.sourceStamp(1L, input.codes())).thenReturn("stamp");
        org.mockito.Mockito.when(security.scope(command, true, false)).thenReturn("s");
        org.mockito.Mockito.when(security.open(1L, id, "pdf", "encrypted"))
                .thenReturn("Ag==")
                .thenAnswer(
                        invocation -> {
                            db.update("update ab_report_run set revoked=true");
                            return "AQ==";
                        });
        MetaContext.runWithSnapshot(
                actor,
                () -> {
                    assertEquals(
                            "INTEGRITY",
                            assertThrows(Problem.class, () -> ledger.download(id)).getMessage());
                    assertEquals(
                            "EXPIRED",
                            assertThrows(Problem.class, () -> ledger.download(id)).getMessage());
                    assertEquals(
                            410, assertThrows(Problem.class, () -> ledger.download(id)).status);
                    org.mockito.Mockito.verify(security, org.mockito.Mockito.times(2))
                            .open(1L, id, "pdf", "encrypted");
                });
    }

    @Test
    void retentionIsScopedBoundedAndReentrant() {
        db.execute("create table ab_report_publication(tenant_id bigint,env_id bigint)");
        db.execute("create table ab_report_dataset_revision(tenant_id bigint,env_id bigint)");
        db.execute("insert into ab_report_publication values(1,0),(1,1),(2,0)");
        db.execute("insert into ab_report_dataset_revision values(2,0),(1,1)");
        db.update(
                "update ab_report_run set checkpoint='sealed',expires_at=now()-interval '1"
                    + " minute'");
        db.update("update ab_report_job set artifact='ciphertext',byte_count=39");
        db.update(
                "insert into ab_report_dispatch(tenant_id,job_id,channel) values(1,?,'EMAIL')", id);
        assertThrows(IllegalArgumentException.class, () -> new ReportRetention(db, 0, 7, 1, false));
        var trial = new ReportRetention(db, 24, 7, 1, true);
        var counts = trial.inventory(1, 0);
        assertEquals(1L, counts.get("publications"));
        assertEquals(0L, counts.get("datasets"));
        assertEquals(1L, counts.get("due"));
        assertEquals(1L, counts.get("receipts"));
        assertEquals("39", counts.get("due_bytes").toString());
        assertEquals(0L, trial.inventory(2, 0).get("files"));
        assertEquals(0L, trial.inventory(1, 1).get("jobs"));
        trial.expire();
        assertEquals(counts, trial.inventory(1, 0));
        var live = new ReportRetention(db, 24, 7, 1, false);
        live.expire();
        var after = live.inventory(1, 0);
        assertEquals(0L, after.get("seals"));
        assertEquals(0L, after.get("files"));
        assertEquals(1L, after.get("jobs"));
        assertEquals(
                "DENIED", db.queryForObject("select state from ab_report_dispatch", String.class));
        live.expire();
        assertEquals(after, live.inventory(1, 0));
        db.update("update ab_report_run set expires_at=now()-interval '8 days'");
        assertEquals(1L, live.inventory(1, 0).get("purge"));
        live.expire();
        live.expire();
        assertEquals(0L, live.inventory(1, 0).get("jobs"));
        assertEquals(
                0, db.queryForObject("select count(*) from ab_report_dispatch", Integer.class));
        assertEquals(
                3, db.queryForObject("select count(*) from ab_report_publication", Integer.class));
    }

    @Test
    void dueSchedulesCompeteWithAnExportBurstAndRecoverAfterWorkerLoss() {
        var crypto = new com.auraboot.framework.common.crypto.FieldEncryptionService();
        byte[] k = new byte[32];
        new java.security.SecureRandom().nextBytes(k);
        org.springframework.test.util.ReflectionTestUtils.setField(
                crypto, "base64Key", Base64.getEncoder().encodeToString(k));
        crypto.init();
        var sec =
                new RunSecurity(
                        db, null, crypto, new com.fasterxml.jackson.databind.ObjectMapper());
        var ledger = new RunLedger(db, sec);

        db.update(
                "insert into ab_report_job(tenant_id,id,run_id,format,request_key) select"
                    + " 1,gen_random_uuid(),?,'xlsx','burst'||i from generate_series(1,24)i",
                id);
        for (long tenant : List.of(1L, 1L, 2L)) {
            UUID sub = UUID.randomUUID();
            var actor =
                    new MetaContext.Snapshot(
                            tenant, 1L, "actor", "user", Set.of(), 1L, null, null, null);
            var envelope =
                    new Envelope(
                            actor,
                            new Command("test", 1, Map.of(), null, null),
                            "pdf",
                            Map.of(),
                            "stamp");
            db.update(
                    """
                insert into ab_report_subscription(tenant_id,member_id,user_id,env_id,id,report_pid,request_key,fingerprint,revision,scope_hash,request_body,format,zone_id,cron,next_at,channel)
                values(?,1,1,0,?,'test',?,'f',1,'s',?,'pdf','UTC','0 0 8 * * *',now()-interval '1 day','EMAIL')
                """,
                    tenant,
                    sub,
                    sub.toString(),
                    sec.protect(tenant, sub, "schedule", sec.encode(envelope)));
        }
        var tx = new TransactionTemplate(new DataSourceTransactionManager(db.getDataSource()));
        tx.executeWithoutResult(
                s -> {
                    assertTrue(ledger.tick());
                    assertTrue(ledger.tick());
                });
        assertEquals(
                List.of(1L, 2L),
                db.queryForList(
                        "select tenant_id from ab_report_job where subscription_id is not null"
                            + " order by tenant_id",
                        Long.class));
        var due = first.candidates(1);
        assertEquals(List.of(2L, 1L, 1L), due.stream().map(Ticket::tenant).toList());
        var export = first.claim(due.get(1));
        var sameTenant = second.claim(due.get(2));
        assertFalse(export.subscription());
        assertTrue(sameTenant.subscription());
        assertEquals(List.of(due.get(0)), second.candidates(0));
        var remote = second.claim(due.get(0));
        assertTrue(remote.subscription());
        second.publish(remote, "pdf", "ok", 1L);
        assertTrue(first.candidates(0).isEmpty());
        first.publish(export, "xlsx", "ok", 1L);
        assertEquals(1, second.candidates(0).size());
        db.update(
                "update ab_report_job set lease_until=now()-interval '1 second' where"
                    + " state='RUNNING'");
        var resumed = first.claim(due.get(2));
        assertThrows(Problem.class, () -> second.publish(sameTenant, "late", "bad", 1L));
        first.publish(resumed, "pdf", "ok", 1L);
        assertEquals(
                2,
                db.queryForObject(
                        "select count(distinct job_id) from ab_report_dispatch", Integer.class));
        assertEquals(
                0,
                db.queryForObject(
                        "select count(*) from ab_report_dispatch d join ab_report_job j on"
                            + " j.id=d.job_id where d.tenant_id<>j.tenant_id",
                        Integer.class));
    }

    @Test
    void restartWorkerBetweenClaimAndSeal() {
        var lease = first.claim(key);
        assertNotNull(lease);
        first.close();
        first = null;
        assertNull(second.claim(key));
        db.update("update ab_report_job set lease_until=now()-interval '1 second'");
        var resumed = second.claim(key);
        assertEquals(lease.fence() + 1, resumed.fence());
        second.publish(resumed, "recovered", "valid", 1L);
        assertEquals("SUCCEEDED", db.queryForObject("select state from ab_report_job", String.class));
        assertNull(second.claim(key));
    }

    @Test
    void dependencyIndexTracksNestedRebindDeleteAndRollback() throws Exception {
        db.execute("create table ab_report(tenant_id bigint,pid varchar(26),deleted_flag boolean,dsl jsonb)");
        db.update("insert into ab_report values(1,'a',false,?::jsonb)", """
                {"sheets":[{"source":{"kind":"shared","code":"q","version":1}},
                           {"source":{"kind":"shared","code":"q","version":1}}]}
                """);
        try (var resource = getClass().getResourceAsStream(
                "/db/migration/core/V20261226133000__report_source_index.sql")) {
            db.execute(new String(resource.readAllBytes(), StandardCharsets.UTF_8));
        }
        String refs = "select source_code||source_version from ab_report_source_ref where tenant_id=1";
        assertEquals(List.of("q1"), db.queryForList(refs, String.class));
        db.update("update ab_report set dsl=?::jsonb", """
                {"source":{"kind":"shared","code":"x","version":2}}
                """);
        db.update("insert into ab_report(tenant_id,pid,deleted_flag,dsl) select 2,pid,false,dsl from ab_report");
        assertEquals(List.of("x2"), db.queryForList(refs, String.class));
        var tx = new TransactionTemplate(new DataSourceTransactionManager(db.getDataSource()));
        tx.executeWithoutResult(status -> {
            db.update("delete from ab_report where tenant_id=1");
            assertTrue(db.queryForList(refs, String.class).isEmpty());
            status.setRollbackOnly();
        });
        assertEquals(List.of("x2"), db.queryForList(refs, String.class));
        db.update("update ab_report set deleted_flag=true where tenant_id=1");
        assertTrue(db.queryForList(refs, String.class).isEmpty());
        assertEquals(1, db.queryForObject("select count(*) from ab_report_source_ref", Integer.class));
    }

    @Test
    void modelOnlyDiscoveryDoesNotReadAnUnrelatedQueryCatalog() throws Exception {
        db.execute("""
                create table ab_report_dataset_revision(tenant_id bigint,env_id bigint,code text,
                    revision int,action text,title text,definition jsonb,created_at timestamptz);
                create table ab_named_query(code text);
                insert into ab_report_dataset_revision
                select 1,0,'ds'||i,1,'PUBLISH','card'||i,
                    '{"document":{"datasets":[{"source":{"kind":"model","modelCode":"orders"}}]},"steps":[]}'::jsonb,now()
                from generate_series(1,10) i
                """);
        try (var sql = getClass().getResourceAsStream(
                "/db/migration/core/V20261225110000__report_dataset_certification.sql")) {
            db.execute(new String(sql.readAllBytes(), StandardCharsets.UTF_8));
        }
        var security =
                new RunSecurity(
                        db,
                        null,
                        null,
                        new com.fasterxml.jackson.databind.ObjectMapper().findAndRegisterModules());
        var catalog = new SharedDatasets(db, security, null, null);
        var named =
                org.mockito.Mockito.mock(
                        com.auraboot.framework.meta.service.NamedQueryService.class);
        var mapper =
                org.mockito.Mockito.mock(com.auraboot.framework.meta.mapper.NamedQueryMapper.class);
        var grants =
                org.mockito.Mockito.mock(
                        com.auraboot.framework.permission.engine.PermissionEvaluator.class);
        var controller =
                new com.auraboot.framework.bi.controller.SharedDatasetController(
                        catalog, null, named, mapper, grants, null, null, null, null, null);
        org.mockito.Mockito.when(grants.canAction(1L, "orders", "read"))
                .thenReturn(true, true, false);
        var actor =
                new MetaContext.Snapshot(1L, 1L, "actor", "user", Set.of(), 1L, null, null, null);
        MetaContext.runWithSnapshot(
                actor,
                () -> {
                    var initial =
                            controller.businessSources("", "all", "", "", 12).getData().items();
                    assertEquals(10, initial.size());
                    db.update(
                            "insert into ab_named_query select 'unused'||i from"
                                + " generate_series(1,800) i");
                    assertEquals(
                            initial,
                            controller.explorationSources("", "all", "", "", 12).getData().items());
                    assertTrue(
                            controller
                                    .businessSources("", "all", "", "", 12)
                                    .getData()
                                    .items()
                                    .isEmpty());
                    org.mockito.Mockito.verifyNoInteractions(named, mapper);
                    org.mockito.Mockito.verify(grants, org.mockito.Mockito.times(3))
                            .canAction(1L, "orders", "read");
                    org.mockito.Mockito.when(grants.canAction(1L, "orders", "read"))
                            .thenReturn(true);
                    db.update("update ab_report_dataset_revision set title='Same'");
                    var first = controller.businessSources("same", "UNKNOWN", "", "", 3).getData();
                    assertEquals(3, first.items().size());
                    var second =
                            controller
                                    .explorationSources("same", "UNKNOWN", "", first.next(), 3)
                                    .getData();
                    assertEquals(3, second.items().size());
                    assertTrue(java.util.Collections.disjoint(first.items(), second.items()));
                    var hit = second.items().get(1);
                    assertEquals(
                            List.of(hit),
                            controller
                                    .businessSources("", "all", hit.code(), "", 1)
                                    .getData()
                                    .items());
                    assertTrue(
                            controller
                                    .businessSources("", "certified", "", "", 8)
                                    .getData()
                                    .items()
                                    .isEmpty());
                    assertThrows(
                            RunProtocol.Problem.class,
                            () -> controller.businessSources("", "all", "", "", 51));
                    assertThrows(
                            RunProtocol.Problem.class,
                            () -> controller.businessSources("same", "UNKNOWN", "", "bad", 1));
                    db.update(
                            "insert into ab_report_dataset_revision select"
                                + " tenant_id,env_id,code,2,'WITHDRAW',title,definition,now() from"
                                + " ab_report_dataset_revision where code=?",
                            hit.code());
                    var conflict =
                            assertThrows(
                                    RunProtocol.Problem.class,
                                    () ->
                                            controller.businessSources(
                                                    "same", "UNKNOWN", "", first.next(), 3));
                    assertEquals(409, conflict.status);
                    assertTrue(
                            controller
                                    .businessSources("", "all", hit.code(), "", 1)
                                    .getData()
                                    .items()
                                    .isEmpty());
                    db.update(
                            "update ab_report_dataset_revision set"
                                + " title='ＡＢＣ',definition=jsonb_set(definition,'{document,datasets,0,source,modelCode}',to_jsonb('denied'::text))");
                    db.update(
                            "insert into ab_report_dataset_revision select"
                                + " 1,0,'xx'||i,1,'PUBLISH','ＡＢＣ',definition,now() from (select"
                                + " definition from ab_report_dataset_revision limit 1) d cross"
                                + " join generate_series(1,64) i");
                    db.update(
                            "update ab_report_dataset_revision set"
                                + " definition=jsonb_set(definition,'{document,datasets,0,source,modelCode}',to_jsonb('orders'::text))"
                                + " where code='xx9'");
                    org.mockito.Mockito.clearInvocations(grants);
                    var sparse = controller.businessSources("abc", "all", "", "", 2).getData();
                    assertEquals(
                            List.of("xx9"),
                            sparse.items().stream()
                                    .map(SharedDatasets.ExplorationSource::code)
                                    .toList());
                    assertNull(sparse.next());
                    org.mockito.Mockito.verify(grants).canAction(1L, "denied", "read");
                });
    }

    @AfterEach
    void cleanup() {
        if (first != null) first.close();
        if (second != null) second.close();
        if (admin != null) admin.execute("drop schema if exists " + schema + " cascade");
    }

    @Test
    void concurrentClaimsAndRecoveryFenceLatePublish() throws Exception {
        var gate = new CyclicBarrier(2);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var a =
                    pool.submit(
                            () -> {
                                gate.await();
                                return first.claim(key);
                            });
            var b =
                    pool.submit(
                            () -> {
                                gate.await();
                                return second.claim(key);
                            });
            var left = a.get(10, TimeUnit.SECONDS);
            var right = b.get(10, TimeUnit.SECONDS);
            assertTrue((left == null) ^ (right == null));
            var old = left == null ? right : left;
            assertEquals(1, old.fence());
            assertNull(second.claim(new Ticket(2, id)));
            db.update("update ab_report_job set lease_until=now()-interval '1 second'");
            assertThrows(Problem.class, () -> first.publish(old, "late", "late", 1L));
            var replacement = (left == null ? first : second).claim(key);
            assertEquals(2, replacement.fence());
            assertThrows(Problem.class, () -> first.publish(old, "late", "late", 1L));
            second.publish(replacement, "sealed", "valid", 6L);
            assertThrows(
                    Problem.class, () -> second.publish(replacement, "duplicate", "duplicate", 1L));
            assertEquals(
                    "sealed",
                    db.queryForObject("select artifact from ab_report_job", String.class));
            assertEquals(
                    List.of("LEASE_LOST", "SUCCEEDED"),
                    db.queryForList(
                            "select outcome from ab_report_attempt order by fence", String.class));
        }
    }

    @Test
    void cancelledAttemptCannotDeliver() {
        var attempt = first.claim(key);
        db.update("update ab_report_job set state='CANCELLED',finished_at=now()");
        assertThrows(Problem.class, () -> first.publish(attempt, "late", "late", 1L));
        assertNull(second.claim(key));
        assertEquals(
                0,
                db.queryForObject(
                        "select count(*) from ab_report_job where artifact is not null or"
                                + " delivered_at is not null",
                        Integer.class));
    }

    @Test
    void expiryBetweenRenderingAndCommitBlocksPublication() {
        var attempt = first.claim(key);
        db.update("update ab_report_run set expires_at=clock_timestamp()-interval '1 second'");
        assertEquals(
                410,
                assertThrows(Problem.class, () -> first.publish(attempt, "late", "late", 1L))
                        .status);
        assertEquals(
                0,
                db.queryForObject(
                        "select count(*) from ab_report_job where artifact is not null",
                        Integer.class));
    }

    @Test
    void cancellationAfterSealingRemovesTheUnpublishedCheckpoint() {
        var attempt = first.claim(key);
        db.update(
                "update ab_report_run set"
                        + " checkpoint='staged',digest='unpublished',pages=2,sealed_at=now()");
        var security = org.mockito.Mockito.mock(RunSecurity.class);
        var ledger = new RunLedger(db, security);
        var command = new Command("test", 1, Map.of(), null, null);
        var input = new Envelope(null, command, "pdf", Map.of(), "stamp");
        org.mockito.Mockito.when(security.open(1L, id, "input", "e")).thenReturn("body");
        org.mockito.Mockito.when(security.parse("body", Envelope.class)).thenReturn(input);
        org.mockito.Mockito.when(security.sourceStamp(1L, input.codes())).thenReturn("stamp");
        org.mockito.Mockito.when(security.scope(command, true, false)).thenReturn("s");
        var actor =
                new com.auraboot.framework.application.tenant.MetaContext.Snapshot(
                        1L, 1L, "actor", "user", Set.of(), 1L, null, null, null);
        com.auraboot.framework.application.tenant.MetaContext.runWithSnapshot(
                actor,
                () -> {
                    var tx =
                            new TransactionTemplate(
                                    new DataSourceTransactionManager(db.getDataSource()));
                    tx.executeWithoutResult(
                            s ->
                                    assertEquals(
                                            "CANCELLED",
                                            ledger.cancel(id, attempt.fence()).state()));
                    assertNull(ledger.status(id).digest());
                });
        assertEquals(
                0,
                db.queryForObject(
                        "select count(*) from ab_report_run where checkpoint is not null",
                        Integer.class));
    }

    @Test
    void replayOfAcknowledgedOccurrenceMovesCursorWithoutNewJob() {
        var crypto = new com.auraboot.framework.common.crypto.FieldEncryptionService();
        byte[] k = new byte[32];
        new java.security.SecureRandom().nextBytes(k);
        org.springframework.test.util.ReflectionTestUtils.setField(
                crypto, "base64Key", Base64.getEncoder().encodeToString(k));
        crypto.init();
        var sec =
                new RunSecurity(
                        db, null, crypto, new com.fasterxml.jackson.databind.ObjectMapper());
        var ledger = new RunLedger(db, sec);
        var actor =
                new com.auraboot.framework.application.tenant.MetaContext.Snapshot(
                        1L, 1L, "actor", "user", Set.of(), 1L, null, null, null);
        var input =
                new Envelope(
                        actor,
                        new Command("test", 1, Map.of(), null, null),
                        "pdf",
                        Map.of(),
                        "stamp");
        var body = sec.protect(1, id, "schedule", sec.encode(input));
        db.update(
                "insert into"
                    + " ab_report_subscription(tenant_id,member_id,user_id,env_id,id,report_pid,request_key,fingerprint,revision,scope_hash,request_body,format,zone_id,cron,next_at)"
                    + " values(1,1,1,0,?,'test','k','f',1,'s',?,'pdf','UTC','0 0 8 * *"
                    + " *',now()-interval '1 day')",
                id,
                body);
        db.update(
                "update ab_report_job set subscription_id=?,scheduled_at=(select next_at from"
                    + " ab_report_subscription),state='SUCCEEDED',finished_at=now(),delivered_at=now()",
                id);
        var tx = new TransactionTemplate(new DataSourceTransactionManager(db.getDataSource()));
        tx.executeWithoutResult(s -> assertTrue(ledger.tick()));
        assertFalse(ledger.tick());
        assertEquals(1, db.queryForObject("select count(*) from ab_report_job", Integer.class));
        assertTrue(
                db.queryForObject(
                        "select next_at>now() from ab_report_subscription", Boolean.class));
    }

    @Test
    void blocksFailuresAndRejectsWrongBusinessDayEvenWhenCurrentDeliveryExists() {
        UUID parent = UUID.randomUUID();
        db.update(
                "insert into"
                    + " ab_report_subscription(tenant_id,member_id,user_id,env_id,id,report_pid,request_key,fingerprint,revision,scope_hash,request_body,format,zone_id,cron,next_at)"
                    + " values(1,1,1,0,?,'test','parent','f',1,'s','stub','pdf','America/New_York','0"
                    + " 0 8 * * *',now())",
                parent);
        db.update(
                "insert into"
                    + " ab_report_subscription(tenant_id,member_id,user_id,env_id,id,report_pid,request_key,fingerprint,revision,scope_hash,request_body,format,zone_id,cron,next_at,upstream_ids)"
                    + " values(1,1,1,0,?,'test','child','f',1,'s','stub','pdf','America/New_York','0"
                    + " 0 8 * * *','2026-03-08 10:00:00+00',ARRAY[?]::uuid[])",
                id,
                parent);
        var query = "select " + RunLedger.READY + " from ab_report_subscription s where id=?";
        db.update(
                "update ab_report_job set"
                    + " subscription_id=?,state='SUCCEEDED',scheduled_at='2026-03-09"
                    + " 04:00:00+00',delivered_at=now(),finished_at=now()",
                parent);
        assertFalse(db.queryForObject(query, Boolean.class, id));
        db.update("update ab_report_job set scheduled_at='2026-03-09 03:58:00+00'");
        assertTrue(db.queryForObject(query, Boolean.class, id));
        db.update(
                "insert into"
                    + " ab_report_job(tenant_id,id,run_id,format,request_key,subscription_id,scheduled_at,state,finished_at)"
                    + " values(1,?,?,'pdf','failure',?,'2026-03-09 03:59:00+00','FAILED',now())",
                UUID.randomUUID(),
                id,
                parent);
        assertFalse(db.queryForObject(query, Boolean.class, id));
        db.update(
                "update ab_report_job set state='SUCCEEDED',delivered_at=now() where"
                    + " request_key='failure'");
        assertTrue(db.queryForObject(query, Boolean.class, id));
        db.update("update ab_report_run set revoked=true");
        assertFalse(db.queryForObject(query, Boolean.class, id));
        assertThrows(Problem.class, () -> RunLedger.dependencies(List.of(id, id)));
        assertThrows(
                Problem.class, () -> RunLedger.dependencies(java.util.Collections.nCopies(9, id)));
    }

    @Test
    void directorySegmentsAreBoundedAndUnambiguous() {
        assertTrue(ReportPortal.valid("销售/2026 Q1/华东-一部"));
        for (String p :
                List.of("", "A/B/", "/A", "A//B", "../a", "A/ B", "A/B/C/D/E/F", "A".repeat(51)))
            assertFalse(ReportPortal.valid(p));
    }

    @Test
    void supersededSealsRequireUnbrokenAccessInTheSameEnvironment() throws Exception {
        try (var in =
                getClass()
                        .getResourceAsStream(
                                "/db/migration/core/V20261218133000__report_directory.sql")) {
            db.execute(new String(in.readAllBytes(), StandardCharsets.UTF_8));
        }
        try (var in =
                getClass()
                        .getResourceAsStream(
                                "/db/migration/core/V20261218150500__report_folder_operations.sql")) {
            db.execute(new String(in.readAllBytes(), StandardCharsets.UTF_8));
        }
        try (var in =
                getClass()
                        .getResourceAsStream(
                                "/db/migration/core/V20261217155500__report_publication.sql")) {
            db.execute(new String(in.readAllBytes(), StandardCharsets.UTF_8));
        }
        db.execute(
                "create table ab_role(id bigint,tenant_id bigint,status text,deleted_flag"
                        + " boolean)");
        db.execute(
                "create table ab_user_role(member_id bigint,tenant_id bigint,role_id"
                        + " bigint,deleted_flag boolean,status text,effective_date date,expiry_date"
                        + " date)");
        db.execute("insert into ab_role values(9,1,'active',false)");
        db.execute("insert into ab_user_role values(1,1,9,false,'active',null,null)");
        var actor =
                new com.auraboot.framework.application.tenant.MetaContext.Snapshot(
                        1L, 1L, "actor", "user", Set.of(), 1L, null, null, null);
        com.auraboot.framework.application.tenant.MetaContext.runWithSnapshot(
                actor,
                () -> {
                    String insert =
                            "insert into"
                                + " ab_report_publication(tenant_id,env_id,report_pid,generation,action,revision,actor_id,title,dsl,digest,source_stamp,audience)"
                                + " values(1,?,'test',?,'PUBLISH',1,1,'name','{}','hash','stamp',?)";
                    Command c = new Command("test", 1, Map.of(), null, 1);
                    db.update(insert, 1, 1, 9);
                    assertThrows(Problem.class, () -> ReportPublications.resolve(db, c, true));
                    db.update(insert, 0, 1, 9);
                    assertNotNull(ReportPublications.resolve(db, c, true));
                    db.update("insert into ab_report_directory values(1,0,'test','North/A',1)");
                    db.update(
                            "insert into ab_report_folder"
                                + " values(1,0,'North','all','',false,true,true,1),(1,0,'North/A','all','',true,true,false,1),(1,1,'North','all','',false,false,false,1)");
                    var first = ReportDirectory.load(db, "test").get("test");
                    assertEquals(
                            new ReportDirectory.Place(
                                    "North/A", 1, false, true, false, false, false),
                            first.place());
                    db.update(
                            "update ab_report_folder set revision=2 where env_id=0 and"
                                    + " folder='North'");
                    assertNotEquals(
                            first.stamp(), ReportDirectory.load(db, "test").get("test").stamp());
                    db.update(insert, 0, 2, 9);
                    assertThrows(Problem.class, () -> ReportPublications.resolve(db, c, true));
                    assertNotNull(ReportPublications.resolve(db, c, false));
                    db.update("update ab_user_role set expiry_date=current_date-1");
                    assertThrows(Problem.class, () -> ReportPublications.resolve(db, c, false));
                    db.update("update ab_user_role set expiry_date=null");
                    db.update(insert, 0, 3, null);
                    db.update(insert, 0, 4, 9);
                    assertThrows(Problem.class, () -> ReportPublications.resolve(db, c, false));
                });
    }

    @Test
    void targetRevalidatesDependenciesBeforeAcceptingOneTimePromotion() throws Exception {
        db.execute("""
                create table ab_report_analysis_draft(tenant_id bigint,env_id bigint,report_pid text,
                    status text,id uuid,owner_id bigint,revision integer,payload text)
                """);
        for (String name :
                List.of("20261217155500__report_publication", "20261218134500__report_review","20261225090000__report_publication_audience")) {
            try (var in = getClass().getResourceAsStream("/db/migration/core/V" + name + ".sql")) {
                db.execute(new String(in.readAllBytes(), StandardCharsets.UTF_8));
            }
        }
        db.execute(
                """
create table ab_role(id bigint,tenant_id bigint,code text);
create table ab_report(id bigint,tenant_id bigint,pid text,code text,status text,deleted_flag boolean,version integer,dsl jsonb);
create table ab_named_query(id bigint,tenant_id bigint,code text,status text);
create table ab_named_query_field(id bigint,tenant_id bigint,query_code text);
create table ab_meta_model(id bigint,tenant_id bigint,code text,status text,version int,row_version int,deleted_flag boolean);
create table ab_semantic_model(id bigint,pid text,tenant_id bigint,code text,status text,version int,yaml_sha text,deleted_flag boolean);
create table ab_semantic_metric(id bigint,tenant_id bigint,semantic_model_pid text)
""");
        try (var in = getClass().getResourceAsStream("/report/v2.1/orderList.block.json")) {
            db.update(
                    "insert into ab_report values(1,1,'r','orders','draft',false,1,?::jsonb)",
                    new String(in.readAllBytes(), StandardCharsets.UTF_8));
        }
        var security =
                new RunSecurity(db, null, null, new com.fasterxml.jackson.databind.ObjectMapper());
        var releases = new ReportPublications(db, security, null);
        var permissions = org.mockito.Mockito.mock(UserPermissionService.class);
        var reviews = new ReportReview(db, security, releases, permissions);
        var ticket = new UUID[2];
        var tx = new TransactionTemplate(new DataSourceTransactionManager(db.getDataSource()));
        MetaContext.runWithSnapshot(
                new MetaContext.Snapshot(1L, 1L, "one", "user", Set.of(), 1L, 1L, null, null),
                () ->
                        tx.executeWithoutResult(
                                status -> {
                                    releases.change(
                                            "r",
                                            new ReportPublications.Change(
                                                    0, "PUBLISH", 1, null, "*"));
                                    ticket[0] =
                                            reviews.execute(
                                                    "r",
                                                    new ReportReview.Action(
                                                            "PACKAGE", 1, null, null, null, null,
                                                            null));
                                }));
        MetaContext.runWithSnapshot(
                new MetaContext.Snapshot(1L, 1L, "one", "user", Set.of(), 1L, 2L, null, null),
                () -> {
                    var request =
                            new ReportReview.Action(
                                    "REQUEST", 0, 1, null, "*", ticket[0], "target");
                    assertEquals(
                            "PROMOTION_DEPENDENCY",
                            assertThrows(
                                            Problem.class,
                                            () ->
                                                    tx.executeWithoutResult(
                                                            s -> reviews.execute("r", request)))
                                    .getMessage());
                    db.update(
                            "insert into ab_named_query values(1,1,'ordersInPeriod','published')");
                    ticket[1] = tx.execute(s -> reviews.execute("r", request));
                    assertEquals(
                            "PROMOTION_INVALID",
                            assertThrows(
                                            Problem.class,
                                            () ->
                                                    tx.executeWithoutResult(
                                                            s -> reviews.execute("r", request)))
                                    .getMessage());
                    assertTrue(releases.history("r").isEmpty());
                });
        MetaContext.runWithSnapshot(
                new MetaContext.Snapshot(1L, 2L, "two", "review", Set.of(), 2L, 2L, null, null),
                () -> {
                    for (String verb : List.of("APPROVE", "REJECT")) {
                        var denied =
                                new ReportReview.Action(
                                        verb, 0, null, null, null, ticket[1], "checked");
                        var failure =
                                assertThrows(
                                        Problem.class,
                                        () -> tx.executeWithoutResult(s -> reviews.execute("r", denied)));
                        assertEquals("REVIEW_PERMISSION", failure.getMessage());
                        assertTrue(releases.history("r").isEmpty());
                    }
                    org.mockito.Mockito.when(
                                    permissions.hasPermission(2L, "report.publication.review"))
                            .thenReturn(true);
                    tx.executeWithoutResult(
                            s ->
                                    reviews.execute(
                                            "r",
                                            new ReportReview.Action(
                                                    "APPROVE", 0, null, null, null, ticket[1],
                                                    "checked")));
                    assertEquals(1, releases.history("r").size());
                });
    }

    @Test
    void operatorBatchPreservesFencesAndIsolatesScopeAndStaleSelections() throws Exception {
        try (var input =
                getClass()
                        .getResourceAsStream(
                                "/db/migration/core/V20261218133000__report_directory.sql")) {
            db.execute(new String(input.readAllBytes(), StandardCharsets.UTF_8));
        }
        db.execute(
                "create table ab_report(tenant_id bigint,pid text,title text,deleted_flag boolean)");
        db.update("insert into ab_report values(1,'test','Sales',false)");
        var tx = new TransactionTemplate(new DataSourceTransactionManager(db.getDataSource()));
        var queue = new ReportJobQueue(db, new RunLedger(db, null), tx);
        var current = new ReportJobQueue.Selection(id, "QUEUED", 0);
        var actor = new MetaContext.Snapshot(1L, 1L, "actor", "user", Set.of(), 1L, null, null, null);
        MetaContext.runWithSnapshot(
                actor,
                () -> {
                    var batch = new ReportJobQueue.Batch("CANCEL", List.of(current));
                    assertEquals("Sales", queue.active().getFirst().title());
                    assertThrows(
                            Problem.class,
                            () ->
                                    queue.apply(
                                            new ReportJobQueue.Batch(
                                                    "CANCEL", List.of(current, current))));
                    db.update("update ab_report_run set env_id=4");
                    assertTrue(queue.active().isEmpty());
                    assertEquals("CHANGED", queue.apply(batch).getFirst().result());
                    db.update("update ab_report_run set env_id=0");
                    db.update(
                            "update ab_report_job set state='WAIT_RETRY',failure='TRANSIENT',"
                                    + "fence=2,ready_at=now()+interval '5 minutes'");
                    var retry =
                            new ReportJobQueue.Batch(
                                    "RETRY",
                                    List.of(new ReportJobQueue.Selection(id, "WAIT_RETRY", 2)));
                    assertTrue(queue.active().getFirst().retryable());
                    assertEquals("APPLIED", queue.apply(retry).getFirst().result());
                    assertEquals("CHANGED", queue.apply(retry).getFirst().result());
                    assertEquals("CHANGED", queue.apply(batch).getFirst().result());
                    var lease = first.claim(key);
                    assertEquals(3, lease.fence());
                    var cancel =
                            new ReportJobQueue.Batch(
                                    "CANCEL",
                                    List.of(
                                            new ReportJobQueue.Selection(
                                                    UUID.randomUUID(), "QUEUED", 0),
                                            new ReportJobQueue.Selection(id, "RUNNING", 3)));
                    assertEquals(
                            List.of("CHANGED", "APPLIED"),
                            queue.apply(cancel).stream().map(ReportJobQueue.JobOutcome::result).toList());
                    assertTrue(queue.active().isEmpty());
                    assertEquals("CHANGED", queue.apply(cancel).getLast().result());
                    assertEquals(
                            2,
                            db.queryForObject(
                                    "select count(*) from ab_report_directory_event", Integer.class));
                    assertEquals(
                            "CANCELLED",
                            db.queryForObject("select outcome from ab_report_attempt", String.class));
                });
    }

    @Test
    void subtreeRequiresCompleteLiveTenantPathsAndHonorsPinnedEmployment() {
        db.execute("""
create table ab_tenant_member(tenant_id bigint,id bigint,pid text,status text,deleted_flag boolean,employee_id bigint);
create table mt_org_employee(tenant_id bigint,id bigint,org_emp_member_id text,org_emp_dept_id text,org_emp_status text,deleted_flag boolean);
create table mt_org_department(tenant_id bigint,pid text,org_dept_parent_id text,org_dept_status text,deleted_flag boolean);
insert into ab_tenant_member values(1,1,'m','active',false,null);
insert into mt_org_employee values(1,1,'m','a','active',false),(1,2,'m','b','on_job',false),(1,3,'m','x','inactive',false);
insert into mt_org_department values(1,'a','p','active',false),(1,'p','r','active',false),(1,'r',null,'active',false),
(1,'b',null,'active',false),(1,'x',null,'active',false),(2,'p',null,'active',false);
""");
        var actor = new MetaContext.Snapshot(1L, 1L, "actor", "user", Set.of(), 1L, null, null, null);
        MetaContext.runWithSnapshot(
                actor,
                () -> {
                    String tree = "department_tree";
                    assertEquals(Set.of("a", "b"), ReportDirectory.subjects(db, "department"));
                    assertEquals(Set.of("a", "p", "r", "b"), ReportDirectory.subjects(db, tree));
                    db.update("update mt_org_department set org_dept_parent_id='a' where pid='r'");
                    assertEquals(Set.of("b"), ReportDirectory.subjects(db, tree));
                    db.update("update ab_tenant_member set employee_id=1");
                    db.update("update mt_org_department set org_dept_parent_id='b' where pid='a'");
                    assertEquals(Set.of("a", "b"), ReportDirectory.subjects(db, tree));
                    db.update("update mt_org_department set deleted_flag=true where pid='b'");
                    assertTrue(ReportDirectory.subjects(db, tree).isEmpty());
                    db.update("update mt_org_department set org_dept_parent_id='p' where pid='a'");
                    db.update("update mt_org_department set org_dept_status='inactive' where tenant_id=1 and pid='p'");
                    assertTrue(ReportDirectory.subjects(db, tree).isEmpty());
                });
    }

    @Test
    void impactSeparatesDraftAndLiveGraphsAndCountsDistinctConsumersAcrossCycles() {
        db.execute("""
create table ab_report(tenant_id bigint,pid text,code text,title text,dsl jsonb,deleted_flag boolean);
create table ab_report_publication(tenant_id bigint,env_id bigint,report_pid text,title text,dsl jsonb,generation int,action text);
create table ab_page_schema(tenant_id bigint,env_id bigint,pid text,blocks jsonb,status text,is_current boolean,deleted_flag boolean);
create table ab_report_entry(tenant_id bigint,env_id bigint,report_pid text,state text);
insert into ab_report values
(1,'test','orders','Orders','{}',false),
(1,'a','team','Team','{"layout":{"tabs":[{"layout":{"cells":[{"content":{"kind":"subreport","reportCode":"orders"}}]}}]}}',false),
(1,'b','summary','Summary','{"layout":{"analysis":{"jump":{"pid":"a"}}}}',false),
(1,'old','old','Old','{"layout":{"analysis":{"jump":{"pid":"test"}}}}',false),
(2,'other','other','Other','{"layout":{"analysis":{"jump":{"pid":"test"}}}}',false);
insert into ab_report_publication select tenant_id,0,pid,title,dsl,1,'PUBLISH' from ab_report;
insert into ab_report_publication values
(1,0,'test','Orders','{"layout":{"analysis":{"jump":{"pid":"b"}}}}',2,'PUBLISH'),
(1,0,'old','Old','{}',2,'WITHDRAW'),
(1,8,'old','Old','{"layout":{"analysis":{"jump":{"pid":"test"}}}}',3,'PUBLISH');
insert into ab_report_entry values (1,0,'b','PENDING'),(1,0,'old','DRAFT'),(2,0,'b','DRAFT'),(1,8,'b','DRAFT'),(1,0,'a','POSTED');
insert into ab_page_schema values
(1,0,'p','[{"children":[{"blockType":"report-embed","props":{"reportPid":"a"}},{"blockType":"report-embed","props":{"reportPid":"b"}}]}]','published',true,false),
(1,8,'q','[{"blockType":"report-embed","props":{"reportPid":"b"}}]','published',true,false);
""");
        var security =
                new RunSecurity(db, null, null, new com.fasterxml.jackson.databind.ObjectMapper());
        var result = ReportImpact.read(db, security, 1L, 0L, "test");
        assertEquals(6, result.path("edges").size(), result::toString);
        assertEquals(1, result.path("pages").asInt());
        assertEquals(1, result.path("entries").asInt());
        assertEquals(1, result.path("jobs").asInt());
        assertFalse(result.path("truncated").asBoolean());
        db.execute("""
insert into ab_report select 1,'d'||i,'c'||i,'Draft','{"layout":{"analysis":{"jump":{"pid":"test"}}}}',false
from generate_series(1,205) i
""");
        var limited = ReportImpact.read(db, security, 1L, 0L, "test");
        assertTrue(limited.path("truncated").asBoolean());
        assertEquals(200, limited.path("edges").size());
        assertEquals(1, limited.path("entries").asInt());
    }

    @Test
    void openingAliasesAreBoundedAndAllMetadataRechecksScope() {
        var security = org.mockito.Mockito.mock(RunSecurity.class);
        var ledger = new RunLedger(db, security);
        var actor = new MetaContext.Snapshot(1L, 1L, "actor", "user", Set.of(), 1L, null, null, null);
        var cmd = new Command("A".repeat(26), 1, Map.of(), null, 1);
        var input = new Envelope(actor, cmd, "view", Map.of(), "stamp");
        org.mockito.Mockito.when(security.encode(cmd)).thenReturn("command");
        org.mockito.Mockito.when(security.encode(input)).thenReturn("body");
        org.mockito.Mockito.when(security.capture(cmd, "view")).thenReturn(input);
        org.mockito.Mockito.when(security.scope(cmd, false, false)).thenReturn("s");
        org.mockito.Mockito.when(security.sourceStamp(1L, input.codes())).thenReturn("stamp");
        org.mockito.Mockito.when(security.protect(org.mockito.Mockito.eq(1L), org.mockito.Mockito.any(),
                org.mockito.Mockito.eq("input"), org.mockito.Mockito.eq("body"))).thenReturn("e");
        org.mockito.Mockito.when(security.open(org.mockito.Mockito.eq(1L), org.mockito.Mockito.any(),
                org.mockito.Mockito.eq("input"), org.mockito.Mockito.eq("e"))).thenReturn("body");
        org.mockito.Mockito.when(security.parse("body", Envelope.class)).thenReturn(input);
        var tx = new TransactionTemplate(new DataSourceTransactionManager(db.getDataSource()));
        MetaContext.runWithSnapshot(actor, () -> tx.executeWithoutResult(s -> {
            var run = ledger.submit(cmd, "reader", false, true);
            assertEquals(run, ledger.submit(cmd, "embed", false, true));
            assertEquals(run, ledger.submit(cmd, "dashboard", true));
            assertNotEquals(run, ledger.submit(cmd, "manual", false));
            db.update("update ab_report_run set created_at=now()-interval '5 seconds'");
            assertEquals(run, ledger.submit(cmd, "embed", false, true));
            assertNotEquals(run, ledger.submit(cmd, "later", false, true));
            assertEquals(run, ledger.detail(run).jobId());
            assertEquals(3, ledger.history(cmd.pid()).size());
            org.mockito.Mockito.when(security.scope(cmd, false, false)).thenReturn("changed");
            assertEquals(403, assertThrows(Problem.class, () -> ledger.detail(run)).status);
            assertThrows(Problem.class, () -> ledger.attempts(run));
            assertThrows(Problem.class, () -> ledger.cancel(run, 0));
            assertTrue(ledger.history(cmd.pid()).isEmpty());
        }));
    }
}
