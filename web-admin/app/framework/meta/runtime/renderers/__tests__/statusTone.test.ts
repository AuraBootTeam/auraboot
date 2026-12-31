/**
 * resolveStatusTone maps arbitrary status/tag color names to the 5 canonical
 * semantic tones (standard §1.3). Status/tag cells render as 色点 + 文字 (a
 * semantic-colored dot + label), not a filled pill (§3).
 */
import { describe, it, expect } from 'vitest';
import { resolveDictionaryTone, resolveStatusTone, STATUS_TONE_DOT } from '~/framework/meta/runtime/renderers/statusTone';

describe('resolveStatusTone', () => {
  it('maps success-family → green', () => {
    for (const c of ['success', 'green', 'done', 'completed', 'normal', 'pass'])
      expect(resolveStatusTone(c)).toBe('green');
  });
  it('maps error-family → red', () => {
    for (const c of ['error', 'red', 'danger', 'failed', 'rejected', 'overdue'])
      expect(resolveStatusTone(c)).toBe('red');
  });
  it('maps warning-family → amber', () => {
    for (const c of ['warning', 'amber', 'yellow', 'orange', 'pending'])
      expect(resolveStatusTone(c)).toBe('amber');
  });
  it('maps info/processing-family → blue', () => {
    for (const c of ['info', 'blue', 'processing', 'in_progress', 'active'])
      expect(resolveStatusTone(c)).toBe('blue');
  });
  it('maps neutral/unknown → gray', () => {
    for (const c of ['gray', 'grey', 'default', 'neutral', 'draft', 'closed', 'zzz', '', undefined])
      expect(resolveStatusTone(c as string)).toBe('gray');
  });
  it('is case-insensitive', () => {
    expect(resolveStatusTone('SUCCESS')).toBe('green');
    expect(resolveStatusTone('In_Progress')).toBe('blue');
  });
  it('maps hex color values to the nearest tone by hue (dicts often store hex)', () => {
    expect(resolveStatusTone('#10b981')).toBe('green'); // emerald
    expect(resolveStatusTone('#22c55e')).toBe('green');
    expect(resolveStatusTone('#ef4444')).toBe('red');
    expect(resolveStatusTone('#dc2626')).toBe('red');
    expect(resolveStatusTone('#f59e0b')).toBe('amber'); // amber
    expect(resolveStatusTone('#eab308')).toBe('amber'); // yellow
    expect(resolveStatusTone('#3b82f6')).toBe('blue');
    expect(resolveStatusTone('#2563eb')).toBe('blue');
    expect(resolveStatusTone('#9ca3af')).toBe('gray'); // low-saturation → gray
    expect(resolveStatusTone('#6b7280')).toBe('gray');
    expect(resolveStatusTone('10b981')).toBe('green'); // no leading #
    expect(resolveStatusTone('#0f0')).toBe('green'); // 3-digit
  });
  it('exposes a semantic dot bg class per tone', () => {
    expect(STATUS_TONE_DOT.green).toBe('bg-status-green');
    expect(STATUS_TONE_DOT.red).toBe('bg-status-red');
    expect(STATUS_TONE_DOT.amber).toBe('bg-status-amber');
    expect(STATUS_TONE_DOT.blue).toBe('bg-status-blue');
    expect(STATUS_TONE_DOT.gray).toBe('bg-status-gray');
  });

  // Regression: the crm_lead_status dict hexes were remapped so the 5 funnel
  // stages land on 5 DISTINCT tones (previously new/contacted/qualified all
  // collapsed to blue). If this breaks, the lead list loses stage differentiation.
  it('crm lead status hexes resolve to 5 distinct funnel tones', () => {
    const tones = {
      new: resolveStatusTone('#71717A'),
      contacted: resolveStatusTone('#2563EB'),
      qualified: resolveStatusTone('#C2750A'),
      converted: resolveStatusTone('#15A34A'),
      lost: resolveStatusTone('#DC2626'),
    };
    expect(tones).toEqual({
      new: 'gray',
      contacted: 'blue',
      qualified: 'amber',
      converted: 'green',
      lost: 'red',
    });
    expect(new Set(Object.values(tones)).size).toBe(5); // all distinct
  });
});

describe('resolveDictionaryTone', () => {
  it('uses stable values only in semantic dictionaries', () => {
    expect(resolveDictionaryTone('dispatch_priority', 'normal')).toBe('blue');
    expect(resolveDictionaryTone('dispatchPriority', 'HIGH')).toBe('amber');
    expect(resolveDictionaryTone('priority', 'urgent')).toBe('red');
    expect(resolveDictionaryTone('item_status', 'done')).toBe('green');
    expect(resolveDictionaryTone('order.state', 'failed')).toBe('red');
    expect(resolveDictionaryTone('category', 'high')).toBe('gray');
    expect(resolveDictionaryTone('item_status', 'constructor')).toBe('gray');
    expect(resolveDictionaryTone('priority', 'unknown')).toBe('gray');
  });

  it('honors explicit colors, including neutral', () => {
    expect(resolveDictionaryTone('priority', 'high', 'gray')).toBe('gray');
    expect(resolveDictionaryTone('item_status', 'done', 'red')).toBe('red');
  });
});
