/**
 * Regression spec for the unified-designer overhaul (PR feat/unified-designer-overhaul).
 *
 * Guards the three headline fixes on a real form-kind page:
 *  - canvas band shows the localized page-kind label (表单), not the old
 *    hardcoded "Composite canvas"
 *  - the Blocks palette collapses to the page kind: a form page exposes form
 *    blocks only (no List/Detail/Dashboard), and never the bare placeholder
 *    leaf blocks (field/column/filter-field)
 *  - dragging a model field from the Fields library binds it as a real field
 *    block via @dnd-kit (the drag layer that unit tests mock out)
 *
 * The form page is discovered from /api/pages so the spec is portable across
 * seeds. Default UI locale is zh-CN.
 *
 * Dimensions: D1 (auth/session), D6 (designer canvas), D9 (regression guard)
 */

import { test, expect } from '../../fixtures';
import type { Locator, Page } from '@playwright/test';
import { uniqueId } from '../helpers';
import { serializePageTreeToFlat } from '../../../app/plugins/core-designer/components/unified-designer/persistence/flatPageSerializer';
import type { PageSchemaV3 } from '../../../app/plugins/core-designer/components/unified-designer/types';

type TestBlock = {
  id: string;
  blockType?: string;
  title?: string;
  field?: string;
  actionType?: string;
  widgetType?: string;
  layout?: Record<string, unknown>;
  props?: Record<string, unknown>;
  blocks?: TestBlock[];
  fields?: Array<string | Record<string, unknown>>;
  columns?: Array<string | Record<string, unknown>>;
  tabs?: Array<Record<string, unknown>>;
  span?: number;
};
type CreatedDesignerPage = { pageKey: string; pid: string };

/**
 * Seed helper: authors pages as readable v3 trees, then stores them through the
 * designer's own v4 flat serializer — the exact dialect `savePageSchemaV3`
 * persists. `designerRootId` keeps the synthetic kind-root (and therefore every
 * outline-item-* id) stable across boot and save/reload cycles.
 */
function postFlatPageDoc(doc: {
  name: string;
  pageKey: string;
  title: string;
  kind: 'form' | 'list' | 'detail';
  modelCode: string;
  extension: Record<string, unknown>;
  wrappedBlocks: unknown[];
}): Record<string, unknown> {
  const tree = {
    schemaVersion: 3 as const,
    kind: doc.kind,
    id: doc.pageKey,
    pageKey: doc.pageKey,
    modelCode: doc.modelCode,
    title: doc.title,
    layout: undefined,
    blocks: doc.wrappedBlocks,
    extension: doc.extension,
  } as unknown as PageSchemaV3;
  const flat = serializePageTreeToFlat(tree);
  return {
    name: doc.name,
    pageKey: doc.pageKey,
    title: doc.title,
    kind: doc.kind,
    modelCode: doc.modelCode,
    schemaVersion: flat.schemaVersion,
    blocks: flat.blocks,
    extension: { ...doc.extension, designerRootId: flat.rootBlockId ?? `${doc.kind}_root` },
  };
}
type AdvancedContainerBlockType = 'repeater' | 'subform';
type ListBlockMoveType = 'table' | 'filter-bar' | 'action-bar' | 'widget';
type LeafBlockMoveType = 'column' | 'filter-field';
type ActionLeafParentType = 'action-bar' | 'table';
type ActionLeafCrossParentRoute = { source: ActionLeafParentType; target: ActionLeafParentType };

async function createFormPage(page: Page, columns?: number): Promise<CreatedDesignerPage> {
  const id = uniqueId('udw_kind');
  const pageKey = `udw_kind_${id}`;
  const resp = await page.request.post('/api/pages', {
    data: postFlatPageDoc({
      name: `UDW kind ${id}`,
      pageKey,
      title: `UDW kind ${id}`,
      kind: 'form',
      modelCode: 'page_schema',
      wrappedBlocks: [
        {
          id: 'form_root',
          blockType: 'form',
          title: 'Form root',
          dataSource: { model: 'page_schema' },
          layout: { span: 12 },
          blocks: [
            {
              id: 'section_main',
              blockType: 'form-section',
              title: 'Main section',
              props: { columns },
              layout: { span: 12 },
              blocks: [
                {
                  id: 'field_seed_name',
                  blockType: 'field',
                  field: 'name',
                  layout: { span: 6 },
                  props: { label: 'Seed name', component: 'input' },
                },
                {
                  id: 'field_seed_page_key',
                  blockType: 'field',
                  field: 'page_key',
                  layout: { span: 6 },
                  props: { label: 'Seed page key', component: 'input' },
                },
              ],
            },
          ],
        },
      ],
      extension: { e2e: true, scenario: 'unified-designer-kind-and-binding' },
    }),
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  return { pageKey, pid: String(body.data?.pid ?? '') };
}

async function createPaletteAuthoringFormPage(page: Page): Promise<CreatedDesignerPage> {
  const id = uniqueId('udw_palette_container');
  const pageKey = `udw_palette_container_${id}`;
  const resp = await page.request.post('/api/pages', {
    data: {
      name: `UDW palette container ${id}`,
      pageKey,
      title: `UDW palette container ${id}`,
      kind: 'form',
      modelCode: 'page_schema',
      schemaVersion: 4,
      blocks: [
        {
          id: 'section_main',
          blockType: 'form-section',
          title: 'Main section',
          fields: [],
          span: 12,
        },
      ],
      extension: {
        e2e: true,
        scenario: 'unified-designer-palette-container-authoring',
        designerRootId: 'form_root',
      },
    },
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

async function createCrossContainerFormPage(
  page: Page,
  options: { emptyTarget?: boolean } = {},
): Promise<CreatedDesignerPage> {
  const id = uniqueId('udw_cross_container');
  const pageKey = `udw_cross_container_${id}`;
  const targetBlocks = options.emptyTarget
    ? []
    : [
        {
          id: 'field_target_email',
          blockType: 'field',
          field: 'description',
          layout: { span: 6 },
          props: { label: 'Target email', component: 'textarea' },
        },
        {
          id: 'field_target_status',
          blockType: 'field',
          field: 'status',
          layout: { span: 6 },
          props: { label: 'Target status', component: 'select' },
        },
      ];
  const resp = await page.request.post('/api/pages', {
    data: postFlatPageDoc({
      name: `UDW cross container ${id}`,
      pageKey,
      title: `UDW cross container ${id}`,
      kind: 'form',
      modelCode: 'page_schema',
      wrappedBlocks: [
        {
          id: 'form_root',
          blockType: 'form',
          title: 'Form root',
          dataSource: { model: 'page_schema' },
          layout: { span: 12 },
          blocks: [
            {
              id: 'section_source',
              blockType: 'form-section',
              title: 'Source section',
              layout: { span: 12 },
              blocks: [
                {
                  id: 'field_source_name',
                  blockType: 'field',
                  field: 'name',
                  layout: { span: 6 },
                  props: { label: 'Source name', component: 'input' },
                },
                {
                  id: 'field_move_candidate',
                  blockType: 'field',
                  field: 'page_key',
                  layout: { span: 6 },
                  props: { label: 'Move candidate', component: 'input' },
                },
              ],
            },
            {
              id: 'section_target',
              blockType: 'form-section',
              title: 'Target section',
              layout: { span: 12 },
              blocks: targetBlocks,
            },
          ],
        },
      ],
      extension: { e2e: true, scenario: 'unified-designer-cross-container-move' },
    }),
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

async function createCrossContainerSubTableFormPage(
  page: Page,
  options: { emptyTarget?: boolean } = {},
): Promise<CreatedDesignerPage> {
  const id = uniqueId('udw_sub_table_move');
  const pageKey = `udw_sub_table_move_${id}`;
  // v4 dialect: sections carry fields only, so cross-container container moves
  // are re-based onto top-level siblings and an empty tab as the move target.
  const rootBlocks = [
    {
      id: 'section_source',
      blockType: 'form-section',
      title: 'Source section',
      fields: [
        {
          id: 'field_source_name',
          blockType: 'field',
          field: 'name',
          layout: { span: 6 },
          props: { label: 'Source name', component: 'input' },
        },
      ],
      span: 12,
    },
    ...(options.emptyTarget
      ? []
      : [
          {
            id: 'sub_table_target',
            blockType: 'sub-table',
            title: 'Target items',
            span: 12,
            blocks: [
              {
                id: 'target_col_status',
                blockType: 'column',
                field: 'status',
                props: { label: 'Target status' },
              },
            ],
          },
        ]),
    {
      id: 'sub_table_move_candidate',
      blockType: 'sub-table',
      title: 'Move candidate items',
      span: 12,
      blocks: [
        {
          id: 'candidate_col_title',
          blockType: 'column',
          field: 'name',
          props: { label: 'Candidate title' },
        },
        {
          id: 'candidate_action_add',
          blockType: 'action',
          actionType: 'create',
          props: { label: 'Add item' },
        },
      ],
    },
    ...(options.emptyTarget
      ? [
          {
            id: 'tabs_holder',
            blockType: 'tabs',
            title: 'Tabs holder',
            span: 12,
            blocks: [{ id: 'tab_empty', blockType: 'tab', title: 'Empty target tab', blocks: [] }],
          },
        ]
      : []),
  ];
  const resp = await page.request.post('/api/pages', {
    data: postFlatPageDoc({
      name: `UDW sub table move ${id}`,
      pageKey,
      title: `UDW sub table move ${id}`,
      kind: 'form',
      modelCode: 'page_schema',
      extension: { e2e: true, scenario: 'unified-designer-sub-table-cross-container-move' },
      wrappedBlocks: [
        {
          id: 'form_root',
          blockType: 'form',
          title: 'Form root',
          blocks: rootBlocks,
        },
      ],
    }),
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

async function createCrossContainerAdvancedContainerFormPage(
  page: Page,
  blockType: AdvancedContainerBlockType,
  options: { emptyTarget?: boolean } = {},
): Promise<CreatedDesignerPage> {
  const id = uniqueId(`udw_${blockType}_move`);
  const pageKey = `udw_${blockType}_move_${id}`;
  const candidateId = `${blockType}_move_candidate`;
  const targetId = `${blockType}_target`;
  const rootBlocks: TestBlock[] = [
    {
      id: 'section_source',
      blockType: 'form-section',
      title: 'Source section',
      fields: [
        {
          id: 'field_source_name',
          blockType: 'field',
          field: 'name',
          layout: { span: 6 },
          props: { label: 'Source name', component: 'input' },
        },
      ],
      span: 12,
    },
    ...(options.emptyTarget
      ? []
      : [
          {
            id: targetId,
            blockType,
            title: `Target ${blockType}`,
            span: 12,
            blocks: createAdvancedContainerChildren(blockType, 'target'),
          },
        ]),
    {
      id: candidateId,
      blockType,
      title: `Move candidate ${blockType}`,
      span: 12,
      blocks: createAdvancedContainerChildren(blockType, 'candidate'),
    },
    ...(options.emptyTarget
      ? [
          {
            id: 'tabs_holder',
            blockType: 'tabs',
            title: 'Tabs holder',
            span: 12,
            blocks: [{ id: 'tab_empty', blockType: 'tab', title: 'Empty target tab', blocks: [] }],
          },
        ]
      : []),
  ];

  const resp = await page.request.post('/api/pages', {
    data: postFlatPageDoc({
      name: `UDW ${blockType} move ${id}`,
      pageKey,
      title: `UDW ${blockType} move ${id}`,
      kind: 'form',
      modelCode: 'page_schema',
      wrappedBlocks: [
        {
          id: 'form_root',
          blockType: 'form',
          title: 'Form root',
          dataSource: { model: 'page_schema' },
          layout: { span: 12 },
          blocks: rootBlocks,
        },
      ],
      extension: { e2e: true, scenario: `unified-designer-${blockType}-cross-container-move` },
    }),
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

function createAdvancedContainerChildren(blockType: AdvancedContainerBlockType, prefix: 'candidate' | 'target') {
  if (blockType === 'repeater') {
    return [
      {
        id: `${prefix}_field_name`,
        blockType: 'field',
        field: 'name',
        layout: { span: 6 },
        props: { label: `${prefix} name`, component: 'input' },
      },
    ];
  }

  return [
    {
      id: `${prefix}_section_details`,
      blockType: 'form-section',
      title: `${prefix} details`,
      layout: { span: 12 },
      blocks: [
        {
          id: `${prefix}_field_name`,
          blockType: 'field',
          field: 'name',
          layout: { span: 6 },
          props: { label: `${prefix} name`, component: 'input' },
        },
      ],
    },
  ];
}

function expectAdvancedContainerChildren(
  savedBlocks: TestBlock[],
  blockType: AdvancedContainerBlockType,
  movedBlockId: string,
) {
  const movedBlock = findBlock(savedBlocks, movedBlockId);
  if (blockType === 'repeater') {
    expect(movedBlock?.blocks?.map((block) => block.id)).toEqual(['candidate_field_name']);
    return;
  }

  expect(movedBlock?.blocks?.map((block) => block.id)).toEqual(['candidate_section_details']);
  const movedSection = findBlock(savedBlocks, 'candidate_section_details');
  expect(movedSection?.blocks?.map((block) => block.id)).toEqual(['candidate_field_name']);
}

async function createCrossContainerActionBarFormPage(
  page: Page,
  options: { source: 'tab' | 'form' },
): Promise<CreatedDesignerPage> {
  const id = uniqueId(`udw_action_bar_${options.source}_move`);
  const pageKey = `udw_action_bar_${options.source}_move_${id}`;
  const rootBlocks =
    options.source === 'tab'
      ? [
          {
            id: 'tabs_holder',
            blockType: 'tabs',
            title: 'Tabs holder',
            layout: { span: 12 },
            blocks: [
              {
                id: 'tab_source',
                blockType: 'tab',
                title: 'Source tab',
                blocks: [
                  {
                    id: 'action_bar_move_candidate',
                    blockType: 'action-bar',
                    title: 'Move candidate actions',
                    region: 'toolbar',
                    layout: { span: 12 },
                    blocks: createActionBarChildren('candidate'),
                  },
                ],
              },
            ],
          },
          {
            id: 'section_target',
            blockType: 'form-section',
            title: 'Target section',
            layout: { span: 12 },
            blocks: [
              {
                id: 'field_target_name',
                blockType: 'field',
                field: 'name',
                layout: { span: 6 },
                props: { label: 'Target name', component: 'input' },
              },
            ],
          },
        ]
      : [
          {
            id: 'action_bar_move_candidate',
            blockType: 'action-bar',
            title: 'Move candidate actions',
            region: 'toolbar',
            layout: { span: 12 },
            blocks: createActionBarChildren('candidate'),
          },
          {
            id: 'tabs_holder',
            blockType: 'tabs',
            title: 'Tabs holder',
            layout: { span: 12 },
            blocks: [{ id: 'tab_empty', blockType: 'tab', title: 'Empty target tab', blocks: [] }],
          },
        ];

  const resp = await page.request.post('/api/pages', {
    data: postFlatPageDoc({
      name: `UDW action bar move ${id}`,
      pageKey,
      title: `UDW action bar move ${id}`,
      kind: 'form',
      modelCode: 'page_schema',
      wrappedBlocks: [
        {
          id: 'form_root',
          blockType: 'form',
          title: 'Form root',
          dataSource: { model: 'page_schema' },
          layout: { span: 12 },
          blocks: rootBlocks,
        },
      ],
      extension: {
        e2e: true,
        scenario: `unified-designer-action-bar-${options.source}-cross-container-move`,
      },
    }),
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

function createActionBarChildren(prefix: 'candidate') {
  return [
    {
      id: `${prefix}_action_submit`,
      blockType: 'action',
      actionType: 'submit',
      props: { label: 'Submit candidate' },
    },
    {
      id: `${prefix}_action_refresh`,
      blockType: 'action',
      actionType: 'refresh',
      props: { label: 'Refresh candidate' },
    },
  ];
}

function expectActionBarChildren(savedBlocks: TestBlock[], movedBlockId: string) {
  const movedBlock = findBlock(savedBlocks, movedBlockId);
  expect(movedBlock?.blocks?.map((block) => block.id)).toEqual([
    'candidate_action_submit',
    'candidate_action_refresh',
  ]);
}

async function createCrossContainerFormSectionPage(
  page: Page,
  options: { source: 'tab' | 'form' },
): Promise<CreatedDesignerPage> {
  const id = uniqueId(`udw_form_section_${options.source}_move`);
  const pageKey = `udw_form_section_${options.source}_move_${id}`;
  const rootBlocks =
    options.source === 'tab'
      ? [
          {
            id: 'tabs_holder',
            blockType: 'tabs',
            title: 'Tabs holder',
            layout: { span: 12 },
            blocks: [
              {
                id: 'tab_source',
                blockType: 'tab',
                title: 'Source tab',
                blocks: [createFormSectionMoveCandidate()],
              },
            ],
          },
          {
            id: 'section_target',
            blockType: 'form-section',
            title: 'Target section',
            layout: { span: 12 },
            blocks: [
              {
                id: 'target_field_title',
                blockType: 'field',
                field: 'title',
                layout: { span: 6 },
                props: { label: 'Target title', component: 'input' },
              },
            ],
          },
        ]
      : [
          createFormSectionMoveCandidate(),
          {
            id: 'tabs_holder',
            blockType: 'tabs',
            title: 'Tabs holder',
            layout: { span: 12 },
            blocks: [{ id: 'tab_empty', blockType: 'tab', title: 'Empty target tab', blocks: [] }],
          },
        ];

  const resp = await page.request.post('/api/pages', {
    data: postFlatPageDoc({
      name: `UDW form-section move ${id}`,
      pageKey,
      title: `UDW form-section move ${id}`,
      kind: 'form',
      modelCode: 'page_schema',
      wrappedBlocks: [
        {
          id: 'form_root',
          blockType: 'form',
          title: 'Form root',
          dataSource: { model: 'page_schema' },
          layout: { span: 12 },
          blocks: rootBlocks,
        },
      ],
      extension: {
        e2e: true,
        scenario: `unified-designer-form-section-${options.source}-cross-container-move`,
      },
    }),
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

function createFormSectionMoveCandidate() {
  return {
    id: 'form_section_move_candidate',
    blockType: 'form-section',
    title: 'Move candidate section',
    layout: { span: 12 },
    blocks: [
      {
        id: 'candidate_field_name',
        blockType: 'field',
        field: 'name',
        layout: { span: 6 },
        props: { label: 'Candidate name', component: 'input' },
      },
    ],
  };
}

function expectFormSectionChildren(savedBlocks: TestBlock[], movedBlockId: string) {
  const movedBlock = findBlock(savedBlocks, movedBlockId);
  expect(movedBlock?.blocks?.map((block) => block.id)).toEqual(['candidate_field_name']);
}

async function createCrossContainerListBlockPage(
  page: Page,
  blockType: ListBlockMoveType,
  options: { source: 'tab' | 'list' },
): Promise<CreatedDesignerPage> {
  const id = uniqueId(`udw_${blockType.replace('-', '_')}_${options.source}_move`);
  const pageKey = `udw_${blockType.replace('-', '_')}_${options.source}_move_${id}`;
  const candidateBlock = createListMoveCandidateBlock(blockType);
  const sourceTabsBlock = {
    id: 'tabs_holder',
    blockType: 'tabs',
    title: 'Tabs holder',
    layout: { span: 12 },
    blocks: [
      {
        id: 'tab_source',
        blockType: 'tab',
        title: 'Source tab',
        blocks: [candidateBlock],
      },
    ],
  };
  const targetActionBarBlock = {
    id: 'action_bar_target',
    blockType: 'action-bar',
    title: 'Target actions',
    region: 'toolbar',
    layout: { span: 12 },
    blocks: [
      {
        id: 'target_action_create',
        blockType: 'action',
        actionType: 'create',
        props: { label: 'Create target' },
      },
    ],
  };
  const targetTableBlock = {
    id: 'table_target',
    blockType: 'table',
    title: 'Target table',
    layout: { span: 12 },
    blocks: [
      {
        id: 'target_col_title',
        blockType: 'column',
        field: 'title',
        props: { label: 'Target title' },
      },
    ],
  };
  const actionBarAnchorTableBlock = {
    id: 'action_bar_anchor_table',
    blockType: 'table',
    title: 'Action bar anchor table',
    layout: { span: 12 },
    blocks: [],
  };
  const widgetAnchorTableBlock = {
    id: 'widget_anchor_table',
    blockType: 'table',
    title: 'Widget anchor table',
    layout: { span: 12 },
    blocks: [],
  };
  const rootBlocks =
    options.source === 'tab'
      ? blockType === 'action-bar'
        ? [actionBarAnchorTableBlock, sourceTabsBlock]
        : blockType === 'widget'
          ? [widgetAnchorTableBlock, sourceTabsBlock]
        : [sourceTabsBlock, targetActionBarBlock, targetTableBlock]
      : [
          candidateBlock,
          {
            id: 'tabs_holder',
            blockType: 'tabs',
            title: 'Tabs holder',
            layout: { span: 12 },
            blocks: [{ id: 'tab_empty', blockType: 'tab', title: 'Empty target tab', blocks: [] }],
          },
        ];

  const resp = await page.request.post('/api/pages', {
    data: postFlatPageDoc({
      name: `UDW ${blockType} move ${id}`,
      pageKey,
      title: `UDW ${blockType} move ${id}`,
      kind: 'list',
      modelCode: 'page_schema',
      wrappedBlocks: [
        {
          id: 'list_root',
          blockType: 'list',
          title: 'List root',
          dataSource: { model: 'page_schema' },
          layout: { span: 12 },
          blocks: rootBlocks,
        },
      ],
      extension: {
        e2e: true,
        scenario: `unified-designer-${blockType}-${options.source}-cross-container-move`,
      },
    }),
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

async function createCrossContainerLeafBlockListPage(
  page: Page,
  blockType: LeafBlockMoveType,
  options: { emptyTarget?: boolean } = {},
): Promise<CreatedDesignerPage> {
  const id = uniqueId(`udw_${blockType.replace('-', '_')}_leaf_move`);
  const pageKey = `udw_${blockType.replace('-', '_')}_leaf_move_${id}`;
  const isColumn = blockType === 'column';
  const sourceParentId = isColumn ? 'table_source' : 'filter_bar_source';
  const targetParentId = isColumn ? 'table_target' : 'filter_bar_target';
  const sourceAnchorId = isColumn ? 'source_col_name' : 'source_filter_keyword';
  const candidateId = isColumn ? 'column_move_candidate' : 'filter_field_move_candidate';
  const targetLeafId = isColumn ? 'target_col_title' : 'target_filter_status';
  const makeLeaf = (leafId: string, field: string, label: string) => ({
    id: leafId,
    blockType,
    field,
    props: { label },
  });
  const sourceParent = {
    id: sourceParentId,
    blockType: isColumn ? 'table' : 'filter-bar',
    title: isColumn ? 'Source table' : 'Source filters',
    layout: { span: 12 },
    blocks: [
      makeLeaf(sourceAnchorId, isColumn ? 'name' : 'page_key', 'Source anchor'),
      makeLeaf(candidateId, isColumn ? 'status' : 'status', 'Move candidate'),
    ],
  };
  const targetParent = {
    id: targetParentId,
    blockType: isColumn ? 'table' : 'filter-bar',
    title: isColumn ? 'Target table' : 'Target filters',
    layout: { span: 12 },
    blocks: options.emptyTarget
      ? []
      : [makeLeaf(targetLeafId, isColumn ? 'title' : 'status', 'Target leaf')],
  };

  const resp = await page.request.post('/api/pages', {
    data: postFlatPageDoc({
      name: `UDW ${blockType} leaf move ${id}`,
      pageKey,
      title: `UDW ${blockType} leaf move ${id}`,
      kind: 'list',
      modelCode: 'page_schema',
      wrappedBlocks: [
        {
          id: 'list_root',
          blockType: 'list',
          title: 'List root',
          dataSource: { model: 'page_schema' },
          layout: { span: 12 },
          blocks: [sourceParent, targetParent],
        },
      ],
      extension: {
        e2e: true,
        scenario: `unified-designer-${blockType}-leaf-cross-container-move`,
      },
    }),
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

async function createCrossContainerActionLeafListPage(
  page: Page,
  parentType: ActionLeafParentType,
  options: { emptyTarget?: boolean } = {},
): Promise<CreatedDesignerPage> {
  const id = uniqueId(`udw_${parentType.replace('-', '_')}_action_leaf_move`);
  const pageKey = `udw_${parentType.replace('-', '_')}_action_leaf_move_${id}`;
  const isActionBar = parentType === 'action-bar';
  const sourceParentId = isActionBar ? 'action_bar_source' : 'table_source';
  const targetParentId = isActionBar ? 'action_bar_target' : 'table_target';
  const sourceAnchorId = 'source_action_submit';
  const candidateId = 'action_move_candidate';
  const targetLeafId = 'target_action_view';
  const makeAction = (leafId: string, actionType: string, label: string) => ({
    id: leafId,
    blockType: 'action',
    actionType,
    props: { label },
  });
  const makeParent = (parentId: string, title: string, blocks: TestBlock[]) => ({
    id: parentId,
    blockType: parentType,
    title,
    region: isActionBar ? 'toolbar' : undefined,
    layout: { span: 12 },
    blocks,
  });
  const sourceParent = makeParent(sourceParentId, 'Source actions', [
    makeAction(sourceAnchorId, 'submit', 'Source anchor'),
    makeAction(candidateId, 'refresh', 'Move candidate'),
  ]);
  const targetParent = makeParent(
    targetParentId,
    'Target actions',
    options.emptyTarget ? [] : [makeAction(targetLeafId, 'view', 'Target leaf')],
  );

  const resp = await page.request.post('/api/pages', {
    data: {
      name: `UDW ${parentType} action leaf move ${id}`,
      pageKey,
      title: `UDW ${parentType} action leaf move ${id}`,
      kind: 'list',
      modelCode: 'page_schema',
      schemaVersion: 3,
      blocks: [
        {
          id: 'list_root',
          blockType: 'list',
          title: 'List root',
          dataSource: { model: 'page_schema' },
          layout: { span: 12 },
          blocks: [sourceParent, targetParent],
        },
      ],
      extension: {
        e2e: true,
        scenario: `unified-designer-${parentType}-action-leaf-cross-container-move`,
      },
    },
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

function getActionLeafParentBlockId(parentType: ActionLeafParentType, role: 'source' | 'target') {
  return parentType === 'action-bar' ? `action_bar_${role}` : `table_${role}`;
}

async function createCrossParentActionLeafListPage(
  page: Page,
  route: ActionLeafCrossParentRoute,
  options: { emptyTarget?: boolean } = {},
): Promise<CreatedDesignerPage> {
  const sourceKey = route.source === 'action-bar' ? 'ab' : 'tbl';
  const targetKey = route.target === 'action-bar' ? 'ab' : 'tbl';
  const id = uniqueId('udw_ax');
  const pageKey = `udw_ax_${sourceKey}_${targetKey}_${id}`;
  const sourceParentId = getActionLeafParentBlockId(route.source, 'source');
  const targetParentId = getActionLeafParentBlockId(route.target, 'target');
  const makeAction = (leafId: string, actionType: string, label: string) => ({
    id: leafId,
    blockType: 'action',
    actionType,
    props: { label },
  });
  const makeParent = (
    parentType: ActionLeafParentType,
    parentId: string,
    title: string,
    blocks: TestBlock[],
  ) => ({
    id: parentId,
    blockType: parentType,
    title,
    region: parentType === 'action-bar' ? 'toolbar' : undefined,
    layout: { span: 12 },
    blocks,
  });
  const sourceParent = makeParent(route.source, sourceParentId, 'Source actions', [
    makeAction('source_action_submit', 'submit', 'Source anchor'),
    makeAction('action_move_candidate', 'refresh', 'Move candidate'),
  ]);
  const targetParent = makeParent(
    route.target,
    targetParentId,
    'Target actions',
    options.emptyTarget ? [] : [makeAction('target_action_view', 'view', 'Target leaf')],
  );

  const resp = await page.request.post('/api/pages', {
    data: postFlatPageDoc({
      name: `UDW ax ${sourceKey} to ${targetKey} ${id}`,
      pageKey,
      title: `UDW ax ${sourceKey} to ${targetKey} ${id}`,
      kind: 'list',
      modelCode: 'page_schema',
      wrappedBlocks: [
        {
          id: 'list_root',
          blockType: 'list',
          title: 'List root',
          dataSource: { model: 'page_schema' },
          layout: { span: 12 },
          blocks: [sourceParent, targetParent],
        },
      ],
      extension: {
        e2e: true,
        scenario: `unified-designer-${route.source}-to-${route.target}-action-leaf-cross-parent-move`,
      },
    }),
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

function createListMoveCandidateBlock(blockType: ListBlockMoveType) {
  if (blockType === 'table') {
    return {
      id: 'table_move_candidate',
      blockType: 'table',
      title: 'Move candidate table',
      layout: { span: 12 },
      blocks: [
        {
          id: 'candidate_col_name',
          blockType: 'column',
          field: 'name',
          props: { label: 'Candidate name' },
        },
        {
          id: 'candidate_action_view',
          blockType: 'action',
          actionType: 'view',
          props: { label: 'View candidate' },
        },
      ],
    };
  }

  if (blockType === 'action-bar') {
    return {
      id: 'action_bar_move_candidate',
      blockType: 'action-bar',
      title: 'Move candidate actions',
      region: 'toolbar',
      layout: { span: 12 },
      blocks: createActionBarChildren('candidate'),
    };
  }

  if (blockType === 'widget') {
    return {
      id: 'widget_move_candidate',
      blockType: 'widget',
      widgetType: 'number-card',
      title: 'Move candidate widget',
      layout: { span: 12, x: 0, y: 0, w: 3, h: 2 },
      props: { title: 'Candidate metric', value: '42', suffix: 'widgets' },
    };
  }

  return {
    id: 'filter_bar_move_candidate',
    blockType: 'filter-bar',
    title: 'Move candidate filters',
    layout: { span: 12 },
    blocks: [
      {
        id: 'candidate_filter_status',
        blockType: 'filter-field',
        field: 'status',
        props: { label: 'Candidate status' },
      },
    ],
  };
}

function expectListBlockChildren(
  savedBlocks: TestBlock[],
  blockType: ListBlockMoveType,
  movedBlockId: string,
) {
  const movedBlock = findBlock(savedBlocks, movedBlockId);
  if (blockType === 'table') {
    expect(movedBlock?.blocks?.map((block) => block.id)).toEqual([
      'candidate_col_name',
      'candidate_action_view',
    ]);
    return;
  }

  if (blockType === 'action-bar') {
    expect(movedBlock?.blocks?.map((block) => block.id)).toEqual([
      'candidate_action_submit',
      'candidate_action_refresh',
    ]);
    return;
  }

  if (blockType === 'widget') {
    expect(movedBlock?.blocks ?? []).toEqual([]);
    // The flat v4 metric card IS the stat-card block; the designer's
    // number-card widget converges to it on save.
    expect(movedBlock?.blockType).toBe('stat-card');
    expect(movedBlock?.props?.title).toBe('Candidate metric');
    expect(movedBlock?.props?.value).toBe('42');
    expect(movedBlock?.props?.suffix).toBe('widgets');
    expect(movedBlock?.span).toBe(12);
    expect(movedBlock?.layout?.w).toBe(3);
    expect(movedBlock?.layout?.h).toBe(2);
    return;
  }

  expect(movedBlock?.blocks?.map((block) => block.id)).toEqual(['candidate_filter_status']);
}

async function createCrossKindGuardFormPage(page: Page): Promise<CreatedDesignerPage> {
  const id = uniqueId('udw_cross_kind_guard');
  const pageKey = `udw_cross_kind_guard_${id}`;
  const resp = await page.request.post('/api/pages', {
    data: postFlatPageDoc({
      name: `UDW cross kind guard ${id}`,
      pageKey,
      title: `UDW cross kind guard ${id}`,
      kind: 'form',
      modelCode: 'page_schema',
      wrappedBlocks: [
        {
          id: 'form_root',
          blockType: 'form',
          title: 'Form root',
          dataSource: { model: 'page_schema' },
          layout: { span: 12 },
          blocks: [
            {
              id: 'tabs_root',
              blockType: 'tabs',
              title: 'Tabs root',
              layout: { span: 12 },
              blocks: [
                {
                  id: 'tab_main',
                  blockType: 'tab',
                  title: 'Main tab',
                  blocks: [
                    {
                      id: 'section_main',
                      blockType: 'form-section',
                      title: 'Main section',
                      layout: { span: 12 },
                      blocks: [
                        {
                          id: 'field_inside_section',
                          blockType: 'field',
                          field: 'name',
                          layout: { span: 6 },
                          props: { label: 'Section field', component: 'input' },
                        },
                      ],
                    },
                    {
                      id: 'detail_section_from_detail',
                      blockType: 'detail-section',
                      title: 'Detail section from stale schema',
                      layout: { span: 12 },
                      blocks: [
                        {
                          id: 'field_inside_detail_section',
                          blockType: 'field',
                          field: 'description',
                          layout: { span: 12 },
                          props: { label: 'Invalid detail field', component: 'textarea' },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      extension: { e2e: true, scenario: 'unified-designer-cross-kind-guard' },
    }),
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

async function createIncompatibleContainerGuardFormPage(page: Page): Promise<CreatedDesignerPage> {
  const id = uniqueId('udw_incompatible_guard');
  const pageKey = `udw_incompatible_guard_${id}`;
  const resp = await page.request.post('/api/pages', {
    data: {
      name: `UDW incompatible guard ${id}`,
      pageKey,
      title: `UDW incompatible guard ${id}`,
      kind: 'form',
      modelCode: 'page_schema',
      schemaVersion: 3,
      blocks: [
        {
          id: 'form_root',
          blockType: 'form',
          title: 'Form root',
          dataSource: { model: 'page_schema' },
          layout: { span: 12 },
          blocks: [
            {
              id: 'section_source',
              blockType: 'form-section',
              title: 'Source section',
              layout: { span: 12 },
              blocks: [
                {
                  id: 'sub_table_source',
                  blockType: 'sub-table',
                  title: 'Source sub-table',
                  layout: { span: 12 },
                  blocks: [
                    {
                      id: 'column_move_candidate',
                      blockType: 'column',
                      field: 'name',
                      props: { label: 'Candidate column' },
                    },
                  ],
                },
              ],
            },
            {
              id: 'section_target',
              blockType: 'form-section',
              title: 'Target section',
              layout: { span: 12 },
              blocks: [
                {
                  id: 'field_target_name',
                  blockType: 'field',
                  field: 'name',
                  layout: { span: 6 },
                  props: { label: 'Target name', component: 'input' },
                },
              ],
            },
          ],
        },
      ],
      extension: { e2e: true, scenario: 'unified-designer-incompatible-container-guard' },
    },
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

async function createCrossKindWorkflowGuardListPage(page: Page): Promise<CreatedDesignerPage> {
  const id = uniqueId('udw_workflow_guard');
  const pageKey = `udw_workflow_guard_${id}`;
  const resp = await page.request.post('/api/pages', {
    data: {
      name: `UDW workflow guard ${id}`,
      pageKey,
      title: `UDW workflow guard ${id}`,
      kind: 'list',
      modelCode: 'page_schema',
      schemaVersion: 3,
      blocks: [
        {
          id: 'list_root',
          blockType: 'list',
          title: 'List root',
          dataSource: { model: 'page_schema' },
          layout: { span: 12 },
          blocks: [
            {
              id: 'tabs_root',
              blockType: 'tabs',
              title: 'Tabs root',
              layout: { span: 12 },
              blocks: [
                {
                  id: 'tab_main',
                  blockType: 'tab',
                  title: 'Main tab',
                  blocks: [
                    {
                      id: 'table_main',
                      blockType: 'table',
                      title: 'Main table',
                      layout: { span: 12 },
                      blocks: [
                        {
                          id: 'column_table_name',
                          blockType: 'column',
                          field: 'name',
                          props: { label: 'Name' },
                        },
                      ],
                    },
                    {
                      id: 'bpm_panel_from_detail',
                      blockType: 'bpm-panel',
                      title: 'Workflow panel from stale schema',
                      layout: { span: 12 },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      extension: { e2e: true, scenario: 'unified-designer-cross-kind-workflow-guard' },
    },
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const body = await resp.json();
  expect(body.code).toBe('0');
  expect(body.data?.pid).toBeTruthy();
  return { pageKey, pid: body.data.pid };
}

/**
 * Open the unified designer for a page key. On a cold dev Vite the very first
 * navigation can race optimizeDeps and render a transient "Application Error";
 * reload once (Vite is warm by then) before asserting on the workbench.
 */
async function openDesigner(page: Page, pagePid: string) {
  // The designer boot opens a governed authoring session, which needs the page
  // pid. GET /api/pages/page-key/{key} is the runtime endpoint and only serves
  // published baselines (draft pages 404 there by design), so these helpers
  // pass the created page's pid and boot the designer via ?pageId=.
  const workbench = page.getByTestId('unified-designer-workbench');
  const attempts = 4;
  for (let i = 0; i < attempts; i++) {
    if (i === 0) {
      await page.goto(`/unified-designer?pageId=${pagePid}`, { waitUntil: 'domcontentloaded' });
    } else {
      // Cold dev Vite re-runs optimizeDeps on the heavy designer route and can
      // render a transient "Application Error" until it settles; reload until ready.
      await page.reload({ waitUntil: 'domcontentloaded' });
    }
    try {
      await workbench.waitFor({ state: 'visible', timeout: i === attempts - 1 ? 45000 : 15000 });
      return;
    } catch {
      if (i === attempts - 1) throw new Error('unified-designer-workbench never became visible');
    }
  }
}

async function openBlocksResourceTab(page: Page) {
  const blocksTab = page.getByTestId('resource-tab-blocks');
  const firstPaletteItem = page.getByTestId('palette-add-form-section');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await blocksTab.click();
    if (await firstPaletteItem.isVisible().catch(() => false)) return;
  }
  await expect(firstPaletteItem).toBeVisible({ timeout: 10000 });
}

test.describe('Unified designer — kind collapse, i18n, model binding', () => {
  // The designer route pulls a heavy dep graph (@dnd-kit, lucide, react-router
  // framework). On a cold dev Vite the first load triggers optimizeDeps and can
  // need a couple of reloads to settle, which exceeds the default per-test budget.
  test.describe.configure({ timeout: 120_000 });

  test('Form Studio inserts controls, edits width and switches the preview device', async ({ page }) => {
    const { pid } = await createFormPage(page, 2);
    await openDesigner(page, pid);
    const id = (key: string) => page.getByTestId(key);
    await openBlocksResourceTab(page);
    await page.getByPlaceholder('搜索组件').fill('发票');
    await id('studio-add-upload').click();
    const fields = page.locator('[data-studio-block="field"]');
    await expect(fields).toHaveCount(3);
    await expect(id('inspector-field-props.component')).toHaveValue('upload');
    await id('inspector-tab-style').click();
    await id('studio-width-12').click();
    await expect(fields.last()).toHaveAttribute('data-layout-span', '12');
    await id('designer-undo').click();
    await id('designer-redo').click();
    await expect(fields.last()).toHaveAttribute('data-layout-span', '12');
    await id('studio-more').click();
    await expect(id('designer-export')).toBeVisible();
    await page.keyboard.press('Escape');
    await id('studio-device-mobile').click();
    await id('designer-mode-preview').click();
    await expect(id('preview-device-frame')).toHaveCSS('max-width', '375px');
    await id('studio-device-tablet').click();
    await expect(id('preview-device-frame')).toHaveCSS('max-width', '768px');
  });

  test('edits imported form columns and field properties without losing JSON drafts', async ({ page }, testInfo) => {
    const { pid } = await createFormPage(page, 2);
    await page.setViewportSize({ width: 1180, height: 820 });
    await openDesigner(page, pid);
    const byId = (id: string) => page.getByTestId(id);
    const capture = async (name: string) => {
      await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
    };
    await byId('outline-item-section_main').click();
    await byId('inspector-tab-style').click();
    const columns = byId('inspector-field-layout.columns');
    await expect(columns).toHaveValue('2');
    await expect(byId('canvas-field-preview-field_seed_name')).toBeVisible();
    await columns.fill('3');
    await expect(columns).toHaveValue('3');
    await capture('section');

    await byId('outline-item-field_seed_name').click();
    const search = page.getByRole('searchbox', { name: '搜索属性' });
    await search.fill('无此属性');
    await expect(page.getByText('未找到匹配的属性')).toBeVisible();
    await capture('search');
    await page.getByRole('button', { name: '清除搜索' }).click();
    await search.fill('标签');
    const label = byId('inspector-field-props.label');
    await label.fill('页面名称');
    await expect(byId('canvas-block-field_seed_name')).toContainText('页面名称');
    await search.clear();
    await byId('inspector-tab-advanced').click();
    const layout = byId('inspector-json-layout');
    await expect(byId('inspector-json-props')).toHaveValue(/"zh-CN": "页面名称"/);
    await layout.fill('{');
    await byId('inspector-json-apply-layout').click();
    await byId('inspector-json-props').fill(JSON.stringify({ label: '页面名称', component: 'input', required: true }));
    await byId('inspector-json-apply-props').click();
    await expect(layout).toHaveValue('{');
    await expect(byId('inspector-json-error-layout')).toBeVisible();
    await capture('advanced');
    await layout.fill('{}');
    await byId('inspector-json-apply-layout').click();
    await expect(byId('canvas-block-field_seed_name')).toHaveAttribute('data-layout-span', '4');
    await saveDesignerPage(page, pid);
    const readback = await page.request.get(`/api/pages/${pid}`);
    const body = await readback.json();
    expect(body.code).toBe('0');
    expect(body.data.blocks).toEqual(expect.arrayContaining([expect.objectContaining({
      id: 'section_main', columns: 3,
      fields: expect.arrayContaining([expect.objectContaining({ field: 'name', label: { 'zh-CN': '页面名称' }, required: true })]),
    })]));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await byId('outline-item-section_main').click();
    await byId('inspector-tab-style').click();
    await expect(columns).toHaveValue('3');
    await byId('outline-item-field_seed_name').click();
    await expect(label).toHaveValue('页面名称');
    await expect(byId('inspector-field-props.required')).toBeChecked();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(byId('canvas-field-preview-field_seed_name')).toBeVisible();
    // The model's display name can differ from this page's custom label.
    await expect(byId('inspector-field-field')).toHaveValue('name');
    await expect(byId('inspector-field-field').locator('option:checked')).toContainText('(name)');
    await expect(byId('canvas-block-field_seed_name')).toContainText('页面名称');
    await expect(byId('unified-inspector-host')).toBeInViewport();
    await capture('field');
    await byId('designer-mode-preview').click();
    await expect(byId('runtime-field-field_seed_name')).toContainText('页面名称');
    await expect(byId('runtime-field-field_seed_name')).toHaveCSS('grid-column-start', 'span 4');
    await capture('preview');
  });

  test('a form page collapses the palette and renders zh-CN copy', async ({ page }) => {
    const { pageKey: formKey, pid } = await createFormPage(page);
    await openDesigner(page, pid);

    // Canvas band shows the localized form kind label, not the old Composite text.
    const band = page.getByTestId('canvas-root-drop-zone');
    await expect(band).toContainText('表单');
    await expect(band).not.toContainText('组合页面');
    await expect(band).not.toContainText('Composite');

    // zh-CN designer chrome.
    await expect(page.getByTestId('resource-tab-blocks')).toHaveText('组件库');

    // Palette collapses to the form kind; other page kinds + placeholder leaves absent.
    await openBlocksResourceTab(page);
    await expect(page.getByTestId('palette-add-form-section')).toBeVisible();
    await expect(page.getByTestId('palette-add-list')).toHaveCount(0);
    await expect(page.getByTestId('palette-add-detail')).toHaveCount(0);
    await expect(page.getByTestId('palette-add-dashboard')).toHaveCount(0);
    await expect(page.getByTestId('palette-add-field')).toHaveCount(0);
    await expect(page.getByTestId('palette-add-column')).toHaveCount(0);
    await expect(page.getByTestId('palette-add-filter-field')).toHaveCount(0);
  });

  test('dragging a model field into a section binds a field block via @dnd-kit', async ({ page }) => {
    const { pageKey: formKey, pid } = await createFormPage(page);
    await openDesigner(page, pid);

    // Wait for the outline tree to populate before querying it.
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible({
      timeout: 15000,
    });

    // Select the first form-section from the outline.
    const sectionItem = page
      .locator('button[data-testid^="outline-item-"]')
      .filter({ hasText: /form-section|Form section|表单分组/ })
      .first();
    await expect(sectionItem).toBeVisible();
    const sectionTestId = await sectionItem.getAttribute('data-testid');
    const sectionId = sectionTestId!.replace('outline-item-', '');
    await sectionItem.click();

    // Open the Fields library; model fields load async, so wait before deciding.
    await page.getByTestId('resource-tab-fields').click();
    await page
      .locator('[data-testid^="model-field-"]')
      .first()
      .waitFor({ state: 'visible', timeout: 10000 })
      .catch(() => {});
    const fieldItem = page.locator('[data-testid^="model-field-"][data-used="false"]').first();
    await expect(fieldItem).toBeVisible();

    const beforeFields = await page.locator('[data-testid^="canvas-block-field_"]').count();

    // Real @dnd-kit pointer drag: field item -> section canvas block.
    const target = page.getByTestId(`canvas-block-${sectionId}`);
    const src = await fieldItem.boundingBox();
    const dst = await target.boundingBox();
    expect(src && dst).toBeTruthy();
    await page.mouse.move(src!.x + src!.width / 2, src!.y + src!.height / 2);
    await page.mouse.down();
    await page.mouse.move(src!.x + src!.width / 2 + 12, src!.y + src!.height / 2 + 12, { steps: 6 });
    await page.mouse.move(dst!.x + dst!.width / 2, dst!.y + dst!.height / 2, { steps: 14 });
    await page.mouse.move(dst!.x + dst!.width / 2 + 3, dst!.y + dst!.height / 2 + 3, { steps: 4 });
    await page.mouse.up();

    await expect
      .poll(async () => page.locator('[data-testid^="canvas-block-field_"]').count())
      .toBeGreaterThan(beforeFields);
  });

  test('ZPROBE adds nested containers from the palette with undo, redo, save, and readback', async ({ page }) => {
    const { pageKey: formKey, pid } = await createPaletteAuthoringFormPage(page);
    page.on('request', (req) => {
      if (req.url().includes(`/api/pages/${pid}`) && req.method() === 'PUT') {
        console.log('[ZPUT]', req.postData()?.slice(0, 2200));
      }
    });
    page.on('response', async (res) => {
      if (res.url().includes(`/api/pages/${pid}`) && res.request().method() === 'PUT') {
        console.log('[ZPUT-RESP]', (await res.text()).slice(0, 500));
      }
    });
    await openDesigner(page, pid);
    await page.getByTestId('resource-tab-outline').click();
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible({ timeout: 15000 });

    await page.getByTestId('outline-item-form_root').click();
    await openBlocksResourceTab(page);

    await expect(page.getByTestId('palette-add-tabs')).toBeEnabled();
    await page.getByTestId('palette-add-tabs').click();
    await expect(page.getByTestId('canvas-block-tabs_new_tabs')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await clickDesignerToolbarButton(page, 'designer-undo');
    await expect(page.getByTestId('canvas-block-tabs_new_tabs')).toHaveCount(0);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');
    await expect(page.getByTestId('canvas-block-tabs_new_tabs')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await expect(page.getByTestId('inspector-selected-id')).toHaveText('tabs_new_tabs');
    await openBlocksResourceTab(page);
    await expect(page.getByTestId('palette-add-tab')).toBeEnabled();
    await page.getByTestId('palette-add-tab').click();
    await expect(page.getByTestId('canvas-block-tab_new_tab')).toBeVisible();

    await clickDesignerToolbarButton(page, 'designer-undo');
    await expect(page.getByTestId('canvas-block-tabs_new_tabs')).toBeVisible();
    await expect(page.getByTestId('canvas-block-tab_new_tab')).toHaveCount(0);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await clickDesignerToolbarButton(page, 'designer-redo');
    await expect(page.getByTestId('canvas-block-tab_new_tab')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    console.log('[ZREADBACK]', JSON.stringify(readbackBody.data).slice(0, 2600));
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTabs = findBlock(savedBlocks, 'tabs_new_tabs');
    const savedTab = savedTabs?.tabs?.find((tab) => tab.id === 'tab_new_tab');

    expect(savedBlocks.map((block) => block.id)).toEqual(['section_main', 'tabs_new_tabs']);
    expect(savedTabs).toMatchObject({
      blockType: 'tabs',
      title: { en: 'New tabs', 'zh-CN': '新标签页' },
      span: 12,
    });
    expect((savedTabs?.tabs ?? []).map((tab) => tab.id)).toEqual(['tab_new_tab']);
    expect(savedTab).toMatchObject({
      label: { en: 'New tab', 'zh-CN': '新标签' },
      key: 'tab_1',
      blocks: [],
    });
  });

  test('adds a columns container from the palette with undo, redo, save, and readback', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createPaletteAuthoringFormPage(page);
    await openDesigner(page, pid);
    await page.getByTestId('resource-tab-outline').click();
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible({ timeout: 15000 });

    await page.getByTestId('outline-item-form_root').click();
    await openBlocksResourceTab(page);

    await expect(page.getByTestId('palette-add-columns')).toBeEnabled();
    await page.getByTestId('palette-add-columns').click();
    await expect(page.getByTestId('canvas-block-columns_new_columns')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await clickDesignerToolbarButton(page, 'designer-undo');
    await expect(page.getByTestId('canvas-block-columns_new_columns')).toHaveCount(0);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');
    await expect(page.getByTestId('canvas-block-columns_new_columns')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await expect(page.getByTestId('inspector-selected-id')).toHaveText('columns_new_columns');
    await openBlocksResourceTab(page);
    await expect(page.getByTestId('palette-add-form-section')).toBeEnabled();
    await page.getByTestId('palette-add-form-section').click();
    await expect(
      page
        .getByTestId('canvas-block-columns_new_columns')
        .getByTestId('canvas-block-form_section_new_section'),
    ).toBeVisible();

    await clickDesignerToolbarButton(page, 'designer-undo');
    await expect(page.getByTestId('canvas-block-columns_new_columns')).toBeVisible();
    await expect(page.getByTestId('canvas-block-form_section_new_section')).toHaveCount(0);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await clickDesignerToolbarButton(page, 'designer-redo');
    await expect(
      page
        .getByTestId('canvas-block-columns_new_columns')
        .getByTestId('canvas-block-form_section_new_section'),
    ).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedColumns = findBlock(savedBlocks, 'columns_new_columns');
    const savedNestedSection = findBlock(savedBlocks, 'form_section_new_section');

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'section_main',
      'columns_new_columns',
    ]);
    expect(savedColumns).toMatchObject({
      blockType: 'columns',
      title: { en: 'New columns', 'zh-CN': '新分栏' },
      span: 12,
      layout: { columns: 2, gap: 16 },
    });
    expect(savedColumns?.blocks?.map((block) => block.id)).toEqual([
      'form_section_new_section',
    ]);
    expect(savedNestedSection).toMatchObject({
      blockType: 'form-section',
      title: { en: 'New section', 'zh-CN': '新分组' },
      span: 12,
      fields: [],
    });
  });

  test('undoes and redoes deleting a saved palette-created columns container before saving readback', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createPaletteAuthoringFormPage(page);
    await openDesigner(page, pid);
    await page.getByTestId('resource-tab-outline').click();
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible({ timeout: 15000 });

    await page.getByTestId('outline-item-form_root').click();
    await openBlocksResourceTab(page);
    await page.getByTestId('palette-add-columns').click();
    await expect(page.getByTestId('canvas-block-columns_new_columns')).toBeVisible();

    await openBlocksResourceTab(page);
    await page.getByTestId('palette-add-form-section').click();
    await expect(page.getByTestId('canvas-block-form_section_new_section')).toBeVisible();
    await saveDesignerPage(page, pid);

    await expect(page.getByTestId('block-delete-columns_new_columns')).toBeVisible();
    await page.getByTestId('block-delete-columns_new_columns').click();
    await expect(page.getByTestId('canvas-block-columns_new_columns')).toHaveCount(0);
    await expect(page.getByTestId('canvas-block-form_section_new_section')).toHaveCount(0);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await clickDesignerToolbarButton(page, 'designer-undo');
    await expect(page.getByTestId('canvas-block-columns_new_columns')).toBeVisible();
    await expect(page.getByTestId('canvas-block-form_section_new_section')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');
    await expect(page.getByTestId('canvas-block-columns_new_columns')).toHaveCount(0);
    await expect(page.getByTestId('canvas-block-form_section_new_section')).toHaveCount(0);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];

    expect(savedBlocks.map((block) => block.id)).toEqual(['section_main']);
    expect(findBlock(savedBlocks, 'columns_new_columns')).toBeNull();
    expect(findBlock(savedBlocks, 'form_section_new_section')).toBeNull();
  });

  test('undoes and redoes reordering a saved palette-created columns container before saving readback', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createPaletteAuthoringFormPage(page);
    await openDesigner(page, pid);
    await page.getByTestId('resource-tab-outline').click();
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible({ timeout: 15000 });

    await page.getByTestId('outline-item-form_root').click();
    await openBlocksResourceTab(page);
    await page.getByTestId('palette-add-columns').click();
    await expect(page.getByTestId('canvas-block-columns_new_columns')).toBeVisible();

    await openBlocksResourceTab(page);
    await page.getByTestId('palette-add-form-section').click();
    await expect(page.getByTestId('canvas-block-form_section_new_section')).toBeVisible();
    await saveDesignerPage(page, pid);

    const formRoot = page.getByTestId('canvas-block-form_root');
    expect(await isBeforeInDom(formRoot, 'section_main', 'columns_new_columns')).toBe(true);

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockBeforeHeader(page, 'columns_new_columns', 'section_main');
    await expect(page.getByTestId('canvas-block-columns_new_columns')).toBeVisible();
    await expect(page.getByTestId('canvas-block-form_section_new_section')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'columns_new_columns', 'section_main')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await clickDesignerToolbarButton(page, 'designer-undo');
    await expect(page.getByTestId('canvas-block-columns_new_columns')).toBeVisible();
    await expect(page.getByTestId('canvas-block-form_section_new_section')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'section_main', 'columns_new_columns')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');
    await expect(page.getByTestId('canvas-block-columns_new_columns')).toBeVisible();
    await expect(page.getByTestId('canvas-block-form_section_new_section')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'columns_new_columns', 'section_main')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedColumns = findBlock(savedBlocks, 'columns_new_columns');

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'columns_new_columns',
      'section_main',
    ]);
    expect(savedColumns?.blocks?.map((block) => block.id)).toEqual([
      'form_section_new_section',
    ]);
  });

  test('undoes and redoes deleting a saved palette-created container before saving readback', async ({ page }) => {
    const { pageKey: formKey, pid } = await createPaletteAuthoringFormPage(page);
    await openDesigner(page, pid);
    await page.getByTestId('resource-tab-outline').click();
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible({ timeout: 15000 });

    await page.getByTestId('outline-item-form_root').click();
    await openBlocksResourceTab(page);
    await page.getByTestId('palette-add-tabs').click();
    await expect(page.getByTestId('canvas-block-tabs_new_tabs')).toBeVisible();

    await openBlocksResourceTab(page);
    await page.getByTestId('palette-add-tab').click();
    await expect(page.getByTestId('canvas-block-tab_new_tab')).toBeVisible();
    await saveDesignerPage(page, pid);

    await expect(page.getByTestId('block-delete-tabs_new_tabs')).toBeVisible();
    await page.getByTestId('block-delete-tabs_new_tabs').click();
    await expect(page.getByTestId('canvas-block-tabs_new_tabs')).toHaveCount(0);
    await expect(page.getByTestId('canvas-block-tab_new_tab')).toHaveCount(0);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await clickDesignerToolbarButton(page, 'designer-undo');
    await expect(page.getByTestId('canvas-block-tabs_new_tabs')).toBeVisible();
    await expect(page.getByTestId('canvas-block-tab_new_tab')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');
    await expect(page.getByTestId('canvas-block-tabs_new_tabs')).toHaveCount(0);
    await expect(page.getByTestId('canvas-block-tab_new_tab')).toHaveCount(0);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];

    expect(savedBlocks.map((block) => block.id)).toEqual(['section_main']);
    expect(findBlock(savedBlocks, 'tabs_new_tabs')).toBeNull();
    expect(findBlock(savedBlocks, 'tab_new_tab')).toBeNull();
  });

  test('undoes and redoes reordering a saved palette-created container before saving readback', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createPaletteAuthoringFormPage(page);
    await openDesigner(page, pid);
    await page.getByTestId('resource-tab-outline').click();
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible({ timeout: 15000 });

    await page.getByTestId('outline-item-form_root').click();
    await openBlocksResourceTab(page);
    await page.getByTestId('palette-add-tabs').click();
    await expect(page.getByTestId('canvas-block-tabs_new_tabs')).toBeVisible();

    await openBlocksResourceTab(page);
    await page.getByTestId('palette-add-tab').click();
    await expect(page.getByTestId('canvas-block-tab_new_tab')).toBeVisible();
    await saveDesignerPage(page, pid);

    const formRoot = page.getByTestId('canvas-block-form_root');
    expect(await isBeforeInDom(formRoot, 'section_main', 'tabs_new_tabs')).toBe(true);

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockBeforeHeader(page, 'tabs_new_tabs', 'section_main');
    await expect(page.getByTestId('canvas-block-tabs_new_tabs')).toBeVisible();
    await expect(page.getByTestId('canvas-block-tab_new_tab')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'tabs_new_tabs', 'section_main')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await clickDesignerToolbarButton(page, 'designer-undo');
    await expect(page.getByTestId('canvas-block-tabs_new_tabs')).toBeVisible();
    await expect(page.getByTestId('canvas-block-tab_new_tab')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'section_main', 'tabs_new_tabs')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');
    await expect(page.getByTestId('canvas-block-tabs_new_tabs')).toBeVisible();
    await expect(page.getByTestId('canvas-block-tab_new_tab')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'tabs_new_tabs', 'section_main')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTabs = findBlock(savedBlocks, 'tabs_new_tabs');

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'tabs_new_tabs',
      'section_main',
    ]);
    expect(savedTabs?.blocks?.map((block) => block.id)).toEqual(['tab_new_tab']);
  });

  test('moves an existing field block between form-section containers and persists schema order', async ({ page }) => {
    const { pageKey: formKey, pid } = await createCrossContainerFormPage(page);
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockBefore(page, 'field_move_candidate', 'field_target_email');

    const sourceSection = page.getByTestId('canvas-block-section_source');
    const targetSection = page.getByTestId('canvas-block-section_target');
    await expect(sourceSection.getByTestId('canvas-block-field_move_candidate')).toHaveCount(0);
    await expect(targetSection.getByTestId('canvas-block-field_move_candidate')).toBeVisible();
    await expect(targetSection.getByTestId('canvas-block-field_target_email')).toBeVisible();
    expect(await isBeforeInDom(targetSection, 'field_move_candidate', 'field_target_email')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as Array<{ id: string; blocks?: Array<{ id: string }> }>;
    const savedSource = findBlock(savedBlocks, 'section_source');
    const savedTarget = findBlock(savedBlocks, 'section_target');

    expect(savedSource?.blocks?.map((block) => block.id)).toEqual(['field_source_name']);
    expect(savedTarget?.blocks?.map((block) => block.id)).toEqual([
      'field_move_candidate',
      'field_target_email',
      'field_target_status',
    ]);
  });

  test('undoes and redoes a cross-container move-before before saving schema order', async ({ page }) => {
    const { pageKey: formKey, pid } = await createCrossContainerFormPage(page);
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockBefore(page, 'field_move_candidate', 'field_target_email');

    const sourceSection = page.getByTestId('canvas-block-section_source');
    const targetSection = page.getByTestId('canvas-block-section_target');
    await expect(sourceSection.getByTestId('canvas-block-field_move_candidate')).toHaveCount(0);
    await expect(targetSection.getByTestId('canvas-block-field_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(targetSection, 'field_move_candidate', 'field_target_email')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(sourceSection.getByTestId('canvas-block-field_move_candidate')).toBeVisible();
    await expect(targetSection.getByTestId('canvas-block-field_move_candidate')).toHaveCount(0);
    expect(await isBeforeInDom(sourceSection, 'field_source_name', 'field_move_candidate')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(sourceSection.getByTestId('canvas-block-field_move_candidate')).toHaveCount(0);
    await expect(targetSection.getByTestId('canvas-block-field_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(targetSection, 'field_move_candidate', 'field_target_email')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedSource = findBlock(savedBlocks, 'section_source');
    const savedTarget = findBlock(savedBlocks, 'section_target');

    expect(savedSource?.blocks?.map((block) => block.id)).toEqual(['field_source_name']);
    expect(savedTarget?.blocks?.map((block) => block.id)).toEqual([
      'field_move_candidate',
      'field_target_email',
      'field_target_status',
    ]);
  });

  test('moves an existing field block inside an empty form-section container and persists schema order', async ({ page }) => {
    const { pageKey: formKey, pid } = await createCrossContainerFormPage(page, { emptyTarget: true });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockInto(page, 'field_move_candidate', 'section_target');

    const sourceSection = page.getByTestId('canvas-block-section_source');
    const targetSection = page.getByTestId('canvas-block-section_target');
    await expect(sourceSection.getByTestId('canvas-block-field_move_candidate')).toHaveCount(0);
    await expect(targetSection.getByTestId('canvas-block-field_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedSource = findBlock(savedBlocks, 'section_source');
    const savedTarget = findBlock(savedBlocks, 'section_target');

    expect(savedSource?.blocks?.map((block) => block.id)).toEqual(['field_source_name']);
    expect(savedTarget?.blocks?.map((block) => block.id)).toEqual(['field_move_candidate']);
  });

  test('undoes and redoes a cross-container move-inside into an empty section before saving schema order', async ({ page }) => {
    const { pageKey: formKey, pid } = await createCrossContainerFormPage(page, { emptyTarget: true });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockInto(page, 'field_move_candidate', 'section_target');

    const sourceSection = page.getByTestId('canvas-block-section_source');
    const targetSection = page.getByTestId('canvas-block-section_target');
    await expect(sourceSection.getByTestId('canvas-block-field_move_candidate')).toHaveCount(0);
    await expect(targetSection.getByTestId('canvas-block-field_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(sourceSection.getByTestId('canvas-block-field_move_candidate')).toBeVisible();
    await expect(targetSection.getByTestId('canvas-block-field_move_candidate')).toHaveCount(0);
    expect(await isBeforeInDom(sourceSection, 'field_source_name', 'field_move_candidate')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(sourceSection.getByTestId('canvas-block-field_move_candidate')).toHaveCount(0);
    await expect(targetSection.getByTestId('canvas-block-field_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedSource = findBlock(savedBlocks, 'section_source');
    const savedTarget = findBlock(savedBlocks, 'section_target');

    expect(savedSource?.blocks?.map((block) => block.id)).toEqual(['field_source_name']);
    expect(savedTarget?.blocks?.map((block) => block.id)).toEqual(['field_move_candidate']);
  });

  test('moves an existing sub-table subtree before another sub-table at the page root', async ({ page }) => {
    const { pageKey: formKey, pid } = await createCrossContainerSubTableFormPage(page);
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragOutlineRowBefore(page, 'sub_table_move_candidate', 'sub_table_target');

    const workbench = page.getByTestId('unified-designer-workbench');
    await expect(page.getByTestId('canvas-block-sub_table_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(workbench, 'sub_table_move_candidate', 'sub_table_target')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'section_source',
      'sub_table_move_candidate',
      'sub_table_target',
    ]);
    expect(findBlock(savedBlocks, 'sub_table_move_candidate')?.blocks?.map((block) => block.id)).toEqual([
      'candidate_col_title',
      'candidate_action_add',
    ]);
  });

  test('moves an existing sub-table subtree inside an empty tab and preserves children', async ({ page }) => {
    const { pageKey: formKey, pid } = await createCrossContainerSubTableFormPage(page, { emptyTarget: true });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockInto(page, 'sub_table_move_candidate', 'tab_empty');

    const tabsHolder = page.getByTestId('canvas-block-tabs_holder');
    await expect(tabsHolder.getByTestId('canvas-block-sub_table_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTab = findBlock(savedBlocks, 'tab_empty');
    const savedCandidate = findBlock(savedBlocks, 'sub_table_move_candidate');

    expect(savedTab?.blocks?.map((block) => block.id)).toEqual(['sub_table_move_candidate']);
    expect(savedCandidate?.blocks?.map((block) => block.id)).toEqual([
      'candidate_col_title',
      'candidate_action_add',
    ]);
  });

  test('undoes and redoes moving a sub-table subtree before another sub-table', async ({ page }) => {
    const { pageKey: formKey, pid } = await createCrossContainerSubTableFormPage(page);
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragOutlineRowBefore(page, 'sub_table_move_candidate', 'sub_table_target');

    const workbench = page.getByTestId('unified-designer-workbench');
    await expect(page.getByTestId('canvas-block-sub_table_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(workbench, 'sub_table_move_candidate', 'sub_table_target')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    expect(await isBeforeInDom(workbench, 'sub_table_target', 'sub_table_move_candidate')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    expect(await isBeforeInDom(workbench, 'sub_table_move_candidate', 'sub_table_target')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'section_source',
      'sub_table_move_candidate',
      'sub_table_target',
    ]);
  });

  test('undoes and redoes moving a sub-table subtree inside an empty tab', async ({ page }) => {
    const { pageKey: formKey, pid } = await createCrossContainerSubTableFormPage(page, { emptyTarget: true });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockInto(page, 'sub_table_move_candidate', 'tab_empty');

    const tabsHolder = page.getByTestId('canvas-block-tabs_holder');
    await expect(tabsHolder.getByTestId('canvas-block-sub_table_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(tabsHolder.getByTestId('canvas-block-sub_table_move_candidate')).toHaveCount(0);
    await expect(page.getByTestId('canvas-block-sub_table_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(tabsHolder.getByTestId('canvas-block-sub_table_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTab = findBlock(savedBlocks, 'tab_empty');

    expect(savedTab?.blocks?.map((block) => block.id)).toEqual(['sub_table_move_candidate']);
  });

  for (const blockType of ['repeater', 'subform'] as const) {
    test(`moves an existing ${blockType} subtree before another ${blockType} at the page root`, async ({
      page,
    }) => {
      const movedBlockId = `${blockType}_move_candidate`;
      const targetBlockId = `${blockType}_target`;
      const { pageKey: formKey, pid } = await createCrossContainerAdvancedContainerFormPage(page, blockType);
      await openDesigner(page, pid);
      await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

      await page.getByTestId('designer-mode-layout').click();
      await dragOutlineRowBefore(page, movedBlockId, targetBlockId);

      const workbench = page.getByTestId('unified-designer-workbench');
      await expect(page.getByTestId(`canvas-block-${movedBlockId}`)).toBeVisible();
      expect(await isBeforeInDom(workbench, movedBlockId, targetBlockId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

      await saveDesignerPage(page, pid);

      const readback = await page.request.get(`/api/pages/${pid}`);
      expect(readback.ok(), await readback.text()).toBe(true);
      const readbackBody = await readback.json();
      expect(readbackBody.code).toBe('0');
      const savedBlocks = readbackBody.data.blocks as TestBlock[];
      expect(savedBlocks.map((block) => block.id)).toEqual([
        'section_source',
        movedBlockId,
        targetBlockId,
      ]);
      expectAdvancedContainerChildren(savedBlocks, blockType, movedBlockId);
    });

    test(`moves an existing ${blockType} subtree inside an empty tab and preserves children`, async ({
      page,
    }) => {
      const movedBlockId = `${blockType}_move_candidate`;
      const { pageKey: formKey, pid } = await createCrossContainerAdvancedContainerFormPage(page, blockType, {
        emptyTarget: true,
      });
      await openDesigner(page, pid);
      await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

      await page.getByTestId('designer-mode-layout').click();
      await dragCanvasBlockInto(page, movedBlockId, 'tab_empty');

      const tabsHolder = page.getByTestId('canvas-block-tabs_holder');
      await expect(tabsHolder.getByTestId(`canvas-block-${movedBlockId}`)).toBeVisible();
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

      await saveDesignerPage(page, pid);

      const readback = await page.request.get(`/api/pages/${pid}`);
      expect(readback.ok(), await readback.text()).toBe(true);
      const readbackBody = await readback.json();
      expect(readbackBody.code).toBe('0');
      const savedBlocks = readbackBody.data.blocks as TestBlock[];
      const savedTab = findBlock(savedBlocks, 'tab_empty');

      expect(savedBlocks.map((block) => block.id)).toEqual(['section_source', 'tabs_holder']);
      expect(savedTab?.blocks?.map((block) => block.id)).toEqual([movedBlockId]);
      expectAdvancedContainerChildren(savedBlocks, blockType, movedBlockId);
    });

    test(`undoes and redoes moving a ${blockType} subtree before another ${blockType}`, async ({
      page,
    }) => {
      const movedBlockId = `${blockType}_move_candidate`;
      const targetBlockId = `${blockType}_target`;
      const { pageKey: formKey, pid } = await createCrossContainerAdvancedContainerFormPage(page, blockType);
      await openDesigner(page, pid);
      await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

      await page.getByTestId('designer-mode-layout').click();
      await dragOutlineRowBefore(page, movedBlockId, targetBlockId);

      const workbench = page.getByTestId('unified-designer-workbench');
      expect(await isBeforeInDom(workbench, movedBlockId, targetBlockId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
      await waitForDesignerDragToSettle(page);

      await clickDesignerToolbarButton(page, 'designer-undo');

      expect(await isBeforeInDom(workbench, targetBlockId, movedBlockId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
      await expect(page.getByTestId('designer-redo')).toBeEnabled();

      await clickDesignerToolbarButton(page, 'designer-redo');

      expect(await isBeforeInDom(workbench, movedBlockId, targetBlockId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

      await saveDesignerPage(page, pid);

      const readback = await page.request.get(`/api/pages/${pid}`);
      expect(readback.ok(), await readback.text()).toBe(true);
      const readbackBody = await readback.json();
      expect(readbackBody.code).toBe('0');
      const savedBlocks = readbackBody.data.blocks as TestBlock[];
      expect(savedBlocks.map((block) => block.id)).toEqual([
        'section_source',
        movedBlockId,
        targetBlockId,
      ]);
      expectAdvancedContainerChildren(savedBlocks, blockType, movedBlockId);
    });

    test(`undoes and redoes moving a ${blockType} subtree inside an empty tab`, async ({
      page,
    }) => {
      const movedBlockId = `${blockType}_move_candidate`;
      const { pageKey: formKey, pid } = await createCrossContainerAdvancedContainerFormPage(page, blockType, {
        emptyTarget: true,
      });
      await openDesigner(page, pid);
      await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

      await page.getByTestId('designer-mode-layout').click();
      await dragCanvasBlockInto(page, movedBlockId, 'tab_empty');

      const tabsHolder = page.getByTestId('canvas-block-tabs_holder');
      await expect(tabsHolder.getByTestId(`canvas-block-${movedBlockId}`)).toBeVisible();
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
      await waitForDesignerDragToSettle(page);

      await clickDesignerToolbarButton(page, 'designer-undo');

      await expect(tabsHolder.getByTestId(`canvas-block-${movedBlockId}`)).toHaveCount(0);
      await expect(page.getByTestId(`canvas-block-${movedBlockId}`)).toBeVisible();
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
      await expect(page.getByTestId('designer-redo')).toBeEnabled();

      await clickDesignerToolbarButton(page, 'designer-redo');

      await expect(tabsHolder.getByTestId(`canvas-block-${movedBlockId}`)).toBeVisible();
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

      await saveDesignerPage(page, pid);

      const readback = await page.request.get(`/api/pages/${pid}`);
      expect(readback.ok(), await readback.text()).toBe(true);
      const readbackBody = await readback.json();
      expect(readbackBody.code).toBe('0');
      const savedBlocks = readbackBody.data.blocks as TestBlock[];
      const savedTab = findBlock(savedBlocks, 'tab_empty');

      expect(savedBlocks.map((block) => block.id)).toEqual(['section_source', 'tabs_holder']);
      expect(savedTab?.blocks?.map((block) => block.id)).toEqual([movedBlockId]);
      expectAdvancedContainerChildren(savedBlocks, blockType, movedBlockId);
    });
  }

  test('moves an existing action-bar subtree from a tab before a form-root sibling and preserves actions', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createCrossContainerActionBarFormPage(page, {
      source: 'tab',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockBeforeHeader(page, 'action_bar_move_candidate', 'section_target');

    const formRoot = page.getByTestId('canvas-block-form_root');
    const sourceTab = page.getByTestId('canvas-block-tab_source');
    await expect(sourceTab.getByTestId('canvas-block-action_bar_move_candidate')).toHaveCount(0);
    await expect(formRoot.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    await expect(formRoot.getByTestId('canvas-block-section_target')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'action_bar_move_candidate', 'section_target')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedSourceTab = findBlock(savedBlocks, 'tab_source');

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'tabs_holder',
      'action_bar_move_candidate',
      'section_target',
    ]);
    expect(savedSourceTab?.blocks?.map((block) => block.id)).toEqual([]);
    expectActionBarChildren(savedBlocks, 'action_bar_move_candidate');
  });

  test('moves an existing action-bar subtree from form root inside an empty tab and preserves actions', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createCrossContainerActionBarFormPage(page, {
      source: 'form',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockInto(page, 'action_bar_move_candidate', 'tab_empty');

    const targetTab = page.getByTestId('canvas-block-tab_empty');
    await expect(targetTab.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTargetTab = findBlock(savedBlocks, 'tab_empty');

    expect(savedBlocks.map((block) => block.id)).toEqual(['tabs_holder']);
    expect(savedTargetTab?.blocks?.map((block) => block.id)).toEqual([
      'action_bar_move_candidate',
    ]);
    expectActionBarChildren(savedBlocks, 'action_bar_move_candidate');
  });

  test('undoes and redoes moving an action-bar subtree from a tab before a form-root sibling', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createCrossContainerActionBarFormPage(page, {
      source: 'tab',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockBeforeHeader(page, 'action_bar_move_candidate', 'section_target');

    const formRoot = page.getByTestId('canvas-block-form_root');
    const sourceTab = page.getByTestId('canvas-block-tab_source');
    await expect(sourceTab.getByTestId('canvas-block-action_bar_move_candidate')).toHaveCount(0);
    await expect(formRoot.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'action_bar_move_candidate', 'section_target')).toBe(
      true,
    );
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(sourceTab.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'tabs_holder', 'section_target')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(sourceTab.getByTestId('canvas-block-action_bar_move_candidate')).toHaveCount(0);
    await expect(formRoot.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'action_bar_move_candidate', 'section_target')).toBe(
      true,
    );
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedSourceTab = findBlock(savedBlocks, 'tab_source');

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'tabs_holder',
      'action_bar_move_candidate',
      'section_target',
    ]);
    expect(savedSourceTab?.blocks?.map((block) => block.id)).toEqual([]);
    expectActionBarChildren(savedBlocks, 'action_bar_move_candidate');
  });

  test('undoes and redoes moving an action-bar subtree from form root inside an empty tab', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createCrossContainerActionBarFormPage(page, {
      source: 'form',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockInto(page, 'action_bar_move_candidate', 'tab_empty');

    const formRoot = page.getByTestId('canvas-block-form_root');
    const targetTab = page.getByTestId('canvas-block-tab_empty');
    await expect(targetTab.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'tabs_holder', 'action_bar_move_candidate')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(targetTab.getByTestId('canvas-block-action_bar_move_candidate')).toHaveCount(0);
    await expect(formRoot.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'action_bar_move_candidate', 'tabs_holder')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(targetTab.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'tabs_holder', 'action_bar_move_candidate')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTargetTab = findBlock(savedBlocks, 'tab_empty');

    expect(savedBlocks.map((block) => block.id)).toEqual(['tabs_holder']);
    expect(savedTargetTab?.blocks?.map((block) => block.id)).toEqual([
      'action_bar_move_candidate',
    ]);
    expectActionBarChildren(savedBlocks, 'action_bar_move_candidate');
  });

  test('moves an existing form-section subtree from a tab before a form-root sibling and preserves fields', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createCrossContainerFormSectionPage(page, {
      source: 'tab',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockBeforeHeader(page, 'form_section_move_candidate', 'section_target');

    const formRoot = page.getByTestId('canvas-block-form_root');
    const sourceTab = page.getByTestId('canvas-block-tab_source');
    await expect(sourceTab.getByTestId('canvas-block-form_section_move_candidate')).toHaveCount(0);
    await expect(formRoot.getByTestId('canvas-block-form_section_move_candidate')).toBeVisible();
    await expect(formRoot.getByTestId('canvas-block-section_target')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'form_section_move_candidate', 'section_target')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedSourceTab = findBlock(savedBlocks, 'tab_source');

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'tabs_holder',
      'form_section_move_candidate',
      'section_target',
    ]);
    expect(savedSourceTab?.blocks?.map((block) => block.id)).toEqual([]);
    expectFormSectionChildren(savedBlocks, 'form_section_move_candidate');
  });

  test('moves an existing form-section subtree from form root inside an empty tab and preserves fields', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createCrossContainerFormSectionPage(page, {
      source: 'form',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockInto(page, 'form_section_move_candidate', 'tab_empty');

    const targetTab = page.getByTestId('canvas-block-tab_empty');
    await expect(targetTab.getByTestId('canvas-block-form_section_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTargetTab = findBlock(savedBlocks, 'tab_empty');

    expect(savedBlocks.map((block) => block.id)).toEqual(['tabs_holder']);
    expect(savedTargetTab?.blocks?.map((block) => block.id)).toEqual([
      'form_section_move_candidate',
    ]);
    expectFormSectionChildren(savedBlocks, 'form_section_move_candidate');
  });

  test('undoes and redoes moving a form-section subtree from a tab before a form-root sibling', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createCrossContainerFormSectionPage(page, {
      source: 'tab',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockBeforeHeader(page, 'form_section_move_candidate', 'section_target');

    const formRoot = page.getByTestId('canvas-block-form_root');
    const sourceTab = page.getByTestId('canvas-block-tab_source');
    await expect(sourceTab.getByTestId('canvas-block-form_section_move_candidate')).toHaveCount(0);
    await expect(formRoot.getByTestId('canvas-block-form_section_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'form_section_move_candidate', 'section_target')).toBe(
      true,
    );
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(sourceTab.getByTestId('canvas-block-form_section_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'tabs_holder', 'section_target')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(sourceTab.getByTestId('canvas-block-form_section_move_candidate')).toHaveCount(0);
    await expect(formRoot.getByTestId('canvas-block-form_section_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'form_section_move_candidate', 'section_target')).toBe(
      true,
    );
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedSourceTab = findBlock(savedBlocks, 'tab_source');

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'tabs_holder',
      'form_section_move_candidate',
      'section_target',
    ]);
    expect(savedSourceTab?.blocks?.map((block) => block.id)).toEqual([]);
    expectFormSectionChildren(savedBlocks, 'form_section_move_candidate');
  });

  test('undoes and redoes moving a form-section subtree from form root inside an empty tab', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createCrossContainerFormSectionPage(page, {
      source: 'form',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockInto(page, 'form_section_move_candidate', 'tab_empty');

    const formRoot = page.getByTestId('canvas-block-form_root');
    const targetTab = page.getByTestId('canvas-block-tab_empty');
    await expect(targetTab.getByTestId('canvas-block-form_section_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'tabs_holder', 'form_section_move_candidate')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(targetTab.getByTestId('canvas-block-form_section_move_candidate')).toHaveCount(0);
    await expect(formRoot.getByTestId('canvas-block-form_section_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'form_section_move_candidate', 'tabs_holder')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(targetTab.getByTestId('canvas-block-form_section_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(formRoot, 'tabs_holder', 'form_section_move_candidate')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTargetTab = findBlock(savedBlocks, 'tab_empty');

    expect(savedBlocks.map((block) => block.id)).toEqual(['tabs_holder']);
    expect(savedTargetTab?.blocks?.map((block) => block.id)).toEqual([
      'form_section_move_candidate',
    ]);
    expectFormSectionChildren(savedBlocks, 'form_section_move_candidate');
  });

  test('moves an existing table subtree from a tab before another list-root table and preserves columns/actions', async ({
    page,
  }) => {
    const { pageKey: listKey, pid } = await createCrossContainerListBlockPage(page, 'table', {
      source: 'tab',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockBeforeHeader(page, 'table_move_candidate', 'table_target');

    const listRoot = page.getByTestId('canvas-block-list_root');
    const sourceTab = page.getByTestId('canvas-block-tab_source');
    await expect(sourceTab.getByTestId('canvas-block-table_move_candidate')).toHaveCount(0);
    await expect(listRoot.getByTestId('canvas-block-table_move_candidate')).toBeVisible();
    await expect(listRoot.getByTestId('canvas-block-table_target')).toBeVisible();
    expect(await isBeforeInDom(listRoot, 'table_move_candidate', 'table_target')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedSourceTab = findBlock(savedBlocks, 'tab_source');

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'tabs_holder',
      'action_bar_target',
      'table_move_candidate',
      'table_target',
    ]);
    expect(savedSourceTab?.blocks?.map((block) => block.id)).toEqual([]);
    expectListBlockChildren(savedBlocks, 'table', 'table_move_candidate');
  });

  test('undoes and redoes a table subtree move-before between tab and list root', async ({
    page,
  }) => {
    const { pageKey: listKey, pid } = await createCrossContainerListBlockPage(page, 'table', {
      source: 'tab',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockBeforeHeader(page, 'table_move_candidate', 'table_target');

    const listRoot = page.getByTestId('canvas-block-list_root');
    const sourceTab = page.getByTestId('canvas-block-tab_source');
    await expect(sourceTab.getByTestId('canvas-block-table_move_candidate')).toHaveCount(0);
    await expect(listRoot.getByTestId('canvas-block-table_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(listRoot, 'table_move_candidate', 'table_target')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(sourceTab.getByTestId('canvas-block-table_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(sourceTab.getByTestId('canvas-block-table_move_candidate')).toHaveCount(0);
    await expect(listRoot.getByTestId('canvas-block-table_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(listRoot, 'table_move_candidate', 'table_target')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedSourceTab = findBlock(savedBlocks, 'tab_source');

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'tabs_holder',
      'action_bar_target',
      'table_move_candidate',
      'table_target',
    ]);
    expect(savedSourceTab?.blocks?.map((block) => block.id)).toEqual([]);
    expectListBlockChildren(savedBlocks, 'table', 'table_move_candidate');
  });

  test('moves an existing filter-bar subtree from list root inside an empty tab and preserves filters', async ({
    page,
  }) => {
    const { pageKey: listKey, pid } = await createCrossContainerListBlockPage(page, 'filter-bar', {
      source: 'list',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockInto(page, 'filter_bar_move_candidate', 'tab_empty');

    const targetTab = page.getByTestId('canvas-block-tab_empty');
    await expect(targetTab.getByTestId('canvas-block-filter_bar_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTargetTab = findBlock(savedBlocks, 'tab_empty');

    expect(savedBlocks.map((block) => block.id)).toEqual(['tabs_holder']);
    expect(savedTargetTab?.blocks?.map((block) => block.id)).toEqual([
      'filter_bar_move_candidate',
    ]);
    expectListBlockChildren(savedBlocks, 'filter-bar', 'filter_bar_move_candidate');
  });

  test('undoes and redoes a filter-bar subtree move-inside from list root into an empty tab', async ({
    page,
  }) => {
    const { pageKey: listKey, pid } = await createCrossContainerListBlockPage(page, 'filter-bar', {
      source: 'list',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockInto(page, 'filter_bar_move_candidate', 'tab_empty');

    const listRoot = page.getByTestId('canvas-block-list_root');
    const targetTab = page.getByTestId('canvas-block-tab_empty');
    await expect(targetTab.getByTestId('canvas-block-filter_bar_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(targetTab.getByTestId('canvas-block-filter_bar_move_candidate')).toHaveCount(0);
    await expect(listRoot.getByTestId('canvas-block-filter_bar_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(targetTab.getByTestId('canvas-block-filter_bar_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTargetTab = findBlock(savedBlocks, 'tab_empty');

    expect(savedBlocks.map((block) => block.id)).toEqual(['tabs_holder']);
    expect(savedTargetTab?.blocks?.map((block) => block.id)).toEqual([
      'filter_bar_move_candidate',
    ]);
    expectListBlockChildren(savedBlocks, 'filter-bar', 'filter_bar_move_candidate');
  });

  test('undoes and redoes a list action-bar subtree move-before between tab and list root', async ({
    page,
  }) => {
    // Deep cross-container tree: with the taller WYSIWYG previews it no longer
    // fits the default 720px-tall viewport, which pushes the drag source (the
    // candidate, nested deep in the tab) below the fold so the pointer press
    // never starts the @dnd-kit drag. Render tall enough that source + target
    // both stay on-screen and out of the auto-scroll edge zones. Set before the
    // designer mounts so @dnd-kit measures its droppable rects at this size.
    await page.setViewportSize({ width: 1280, height: 2200 });
    const { pageKey: listKey, pid } = await createCrossContainerListBlockPage(page, 'action-bar', {
      source: 'tab',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockBeforeHeader(page, 'action_bar_move_candidate', 'action_bar_anchor_table');

    const listRoot = page.getByTestId('canvas-block-list_root');
    const sourceTab = page.getByTestId('canvas-block-tab_source');
    await expect(sourceTab.getByTestId('canvas-block-action_bar_move_candidate')).toHaveCount(0);
    await expect(listRoot.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(listRoot, 'action_bar_move_candidate', 'action_bar_anchor_table')).toBe(
      true,
    );
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(sourceTab.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(sourceTab.getByTestId('canvas-block-action_bar_move_candidate')).toHaveCount(0);
    await expect(listRoot.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(listRoot, 'action_bar_move_candidate', 'action_bar_anchor_table')).toBe(
      true,
    );
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedSourceTab = findBlock(savedBlocks, 'tab_source');

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'action_bar_move_candidate',
      'action_bar_anchor_table',
      'tabs_holder',
    ]);
    expect(savedSourceTab?.blocks?.map((block) => block.id)).toEqual([]);
    expectListBlockChildren(savedBlocks, 'action-bar', 'action_bar_move_candidate');
  });

  test('undoes and redoes a list action-bar subtree move-inside from list root into an empty tab', async ({
    page,
  }) => {
    const { pageKey: listKey, pid } = await createCrossContainerListBlockPage(page, 'action-bar', {
      source: 'list',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockInto(page, 'action_bar_move_candidate', 'tab_empty');

    const listRoot = page.getByTestId('canvas-block-list_root');
    const targetTab = page.getByTestId('canvas-block-tab_empty');
    await expect(targetTab.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(targetTab.getByTestId('canvas-block-action_bar_move_candidate')).toHaveCount(0);
    await expect(listRoot.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(targetTab.getByTestId('canvas-block-action_bar_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTargetTab = findBlock(savedBlocks, 'tab_empty');

    expect(savedBlocks.map((block) => block.id)).toEqual(['tabs_holder']);
    expect(savedTargetTab?.blocks?.map((block) => block.id)).toEqual([
      'action_bar_move_candidate',
    ]);
    expectListBlockChildren(savedBlocks, 'action-bar', 'action_bar_move_candidate');
  });

  test('undoes and redoes a list widget move-before between tab and list root', async ({
    page,
  }) => {
    // Deep cross-container tree: with the taller WYSIWYG previews it no longer
    // fits the default 720px-tall viewport, which pushes the drag source (the
    // candidate, nested deep in the tab) below the fold so the pointer press
    // never starts the @dnd-kit drag. Render tall enough that source + target
    // both stay on-screen and out of the auto-scroll edge zones. Set before the
    // designer mounts so @dnd-kit measures its droppable rects at this size.
    await page.setViewportSize({ width: 1280, height: 2200 });
    const { pageKey: listKey, pid } = await createCrossContainerListBlockPage(page, 'widget', {
      source: 'tab',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragCanvasBlockBeforeHeader(page, 'widget_move_candidate', 'widget_anchor_table');

    const listRoot = page.getByTestId('canvas-block-list_root');
    const sourceTab = page.getByTestId('canvas-block-tab_source');
    await expect(sourceTab.getByTestId('canvas-block-widget_move_candidate')).toHaveCount(0);
    await expect(listRoot.getByTestId('canvas-block-widget_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(listRoot, 'widget_move_candidate', 'widget_anchor_table')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(sourceTab.getByTestId('canvas-block-widget_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(sourceTab.getByTestId('canvas-block-widget_move_candidate')).toHaveCount(0);
    await expect(listRoot.getByTestId('canvas-block-widget_move_candidate')).toBeVisible();
    expect(await isBeforeInDom(listRoot, 'widget_move_candidate', 'widget_anchor_table')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedSourceTab = findBlock(savedBlocks, 'tab_source');

    expect(savedBlocks.map((block) => block.id)).toEqual([
      'widget_move_candidate',
      'widget_anchor_table',
      'tabs_holder',
    ]);
    expect(savedSourceTab?.blocks?.map((block) => block.id)).toEqual([]);
    expectListBlockChildren(savedBlocks, 'widget', 'widget_move_candidate');
  });

  test('undoes and redoes a list widget move-inside from list root into an empty tab', async ({
    page,
  }) => {
    const { pageKey: listKey, pid } = await createCrossContainerListBlockPage(page, 'widget', {
      source: 'list',
    });
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    await dragOutlineRowBefore(page, 'widget_move_candidate', 'tab_empty');

    const listRoot = page.getByTestId('canvas-block-list_root');
    const targetTab = page.getByTestId('canvas-block-tab_empty');
    await expect(targetTab.getByTestId('canvas-block-widget_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
    await waitForDesignerDragToSettle(page);

    await clickDesignerToolbarButton(page, 'designer-undo');

    await expect(targetTab.getByTestId('canvas-block-widget_move_candidate')).toHaveCount(0);
    await expect(listRoot.getByTestId('canvas-block-widget_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
    await expect(page.getByTestId('designer-redo')).toBeEnabled();

    await clickDesignerToolbarButton(page, 'designer-redo');

    await expect(targetTab.getByTestId('canvas-block-widget_move_candidate')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

    await saveDesignerPage(page, pid);

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTargetTab = findBlock(savedBlocks, 'tab_empty');

    expect(savedBlocks.map((block) => block.id)).toEqual(['tabs_holder']);
    expect(savedTargetTab?.blocks?.map((block) => block.id)).toEqual(['widget_move_candidate']);
    expectListBlockChildren(savedBlocks, 'widget', 'widget_move_candidate');
  });

  for (const blockType of ['column', 'filter-field'] as const) {
    test(`undoes and redoes moving a ${blockType} leaf before another ${blockType}`, async ({
      page,
    }) => {
      // Deep cross-container tree: with the taller WYSIWYG previews it no longer
      // fits the default 720px-tall viewport, so the drag source/target land in
      // @dnd-kit's auto-scroll edge zone where the geometry shifts mid-drag and
      // the leaf drop lands on the wrong sibling. Render tall enough that the
      // whole tree fits on-screen. Set before the designer mounts so @dnd-kit
      // measures its droppable rects at this size.
      await page.setViewportSize({ width: 1280, height: 2200 });
      const isColumn = blockType === 'column';
      const sourceParentId = isColumn ? 'table_source' : 'filter_bar_source';
      const targetParentId = isColumn ? 'table_target' : 'filter_bar_target';
      const sourceAnchorId = isColumn ? 'source_col_name' : 'source_filter_keyword';
      const candidateId = isColumn ? 'column_move_candidate' : 'filter_field_move_candidate';
      const targetLeafId = isColumn ? 'target_col_title' : 'target_filter_status';
      const { pageKey: listKey, pid } = await createCrossContainerLeafBlockListPage(page, blockType);
      await openDesigner(page, pid);
      await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

      await page.getByTestId('designer-mode-layout').click();
      if (isColumn) {
        await dragCanvasBlockBefore(page, candidateId, targetLeafId);
      } else {
        await dragCanvasBlockBeforeHeader(page, candidateId, targetLeafId);
      }

      const sourceParent = page.getByTestId(`canvas-block-${sourceParentId}`);
      const targetParent = page.getByTestId(`canvas-block-${targetParentId}`);
      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      expect(await isBeforeInDom(targetParent, candidateId, targetLeafId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
      await waitForDesignerDragToSettle(page);

      await clickDesignerToolbarButton(page, 'designer-undo');

      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      expect(await isBeforeInDom(sourceParent, sourceAnchorId, candidateId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
      await expect(page.getByTestId('designer-redo')).toBeEnabled();

      await clickDesignerToolbarButton(page, 'designer-redo');

      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      expect(await isBeforeInDom(targetParent, candidateId, targetLeafId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

      await saveDesignerPage(page, pid);

      const readback = await page.request.get(`/api/pages/${pid}`);
      expect(readback.ok(), await readback.text()).toBe(true);
      const readbackBody = await readback.json();
      expect(readbackBody.code).toBe('0');
      const savedBlocks = readbackBody.data.blocks as TestBlock[];
      const savedSource = findBlock(savedBlocks, sourceParentId);
      const savedTarget = findBlock(savedBlocks, targetParentId);
      const movedLeaf = findBlock(savedBlocks, candidateId);

      expect(savedSource?.blocks?.map((block) => block.id)).toEqual([sourceAnchorId]);
      expect(savedTarget?.blocks?.map((block) => block.id)).toEqual([candidateId, targetLeafId]);
      expect(movedLeaf).not.toBeNull();
      expect((movedLeaf as Record<string, unknown> | null)?.label).toBe('Move candidate');
    });

    test(`undoes and redoes moving a ${blockType} leaf inside an empty compatible parent`, async ({
      page,
    }) => {
      const isColumn = blockType === 'column';
      const sourceParentId = isColumn ? 'table_source' : 'filter_bar_source';
      const targetParentId = isColumn ? 'table_target' : 'filter_bar_target';
      const sourceAnchorId = isColumn ? 'source_col_name' : 'source_filter_keyword';
      const candidateId = isColumn ? 'column_move_candidate' : 'filter_field_move_candidate';
      const { pageKey: listKey, pid } = await createCrossContainerLeafBlockListPage(page, blockType, {
        emptyTarget: true,
      });
      await openDesigner(page, pid);
      await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

      await page.getByTestId('designer-mode-layout').click();
      await dragCanvasBlockInto(page, candidateId, targetParentId);

      const sourceParent = page.getByTestId(`canvas-block-${sourceParentId}`);
      const targetParent = page.getByTestId(`canvas-block-${targetParentId}`);
      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
      await waitForDesignerDragToSettle(page);

      await clickDesignerToolbarButton(page, 'designer-undo');

      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      expect(await isBeforeInDom(sourceParent, sourceAnchorId, candidateId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
      await expect(page.getByTestId('designer-redo')).toBeEnabled();

      await clickDesignerToolbarButton(page, 'designer-redo');

      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

      await saveDesignerPage(page, pid);

      const readback = await page.request.get(`/api/pages/${pid}`);
      expect(readback.ok(), await readback.text()).toBe(true);
      const readbackBody = await readback.json();
      expect(readbackBody.code).toBe('0');
      const savedBlocks = readbackBody.data.blocks as TestBlock[];
      const savedSource = findBlock(savedBlocks, sourceParentId);
      const savedTarget = findBlock(savedBlocks, targetParentId);
      const movedLeaf = findBlock(savedBlocks, candidateId);

      expect(savedSource?.blocks?.map((block) => block.id)).toEqual([sourceAnchorId]);
      expect(savedTarget?.blocks?.map((block) => block.id)).toEqual([candidateId]);
      expect(movedLeaf).not.toBeNull();
      expect((movedLeaf as Record<string, unknown> | null)?.label).toBe('Move candidate');
    });
  }

  for (const parentType of ['action-bar', 'table'] as const) {
    test(`undoes and redoes moving an action leaf before another action in a ${parentType}`, async ({
      page,
    }) => {
      const sourceParentId = parentType === 'action-bar' ? 'action_bar_source' : 'table_source';
      const targetParentId = parentType === 'action-bar' ? 'action_bar_target' : 'table_target';
      const sourceAnchorId = 'source_action_submit';
      const candidateId = 'action_move_candidate';
      const targetLeafId = 'target_action_view';
      const { pageKey: listKey, pid } = await createCrossContainerActionLeafListPage(
        page,
        parentType,
      );
      await openDesigner(page, pid);
      await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

      await page.getByTestId('designer-mode-layout').click();
      await dragOutlineRowBefore(page, candidateId, targetLeafId);

      const sourceParent = page.getByTestId(`canvas-block-${sourceParentId}`);
      const targetParent = page.getByTestId(`canvas-block-${targetParentId}`);
      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      expect(await isBeforeInDom(targetParent, candidateId, targetLeafId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
      await waitForDesignerDragToSettle(page);

      await clickDesignerToolbarButton(page, 'designer-undo');

      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      expect(await isBeforeInDom(sourceParent, sourceAnchorId, candidateId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
      await expect(page.getByTestId('designer-redo')).toBeEnabled();

      await clickDesignerToolbarButton(page, 'designer-redo');

      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      expect(await isBeforeInDom(targetParent, candidateId, targetLeafId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

      await saveDesignerPage(page, pid);

      const readback = await page.request.get(`/api/pages/${pid}`);
      expect(readback.ok(), await readback.text()).toBe(true);
      const readbackBody = await readback.json();
      expect(readbackBody.code).toBe('0');
      const savedBlocks = readbackBody.data.blocks as TestBlock[];
      const savedSource = findBlock(savedBlocks, sourceParentId);
      const savedTarget = findBlock(savedBlocks, targetParentId);
      const movedAction = findBlock(savedBlocks, candidateId);

      expect(savedSource?.blocks?.map((block) => block.id)).toEqual([sourceAnchorId]);
      expect(savedTarget?.blocks?.map((block) => block.id)).toEqual([candidateId, targetLeafId]);
      expect(movedAction).not.toBeNull();
      expect(movedAction?.actionType).toBe('refresh');
      expect((movedAction as Record<string, unknown> | null)?.label).toBe('Move candidate');
    });

    test(`undoes and redoes moving an action leaf inside an empty ${parentType}`, async ({
      page,
    }) => {
      const sourceParentId = parentType === 'action-bar' ? 'action_bar_source' : 'table_source';
      const targetParentId = parentType === 'action-bar' ? 'action_bar_target' : 'table_target';
      const sourceAnchorId = 'source_action_submit';
      const candidateId = 'action_move_candidate';
      const { pageKey: listKey, pid } = await createCrossContainerActionLeafListPage(
        page,
        parentType,
        {
          emptyTarget: true,
        },
      );
      await openDesigner(page, pid);
      await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

      await page.getByTestId('designer-mode-layout').click();
      await dragOutlineRowBefore(page, candidateId, targetParentId);

      const sourceParent = page.getByTestId(`canvas-block-${sourceParentId}`);
      const targetParent = page.getByTestId(`canvas-block-${targetParentId}`);
      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
      await waitForDesignerDragToSettle(page);

      await clickDesignerToolbarButton(page, 'designer-undo');

      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      expect(await isBeforeInDom(sourceParent, sourceAnchorId, candidateId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
      await expect(page.getByTestId('designer-redo')).toBeEnabled();

      await clickDesignerToolbarButton(page, 'designer-redo');

      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

      await saveDesignerPage(page, pid);

      const readback = await page.request.get(`/api/pages/${pid}`);
      expect(readback.ok(), await readback.text()).toBe(true);
      const readbackBody = await readback.json();
      expect(readbackBody.code).toBe('0');
      const savedBlocks = readbackBody.data.blocks as TestBlock[];
      const savedSource = findBlock(savedBlocks, sourceParentId);
      const savedTarget = findBlock(savedBlocks, targetParentId);
      const movedAction = findBlock(savedBlocks, candidateId);

      expect(savedSource?.blocks?.map((block) => block.id)).toEqual([sourceAnchorId]);
      expect(savedTarget?.blocks?.map((block) => block.id)).toEqual([candidateId]);
      expect(movedAction).not.toBeNull();
      expect(movedAction?.actionType).toBe('refresh');
      expect((movedAction as Record<string, unknown> | null)?.label).toBe('Move candidate');
    });
  }

  for (const route of [
    { source: 'action-bar', target: 'table' },
    { source: 'table', target: 'action-bar' },
  ] as const) {
    test(`undoes and redoes moving a cross-parent action leaf before another action from ${route.source} to ${route.target}`, async ({
      page,
    }) => {
      const sourceParentId = getActionLeafParentBlockId(route.source, 'source');
      const targetParentId = getActionLeafParentBlockId(route.target, 'target');
      const sourceAnchorId = 'source_action_submit';
      const candidateId = 'action_move_candidate';
      const targetLeafId = 'target_action_view';
      const { pageKey: listKey, pid } = await createCrossParentActionLeafListPage(page, route);
      await openDesigner(page, pid);
      await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

      await page.getByTestId('designer-mode-layout').click();
      await dragCanvasBlockBeforeHeader(page, candidateId, targetLeafId);

      const sourceParent = page.getByTestId(`canvas-block-${sourceParentId}`);
      const targetParent = page.getByTestId(`canvas-block-${targetParentId}`);
      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      expect(await isBeforeInDom(targetParent, candidateId, targetLeafId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
      await waitForDesignerDragToSettle(page);

      await clickDesignerToolbarButton(page, 'designer-undo');

      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      expect(await isBeforeInDom(sourceParent, sourceAnchorId, candidateId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
      await expect(page.getByTestId('designer-redo')).toBeEnabled();

      await clickDesignerToolbarButton(page, 'designer-redo');

      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      expect(await isBeforeInDom(targetParent, candidateId, targetLeafId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

      await saveDesignerPage(page, pid);

      const readback = await page.request.get(`/api/pages/${pid}`);
      expect(readback.ok(), await readback.text()).toBe(true);
      const readbackBody = await readback.json();
      expect(readbackBody.code).toBe('0');
      const savedBlocks = readbackBody.data.blocks as TestBlock[];
      const savedSource = findBlock(savedBlocks, sourceParentId);
      const savedTarget = findBlock(savedBlocks, targetParentId);
      const movedAction = findBlock(savedBlocks, candidateId);

      expect(savedSource?.blocks?.map((block) => block.id)).toEqual([sourceAnchorId]);
      expect(savedTarget?.blocks?.map((block) => block.id)).toEqual([candidateId, targetLeafId]);
      expect(movedAction).not.toBeNull();
      expect(movedAction?.actionType).toBe('refresh');
      expect((movedAction as Record<string, unknown> | null)?.label).toBe('Move candidate');
    });

    test(`undoes and redoes moving a cross-parent action leaf inside an empty ${route.target} from ${route.source}`, async ({
      page,
    }) => {
      const sourceParentId = getActionLeafParentBlockId(route.source, 'source');
      const targetParentId = getActionLeafParentBlockId(route.target, 'target');
      const sourceAnchorId = 'source_action_submit';
      const candidateId = 'action_move_candidate';
      const { pageKey: listKey, pid } = await createCrossParentActionLeafListPage(page, route, {
        emptyTarget: true,
      });
      await openDesigner(page, pid);
      await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

      await page.getByTestId('designer-mode-layout').click();
      await dragCanvasBlockInto(page, candidateId, targetParentId);

      const sourceParent = page.getByTestId(`canvas-block-${sourceParentId}`);
      const targetParent = page.getByTestId(`canvas-block-${targetParentId}`);
      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
      await waitForDesignerDragToSettle(page);

      await clickDesignerToolbarButton(page, 'designer-undo');

      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      expect(await isBeforeInDom(sourceParent, sourceAnchorId, candidateId)).toBe(true);
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
      await expect(page.getByTestId('designer-redo')).toBeEnabled();

      await clickDesignerToolbarButton(page, 'designer-redo');

      await expect(sourceParent.getByTestId(`canvas-block-${candidateId}`)).toHaveCount(0);
      await expect(targetParent.getByTestId(`canvas-block-${candidateId}`)).toBeVisible();
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');

      await saveDesignerPage(page, pid);

      const readback = await page.request.get(`/api/pages/${pid}`);
      expect(readback.ok(), await readback.text()).toBe(true);
      const readbackBody = await readback.json();
      expect(readbackBody.code).toBe('0');
      const savedBlocks = readbackBody.data.blocks as TestBlock[];
      const savedSource = findBlock(savedBlocks, sourceParentId);
      const savedTarget = findBlock(savedBlocks, targetParentId);
      const movedAction = findBlock(savedBlocks, candidateId);

      expect(savedSource?.blocks?.map((block) => block.id)).toEqual([sourceAnchorId]);
      expect(savedTarget?.blocks?.map((block) => block.id)).toEqual([candidateId]);
      expect(movedAction).not.toBeNull();
      expect(movedAction?.actionType).toBe('refresh');
      expect((movedAction as Record<string, unknown> | null)?.label).toBe('Move candidate');
    });
  }

  test('rejects moving a cross-kind block within a form designer and keeps persisted schema unchanged', async ({ page }) => {
    const { pageKey: formKey, pid } = await createCrossKindGuardFormPage(page);
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    const tabsRoot = page.getByTestId('canvas-block-tabs_root');
    await expect(tabsRoot.getByTestId('canvas-block-section_main')).toBeVisible();
    await expect(tabsRoot.getByTestId('canvas-block-detail_section_from_detail')).toBeVisible();
    expect(await isBeforeInDom(tabsRoot, 'section_main', 'detail_section_from_detail')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');

    await dragCanvasBlockBefore(page, 'detail_section_from_detail', 'section_main');

    await expect(tabsRoot.getByTestId('canvas-block-section_main')).toBeVisible();
    await expect(tabsRoot.getByTestId('canvas-block-detail_section_from_detail')).toBeVisible();
    expect(await isBeforeInDom(tabsRoot, 'section_main', 'detail_section_from_detail')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const tabMain = findBlock(savedBlocks, 'tab_main');
    expect(tabMain?.blocks?.map((block) => block.id)).toEqual([
      'section_main',
      'detail_section_from_detail',
    ]);
  });

  test('rejects moving a kind-allowed child into an incompatible container and keeps persisted schema unchanged', async ({
    page,
  }) => {
    const { pageKey: formKey, pid } = await createIncompatibleContainerGuardFormPage(page);
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    const sourceSubTable = page.getByTestId('canvas-block-sub_table_source');
    const targetSection = page.getByTestId('canvas-block-section_target');
    await expect(sourceSubTable.getByTestId('canvas-block-column_move_candidate')).toBeVisible();
    await expect(targetSection.getByTestId('canvas-block-field_target_name')).toBeVisible();
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');

    await dragCanvasBlockBefore(page, 'column_move_candidate', 'field_target_name');
    await waitForDesignerDragToSettle(page);

    await expect(sourceSubTable.getByTestId('canvas-block-column_move_candidate')).toBeVisible();
    await expect(targetSection.getByTestId('canvas-block-column_move_candidate')).toHaveCount(0);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedSubTable = findBlock(savedBlocks, 'sub_table_source');
    const savedTarget = findBlock(savedBlocks, 'section_target');
    expect(savedSubTable?.blocks?.map((block) => block.id)).toEqual(['column_move_candidate']);
    expect(savedTarget?.blocks?.map((block) => block.id)).toEqual(['field_target_name']);
  });

  test('rejects moving a workflow block in a list designer even when the local tab can contain it', async ({
    page,
  }) => {
    const { pageKey: listKey, pid } = await createCrossKindWorkflowGuardListPage(page);
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible();

    await page.getByTestId('designer-mode-layout').click();
    const tabMain = page.getByTestId('canvas-block-tab_main');
    await expect(tabMain.getByTestId('canvas-block-table_main')).toBeVisible();
    await expect(tabMain.getByTestId('canvas-block-bpm_panel_from_detail')).toBeVisible();
    expect(await isBeforeInDom(tabMain, 'table_main', 'bpm_panel_from_detail')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');

    await dragCanvasBlockBefore(page, 'bpm_panel_from_detail', 'table_main');
    await waitForDesignerDragToSettle(page);

    await expect(tabMain.getByTestId('canvas-block-table_main')).toBeVisible();
    await expect(tabMain.getByTestId('canvas-block-bpm_panel_from_detail')).toBeVisible();
    expect(await isBeforeInDom(tabMain, 'table_main', 'bpm_panel_from_detail')).toBe(true);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');

    const readback = await page.request.get(`/api/pages/${pid}`);
    expect(readback.ok(), await readback.text()).toBe(true);
    const readbackBody = await readback.json();
    expect(readbackBody.code).toBe('0');
    const savedBlocks = readbackBody.data.blocks as TestBlock[];
    const savedTab = findBlock(savedBlocks, 'tab_main');
    expect(savedTab?.blocks?.map((block) => block.id)).toEqual([
      'table_main',
      'bpm_panel_from_detail',
    ]);
  });

  // Guards Playwright `.dragTo()` compatibility with @dnd-kit. The wider designer
  // E2E suite (unified-designer-workbench UDW-*) drives drags via `.dragTo()`,
  // whose single jump-move pointerWithin can miss — the workbench's
  // pointerWithin→closestCenter fallback is what keeps those green.
  test('binds a model field via Playwright .dragTo() (UDW drag-driver guard)', async ({ page }) => {
    const { pageKey: formKey, pid } = await createFormPage(page);
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible({ timeout: 15000 });

    const sectionItem = page
      .locator('button[data-testid^="outline-item-"]')
      .filter({ hasText: /form-section|Form section|表单分组/ })
      .first();
    await expect(sectionItem).toBeVisible();
    const sectionId = (await sectionItem.getAttribute('data-testid'))!.replace('outline-item-', '');
    await sectionItem.click();

    await page.getByTestId('resource-tab-fields').click();
    const fieldItem = page.locator('[data-testid^="model-field-"][data-used="false"]').first();
    await fieldItem.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    await expect(fieldItem).toBeVisible();

    const before = await page.locator('[data-testid^="canvas-block-field_"]').count();
    await fieldItem.dragTo(page.getByTestId(`canvas-block-${sectionId}`));
    await expect
      .poll(() => page.locator('[data-testid^="canvas-block-field_"]').count())
      .toBeGreaterThan(before);
  });

  // Block deletion: a designer must let users remove blocks (golden-standard
  // delete). The top-level kind container is protected; descendants are deletable.
  test('deletes a canvas block via the delete control and persists the removal', async ({ page }) => {
    const { pageKey: formKey, pid } = await createFormPage(page);
    await openDesigner(page, pid);
    await expect(page.locator('[data-testid^="outline-item-"]').first()).toBeVisible({ timeout: 15000 });

    // The root form container has no delete control (it defines the page kind).
    const rootItem = page.locator('button[data-testid^="outline-item-"]').first();
    const rootId = (await rootItem.getAttribute('data-testid'))!.replace('outline-item-', '');
    await expect(page.getByTestId(`block-delete-${rootId}`)).toHaveCount(0);

    // Pick a deletable descendant block that exposes a delete control.
    const deletable = page.locator('[data-testid^="block-delete-"]').first();
    await expect(deletable).toBeVisible({ timeout: 10000 });
    const deleteTestId = (await deletable.getAttribute('data-testid'))!;
    const blockId = deleteTestId.replace('block-delete-', '');
    await expect(page.getByTestId(`canvas-block-${blockId}`)).toBeVisible();

    await deletable.click();

    await expect(page.getByTestId(`canvas-block-${blockId}`)).toHaveCount(0);
    await expect(page.getByTestId('designer-dirty-state')).toHaveText('未保存');
  });
});

async function dragCanvasBlockBefore(page: Page, sourceBlockId: string, targetBlockId: string) {
  const sourceHandle = page.getByTestId(`block-drag-handle-${sourceBlockId}`);
  const targetBlock = page.getByTestId(`canvas-block-${targetBlockId}`);
  await expect(sourceHandle).toBeVisible();
  await expect(targetBlock).toBeVisible();

  const bounds: Record<'src' | 'dst', Awaited<ReturnType<typeof sourceHandle.boundingBox>>> = {
    src: null, dst: null,
  };
  await expect.poll(async () => {
    bounds.src = await sourceHandle.boundingBox();
    bounds.dst = await targetBlock.boundingBox();
    return bounds.src !== null && bounds.dst !== null;
  }).toBe(true);
  const { src, dst } = bounds;
  await page.mouse.move(src!.x + src!.width / 2, src!.y + src!.height / 2);
  await page.mouse.down();
  await page.mouse.move(src!.x + src!.width / 2 + 12, src!.y + src!.height / 2 + 12, { steps: 6 });
  await page.mouse.move(dst!.x + dst!.width / 2, dst!.y + dst!.height / 2, { steps: 18 });
  await page.mouse.move(dst!.x + dst!.width / 2 + 3, dst!.y + dst!.height / 2 + 3, { steps: 4 });
  await page.mouse.up();
}

async function dragCanvasBlockBeforeHeader(page: Page, sourceBlockId: string, targetBlockId: string) {
  const sourceHandle = page.getByTestId(`block-drag-handle-${sourceBlockId}`);
  const targetBlock = page.getByTestId(`canvas-block-${targetBlockId}`);
  await expect(sourceHandle).toBeVisible();
  await expect(targetBlock).toBeVisible();

  const bounds: Record<'src' | 'dst', Awaited<ReturnType<typeof sourceHandle.boundingBox>>> = {
    src: null, dst: null,
  };
  await expect.poll(async () => {
    bounds.src = await sourceHandle.boundingBox();
    bounds.dst = await targetBlock.boundingBox();
    return bounds.src !== null && bounds.dst !== null;
  }).toBe(true);
  const { src, dst } = bounds;
  const targetX = dst!.x + dst!.width / 2;
  const targetY = dst!.y + Math.min(20, Math.max(12, dst!.height * 0.18));
  await page.mouse.move(src!.x + src!.width / 2, src!.y + src!.height / 2);
  await page.mouse.down();
  await page.mouse.move(src!.x + src!.width / 2 + 12, src!.y + src!.height / 2 + 12, { steps: 6 });
  await page.mouse.move(targetX, targetY, { steps: 18 });
  await page.mouse.move(targetX + 3, targetY + 3, { steps: 4 });
  await page.mouse.up();
}

async function dragOutlineRowBefore(page: Page, sourceBlockId: string, targetBlockId: string) {
  const sourceRow = page.getByTestId(`outline-item-${sourceBlockId}`);
  const targetRow = page.getByTestId(`outline-item-${targetBlockId}`);
  await expect(sourceRow).toBeVisible();
  await expect(targetRow).toBeVisible();

  const src = await sourceRow.boundingBox();
  const dst = await targetRow.boundingBox();
  expect(src && dst).toBeTruthy();
  const sourceX = src!.x + src!.width / 2;
  const sourceY = src!.y + src!.height / 2;
  const targetX = dst!.x + dst!.width / 2;
  const targetY = dst!.y + dst!.height / 2;
  await page.mouse.move(sourceX, sourceY);
  await page.mouse.down();
  await page.mouse.move(sourceX + 8, sourceY + 8, { steps: 6 });
  await page.mouse.move(targetX, targetY, { steps: 14 });
  await page.mouse.move(targetX + 2, targetY + 2, { steps: 4 });
  await page.mouse.up();
  await waitForDesignerDragToSettle(page);
}

async function dragCanvasBlockInto(page: Page, sourceBlockId: string, parentBlockId: string) {
  const sourceHandle = page.getByTestId(`block-drag-handle-${sourceBlockId}`);
  const targetBlock = page.getByTestId(`canvas-block-${parentBlockId}`);
  await expect(sourceHandle).toBeVisible();
  await expect(targetBlock).toBeVisible();

  const bounds: Record<'src' | 'dst', Awaited<ReturnType<typeof sourceHandle.boundingBox>>> = {
    src: null, dst: null,
  };
  await expect.poll(async () => {
    bounds.src = await sourceHandle.boundingBox();
    bounds.dst = await targetBlock.boundingBox();
    return bounds.src !== null && bounds.dst !== null;
  }).toBe(true);
  const { src, dst } = bounds;
  await page.mouse.move(src!.x + src!.width / 2, src!.y + src!.height / 2);
  await page.mouse.down();
  await page.mouse.move(src!.x + src!.width / 2 + 12, src!.y + src!.height / 2 + 12, { steps: 6 });
  await page.mouse.move(dst!.x + dst!.width / 2, dst!.y + dst!.height / 2, { steps: 18 });
  await page.mouse.move(dst!.x + dst!.width / 2 + 4, dst!.y + dst!.height / 2 + 4, { steps: 4 });
  await page.mouse.up();
}

async function waitForDesignerDragToSettle(page: Page) {
  await expect(page.getByTestId('drag-overlay-ghost')).toHaveCount(0);
  await expect
    .poll(() => page.locator('[data-drop-intent]:not([data-drop-intent="none"])').count())
    .toBe(0);
}

async function clickDesignerToolbarButton(page: Page, testId: string) {
  const button = page.getByTestId(testId);
  await expect(button).toBeEnabled();
  await expect
    .poll(() => receivesPointerAtCenter(button))
    .toBe(true);
  const expectedHistoryTransition =
    testId === 'designer-undo'
      ? page.getByTestId('designer-redo')
      : testId === 'designer-redo'
        ? page.getByTestId('designer-redo')
        : null;

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await button.hover();
      await button.click();
      if (testId === 'designer-undo' && expectedHistoryTransition) {
        await expect(expectedHistoryTransition).toBeEnabled({ timeout: 1000 });
      } else if (testId === 'designer-redo' && expectedHistoryTransition) {
        await expect(expectedHistoryTransition).toBeDisabled({ timeout: 1000 });
      }
      return;
    } catch (error) {
      lastError = error;
      await expect(button).toBeEnabled();
      await expect
        .poll(() => receivesPointerAtCenter(button))
        .toBe(true);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`${testId} click did not apply.`);
}

async function receivesPointerAtCenter(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const target = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return target === element || element.contains(target);
  });
}

async function saveDesignerPage(page: Page, pid: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const saveButton = page.getByTestId('designer-save');
      await expect(saveButton).toBeEnabled();
      const saveResponsePromise = page.waitForResponse(
        (response) =>
          response.url().includes(`/api/pages/${pid}`) && response.request().method() === 'PUT',
        { timeout: 5000 },
      );
      await saveButton.click();
      const saveResponse = await saveResponsePromise;
      expect(saveResponse.ok(), await saveResponse.text()).toBe(true);
      const saveBody = await saveResponse.json();
      expect(saveBody.code).toBe('0');
      await expect(page.getByTestId('designer-dirty-state')).toHaveText('已保存');
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Designer save did not complete.');
}

async function isBeforeInDom(
  container: Locator,
  beforeBlockId: string,
  afterBlockId: string,
) {
  return container
    .evaluate((containerNode, args) => {
      const beforeNode = containerNode.querySelector(`[data-testid="${args.beforeTestId}"]`);
      const afterNode = containerNode.querySelector(`[data-testid="${args.afterTestId}"]`);
      return Boolean(
        beforeNode &&
        afterNode &&
          (beforeNode.compareDocumentPosition(afterNode) & Node.DOCUMENT_POSITION_FOLLOWING),
      );
    }, {
      beforeTestId: `canvas-block-${beforeBlockId}`,
      afterTestId: `canvas-block-${afterBlockId}`,
    });
}

// Pages saved by the unified designer persist as flat v4 blocks: field /
// column / action / tab leaves live in typed arrays that carry their stable
// ids. Present those entries as a synthesized `blocks` view so the tree-shaped
// child-order assertions keep working against both dialects.
function flatChildrenView(flat: Record<string, unknown>): TestBlock[] {
  const children: TestBlock[] = [];
  for (const key of ['fields', 'columns', 'buttons', 'actions', 'rowActions'] as const) {
    for (const entry of ((flat[key] as Array<string | Record<string, unknown>>) ?? [])) {
      if (entry && typeof entry === 'object') children.push(entry as TestBlock);
    }
  }
  for (const tab of ((flat.tabs as Array<Record<string, unknown>>) ?? [])) {
    if (tab && typeof tab === 'object') children.push({ ...(tab as TestBlock), blockType: 'tab' });
  }
  return children;
}

function findBlock(blocks: TestBlock[], blockId: string): TestBlock | null {
  for (const block of blocks) {
    const flat = block as Record<string, unknown>;
    const treeChildren = Array.isArray(flat.blocks) ? (flat.blocks as TestBlock[]) : [];
    if (block.id === blockId) {
      const view = flatChildrenView(flat);
      return { ...block, blocks: treeChildren.length ? treeChildren : view };
    }
    const child = treeChildren.length ? findBlock(treeChildren, blockId) : null;
    if (child) return child;
    for (const key of ['fields', 'columns', 'buttons', 'actions', 'rowActions', 'tabs'] as const) {
      for (const entry of ((flat[key] as Array<Record<string, unknown>>) ?? [])) {
        if (!entry || typeof entry !== 'object') continue;
        const entryBlocks = Array.isArray(entry.blocks) ? (entry.blocks as TestBlock[]) : [];
        if ((entry as TestBlock).id === blockId) {
          return { ...(entry as TestBlock), blocks: entryBlocks };
        }
        const nested = entryBlocks.length ? findBlock(entryBlocks, blockId) : null;
        if (nested) return nested;
      }
    }
  }
  return null;
}
