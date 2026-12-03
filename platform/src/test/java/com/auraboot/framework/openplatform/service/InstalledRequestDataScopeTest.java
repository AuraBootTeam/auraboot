package com.auraboot.framework.openplatform.service;

import com.auraboot.framework.application.security.ExternalMachineAuthenticator.MachinePrincipal;
import com.auraboot.framework.application.security.MachineDataAccessContext;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.plugin.extension.*;
import com.auraboot.framework.plugin.extension.integration.*;
import java.sql.Connection;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import org.junit.jupiter.api.*;
import org.springframework.jdbc.datasource.ConnectionHolder;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Current request/lifetime collaborator contracts, not physical business persistence. */
class InstalledRequestDataScopeTest {
    final String command="requests:process",root="owned-request";
    final InstalledIntegrationBinding binding=new InstalledIntegrationBinding(1L,"app","inst","source","event","durable",1,Map.of());
    final MachinePrincipal principal=new MachinePrincipal(1L,"inst","Integration",Set.of(),"app","inst",null,null);
    final InstalledIntegrationEvent event=new InstalledIntegrationEvent("external.source.complete.v1",1,Instant.EPOCH,"worker","worker");
    final CommandHandlerExtension handler=mock(CommandHandlerExtension.class);
    final DataAccessor records=mock(DataAccessor.class);
    final Connection connection=mock(Connection.class);
    final ConnectionHolder holder=new ConnectionHolder(connection);
    final Object resource=new Object();
    final AtomicBoolean allowed=new AtomicBoolean(true);
    final Map<String,Object> original=new LinkedHashMap<>();
    String config="""
        {"handlerParams":{"installedRequestDataAuthorization":true,
          "installedIntegration":{"sourceCode":"source","bindingLookup":{"version":1}},
          "installedMachineData":{"requests":{"read":["pid","tenant_id","row_version"]}}}}
        """;
    @BeforeEach void setup()throws Exception {
        MetaContext.setContext(1L,0L,"installation:inst","Integration");
        when(connection.getAutoCommit()).thenReturn(false);when(connection.getTransactionIsolation()).thenReturn(Connection.TRANSACTION_REPEATABLE_READ);
        holder.setSynchronizedWithTransaction(true);TransactionSynchronizationManager.initSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(true);TransactionSynchronizationManager.bindResource(resource,holder);
        when(handler.commandReadIsolation()).thenReturn(BusinessResourceAuthorization.ReadIsolation.REPEATABLE_READ);
        when(handler.authorizeInstalledRequestData(any())).thenAnswer(call->allowed.get());
        when(records.getById("requests",root)).thenReturn(Map.of("pid",root,"tenant_id",1L,"row_version",1L));
        original.put("intentPid",root);original.put("failure",new LinkedHashMap<>(Map.of("reason","owned-input")));
    }
    @AfterEach void cleanup(){
        if(TransactionSynchronizationManager.hasResource(resource))TransactionSynchronizationManager.unbindResource(resource);
        if(TransactionSynchronizationManager.isSynchronizationActive())TransactionSynchronizationManager.clearSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(false);MetaContext.clear();
    }
    void process(boolean query,String target,Object optIn,boolean withData,Consumer<InstalledIntegrationRequestData> work) {
        try(var machine=MachineDataAccessContext.begin(principal)) {
            InstalledIntegrationExecution.run(command,config,binding,query,handler,target,event,withData?original:null,()->{
                InstalledIntegrationExecution.verify(command,1L,config,Map.of("installedIntegration",Map.of()));
                InstalledIntegrationExecution.verifyHandler(command,handler,List.of());
                return MetaContext.runWithCommandPermitPlan(target==null?"ALL":"TARGET",1L,"requests",target,
                        ()->MetaContext.runWithAuthorizedCommandCode(command,()->{
                            var settings=new HashMap<String,Object>();settings.put(CommandHandlerExtension.DATA_ACCESSOR_KEY,records);
                            settings.put(InstalledIntegrationBinding.SETTINGS_KEY,binding);if(optIn!=null)settings.put("installedRequestDataAuthorization",optIn);
                            try(var scope=InstalledIntegrationExecution.installRequestReader(settings,handler,"requests",target,Map.of("requestPid",root))) {
                                InstalledIntegrationExecution.finishSettings(settings);work.accept(InstalledIntegrationRequestData.from(settings));return null;
                            }
                        }));
            });
        }
    }
    void process(Consumer<InstalledIntegrationRequestData> work){process(false,root,true,true,work);}
    @Test void exactPersistedInputIsDeeplyImmutableAndNeverComesFromTheCommandTargetPayload() {
        process(reader->{
            original.put("intentPid","substituted");((Map<String,Object>)original.get("failure")).put("reason","changed");
            var data=reader.read();assertThat(data.get("intentPid")).isEqualTo(root);
            assertThat(((Map<?,?>)data.get("failure")).get("reason")).isEqualTo("owned-input");
            assertThat(data).doesNotContainKey("requestPid");
            assertThatThrownBy(()->data.put("intentPid","changed")).isInstanceOf(UnsupportedOperationException.class);
            assertThatThrownBy(()->((Map<String,Object>)data.get("failure")).put("reason","changed")).isInstanceOf(UnsupportedOperationException.class);
        });
    }
    @Test void purposeAndCurrentRootAreRecheckedForEveryRead() {
        process(reader->{reader.read();allowed.set(false);assertThatThrownBy(reader::read).isInstanceOf(SecurityException.class);});
    }
    @Test void foreignRootCannotBorrowTheAuthenticatedInput() {
        process(reader->{when(records.getById("requests",root)).thenReturn(Map.of("pid",root,"tenant_id",2L));
            assertThatThrownBy(reader::read).isInstanceOf(SecurityException.class);});
    }
    @Test void missingPolicyQueryUnrootedOrMissingOriginalCannotActivateTheReader() {
        process(false,root,null,true,reader->assertThat(reader).isNull());
        assertThatThrownBy(()->process(true,root,true,true,reader->fail("query cannot read process input"))).isInstanceOf(SecurityException.class);
        assertThatThrownBy(()->process(false,null,true,true,reader->fail("unrooted accept cannot read"))).isInstanceOf(SecurityException.class);
        assertThatThrownBy(()->process(false,root,true,false,reader->fail("missing host original cannot read"))).isInstanceOf(SecurityException.class);
    }
    @Test void escapedReaderCannotOutliveItsInvocation() {
        InstalledIntegrationRequestData[] escaped={null};process(reader->escaped[0]=reader);
        assertThatThrownBy(escaped[0]::read).isInstanceOf(SecurityException.class);
    }
}
