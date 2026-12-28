import assert from 'node:assert/strict'

// The synthetic fixture uses fixed contact codes and two score bands.
// Rebuild CSV cells from their typed values, never copy CRM text into a file.
export function leadCsvRow(row) {
  const contact = row.crm_lead_contact_name
  assert.equal(typeof contact, 'string')
  assert.match(contact, /^ORDER[0-9]{6}$/)
  const score = [76, 85].find((n) =>
    [n, String(n)].includes(row.crm_lead_score),
  )
  const status = ['new', 'converted'].find((s) => s === row.crm_lead_status)
  assert.ok(score && status)
  const number = Number(contact.slice(5))
  return 'ORDER' + String(number).padStart(6, '0') + ',' + score + ',' + status
}

const tools = [
  'search_catalog',
  'get_crm_lead_common',
  'get_crm_contact_common',
  'get_crm_account_common',
  'get_crm_opportunity_common',
  'cmd_crm_contact_lead',
  'cmd_crm_qualify_lead',
]
function toolName(value) {
  const name = tools.find((item) => item === value)
  assert.ok(name, 'unexpected tool in comparison receipt')
  return name
}

function metric(n) {
  assert.ok(Number.isSafeInteger(n) && n >= 0)
  return Number(n)
}

function code(value) {
  if (value === undefined) return undefined
  assert.match(value, /^[0-9]{1,6}$/)
  return String(Number(value))
}

export function receiptFields(row) {
  if (row.batch) {
    const { batch, n, round, elapsedMs, passed } = row
    return { batch, n, round, elapsedMs, passed }
  }
  if (row.admitted) {
    return {
      role: row.role,
      total: metric(row.total),
      crm: metric(row.crm),
      admitted: row.admitted.map(toolName),
      read: code(row.read),
      write: code(row.write),
    }
  }
  assert.match(row.lead, /^[0-9A-Z]{26}$/)
  return {
    engine: row.engine,
    role: row.role,
    started: row.started,
    phase: row.phase,
    reason:
      row.reason === undefined
        ? undefined
        : row.reason === 'completed'
          ? 'completed'
          : 'incomplete',
    kind: row.kind,
    passed: row.passed,
    elapsedMs: metric(row.elapsedMs),
    input: metric(row.input),
    output: metric(row.output),
    calls: row.calls.map(toolName),
    lead: row.lead,
    error: row.error,
  }
}
