import { expect, it } from 'vitest';
import { runtimeChunk } from './runtime-chunks';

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
