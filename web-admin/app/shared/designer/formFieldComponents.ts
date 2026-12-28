/**
 * Designer component ids whose same-named platform component is a broken legacy control,
 * mapped to the real platform control.
 *
 * `date` is the notable one: it resolves through the component registry to the legacy
 * `ui/smart/datetime/Date` control — a bare `<input type="date">` that forwards the raw
 * change *event* straight to `onChange`, so the bound value becomes `[object Object]` and
 * the input reads back empty. `SmartDatePicker` is the real platform date control (string
 * round-trip through `useSmartField`, today/clear chrome, `FieldBase` label/help/error).
 */
export const DESIGNER_COMPONENT_TO_PLATFORM: Record<string, string> = {
  date: 'SmartDatePicker',
  datetime: 'SmartDatePicker',
};

/** Ref-target model codes that the platform renders with its dedicated user pickers. */
const USER_LIKE_TARGET_MODELS = new Set([
  'user',
  'users',
  'sys_user',
  'sys_users',
  'ab_user',
  'ab_users',
  'member',
  'members',
  'sys_member',
]);

/** Ref-target model codes that the platform renders with its organization picker. */
const ORGANIZATION_LIKE_TARGET_MODELS = new Set([
  'org',
  'organization',
  'organizations',
  'sys_org',
  'sys_organization',
  'department',
  'departments',
  'sys_department',
]);

function normalizeCode(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Resolve the designer's generic `picker` into a real platform component.
 *
 * The platform registry has no `picker` — only concrete pickers (`userselect`,
 * `memberpicker`, `organizationselect`, `treeselect`, …) — so `component: 'picker'` used to
 * render "Unknown component: picker". Dragging a relation model field into a form
 * auto-sets `component: 'picker'`, so every relation field hit that error.
 *
 * The choice is driven by the metadata the designer actually has on a field block: the
 * model field's `refTarget` (the authoritative relation target) first, then the designer's
 * own `pickerSource` (the model code an author typed into the inspector).
 */
export function resolvePickerPlatformComponent(
  props: Record<string, unknown>,
  modelField?: { extensionProps?: Record<string, unknown>; refTarget?: object },
): string {
  const extension = (modelField?.extensionProps ?? {}) as Record<string, unknown>;
  const refTarget = {
    ...((extension.refTarget as Record<string, unknown> | undefined) ?? {}),
    ...((modelField?.refTarget as Record<string, unknown> | undefined) ?? {}),
  };
  const targetModel = normalizeCode(
    refTarget.modelCode ?? refTarget.targetModel ?? props.pickerSource,
  );

  const isTree =
    props.tree === true ||
    normalizeCode(props.pickerMode) === 'tree' ||
    Boolean(props.treeParentField ?? extension.treeParentField ?? refTarget.parentField);
  if (isTree) return 'treeselect';

  if (USER_LIKE_TARGET_MODELS.has(targetModel)) {
    return props.multiple === true ? 'memberpicker' : 'userselect';
  }
  if (ORGANIZATION_LIKE_TARGET_MODELS.has(targetModel)) return 'organizationselect';

  // Everything else: the platform's reference control — a real select backed by the ref
  // target (ControlledFieldRenderer builds the option data source from `refTarget` /
  // `dictCode`), which is the closest faithful platform equivalent of a generic picker.
  return 'SmartSelect';
}
