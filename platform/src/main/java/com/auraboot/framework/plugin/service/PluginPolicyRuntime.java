package com.auraboot.framework.plugin.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.plugin.dto.PluginManifest;
import com.auraboot.framework.plugin.dto.PluginPolicies;
import com.auraboot.framework.plugin.dto.PluginPolicies.*;
import com.auraboot.framework.plugin.extension.WorkflowCapability.WorkflowRequest;
import com.auraboot.framework.plugin.mapper.PluginRecordMapper;
import com.auraboot.framework.plugin.pf4j.WorkflowCapabilityRegistry;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import java.time.*;
import java.util.*;

@Service
@RequiredArgsConstructor
public class PluginPolicyRuntime {
    private final PluginRecordMapper records;
    private final WorkflowCapabilityRegistry workflow;

    public record PluginPolicyInput(String version, Map<String,Object> facts, Instant startedAt, Instant asOf) {}

    public List<String> validateProvider(PluginManifest manifest) {
        List<String> errors = new ArrayList<>();
        for (PluginPolicyRule rule : Optional.ofNullable(manifest.getRules()).orElse(List.of())) {
            if (rule == null || rule.ruleContent()==null) continue;
            if (!workflow.available("rule.validate-drl") || !workflow.available("rule.evaluate-inline")) {
                errors.add(rule.ruleCode()+": DRL workflow provider unavailable");
                continue;
            }
            Object issues = workflow.execute("rule.validate-drl", new WorkflowRequest(null,null,
                    Map.of("drl",rule.ruleContent()))).payload().get("errors");
            if (!(issues instanceof List<?> list) || !list.isEmpty()) errors.add(rule.ruleCode()+": DRL validation failed");
        }
        return errors;
    }

    public Map<String,Object> evaluate(String pluginId, String kind, String key, PluginPolicyInput input) {
        Long tenant = Objects.requireNonNull(MetaContext.getCurrentTenantId());
        var record = records.findIntegrationIdentity(tenant,pluginId);
        if (record==null || !tenant.equals(record.getTenantId()) || !Boolean.FALSE.equals(record.getDeletedFlag()) ||
                !"installed".equals(record.getStatus()) || record.getManifest()==null)
            throw new NoSuchElementException("Plugin unavailable");
        if (!record.getVersion().equals(input.version())) throw new ConcurrentModificationException();
        PluginManifest manifest = record.getManifest();
        Map<String,Object> facts = input.facts()==null ? Map.of() : input.facts();
        List<PluginPolicyRule> rules = Optional.ofNullable(manifest.getRules()).orElse(List.of());
        if ("rules".equals(kind)) {
            PluginPolicyRule rule = rules.stream().filter(r -> key.equals(r.ruleCode())).findFirst().orElseThrow();
            if (rule.ruleContent()!=null) {
                var result = workflow.execute("rule.evaluate-inline",new WorkflowRequest(null,null,Map.of(
                    "ruleCode",tenant+":"+record.getPid()+":"+record.getVersion()+":"+key,
                    "ruleContent",rule.ruleContent(),"version",0,"facts",facts)));
                return Map.of("version",record.getVersion(),"outputs",result.payload());
            }
            boolean matched = rule.matches(facts);
            return Map.of("version",record.getVersion(),"matched",matched,"value",matched?rule.onMatch():rule.otherwise());
        }
        if (!"sla".equals(kind)) throw new NoSuchElementException();
        PluginSlaConfig sla = Optional.ofNullable(manifest.getSlaConfigs()).orElse(List.of()).stream()
                .filter(s -> key.equals(s.slaKey()) && !Boolean.FALSE.equals(s.enabled())).findFirst().orElseThrow();
        String duration = sla.deadlineValue();
        if ("RULE".equals(sla.deadlineMode())) {
            var rule = rules.stream().filter(r -> sla.deadlineValue().equals(r.ruleCode())).findFirst().orElseThrow();
            duration = rule.matches(facts)?rule.onMatch():rule.otherwise();
        }
        return deadline(sla,PluginPolicies.minutes(duration),input.startedAt(),
                input.asOf()==null ? Instant.now() : input.asOf(),record.getVersion());
    }

    public static Map<String,Object> deadline(PluginSlaConfig sla, int minutes, Instant start, Instant now, String version) {
        if (start==null || now.isBefore(start)) throw new IllegalArgumentException("Expected startedAt <= asOf");
        Instant due = start.plusSeconds(60L*minutes);
        long elapsed = Duration.between(start,now).toSeconds();
        var actions = Optional.ofNullable(sla.warningRules()).orElse(List.of()).stream().filter(w ->
            elapsed >= (minutes*60L*Integer.parseInt(w.threshold().replace("%",""))+99)/100).toList();
        return Map.of("version",version,"targetKey",sla.targetKey(),"deadlineMinutes",minutes,
                "dueAt",due.toString(),"breached",!now.isBefore(due),"warnings",actions);
    }
}
