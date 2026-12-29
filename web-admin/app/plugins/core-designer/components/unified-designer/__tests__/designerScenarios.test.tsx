import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UnifiedDesignerWorkbench } from '../workbench/UnifiedDesignerWorkbench';
import { formJsonProjection, mergeFormJson } from '../inspector/formProperties';
import { findBlockById } from '../utils/recursiveBlockWalker';
import type { ModelFieldDefinition, PageSchemaV3 } from '../types';

const formDocument: PageSchemaV3 = {
  schemaVersion: 3,
  kind: 'form',
  id: 'demo_form',
  title: { en: 'Demo Form', 'zh-CN': '演示表单' },
  modelCode: 'customer',
  blocks: [
    {
      id: 'form_root',
      blockType: 'form',
      title: { en: 'Demo', 'zh-CN': '演示' },
      layout: { span: 12 },
      blocks: [
        {
          id: 'section_basic',
          blockType: 'form-section',
          title: { en: 'Basic', 'zh-CN': '基本信息' },
          layout: { span: 12 },
          blocks: [
            { id: 'field_name', blockType: 'field', field: 'name', layout: { span: 6 }, props: { label: 'Name', component: 'input' } },
          ],
        },
      ],
    },
  ],
};

const modelFields: Record<string, ModelFieldDefinition[]> = {
  customer: [
    { modelCode: 'customer', code: 'email', label: 'Email', type: 'email', component: 'input' },
    { modelCode: 'customer', code: 'ltv', label: 'Lifetime value', type: 'decimal', virtual: true },
    { modelCode: 'customer', code: 'status', label: 'Status', type: 'enum', dictCode: 'cs' },
  ],
};

function openFieldsForSection() {
  render(<UnifiedDesignerWorkbench initialDocument={formDocument} modelFieldsByModel={modelFields} />);
  fireEvent.click(screen.getByTestId('outline-item-section_basic'));
  fireEvent.click(screen.getByTestId('resource-tab-fields'));
}

describe('Designer scenarios (form kind)', () => {
  it('renders the form kind label on the canvas band, not Composite', () => {
    render(<UnifiedDesignerWorkbench initialDocument={formDocument} modelFieldsByModel={modelFields} />);
    const band = screen.getByTestId('canvas-root-drop-zone');
    expect(band).toHaveTextContent('表单');
    expect(band).not.toHaveTextContent('组合页面');
    expect(band).not.toHaveTextContent('Composite');
  });

  it('updates the page title and extension from the synthetic form root in undoable steps', () => {
    const changed = vi.fn();
    render(<UnifiedDesignerWorkbench initialDocument={formDocument} onDocumentChange={changed} />);
    fireEvent.click(screen.getByTestId('outline-item-form_root'));
    fireEvent.change(screen.getByTestId('inspector-field-title'), { target: { value: '客户登记' } });
    const latest = () => changed.mock.lastCall?.[0] as PageSchemaV3;
    expect(latest().title).toMatchObject({ 'zh-CN': '客户登记' });
    expect(latest().blocks[0].title).toEqual(latest().title);
    fireEvent.click(screen.getByTestId('inspector-tab-advanced'));
    fireEvent.change(screen.getByTestId('inspector-json-extension'), {
      target: { value: '{"formPresentation":{"columns":3}}' },
    });
    fireEvent.click(screen.getByTestId('inspector-json-apply-extension'));
    expect(latest().extension?.formPresentation).toEqual({ columns: 3 });
    fireEvent.click(screen.getByTestId('designer-undo'));
    expect(latest().extension).toBeUndefined();
    expect(latest().title).toMatchObject({ 'zh-CN': '客户登记' });
  });

  it('uses the active locale for field options and drops stale upload settings on rebinding', () => {
    const doc = structuredClone(formDocument);
    const field = doc.blocks[0].blocks![0].blocks![0];
    field.props = { component: 'upload', multiple: true, maxFiles: 3, helpText: 'Contact' };
    const changed = vi.fn();
    render(<UnifiedDesignerWorkbench
      initialDocument={doc}
      modelFieldsByModel={{ customer: [{
        modelCode: 'customer', code: 'email', label: { en: 'Email', 'zh-CN': '邮箱' }, component: 'input',
      }] }}
      onDocumentChange={changed}
    />);
    fireEvent.click(screen.getByTestId('outline-item-field_name'));
    const selector = screen.getByTestId('inspector-field-field');
    expect(selector).toHaveTextContent('邮箱 (email)');
    fireEvent.change(selector, { target: { value: 'email' } });
    const props = changed.mock.lastCall?.[0].blocks[0].blocks[0].blocks[0].props;
    expect(props).toMatchObject({ component: 'input', helpText: 'Contact', label: { en: 'Email', 'zh-CN': '邮箱' } });
    expect(screen.getByTestId('inspector-field-props.label')).toHaveValue('邮箱');
    expect(props).not.toHaveProperty('multiple');
    expect(props).not.toHaveProperty('maxFiles');
  });

  it('inherits section columns on insert and keeps explicit widths intact', () => {
    const doc = structuredClone(formDocument);
    doc.blocks[0].blocks![0].props = { columns: 3 };
    render(<UnifiedDesignerWorkbench initialDocument={doc} modelFieldsByModel={modelFields} />);
    fireEvent.click(screen.getByTestId('outline-item-section_basic'));
    fireEvent.click(screen.getByTestId('resource-tab-fields'));
    fireEvent.click(screen.getByTestId('model-field-email'));
    expect(screen.getByTestId('canvas-block-field_email')).toHaveAttribute('data-layout-span', '4');
    expect(screen.getByTestId('canvas-block-field_name')).toHaveAttribute('data-layout-span', '6');
    fireEvent.click(screen.getByTestId('designer-mode-preview'));
    expect(screen.getByTestId('runtime-field-field_email')).toHaveStyle({ gridColumn: 'span 4 / span 4' });
  });

  it('localizes form copy for the v4 validator without translating technical codes', () => {
    const changed = vi.fn();
    render(<UnifiedDesignerWorkbench initialDocument={formDocument} onDocumentChange={changed} />);
    fireEvent.click(screen.getByTestId('outline-item-field_name'));
    for (const key of ['label', 'placeholder', 'helpText', 'dictCode']) {
      fireEvent.change(screen.getByTestId('inspector-field-props.' + key + (key === 'dictCode' ? '-manual' : '')), {
        target: { value: '客户名称' },
      });
    }
    const text = { 'zh-CN': '客户名称' };
    expect(changed.mock.lastCall?.[0].blocks[0].blocks[0].blocks[0].props).toMatchObject({
      label: text, placeholder: text, helpText: text, dictCode: '客户名称',
    });
  });

  it('shows the required state inherited from metadata until the author overrides it', () => {
    render(<UnifiedDesignerWorkbench
      initialDocument={formDocument}
      modelFieldsByModel={{ customer: [{ modelCode: 'customer', code: 'name', label: 'Name', required: true }] }}
    />);
    fireEvent.click(screen.getByTestId('outline-item-field_name'));
    const required = screen.getByTestId('inspector-field-props.required');
    expect(required).toBeChecked();
    fireEvent.click(required);
    expect(required).not.toBeChecked();
  });

  it('flags a virtual model field with the virtual badge and count in the field library', () => {
    openFieldsForSection();
    expect(screen.getByTestId('model-field-virtual-ltv')).toBeInTheDocument();
    expect(screen.getByTestId('model-field-virtual-ltv')).toHaveTextContent('虚拟');
    // non-virtual fields carry no badge
    expect(screen.queryByTestId('model-field-virtual-email')).not.toBeInTheDocument();
    // footer count: 1 virtual of 3 fields
    expect(screen.getByTestId('field-palette')).toHaveTextContent('1 虚拟');
  });

  it('binds a model field into the selected section with auto component + data type', () => {
    const changed = vi.fn();
    render(<UnifiedDesignerWorkbench initialDocument={formDocument} modelFieldsByModel={modelFields} onDocumentChange={changed} />);
    fireEvent.click(screen.getByTestId('outline-item-section_basic'));
    fireEvent.click(screen.getByTestId('resource-tab-fields'));
    fireEvent.click(screen.getByTestId('model-field-email'));

    const created = screen.getByTestId('canvas-block-field_email');
    expect(created).toBeInTheDocument();
    expect(screen.getByTestId('inspector-selected-id')).toHaveTextContent('field_email');
    expect(screen.getByTestId('inspector-field-props.component')).toHaveValue('input');
    expect(screen.queryByTestId('inspector-field-props.dataType')).not.toBeInTheDocument();
    expect(findBlockById(changed.mock.lastCall?.[0].blocks, 'field_email')?.block.props?.dataType).toBe('email');
  });

  it('binds a virtual field and maps its decimal type to a number component', () => {
    const changed = vi.fn();
    render(<UnifiedDesignerWorkbench initialDocument={formDocument} modelFieldsByModel={modelFields} onDocumentChange={changed} />);
    fireEvent.click(screen.getByTestId('outline-item-section_basic'));
    fireEvent.click(screen.getByTestId('resource-tab-fields'));
    fireEvent.click(screen.getByTestId('model-field-ltv'));

    expect(screen.getByTestId('canvas-block-field_ltv')).toBeInTheDocument();
    expect(screen.getByTestId('inspector-field-props.component')).toHaveValue('number');
    expect(screen.queryByTestId('inspector-field-props.dataType')).not.toBeInTheDocument();
    expect(findBlockById(changed.mock.lastCall?.[0].blocks, 'field_ltv')?.block.props?.dataType).toBe('decimal');
  });

  it('saves the document with the newly bound model field (save roundtrip)', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <UnifiedDesignerWorkbench
        initialDocument={formDocument}
        modelFieldsByModel={modelFields}
        onSave={onSave}
      />,
    );
    fireEvent.click(screen.getByTestId('outline-item-section_basic'));
    fireEvent.click(screen.getByTestId('resource-tab-fields'));
    fireEvent.click(screen.getByTestId('model-field-email'));

    expect(screen.getByTestId('designer-dirty-state')).toHaveTextContent('未保存');
    fireEvent.click(screen.getByTestId('designer-save'));

    await screen.findByText('已保存');
    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0] as PageSchemaV3;
    const boundField = findBlockById(saved.blocks, 'field_email');
    expect(boundField?.block.field).toBe('email');
    expect(boundField?.block.props?.component).toBe('input');
  });

  it('deletes a nested block via the canvas delete control and persists the removal', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <UnifiedDesignerWorkbench
        initialDocument={formDocument}
        modelFieldsByModel={modelFields}
        onSave={onSave}
      />,
    );
    expect(screen.getByTestId('canvas-block-field_name')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('block-delete-field_name'));

    expect(screen.queryByTestId('canvas-block-field_name')).not.toBeInTheDocument();
    expect(screen.getByTestId('designer-dirty-state')).toHaveTextContent('未保存');

    fireEvent.click(screen.getByTestId('designer-save'));
    await screen.findByText('已保存');
    const saved = onSave.mock.calls[0][0] as PageSchemaV3;
    expect(findBlockById(saved.blocks, 'field_name')).toBeNull();
  });

  it('does not expose a delete control for the single root container', () => {
    render(<UnifiedDesignerWorkbench initialDocument={formDocument} modelFieldsByModel={modelFields} />);
    expect(screen.getByTestId('canvas-block-form_root')).toBeInTheDocument();
    expect(screen.queryByTestId('block-delete-form_root')).not.toBeInTheDocument();
  });
});

const listDocument: PageSchemaV3 = {
  schemaVersion: 3,
  kind: 'list',
  id: 'demo_list',
  title: { 'zh-CN': '演示列表', en: 'Demo List' },
  modelCode: 'customer',
  blocks: [
    {
      id: 'list_root',
      blockType: 'list',
      layout: { span: 12 },
      blocks: [
        { id: 'filters', blockType: 'filter-bar', region: 'filters', layout: { span: 12 }, blocks: [] },
        {
          id: 'tbl',
          blockType: 'table',
          layout: { span: 12 },
          blocks: [{ id: 'col_name', blockType: 'column', field: 'name', props: { label: 'Name' } }],
        },
      ],
    },
  ],
};

describe('Designer scenarios (list kind)', () => {
  it('collapses the palette to list blocks and hides other page kinds', () => {
    render(<UnifiedDesignerWorkbench initialDocument={listDocument} modelFieldsByModel={modelFields} />);
    expect(screen.getByTestId('canvas-root-drop-zone')).toHaveTextContent('列表');
    fireEvent.click(screen.getByTestId('resource-tab-blocks'));
    expect(screen.getByTestId('palette-add-table')).toBeInTheDocument();
    expect(screen.getByTestId('palette-add-filter-bar')).toBeInTheDocument();
    expect(screen.queryByTestId('palette-add-form-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('palette-add-detail')).not.toBeInTheDocument();
    expect(screen.queryByTestId('palette-add-dashboard')).not.toBeInTheDocument();
    // field-like leaf blocks are never in the palette
    expect(screen.queryByTestId('palette-add-column')).not.toBeInTheDocument();
    expect(screen.queryByTestId('palette-add-filter-field')).not.toBeInTheDocument();
  });

  it('binds a model field as a column under a table', () => {
    render(<UnifiedDesignerWorkbench initialDocument={listDocument} modelFieldsByModel={modelFields} />);
    fireEvent.click(screen.getByTestId('outline-item-tbl'));
    fireEvent.click(screen.getByTestId('resource-tab-fields'));
    fireEvent.click(screen.getByTestId('model-field-email'));
    expect(screen.getByTestId('canvas-block-column_email')).toBeInTheDocument();
    expect(screen.getByTestId('inspector-selected-id')).toHaveTextContent('column_email');
  });

  it('binds a model field as a filter-field under a filter bar', () => {
    render(<UnifiedDesignerWorkbench initialDocument={listDocument} modelFieldsByModel={modelFields} />);
    fireEvent.click(screen.getByTestId('outline-item-filters'));
    fireEvent.click(screen.getByTestId('resource-tab-fields'));
    fireEvent.click(screen.getByTestId('model-field-status'));
    expect(screen.getByTestId('canvas-block-filter_status')).toBeInTheDocument();
    expect(screen.getByTestId('inspector-selected-id')).toHaveTextContent('filter_status');
  });
});

const detailDocument: PageSchemaV3 = {
  schemaVersion: 3,
  kind: 'detail',
  id: 'demo_detail',
  title: { 'zh-CN': '演示详情', en: 'Demo Detail' },
  modelCode: 'customer',
  blocks: [
    {
      id: 'detail_root',
      blockType: 'detail',
      layout: { span: 12 },
      blocks: [{ id: 'dsec', blockType: 'detail-section', layout: { span: 12 }, blocks: [] }],
    },
  ],
};

describe('Designer scenarios (detail kind)', () => {
  it('collapses the palette to detail blocks and binds a field into a detail section', () => {
    render(<UnifiedDesignerWorkbench initialDocument={detailDocument} modelFieldsByModel={modelFields} />);
    expect(screen.getByTestId('canvas-root-drop-zone')).toHaveTextContent('详情');
    fireEvent.click(screen.getByTestId('resource-tab-blocks'));
    expect(screen.getByTestId('palette-add-detail-section')).toBeInTheDocument();
    expect(screen.queryByTestId('palette-add-form-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('palette-add-list')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('resource-tab-outline'));
    fireEvent.click(screen.getByTestId('outline-item-dsec'));
    fireEvent.click(screen.getByTestId('resource-tab-fields'));
    fireEvent.click(screen.getByTestId('model-field-email'));
    expect(screen.getByTestId('canvas-block-field_email')).toBeInTheDocument();
  });
});

const dashboardDocument: PageSchemaV3 = {
  schemaVersion: 3,
  kind: 'dashboard',
  id: 'demo_dash',
  title: { 'zh-CN': '演示仪表盘', en: 'Demo Dashboard' },
  blocks: [
    {
      id: 'dash_root',
      blockType: 'dashboard',
      layout: { span: 12, type: 'dashboard-grid', cols: 12, rowHeight: 80, gap: 16 },
      blocks: [],
    },
  ],
};

describe('Designer scenarios (dashboard kind)', () => {
  it('exposes only widget blocks in the palette', () => {
    render(<UnifiedDesignerWorkbench initialDocument={dashboardDocument} />);
    expect(screen.getByTestId('canvas-root-drop-zone')).toHaveTextContent('仪表盘');
    fireEvent.click(screen.getByTestId('resource-tab-blocks'));
    expect(screen.getByTestId('palette-add-widget')).toBeInTheDocument();
    expect(screen.queryByTestId('palette-add-form-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('palette-add-table')).not.toBeInTheDocument();
    expect(screen.queryByTestId('palette-add-detail-section')).not.toBeInTheDocument();
  });
});

describe('Form inspector advanced settings', () => {
  const paths = ['extension.formPresentation.labelWidth'];
  const source = { auditNote: 'keep', formPresentation: { labelWidth: 120, custom: true } };

  it('preserves imported sibling keys when the last editable value is cleared', () => {
    expect(formJsonProjection(paths, 'extension', source)).toEqual({ formPresentation: { labelWidth: 120 } });
    expect(mergeFormJson(paths, 'extension', source, {})).toEqual({
      unsupported: [], value: { auditNote: 'keep', formPresentation: { custom: true } },
    });
  });

  it('rejects unknown nested keys and invalid groups but leaves query parameter names open', () => {
    expect(mergeFormJson(paths, 'extension', source, { formPresentation: { custom: false } }).unsupported)
      .toEqual(['formPresentation.custom']);
    expect(mergeFormJson(paths, 'extension', source, { formPresentation: [] }).unsupported)
      .toEqual(['formPresentation']);
    const data = { parameters: { keyword: 'A', range: [1, 2] } };
    expect(mergeFormJson(['dataSource.parameters'], 'dataSource', {}, data))
      .toEqual({ unsupported: [], value: data });
  });
});

describe('Form studio', () => {
  it('uses the action label independently of the drawer title and renders the authored divider', () => {
    const doc = structuredClone(formDocument);
    doc.blocks[0].blocks?.push(
      { id: 'rule', blockType: 'divider', title: 'Details' },
      { id: 'open', blockType: 'action', title: 'Drawer title', actionType: 'drawer', props: { label: 'Show details' } },
    );
    render(<UnifiedDesignerWorkbench initialDocument={doc} />);
    expect(screen.getByTestId('canvas-block-open')).toHaveTextContent('Show details');
    expect(screen.getByTestId('canvas-content-rule')).toHaveTextContent('Details');
  });

  it('keeps width presets, undo and inline labels in sync with the document', () => {
    const changed = vi.fn();
    render(<UnifiedDesignerWorkbench initialDocument={formDocument} onDocumentChange={changed} />);
    fireEvent.click(screen.getByTestId('outline-item-field_name'));
    const field = () => screen.getByTestId('canvas-block-field_name');
    fireEvent.click(screen.getByTestId('studio-width-12'));
    expect(field()).toHaveAttribute('data-layout-span', '12');
    fireEvent.click(screen.getByTestId('designer-undo'));
    expect(field()).toHaveAttribute('data-layout-span', '6');
    expect(screen.getByTestId('studio-width-6')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('canvas-field-preview-field_name')).toHaveAttribute('inert');
    fireEvent.click(screen.getByTestId('studio-width-9'));
    expect(field()).toHaveAttribute('data-layout-span', '9');
    fireEvent.click(screen.getByTestId('studio-width-auto'));
    expect(screen.getByTestId('studio-width-auto')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.doubleClick(field());
    const input = screen.getByTestId('studio-rename');
    fireEvent.change(input, { target: { value: '企业全称' } });
    fireEvent.blur(input);
    const latest = changed.mock.lastCall?.[0] as PageSchemaV3;
    expect(findBlockById(latest.blocks, 'field_name')?.block.props?.label).toMatchObject({ 'zh-CN': '企业全称' });
  });

  it('inserts the chosen control into the selected section and supports undo', () => {
    const changed = vi.fn();
    render(<UnifiedDesignerWorkbench initialDocument={formDocument} onDocumentChange={changed} modelFieldsByModel={modelFields} />);
    fireEvent.click(screen.getByTestId('outline-item-section_basic'));
    fireEvent.click(screen.getByTestId('resource-tab-blocks'));
    fireEvent.click(screen.getByTestId('studio-add-moneyinput'));
    const fields = () => (changed.mock.lastCall?.[0] as PageSchemaV3).blocks[0].blocks?.[0].blocks;
    expect(fields()).toHaveLength(2);
    expect(fields()?.[1]?.props?.component).toBe('moneyinput');
    fireEvent.change(screen.getByTestId('inspector-field-field'), { target: { value: 'ltv' } });
    expect(fields()?.[1]).toMatchObject({ field: 'ltv', props: { component: 'moneyinput', dataType: 'decimal' } });
    fireEvent.click(screen.getByTestId('designer-undo'));
    fireEvent.click(screen.getByTestId('designer-undo'));
    expect(fields()).toHaveLength(1);
  });
});
