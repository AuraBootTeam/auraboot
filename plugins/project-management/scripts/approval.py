"""Opt-in setup for a fresh, initialized local workflow runtime."""
import json
from pathlib import Path

REVIEW = {'bpm.process.read', 'bpm.process.execute', 'bpm.task.read'}
ROLE = 'tpm_demo_reviewer'


def prepare(request, plugins, examples):
    # Finish the read-only checks before the first plugin import.
    bundle = json.loads((examples / 'acceptance-workflow.bpm-package.json').read_text())
    policy = json.loads((examples / 'acceptance-event-policy.json').read_text())
    decisions = json.loads((examples / 'acceptance-decisions.json').read_text())
    try:
        processes = request('/api/bpm/process-definitions?size=1000')['records']
    except Exception as exc:
        raise SystemExit('Requires an initialized BPM runtime and administrator access. No sample installed.') from exc
    roles = request('/api/roles?keyword=' + ROLE)['records']
    policies = request('/api/event-policy/definitions')
    existing = request('/api/decision/definitions?size=1000')['records']
    if (any(p['processKey'] == bundle['processKey'] for p in processes)
            or any(r['code'] == ROLE for r in roles)
            or any(p['policyCode'] == policy['policyCode'] for p in policies)
            or {d['decisionCode'] for d in decisions}.intersection(d['decisionCode'] for d in existing)):
        raise SystemExit('Existing delivery configuration. Use a fresh local BPM sandbox.')
    actions = [a for m in request('/api/permissions/matrix')['modules']
               for r in m['resources'] for a in r['actions'] if a['code'] in REVIEW]
    if len(actions) != len(REVIEW) or {a['code'] for a in actions} != REVIEW:
        raise SystemExit('Missing or ambiguous BPM review permissions.')
    for name in ('page-manager', 'project-management', 'customer-delivery-extension',
                 'showcase', 'component-atlas'):
        request('/api/plugins/import/import-directory-sync', dict(
            path=str(Path(plugins) / name), conflictStrategy='SKIP', autoPublishModels=True,
            autoPublishFields=True, autoPublishCommands=True, autoPublishPages=True,
            deferReferenceValidation=True))
    return bundle, policy, actions


def install(request, plan, reviewer, project, execute, upload):
    bundle, policy, actions = plan
    request('/api/event-policy/definitions', {k: v for k, v in policy.items() if k != 'version'})
    draft = request('/api/event-policy/definitions/' + policy['policyCode'] + '/versions', policy['version'])
    version = '/api/event-policy/versions/' + draft['pid']
    validation = request(version + '/validate', {})
    if isinstance(validation, dict) and validation.get('valid') is False:
        raise ValueError('Acceptance policy validation failed')
    request(version + '/publish', {})
    if not request('/api/bpm/import/validate', bundle)['valid']:
        raise ValueError('Invalid acceptance workflow')
    request('/api/bpm/import/execute', {'package': bundle, 'strategy': 'skip_existing'})
    process, = [p for p in request('/api/bpm/process-definitions?size=1000')['records']
                if p['processKey'] == bundle['processKey']]
    route = '/api/bpm/process-definitions/' + process['pid']
    if request(route + '/bpmn') != bundle['processDefinition']['bpmnContent']:
        raise ValueError('Stored workflow differs from approved example')
    if process['status'] != 'deployed':
        request(route + '/deploy', {})
    role = request('/api/roles', dict(code=ROLE, name='验收审批人', type='custom',
                                      status='active', scopeType='tenant'))
    request('/api/permissions/matrix/' + role['pid'] + '/batch',
            [dict(permissionId=a['permissionId'], granted=True) for a in actions], 'PUT')
    request('/api/user-roles/assign-by-pid', dict(memberPid=reviewer['memberPid'], rolePids=[role['pid']]))
    file = upload()
    record = execute('tpm:create_acceptance', dict(
        tpm_ac_name='华辰制造 · 联调交付验收', tpm_ac_project=project,
        tpm_ac_amount=120000, tpm_ac_risk='high', tpm_ac_scope=(
            '供应链协同平台一期 · 交付 6 项，共 62 人日。核对业务规则与接口联调、数据治理及操作培训记录。'
            '本次涉及跨系统联调，请复核异常提醒与到货差异处理方式，再确认验收结论。'),
        tpm_ac_files=[file], tpm_ac_reviewer=reviewer['userPid'], tpm_ac_open_issues=0,
        tpm_ac_materials_complete=True))
    request('/api/file/relation', dict(entityType='tpm_acceptance', entityId=record,
                                       fieldName='tpm_ac_files', fileIds=[file['fileId']]))
    row = request('/api/dynamic/tpm_acceptance/' + record)
    if row['tpm_ac_status'] != 'draft' or row.get('tpm_ac_process'):
        raise ValueError('Expected a new unsubmitted acceptance')
    return record
