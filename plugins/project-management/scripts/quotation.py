"""Install the quotation journey on a newly initialized local evaluation only."""
import json
from datetime import timedelta
from urllib.parse import urlencode


VIEWS = dict(table='交付清单', kanban='执行看板', calendar='计划日历', gallery='交付画册',
             gantt='甘特进度', tree='事项层级', timeline='人员排期', form='事项登记')
BOARD_CODE = 'atq_delivery_overview'


def install(root, today, customer, project, manager, call, command, upload):
    recipe = json.loads((root / 'seed.json').read_text())
    presets = json.loads((root / 'view-presets.json').read_text())
    board = (root / 'quote-dashboard.json').read_text()
    if set(presets) != VIEWS.keys() or '__QUOTE_PID__' not in board:
        raise ValueError('Incomplete quotation resources')
    if call('/api/dynamic/atq_quote/list?pageSize=1')['total']:
        raise ValueError('Quotation data already exists')

    dept = call('/api/org/departments', {
        'org_dept_name': '交付演示部', 'org_dept_code': 'ATQDELIVERY',
        'org_dept_status': 'active', 'org_dept_order': 1,
    })
    bindings = dict(customerPid=customer, projectPid=project, memberPid=manager, organizationPid=dept['pid'])
    lines = {}

    def resolve(value):
        if isinstance(value, list):
            return [resolve(item) for item in value]
        if not isinstance(value, dict):
            return value
        if '$date' in value:
            return (today + timedelta(days=value['$date'])).isoformat()
        if '$binding' in value:
            return bindings[value['$binding']]
        if '$line' in value:
            return lines[value['$line']]
        if '$fixture' in value:
            return upload(root / 'fixtures' / value['$fixture'], 'image/png')['url']
        return {key: resolve(item) for key, item in value.items()}

    quote = resolve(recipe['quote'])
    for field in ('atq_services', 'atq_region', 'atq_window'):
        quote[field] = json.dumps(quote[field], ensure_ascii=False)
    pid = command('atq:create_quote', quote)
    for line in recipe['lines']:
        payload = resolve(line['payload'])
        lines[line['key']] = command('atq:create_line', dict(payload, atq_quote_id=pid))
    path = root / 'fixtures' / recipe['attachment']
    file = upload(path, 'text/plain')
    attachment = dict(uid='fixture-' + file['fileId'], url=file['url'], name=path.name,
                      size=path.stat().st_size, type='text/plain', status='done', response=file)
    command('atq:update_quote', {'atq_files': json.dumps([attachment], ensure_ascii=False)}, pid)
    saved = call('/api/dynamic/atq_quote/' + pid)['atq_files']
    if isinstance(saved, str):
        saved = json.loads(saved)
    if saved[0]['response']['fileId'] != file['fileId']:
        raise ValueError('Quotation attachment was not persisted')
    query = urlencode({'filters': json.dumps([dict(fieldName='atq_quote_id', operator='EQ', value=pid)])})
    rows = call('/api/dynamic/atq_line/list?' + query)['records']
    if ({r['pid'] for r in rows} != set(lines.values()) or len(rows) != 6
            or sum(float(r['atq_amount']) for r in rows) != 120000
            or sum(float(r['atq_quantity']) for r in rows) != 62):
        raise ValueError('Unexpected quotation details')

    for order, (kind, name) in enumerate(VIEWS.items()):
        call('/api/views', dict(modelCode='atq_line', pageKey='atq_line_list', scope='personal',
                                name=name, viewType=kind, viewConfig=presets[kind],
                                sortOrder=order, isDefault=kind == 'table'))
    views = call('/api/views/accessible?modelCode=atq_line&pageKey=atq_line_list')
    if not set(VIEWS.items()).issubset((v['viewType'], v['name']) for v in views):
        raise ValueError('Missing personal delivery views')
    default = call('/api/views/default?modelCode=atq_line&pageKey=atq_line_list')
    if not default or default['name'] != VIEWS['table']:
        raise ValueError('The first visit must open the delivery list')
    template = json.loads(board.replace('__QUOTE_PID__', pid))['dashboard']
    dashboard = call('/api/dashboards', dict(template, code=BOARD_CODE))
    if dashboard['code'] != BOARD_CODE:
        raise ValueError('Quotation dashboard does not match the menu')
    call('/api/dashboards/' + dashboard['pid'] + '/publish', {})
    return dict(quotePid=pid, linePids=lines, dashboardCode=BOARD_CODE, dashboardPid=dashboard['pid'])
