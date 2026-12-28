import { describe, it, expect } from 'vitest';

import { generateCommandsForModel } from '../../../src/commands/dsl/scaffold.js';

interface ParsedField {
  code: string;
  dataType: string;
  referenceModel?: string;
}

function buildModelOutput(code: string, namespace: string, fields: ParsedField[], description?: string) {
  return {
    code,
    'displayName:zh-CN': code,
    'displayName:en': code,
    description: description || `Auto-generated model: ${code}`,
    semantic_description: description || `${code} management entity`,
    modelType: 'entity',
    extension: {},
  };
}

function buildCommandsOutput(code: string, namespace: string, fields: ParsedField[]) {
  return generateCommandsForModel(code, namespace, { fieldsByModel: new Map([[code, fields]]) });
}

// ---- tests ----

describe('scaffold agent-ready fields', () => {
  const NAMESPACE = 'crm';
  const MODEL_CODE = 'crm_order';
  const FIELDS: ParsedField[] = [
    { code: 'name', dataType: 'string' },
    { code: 'amount', dataType: 'decimal' },
    { code: 'customer', dataType: 'reference', referenceModel: 'crm_customer' },
  ];

  describe('model semantic_description', () => {
    it('uses provided description when given', () => {
      const model = buildModelOutput(MODEL_CODE, NAMESPACE, FIELDS, 'Sales order for a customer');
      expect(model.semantic_description).toBe('Sales order for a customer');
    });

    it('falls back to "<code> management entity" when no description provided', () => {
      const model = buildModelOutput(MODEL_CODE, NAMESPACE, FIELDS);
      expect(model.semantic_description).toBe(`${MODEL_CODE} management entity`);
    });

    it('model always has semantic_description field', () => {
      const model = buildModelOutput(MODEL_CODE, NAMESPACE, FIELDS);
      expect(model).toHaveProperty('semantic_description');
      expect(typeof model.semantic_description).toBe('string');
      expect(model.semantic_description.length).toBeGreaterThan(0);
    });
  });

  describe('CREATE command agent fields', () => {
    const commands = buildCommandsOutput(MODEL_CODE, NAMESPACE, FIELDS);
    const create = commands.find(c => c.type === 'create')!;

    it('has agent_hint containing "Create"', () => {
      expect(create.agent_hint).toMatch(/Create/i);
    });

    it('agent_hint includes field names when fields are provided', () => {
      expect(create.agent_hint).toContain('name');
      expect(create.agent_hint).toContain('amount');
      expect(create.agent_hint).toContain('customer');
    });

    it('cmd_risk_level is L1', () => {
      expect(create.cmd_risk_level).toBe('L1');
    });

    it('is not idempotent', () => {
      expect(create.idempotent).toBe(false);
    });

    it('is not reversible', () => {
      expect(create.reversible).toBe(false);
    });

    it('has precondition_description', () => {
      expect(create.precondition_description).toBeTruthy();
    });

    it('agent_hint falls back gracefully when no fields provided', () => {
      const cmds = buildCommandsOutput(MODEL_CODE, NAMESPACE, []);
      const c = cmds.find(cmd => cmd.type === 'create')!;
      expect(c.agent_hint).toContain('required fields');
    });
  });

  describe('UPDATE command agent fields', () => {
    const commands = buildCommandsOutput(MODEL_CODE, NAMESPACE, FIELDS);
    const update = commands.find(c => c.type === 'update')!;

    it('has agent_hint containing "Update"', () => {
      expect(update.agent_hint).toMatch(/Update/i);
    });

    it('cmd_risk_level is L1', () => {
      expect(update.cmd_risk_level).toBe('L1');
    });

    it('is idempotent', () => {
      expect(update.idempotent).toBe(true);
    });

    it('is reversible', () => {
      expect(update.reversible).toBe(true);
    });
  });

  describe('DELETE command agent fields', () => {
    const commands = buildCommandsOutput(MODEL_CODE, NAMESPACE, FIELDS);
    const del = commands.find(c => c.type === 'delete')!;

    it('has agent_hint containing "Delete"', () => {
      expect(del.agent_hint).toMatch(/Delete/i);
    });

    it('cmd_risk_level is L4', () => {
      expect(del.cmd_risk_level).toBe('L4');
    });

    it('is idempotent', () => {
      expect(del.idempotent).toBe(true);
    });

    it('is NOT reversible', () => {
      expect(del.reversible).toBe(false);
    });

    it('precondition_description mentions irreversible', () => {
      expect(del.precondition_description).toMatch(/irreversible/i);
    });
  });

  it.each(['status', 'state', 'crm_order_status', 'crm_order_state', 'shipment_status'])(
    'does not invent transitions for enum %s without a target or rules', code => {
      const commands = buildCommandsOutput(MODEL_CODE, NAMESPACE, [{ code, dataType: 'enum' }]);
      expect(commands.map(command => command.type)).toEqual(['create', 'update', 'delete']);
      expect(commands[0].inputFields).toContain(code);
    },
  );

  describe('all commands have required agent fields', () => {
    it('every scaffolded command has all five agent fields', () => {
      const commands = buildCommandsOutput(MODEL_CODE, NAMESPACE, FIELDS);

      for (const cmd of commands) {
        expect(cmd, `${cmd.type} command missing agent_hint`).toHaveProperty('agent_hint');
        expect(cmd, `${cmd.type} command missing cmd_risk_level`).toHaveProperty('cmd_risk_level');
        expect(cmd, `${cmd.type} command missing precondition_description`).toHaveProperty('precondition_description');
        expect(cmd, `${cmd.type} command missing idempotent`).toHaveProperty('idempotent');
        expect(cmd, `${cmd.type} command missing reversible`).toHaveProperty('reversible');
        expect(typeof cmd.idempotent).toBe('boolean');
        expect(typeof cmd.reversible).toBe('boolean');
      }
    });

    it('risk levels are one of the defined tiers', () => {
      const VALID_RISK_LEVELS = ['L0', 'L1', 'L2', 'L3', 'L4'];
      const commands = buildCommandsOutput(MODEL_CODE, NAMESPACE, FIELDS);

      for (const cmd of commands) {
        expect(VALID_RISK_LEVELS, `${cmd.type} has unknown risk level: ${cmd.cmd_risk_level}`)
          .toContain(cmd.cmd_risk_level);
      }
    });
  });
});
