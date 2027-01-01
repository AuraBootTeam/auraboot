# Direct import lifecycle

The release audit checks the family list, CLI mappings and backend entry points. This table is a source review. A snapshot describes imported declarations and can differ from live rows. The procurement rehearsal checks the eleven families marked with *. Only the two policy families have a dedicated uninstall probe. Test deletion separately before relying on it.

Translation keys and declared capabilities (requires and provides, keyed by type and code) are compared against the matching installed plugin manifest. They do not attest to live translation edits or capability availability. Verification stops if a required export baseline is unavailable.

| Family | Create | Update | Export | Reconcile key | Resource uninstall | Import anchor |
|---|---|---|---|---|---|---|
| models | entity* | conflict policy, additive sync | snapshot | model | soft delete, data separate | importModels |
| fields | definition* | conflict policy | snapshot | field | soft delete | importFields |
| modelFieldBindings | bind* | conflict policy | snapshot | model_field_binding | unbind | importModelFieldBindings |
| commands | definition* | conflict policy | snapshot | command | soft delete | importCommands |
| permissions | operation* | conflict policy | snapshot | permission | soft delete | importPermissions |
| roles | role and grants* | explicit grant sync | snapshot and grant API | role | grant cleanup needs review | importRoles |
| pages | definition* | conflict policy | snapshot | page | soft delete | importPages |
| menus | menu* | prune and relink | snapshot | menu | soft delete | importMenus |
| dicts | dictionary* | includes items | snapshot | dict | item cleanup needs review | importDicts |
| rules | manifest* | version replacement | manifest | rule | clear key set | getRules |
| slaConfigs | manifest* | version replacement | manifest | sla_config | clear key set | getSlaConfigs |
| bindingRules | command binding | conflict policy | snapshot | binding_rule | soft delete | importBindingRules |
| dashboards | dashboard | conflict policy | snapshot | dashboard | soft delete | importDashboards |
| namedQueries | query | conflict policy | snapshot | named_query | archive | importNamedQueries |
| agentDefinitions | provider required | provider policy | tracked snapshot | blocked | provider guard | importAgentDefinitions |
| agentTemplates | explicit selection | materialize as definition | no template | blocked | no separate record | selectAgentTemplates |
| publicResources | publication draft | publication lifecycle | draft | blocked | publication lifecycle | importDeclarations |
| publicQueries | publication draft | publication lifecycle | draft | blocked | publication lifecycle | importDeclarations |
| savedViews | view | view update | untracked | blocked | untracked | importSavedViews |
| notificationTemplates | template | template update | untracked | blocked | untracked | importNotificationTemplates |
| i18nResources | batch | upsert | installed manifest | i18n | untracked | importI18nResources |
| automations | seed | seed upgrade | untracked | blocked | untracked | importAutomations |
| conditionFragments | seed | seed upgrade | untracked | blocked | untracked | importConditionFragments |
| decisionDefinitions | seed | seed upgrade | untracked | blocked | untracked | importDecisionDefinitions |
| eventPolicies | seed | seed upgrade | untracked | blocked | untracked | importEventPolicies |
| fieldMasks | save config | service policy | untracked | blocked | untracked | importFieldMasks |
| capabilities | registry | save definition | untracked | blocked | untracked | importCapabilities |
| pageContributions | plugin overlay | replace set | no snapshot | blocked | separate lifecycle | replaceForPlugin |
| processes | no direct stage | unavailable | unavailable | blocked | unavailable | absent |

Blocked means that tenant-pinned plan, diff, apply and verify cannot guarantee readback. A declaration may still be packaged. Untracked means no per-plugin snapshot or deletion path was found in the direct resource ledger. Conflict handling depends on resource ownership and local edits. Policy evaluations require an installed tenant plugin. Removal of an entire policy family is blocked by CLI delete protection even though the resource uninstall API supports removal.
