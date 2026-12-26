"""Extra work packages for a new, local delivery workspace only."""
from datetime import date, timedelta

# A project-specific deliverable makes each task meaningful outside its parent.
PACKAGES = {
    '华辰制造': ('供应商主数据', '到货差异', '供应链异常提醒'),
    '远航物流': ('司机排班', '调度看板', '到站轨迹'),
    '青禾食品': ('原料批次', '质检标准', '批次追溯'),
    '明德医疗': ('设备台账', '巡检规则', '维保记录'),
    '知行教育': ('课程计划', '班级排课', '学员签到'),
    '云杉科技': ('用印申请', '费用审批', '授权委托'),
    '蓝海贸易': ('客户分级', '渠道价格', '订单台账'),
    '合川电子': ('设备序列号', '售后派单', '维修回访'),
}
STEPS = (
    (0, '核对{}样本', 30, 'medium'),
    (0, '确认{}字段映射', 24, 'high'),
    (1, '配置{}权限', 18, 'high'),
    (1, '联调{}接口', 14, 'high'),
    (2, '复核{}异常数据', 11, 'medium'),
    (2, '回归{}流程', 5, 'high'),
    (2, '交接{}操作手册', 1, 'low'),
)


def install(references, projects, owners, shift, execute, call):
    if len(references) != len(projects) or not owners:
        raise ValueError('Project and owner context required')
    created = {}
    baseline = {pid for project in projects for pid in project['tasks']}
    for index, (row, project) in enumerate(zip(references, projects)):
        customer, stage = row[1], row[3]
        due = date.fromisoformat('2026-' + row[9].replace('月', '-').replace('日', '')) + shift
        completed = {'已交付': 7, '待验收': 5, '实施中': 2 + index % 3, '需求确认': 0}[stage]
        for position, (part, template, days, priority) in enumerate(STEPS):
            title = customer + ' · ' + template.format(PACKAGES[customer][part])
            # Project leads own discovery and handover; interface work has a shared specialist.
            assignee = owners[(index + position) % len(owners)]
            if position in (0, 6):
                assignee = row[5]
            elif position == 3:
                assignee = owners[1] if len(owners) > 1 else owners[0]
            payload = dict(tpm_ts_project_id=project['pid'], tpm_ts_title=title,
                           tpm_ts_assignee=assignee,
                           tpm_ts_description=f'{row[0]} · {PACKAGES[customer][part]}，由{row[5]}复核交付记录。',
                           tpm_ts_priority=priority, tpm_ts_due_date=(due - timedelta(days=days)).isoformat())
            payload['tpm_ts_start_date'] = (due - timedelta(days=days + 3 + position % 4)).isoformat()
            if project.get('cover'):
                payload['tpm_ts_cover'] = project['cover']
            payload['tpm_ts_parent'] = project['tasks'][min(part, len(project['tasks']) - 1)]
            pid = execute('tpm:create_task', payload)
            state = 'todo'
            if position < completed or (position == completed and stage != '需求确认'):
                execute('tpm:start_task', {}, pid)
                state = 'in_progress'
                if position < completed or stage == '待验收':
                    execute('tpm:review_task', {}, pid)
                    state = 'in_review'
                if position < completed:
                    execute('tpm:complete_task', {}, pid)
                    state = 'done'
            created[pid] = (title, state)
    rows = call('/api/dynamic/tpm_task/list?pageSize=100')['records']
    saved = {r['pid']: (r['tpm_ts_title'], r['tpm_ts_status']) for r in rows}
    if len(created) != len(STEPS) * len(projects) or not created.items() <= saved.items():
        raise ValueError('Delivery work packages were not persisted')
    if not baseline <= saved.keys() or baseline.intersection(created):
        raise ValueError('Original delivery tasks missing or overwritten')
    return created
