"""Capability examples for an empty local evaluation, scoped to the installing administrator."""
from datetime import timedelta

VIEWS = {
    '任务清单': ('table', {}),
    '优先级看板': ('kanban', dict(groupByField='tpm_ts_priority', groupByDictCode='tpm_priority', titleField='tpm_ts_title',
                           descriptionField='tpm_ts_assignee', showCount=True, draggable=True,
                           cardFields=[dict(field='tpm_ts_due_date', label='截止日期', type='date')])),
    '交付日历': ('calendar', dict(calendarDateField='tpm_ts_start_date', calendarEndDateField='tpm_ts_due_date',
                            calendarTitleField='tpm_ts_title', calendarDefaultView='dayGridMonth')),
    '项目甘特': ('gantt', dict(ganttStartDateField='tpm_ts_start_date', ganttEndDateField='tpm_ts_due_date',
                            ganttTitleField='tpm_ts_title', ganttDefaultView='Month')),
    '任务分解': ('tree', dict(treeParentField='tpm_ts_parent', treeTitleField='tpm_ts_title',
                        treeDisplayFields=['tpm_ts_assignee', 'tpm_ts_due_date'])),
    '资源排期': ('timeline', dict(timelineStartField='tpm_ts_start_date', timelineEndField='tpm_ts_due_date',
                            timelineResourceField='tpm_ts_assignee', timelineTitleField='tpm_ts_title')),
    '任务卡片': ('gallery', dict(galleryImageField='tpm_ts_cover', galleryAspectRatio='16:9', galleryTitleField='tpm_ts_title', galleryDescriptionField='tpm_ts_description',
                           galleryColumns=3, galleryShowTitle=True, galleryShowDescription=True,
                           galleryDisplayFields=['tpm_ts_assignee', 'tpm_ts_due_date'])),
    '快速登记': ('form', dict(formFields=['tpm_ts_title', 'tpm_ts_project_id', 'tpm_ts_assignee',
                                    'tpm_ts_priority', 'tpm_ts_start_date', 'tpm_ts_due_date'],
                        formTitle='登记团队任务', formSubmitLabel='保存任务')),
}

SAMPLES = [
    ('华辰制造 · 产线采集终端', 'hardware', 8, 2400, 75, '高温工位防护与设备编号复核'),
    ('华辰制造 · 交付接口联调', 'service', 12, 1800, 60, '确认回传字段、异常通知与验收负责人'),
    ('远航物流 · 调度大屏', 'software', 2, 12500, 45, '分仓展示到站计划与调度异常'),
    ('青禾食品 · 批次扫码枪', 'electronics', 16, 690, 90, '验证冷链入库与包装批次追溯'),
    ('明德医疗 · 设备巡检模板', 'software', 4, 3200, 35, '按巡检区域核对维保到期日期'),
    ('合川电子 · 维修回访培训', 'service', 3, 2000, 20, '交接维修回访记录和质检标准'),
]


def config_for(kind, config):
    # Timeline and hierarchy projections must include the parent records on later pages.
    if kind in ('calendar', 'tree', 'gantt', 'timeline', 'gallery'):
        return {**config, 'pagination': {'pageSize': 100}}
    return config


def install(today, execute, call):
    samples = []
    for i, (name, category, quantity, price, progress, note) in enumerate(SAMPLES):
        fields = dict(sc_name=name, sc_description=note, sc_quantity=quantity, sc_price=price,
                      sc_budget=quantity * price, sc_progress=progress, sc_rating=5-i%3,
                      sc_category=category, sc_priority=['high', 'medium', 'low'][i%3],
                      sc_start_date=(today-timedelta(days=12-i)).isoformat(),
                      sc_end_date=(today+timedelta(days=4+i*3)).isoformat(),
                      sc_color=['#2563EB', '#0D9488', '#7C3AED'][i%3],
                      sc_email='delivery@example.test', sc_remark='由项目经理核对交付范围和预算。')
        pid = execute('sc:create_showcase', fields)
        saved = call('/api/dynamic/showcase_all_fields/' + pid)
        if saved['sc_name'] != name or float(saved['sc_progress']) != progress:
            raise ValueError('Field example did not round trip')
        samples.append(pid)
    for index, (name, (kind, config)) in enumerate(VIEWS.items()):
        call('/api/views', dict(modelCode='tpm_task', pageKey='tpm_task_list', scope='personal',
                                name=name, viewType=kind, viewConfig=config_for(kind, config), sortOrder=index, isDefault=index == 0))
    views = call('/api/views/accessible?modelCode=tpm_task&pageKey=tpm_task_list')
    paths = {v['name']: '/p/tpm_task?view=' + v['pid'] for v in views
             if v['name'] in VIEWS and VIEWS[v['name']][0] == v['viewType']}
    if set(paths) != set(VIEWS):
        raise ValueError('Team view configuration missing after creation')
    return dict(samples=samples, views=paths)


def install_automation(resources, packages, call):
    import json

    task = next(key for key, (_, state) in packages.items() if state == 'in_review')
    template = (resources / 'examples/automation-task-archive.json').read_text()
    if "recordId == 'REPLACE_WITH_OWN_DEMO_TASK_PID'" not in template:
        raise ValueError('Expected a scoped demo task filter')
    config = json.loads(template.replace('REPLACE_WITH_OWN_DEMO_TASK_PID', task))
    if config.get('enabled') is not False:
        raise ValueError('The archive example must start disabled')
    config.update(name='交付复核 · 任务归档',
                  description=f'仅处理「{packages[task][0]}」。需独立 BPM，默认停用。启用后该任务完成时会覆盖任务描述。')
    saved = call('/api/automations', config)
    if saved['enabled'] is not False or saved['modelCode'] != 'tpm_task' or saved['triggerType'] != 'on_state_change':
        raise ValueError('Unexpected archive workflow configuration')
    return dict(pid=saved['pid'], task=task)
