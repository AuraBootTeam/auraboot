import { describe, expect, it, vi } from 'vitest';
import { getRuntimeComponentEntry, initialFormControls } from '../runtime-component-loaders';

describe('runtime component loaders', () => {
  it('registers the DecisionOps rollout monitor custom block', () => {
    expect(getRuntimeComponentEntry('DecisionRolloutMonitorBlock')).toBeDefined();
    expect(getRuntimeComponentEntry('decision-rollout-monitor')).toBeDefined();
  });

  it('registers the DecisionOps field impact custom block', () => {
    expect(getRuntimeComponentEntry('DecisionFieldImpactBlock')).toBeDefined();
    expect(getRuntimeComponentEntry('decision-field-impact')).toBeDefined();
  });

  it('registers the DecisionOps integration impact custom block', () => {
    expect(getRuntimeComponentEntry('DecisionIntegrationImpactBlock')).toBeDefined();
    expect(getRuntimeComponentEntry('WebhookDeliveryHistory')).toBeDefined();
    expect(getRuntimeComponentEntry('decision-integration-impact')).toBeDefined();
  });

  it('registers the DecisionOps definition action custom block', () => {
    expect(getRuntimeComponentEntry('DecisionDefinitionActionsBlock')).toBeDefined();
    expect(getRuntimeComponentEntry('decision-definition-actions')).toBeDefined();
  });

  it('registers the DecisionOps EventPolicy action and designer custom blocks', () => {
    expect(getRuntimeComponentEntry('EventPolicyActionsBlock')).toBeDefined();
    expect(getRuntimeComponentEntry('decision-event-policy-actions')).toBeDefined();
    expect(getRuntimeComponentEntry('EventPolicyDesignerBlock')).toBeDefined();
    expect(getRuntimeComponentEntry('decision-event-policy-designer')).toBeDefined();
  });

  it('registers the DecisionOps execution-log trace custom block', () => {
    expect(getRuntimeComponentEntry('ExecutionLogTraceBlock')).toBeDefined();
    expect(getRuntimeComponentEntry('decision-execution-log-trace')).toBeDefined();
  });

  it('registers the DecisionOps decision-table workbench custom block', () => {
    expect(getRuntimeComponentEntry('DecisionTableWorkbenchBlock')).toBeDefined();
    expect(getRuntimeComponentEntry('decision-table-workbench')).toBeDefined();
  });

  it('registers the DecisionOps rule binding custom block', () => {
    expect(getRuntimeComponentEntry('DecisionRuleBindingBlock')).toBeDefined();
    expect(getRuntimeComponentEntry('decision-rule-binding')).toBeDefined();
  });

  it('registers the DecisionOps action plan custom block', () => {
    expect(getRuntimeComponentEntry('DecisionActionPlanBlock')).toBeDefined();
    expect(getRuntimeComponentEntry('decision-action-plan')).toBeDefined();
  });

  it('registers the DecisionOps condition fragment library custom block', () => {
    expect(getRuntimeComponentEntry('ConditionFragmentLibraryBlock')).toBeDefined();
    expect(getRuntimeComponentEntry('decision-condition-fragment-library')).toBeDefined();
  });

  it('registers the organization team members custom block', () => {
    expect(getRuntimeComponentEntry('TeamMembersBlock')).toBeDefined();
    expect(getRuntimeComponentEntry('team-members')).toBeDefined();
  });
});

vi.mock('~/framework/meta/registry/components/ComponentRuntimeManifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/framework/meta/registry/components/ComponentRuntimeManifest')>();
  return { ...actual, COMPONENT_RUNTIME_MANIFEST: { ...actual.COMPONENT_RUNTIME_MANIFEST,
    'test-only-module': { modulePath: '../../../../ui/smart/organization/__tests__/TeamMembersBlock.i18n.test.tsx',
      componentName: 'TestOnlyModule', exportName: 'default' },
  } };
});
vi.mock('~/framework/kernel-runtime', () => ({ getKernel: () => ({
  contributionRegistry: { getComponentLoader: () => undefined },
}) }));
it('does not expose a test module even when a manifest attempts to register it', () => {
  expect(getRuntimeComponentEntry('TestOnlyModule')).toBeUndefined();
  expect(getRuntimeComponentEntry('test-only-module')).toBeUndefined();
});

it('deduplicates basic controls and keeps unused, gated and plugin fields lazy', () => {
  const fields = [
    { code: 'a', dataType: 'string' },
    { code: 'b', dataType: 'string' },
    { code: 'c', dataType: 'integer' },
    { code: 'd', dataType: 'boolean' },
    { code: 'e', dataType: 'date' },
    { code: 'f', dataType: 'text' },
    { code: 'g', dataType: 'json' },
    { code: 'h', dataType: 'date', extension: { component: 'CustomCalendar' } },
  ];
  expect([...initialFormControls([
    { id: 'one', blockType: 'form-section', fields: [
      { field: 'a' }, { field: 'b' }, { field: 'c' }, { field: 'g' }, { field: 'h' },
      { field: 'd', visibleWhen: 'form.a' }, { field: 'f', component: 'Editor' },
    ] },
    { id: 'two', blockType: 'form-section', permissionCode: 'gated', fields: [{ field: 'e' }] },
  ], fields)]).toEqual(['SmartInput', 'SmartNumberInput']);
});
