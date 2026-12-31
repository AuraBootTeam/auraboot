import { describe, expect, it } from 'vitest';
import { businessForms, businessTemplate } from '../templates/BusinessFormTemplate';

describe('business form templates', () => {
  it.each(businessForms)(
    'keeps unbound mandatory fields and their dictionary in $id',
    (scenario) => {
      const mapping = Object.fromEntries(scenario.slots.map(([key]) => [key, 'bound_' + key]));
      const model = {
        modelCode: 'sample',
        label: 'Region',
        code: 'region',
        component: 'select',
        required: true,
        dictCode: 'regions',
      };
      const fields = [
        model,
        { ...model, code: 'optional', required: false },
        { ...model, code: mapping[scenario.slots[0][0]] },
      ];
      const blocks = businessTemplate(scenario, mapping, fields, 'en').build();
      const details = blocks[0].blocks?.find((b) => b.id === 'details')?.blocks;
      expect(details?.map((b) => b.field)).toEqual([...Object.values(mapping), 'region']);
      expect(details?.at(-1)?.props).toMatchObject({
        required: true,
        component: 'select',
        dictCode: 'regions',
      });
    },
  );
});
