import { expect, it } from 'vitest';
import { runtimeChunk, shellChunk } from './runtime-chunks';

it('keeps the icon catalog and optional features out of eager groups', () => {
  const lucide = '/node_modules/lucide-react/dist/esm/icons/';
  expect(runtimeChunk(lucide + 'search.js')).toBe('shell-icons');
  expect(runtimeChunk(lucide + 'file-pen-line.js')).toBe('editor-icons');
  expect(runtimeChunk(lucide + 'settings-2.js')).toBeUndefined();
  expect(runtimeChunk('/node_modules/@heroicons/react/24/outline/esm/XMarkIcon.js')).toBe('shell-outline');
  expect(runtimeChunk('/node_modules/@heroicons/react/24/solid/esm/XMarkIcon.js')).toBeUndefined();
  expect(runtimeChunk('/app/ui/ui/field-control.tsx')).toBe('field-controls');
  expect(runtimeChunk('/app/framework/meta/rendering/pages/list/ViewAnalysisDrawer.tsx')).toBeUndefined();
});

it('groups shell inputs without pulling route or dialog implementations into the document', () => {
  expect(shellChunk('/app/contexts/AuthContext.tsx')).toBe('shell-contexts');
  expect(shellChunk('/app/contexts/I18nContext.tsx')).toBe('shell-contexts');
  expect(shellChunk('/app/contexts/TimezoneContext.tsx')).toBe('shell-contexts');
  expect(shellChunk('/app/contexts/EditorContext.tsx')).toBeUndefined();
  expect(shellChunk('/app/home-wire.ts')).toBe('shell-document');
  expect(shellChunk('/app/shared/services/inboxService.ts')).toBe('shell-services');
  expect(shellChunk('/app/framework/meta/runtime/actions/FormDialog.tsx')).toBeUndefined();
  expect(shellChunk('/app/home-messages.server.ts')).toBeUndefined();
});

it('groups text primitives but leaves smart controls and validation lazy', () => {
  expect(runtimeChunk('/app/ui/ui/input.tsx')).toBe('text-primitives');
  expect(runtimeChunk('/app/ui/smart/form/domProps.ts')).toBe('text-primitives');
  expect(runtimeChunk('/app/ui/smart/form/Input.tsx')).toBeUndefined();
  expect(runtimeChunk('/app/ui/smart/form/NumberInput.tsx')).toBeUndefined();
});
