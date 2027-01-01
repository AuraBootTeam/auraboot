package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.plugin.extension.ApplicationModuleExtension;
import com.auraboot.module.meta.event.CommandCompletedEvent;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.event.SimpleApplicationEventMulticaster;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.event.*;
import org.springframework.transaction.support.*;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class ApplicationModuleRegistryEventTest {
    static class Listener {
        int before, committed, rolledBack;
        @TransactionalEventListener(phase=TransactionPhase.BEFORE_COMMIT)
        public void before(CommandCompletedEvent event) { before++; }
        @TransactionalEventListener
        public void commit(CommandCompletedEvent event) { committed++; }
        @TransactionalEventListener(phase=TransactionPhase.AFTER_ROLLBACK)
        public void rollback(CommandCompletedEvent event) { rolledBack++; }
    }

    static class CustomFactory {
        @Bean static TransactionalEventListenerFactory customListenerFactory() {
            return new TransactionalEventListenerFactory();
        }
    }

    private static void verifyModule(List<Class<?>> types, boolean asyncHost) {
        try (var host=new AnnotationConfigApplicationContext()) {
            host.registerBean(TransactionalEventListenerFactory.class);
            host.refresh();
            var manager=mock(AuraPluginManager.class);
            var modules=new ApplicationModuleRegistry(host, manager,
                    mock(PluginRequestMappingHandlerMapping.class),mock(WorkflowCapabilityRegistry.class),
                    mock(DecisionUsageSourceRegistry.class),mock(ExtensionRegistry.class));
            when(manager.getExtensionsOfType(ApplicationModuleExtension.class,"orders")).thenReturn(List.of(
                    new ApplicationModuleExtension() {
                        public String moduleId() { return "orders"; }
                        public List<Class<?>> configurationTypes() { return types; }
                    }));
            host.addApplicationListener(new ApplicationModuleEventForwarder(modules));
            modules.register("orders");
            try {
                var child=modules.childContexts().getFirst();
                var listener=child.getBean(Listener.class);
                var bus=host.getBean("applicationEventMulticaster",SimpleApplicationEventMulticaster.class);
                if (asyncHost) bus.setTaskExecutor(task->{throw new AssertionError("forwarder left transaction thread");});
                var tx=new TransactionTemplate(new AbstractPlatformTransactionManager() {
                    protected Object doGetTransaction() { return new Object(); }
                    protected void doBegin(Object transaction,TransactionDefinition definition) {}
                    protected void doCommit(DefaultTransactionStatus status) {}
                    protected void doRollback(DefaultTransactionStatus status) {}
                });
                var event=new CommandCompletedEvent(17L,"order1","orders",Map.of(),"create","create");
                try {
                    tx.executeWithoutResult(status->{
                        host.publishEvent(event);
                        assertThat(listener.committed).as("before commit").isZero();
                        assertThat(listener.before).isZero();
                    });
                    assertThat(listener.before).isOne();
                    assertThat(listener.committed).isOne();
                    assertThat(listener.rolledBack).isZero();
                    tx.executeWithoutResult(status->{host.publishEvent(event);status.setRollbackOnly();});
                    host.publishEvent(event);
                    assertThat(listener.before).isOne();
                    assertThat(listener.committed).isOne();
                    assertThat(listener.rolledBack).isOne();
                    assertThat(child.getBeansOfType(TransactionalEventListenerFactory.class)).hasSize(1);
                } finally { bus.setTaskExecutor(null); }
            } finally { modules.unregister("orders"); }
        }
    }

    @Test void registeredModuleHonorsTransactionPhases() { verifyModule(List.of(Listener.class),false); }
    @Test void explicitlyConfiguredFactoryRemainsUnique() { verifyModule(List.of(CustomFactory.class,Listener.class),false); }
    @Test void hostExecutorCannotDetachForwardingFromTransaction() { verifyModule(List.of(Listener.class),true); }
}
