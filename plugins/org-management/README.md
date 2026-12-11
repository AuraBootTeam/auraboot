# Organization Management

Platform built-in organization management: departments, positions, employees, member administration.

A platform-owned core plugin (declarative JSON only — see `plugin.json` and
`config/`). Counts as of 2026-12-11:

| Contribution | Count |
|---|---|
| models | 4 |
| menus | 8 |
| permissions | 7 |
| commands | see config/commands |
| capabilities | 12 |

## Directory map

- `plugin.json` — manifest (namespace, dependencies, plugin type)
- `config/*.json` — declarative contributions (models, fields, commands,
  pages, menus, permissions, dicts, i18n, binding rules as present)
- `tests/` — manifest/config validation tests (where present)

Change semantics by editing the JSON and re-importing the plugin; no TSX
lives in core plugins by design (see the ESLint boundary rules).

## Employee Excel intake

An operator with the HR edit capability (`org.cap.hr`) can open **Import** on
the employee list, download the insert template, validate the workbook and
create employee records. Prepare the department and position references
before uploading. The existing create command generates the employee code.
Login-account provisioning and job-specific workstation authorizations are
separate workflows. If only some rows succeed, download and correct the failed
rows from the import result before retrying.
