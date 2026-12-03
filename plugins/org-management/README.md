# Organization Management

Platform built-in organization management: departments, positions, employees, member administration.

## Web organization workspace

The [interactive design reference](design/index.html) uses demonstration data and
simulates account commands in the browser. Use it for component order, interaction
and status vocabulary. The released desktop workspace uses the shared admin
width and design tokens.

- Organization Directory keeps departments, job positions, and roster assignment
  together. On wide screens, the department tree and roster use the full admin
  content area. On narrow screens, the department picker sits above the roster.
- Personnel Records shows work identity and work contacts. A new record starts
  without a sign-in account. An administrator can provision an account from a
  human record. A digital employee uses a service identity instead.
- Login Accounts shows enterprise access and whether the account has a personnel
  record. The mobile number uses a masked projection available to authorized
  administrators. Rebinding verifies the new sign-in number and preserves the
  personnel record's work phone.
- Groups uses the shared admin list and the existing team model for membership.

A platform-owned core plugin (declarative JSON only — see `plugin.json` and
`config/`). Counts as of 2026-11-14:

| Contribution | Count |
|---|---|
| models | 4 |
| menus | 8 |
| permissions | 6 |
| commands | see config/commands |
| capabilities | 12 |

## Directory map

- `plugin.json` — manifest (namespace, dependencies, plugin type)
- `config/*.json` — declarative contributions (models, fields, commands,
  pages, menus, permissions, dicts, i18n, binding rules as present)
- `tests/` — manifest/config validation tests (where present)

Change semantics by editing the JSON and re-importing the plugin; no TSX
lives in core plugins by design (see the ESLint boundary rules).
