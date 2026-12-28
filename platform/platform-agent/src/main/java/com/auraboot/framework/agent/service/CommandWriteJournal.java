package com.auraboot.framework.agent.service;

import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;

import java.util.Map;

/** A durable step executes one DSL command at a time. Never persist the model's payload here. */
record CommandWriteJournal(long tenant, String run, String action) {
    static CommandWriteJournal begin(DynamicDataMapper data, long tenant, String run, String task,
                                     int step, String command, String model, String request) {
        String action = UniqueIdGenerator.generate();
        int updated = data.updateByQuery("""
                UPDATE ab_agent_run SET updated_at = CURRENT_TIMESTAMP,
                  metadata = jsonb_set(coalesce(metadata::jsonb, '{}'::jsonb), '{pendingCommand}',
                    jsonb_build_object('step', #{params.step}, 'command', #{params.command},
                    'model', #{params.model}, 'request', #{params.request}, 'action', #{params.action}))::text
                WHERE tenant_id = #{params.tenant} AND pid = #{params.run} AND task_id = #{params.task}
                  AND run_status = 'running' AND metadata::jsonb->'pendingCommand' IS NULL
                """, Map.of("tenant", tenant, "run", run, "task", task, "step", step, "command", command,
                        "model", model == null ? "" : model, "request", request, "action", action));
        if (updated != 1) throw new IllegalStateException("Cannot reserve the command receipt");
        return new CommandWriteJournal(tenant, run, action);
    }

    boolean finish(DynamicDataMapper data) {
        return data.updateByQuery("""
                UPDATE ab_agent_run SET updated_at = CURRENT_TIMESTAMP,
                  metadata = (metadata::jsonb - 'pendingCommand')::text
                WHERE tenant_id = #{params.tenant} AND pid = #{params.run} AND run_status = 'running'
                  AND metadata::jsonb->'pendingCommand'->>'action' = #{params.action}
                """, Map.of("tenant", tenant, "run", run, "action", action)) == 1;
    }
}
