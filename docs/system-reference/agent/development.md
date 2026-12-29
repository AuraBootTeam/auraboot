---
title: Build and validate a configuration plugin
type: system-reference
status: active
created: 2026-12-29
---

# Build and validate a configuration plugin

Continue in the same Bash shell from [installation](README.md), in tickets-lab with the project CLI on PATH. Use a fresh directory for each trial. The generated model is tickets_sample.

```bash
aura schema list
aura schema get command --examples
aura --agent-mode plugin init tickets --ide --non-interactive --plugin-id com.acme.tickets \
  --namespace tickets --display-name Tickets --plugin-type config
cd tickets
aura dsl scaffold commands tickets_sample
aura dsl scaffold pages tickets_sample
aura --agent-mode plugin validate . --strict
aura --agent-mode dsl diagnose
aura test plan .
aura --agent-mode dsl plan .
aura --agent-mode plugin build .
ls dist
```

Read the exit status and JSON. Inspect ok, errors, warnings and outputFile where provided. Expect a bundle in dist. The first local plan may have no baseline. Compare with a live target separately before installation.

## Change one business rule

1. Write the intended effect in business terms. For example, a buyer submits a request with at least one line. Only a reviewer may approve. Define the rejected case and the data that must stay unchanged.
2. Use `aura schema get field --examples` and `aura schema export --dir ../contracts`. Use the exported JSON Schema for resource array shape, types and required properties. Resolve files through resourceDirs. In auraboot-data-modeling check physical bindings, exact generated field codes and relation display fields.
3. In auraboot-workflow declare the source state, target or transition rules, input field codes and side effects. Register bindingRules.json separately. Check permission codes and case against declared grants with auraboot-permissions.
4. For auraboot-ui-builder compare `aura schema get action.command.execute` with `aura schema get block.table`. Workbench command.execute uses args.command and args.reload. Inspect table actions separately. Follow the same code from menu to page, button, command and model.
5. Repeat strict validation and diagnostics. Resolve cross-file references before import. A local schema cannot establish live capabilities or the effective permissions of an existing member. Run [business checks](testing.md) before claiming the rule works.

For a complete implementation see the [purchase requests example](../../../examples/procurement/README.md). Only that example's repository scripts require a checkout.
