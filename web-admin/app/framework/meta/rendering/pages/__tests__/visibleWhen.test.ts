import { describe, expect, it } from 'vitest'
import { evaluateListActionVisibility, evaluateVisibleWhen } from '../utils/visibleWhen'

describe('evaluateVisibleWhen', () => {
  it('returns true when condition is absent', () => {
    expect(evaluateVisibleWhen(undefined)).toBe(true)
  })

  it('evaluates row-scoped expressions', () => {
    expect(
      evaluateVisibleWhen("row.status === 'draft'", {
        row: { status: 'draft' },
      }),
    ).toBe(true)
    expect(
      evaluateVisibleWhen("row.status === 'draft'", {
        row: { status: 'published' },
      }),
    ).toBe(false)
  })

  it('evaluates record and form aliases against the same record', () => {
    expect(
      evaluateVisibleWhen("record.status === 'active' && form.status === 'active'", {
        record: { status: 'active' },
      }),
    ).toBe(true)
  })

  it('fails closed when expression evaluation throws', () => {
    expect(
      evaluateVisibleWhen('row.status ===', {
        row: { status: 'draft' },
      }),
    ).toBe(false)
  })
})

describe('list action visibility', () => {
  const condition = "row.status === 'pending' && args.currentUserPid && row.owner && row.owner !== args.currentUserPid"
  const row = { status: 'pending', owner: 'alice', args: { currentUserPid: 'bob' } }

  it('compares the authenticated user with the owner, independent of row arguments', () => {
    expect(evaluateListActionVisibility(condition, row, 'alice')).toBe(false)
    expect(evaluateListActionVisibility(condition, row, 'bob')).toBe(true)
    expect(evaluateListActionVisibility(condition, { ...row, status: 'done' }, 'bob')).toBe(false)
  })

  it('hides decisions when either identity is unknown and preserves the record aliases', () => {
    expect(evaluateListActionVisibility(condition, row)).toBe(false)
    expect(evaluateListActionVisibility(condition, { status: 'pending' }, 'bob')).toBe(false)
    expect(evaluateListActionVisibility('record.owner === form.owner', row)).toBe(true)
  })
})
