package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.plugin.extension.ApplicationModuleExtension;
import com.auraboot.framework.plugin.extension.CommandHandlerExtension;
import com.auraboot.framework.plugin.extension.DecisionUsageSourceContributor;
import org.springframework.context.ApplicationContext;
import com.auraboot.framework.plugin.extension.WorkflowCapability;
import com.auraboot.framework.plugin.extension.ServiceTaskActionExtension;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.RestrictedTransactionalEventListenerFactory;
import org.springframework.transaction.event.TransactionalEventListenerFactory;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Activates product application modules without scanning product packages in core. */
@Slf4j
@Service
public class ApplicationModuleRegistry {

    private final ConfigurableApplicationContext hostContext;
    private final AuraPluginManager pluginManager;
    private final PluginRequestMappingHandlerMapping requestMappings;
    private final WorkflowCapabilityRegistry workflowCapabilities;
    private final DecisionUsageSourceRegistry usageSources;
    private final ExtensionRegistry extensionRegistry;
    private final Map<String, List<LoadedModule>> modulesByPlugin = new LinkedHashMap<>();

    public ApplicationModuleRegistry(ConfigurableApplicationContext hostContext,
                                     AuraPluginManager pluginManager,
                                     PluginRequestMappingHandlerMapping requestMappings,
                                     WorkflowCapabilityRegistry workflowCapabilities,
                                     DecisionUsageSourceRegistry usageSources,
                                     ExtensionRegistry extensionRegistry) {
        this.hostContext = hostContext;
        this.pluginManager = pluginManager;
        this.requestMappings = requestMappings;
        this.workflowCapabilities = workflowCapabilities;
        this.usageSources = usageSources;
        this.extensionRegistry = extensionRegistry;
    }

    public void register(String pluginId) {
        pluginManager.requireRuntimeRegistration();
        if (registerModules(pluginId)) {
            // Notify only after the live module map is visible and its monitor is released.
            hostContext.publishEvent(new ApplicationModulesChangedEvent(pluginId));
        }
    }

    private synchronized boolean registerModules(String pluginId) {
        if (modulesByPlugin.containsKey(pluginId)) {
            return false;
        }
        List<ApplicationModuleExtension> extensions =
                pluginManager.getExtensionsOfType(ApplicationModuleExtension.class, pluginId);
        List<LoadedModule> loaded = new ArrayList<>();
        try {
            for (ApplicationModuleExtension extension : extensions) {
                if (extension.moduleId() == null || extension.moduleId().isBlank()) {
                    throw new IllegalArgumentException("application module id must not be blank");
                }
                AnnotationConfigApplicationContext child = new AnnotationConfigApplicationContext();
                child.setParent(hostContext);
                child.setClassLoader(extension.getClass().getClassLoader());
                extension.configurationTypes().forEach(child::register);
                // EventListenerMethodProcessor discovers factories locally. Wait for module
                // configuration classes to register their own factories before supplying a default.
                child.addBeanFactoryPostProcessor(factory -> {
                    if (factory.getBeanNamesForType(TransactionalEventListenerFactory.class, false, false).length == 0) {
                        factory.registerSingleton(ApplicationModuleRegistry.class.getName() + ".transactionalEvents",
                                new RestrictedTransactionalEventListenerFactory());
                    }
                });
                child.refresh();

                List<Object> controllers = new ArrayList<>();
                List<DecisionUsageSourceContributor> contributors = new ArrayList<>();
                loaded.add(new LoadedModule(extension.moduleId(), child, controllers, contributors));
                controllers.addAll(child.getBeansWithAnnotation(RestController.class).values());
                controllers.forEach(requestMappings::registerApplicationModuleController);
                child.getBeansOfType(WorkflowCapability.class).values()
                        .forEach(provider -> workflowCapabilities.register(pluginId, provider));
                contributors.addAll(child.getBeansOfType(DecisionUsageSourceContributor.class).values());
                contributors.forEach(contributor -> usageSources.register(pluginId, contributor));
                extensionRegistry.registerApplicationModuleActions(pluginId, loaded.stream()
                        .flatMap(module -> module.context().getBeansOfType(ServiceTaskActionExtension.class)
                                .values().stream()).toList());
                child.publishEvent(new ApplicationModuleReadyEvent(extension.moduleId()));
                log.info("Registered plugin application module {} ({})", extension.moduleId(), pluginId);
            }
            modulesByPlugin.put(pluginId, List.copyOf(loaded));
            return !loaded.isEmpty();
        } catch (RuntimeException error) {
            extensionRegistry.unregisterApplicationModuleActions(pluginId);
            usageSources.unregister(pluginId);
            workflowCapabilities.unregister(pluginId);
            closeReverse(loaded);
            throw error;
        }
    }

    public void unregister(String pluginId) {
        boolean changed;
        synchronized (this) {
            pluginManager.requireTenantLifecycleChange(pluginId);
            extensionRegistry.unregisterApplicationModuleActions(pluginId);
            workflowCapabilities.unregister(pluginId);
            usageSources.unregister(pluginId);
            List<LoadedModule> removed = modulesByPlugin.remove(pluginId);
            changed = removed != null && !removed.isEmpty();
            closeReverse(removed);
        }
        if (changed) hostContext.publishEvent(new ApplicationModulesChangedEvent(pluginId));
    }

    public synchronized List<String> registeredModuleIds(String pluginId) {
        return modulesByPlugin.getOrDefault(pluginId, List.of()).stream()
                .map(LoadedModule::moduleId).toList();
    }

    /** Returns only live module-owned handlers, without promoting child beans into the host. */
    public synchronized List<CommandHandlerExtension> commandHandlers(String pluginId) {
        List<LoadedModule> modules = pluginId == null
                ? modulesByPlugin.values().stream().flatMap(List::stream).toList()
                : modulesByPlugin.getOrDefault(pluginId, List.of());
        return modules.stream().flatMap(module -> module.context()
                .getBeansOfType(CommandHandlerExtension.class).values().stream()).toList();
    }

    /**
     * Live child contexts of every registered application module, for
     * host-side event forwarding (Spring does not propagate parent-published
     * events down to child contexts).
     */
    public synchronized List<ApplicationContext> childContexts() {
        List<ApplicationContext> contexts = new ArrayList<>();
        for (List<LoadedModule> modules : modulesByPlugin.values()) {
            for (LoadedModule module : modules) {
                contexts.add(module.context());
            }
        }
        return contexts;
    }

    private void closeReverse(List<LoadedModule> loaded) {
        if (loaded == null) return;
        for (int index = loaded.size() - 1; index >= 0; index--) {
            LoadedModule module = loaded.get(index);
            module.controllers().forEach(requestMappings::unregisterController);
            module.context().close();
        }
    }

    public record ApplicationModuleReadyEvent(String moduleId) {}
    public record ApplicationModulesChangedEvent(String pluginId) {}
    private record LoadedModule(String moduleId, AnnotationConfigApplicationContext context,
                                List<Object> controllers,
                                List<DecisionUsageSourceContributor> usageSources) {}
}
