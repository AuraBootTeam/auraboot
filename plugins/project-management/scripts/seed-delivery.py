# -*- coding: utf-8 -*-
import importlib.util,json,urllib.request,os,re
from urllib.parse import urlparse
from pathlib import Path
from datetime import date,timedelta
core=Path(__file__).resolve().parents[3]
resources=Path(os.environ.get('DELIVERY_RESOURCE_ROOT',Path(__file__).parents[1])).resolve()
base=os.environ['DELIVERY_BACKEND_URL'].rstrip('/')
assert urlparse(base).hostname in ['localhost','127.0.0.1'],'Local owned runtime only'
s=importlib.util.spec_from_file_location('session',core/'scripts/application/core-admin-session.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
def req(path,method='GET',body=None,headers=None):
 h=dict(headers or {});data=None
 if body is not None:h['Content-Type']='application/json';data=json.dumps(body).encode()
 with urllib.request.urlopen(urllib.request.Request(base+path,data=data,method=method,headers=h),timeout=120) as r:return json.load(r)
token=os.environ.get('DELIVERY_ACCESS_TOKEN') or m.business_session(req,os.environ['ADMIN_EMAIL'],os.environ['ADMIN_PASSWORD'],os.environ.get('AURA_ADMIN_TENANT_ID'));h={'Authorization':'Bearer '+token};out=Path(os.environ['DELIVERY_EVIDENCE_ROOT']);out.mkdir(parents=True,exist_ok=True)
receipts=[]
def cmd(code,payload=None,pid=None):
 b={'payload':payload or {},'operationType':'update' if pid else 'create'}
 if pid:b['targetRecordPid']=pid
 v=req('/api/meta/commands/execute/'+code,'POST',b,h)
 assert str(v.get('code'))=='0' and v['data']['phaseReached']=='completed',v
 receipts.append(v);return v['data']
def pid(v):
 if isinstance(v.get('data'),dict):return pid(v['data'])
 for k in ['recordId','recordPid','targetRecordId','pid']:
  if v.get(k):return str(v[k])
 raise Exception('Missing record identity: '+str(v))
approval_plan = None
if os.environ.get('DELIVERY_APPROVAL') == '1':
    import approval

    def api(path, data=None, method=None):
        result = req(path, method or ('GET' if data is None else 'POST'), data, h)
        if path == '/api/plugins/import/import-directory-sync' and result.get('success') is True:
            return result
        if path == '/api/bpm/import/validate' and isinstance(result.get('valid'), bool):
            return result
        if path == '/api/bpm/import/execute' and result.get('success') is True:
            return result
        return m.response_data(result, path)

    approval_plan = approval.prepare(api, os.environ.get('PLUGINS_PATH', core/'plugins'), resources/'examples')
existing=req('/api/dynamic/tpm_project/list','GET',headers=h)['data']['records']
if existing:
 raise SystemExit('Project delivery already contains projects. Nothing was cleared or seeded. Open the existing project list; use a separate empty local evaluation instance to recreate the samples.')
navigation_spec=importlib.util.spec_from_file_location('case_navigation',core/'scripts/application/case-role-navigation.py')
navigation=importlib.util.module_from_spec(navigation_spec);navigation_spec.loader.exec_module(navigation)
navigation_result=navigation.install_case_role_navigation(
 lambda path,method='GET',body=None:m.response_data(req(path,method,body,h),'case navigation'),
 json.loads((resources/'config/roles.json').read_text()),json.loads((resources/'config/menus.json').read_text()))
(out/'case-navigation.json').write_text(json.dumps(navigation_result,ensure_ascii=False,indent=2))
audit_config=json.loads((resources/'scripts/field-audit-config.json').read_text())
audit_result=req('/api/audit/field-config/bulk','POST',audit_config,h)
assert str(audit_result['code'])=='0',audit_result
receipts.append(audit_result)
context=json.loads((resources/'scripts/delivery-project-context.json').read_text())['customers']
# Derive narrative deadlines and structured dates from the same business day.
default_date = date.today().isoformat() if os.environ.get('DELIVERY_NEW_LOCAL_HOME') == '1' else '2026-10-14'
as_of=date.fromisoformat(os.environ.get('DELIVERY_REFERENCE_DATE', default_date))
shift=as_of-date(2026,10,14)
def shift_deadline(match):
 deadline=date(2026,int(match[1]),int(match[2]))+shift
 return f'{deadline.month}月{deadline.day}日'
for details in context.values():
 details['nextAction']=re.sub(r'([0-9]+)月([0-9]+)日',shift_deadline,details['nextAction'])
customers={}
references=json.loads((resources/'scripts/reference-projects.json').read_text())
for row in references:
 customer=row[1]
 customers[customer]=pid(cmd('tpm:create_customer',{'tpm_cu_name':customer,'tpm_cu_contact':context[customer]['contact']}))
owners=[];participants=[]
for login,name in [('delivery-lin','林晓'),('delivery-zhou','周宁'),('delivery-chen','陈晨'),('delivery-wang','王越')]:
 v=req('/api/admin/users','POST',{'userName':login,'displayName':name,'initialPassword':os.environ.get('DELIVERY_SAMPLE_PASSWORD') or os.environ['ADMIN_PASSWORD'],'roleCodes':['tpm_delivery_manager'],'sendInviteEmail':False},h)
 assert str(v['code'])=='0',v
 assert v['data']['assignedRoles']==['tpm_delivery_manager'],'Case manager must not receive unrelated roles'
 owners.append(v['data']['userPid'])
 participants.append({'login':login,'displayName':name,'userPid':v['data']['userPid'],'memberPid':v['data']['memberPid']})
viewer_email='delivery-viewer@example.test'
v=req('/api/admin/users','POST',{'email':viewer_email,'displayName':'交付观察员','initialPassword':os.environ.get('DELIVERY_SAMPLE_PASSWORD') or os.environ['ADMIN_PASSWORD'],'roleCodes':['tpm_delivery_viewer'],'sendInviteEmail':False},h)
assert str(v['code'])=='0',v
assert v['data']['assignedRoles']==['tpm_delivery_viewer'],'Case viewer must not receive write/admin roles'
owner=owners[0]
def upload_file(name, data, mime):
 boundary='AuraDeliveryFixtureBoundary'
 multipart=(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\nContent-Type: {mime}\r\n\r\n').encode()+data+f'\r\n--{boundary}--\r\n'.encode()
 headers={**h,'Content-Type':'multipart/form-data; boundary='+boundary}
 with urllib.request.urlopen(urllib.request.Request(base+'/api/file/upload',data=multipart,method='POST',headers=headers),timeout=120) as response:upload=json.load(response)
 item=m.response_data(upload,'delivery file')
 if item['url']!='/api/file/download/'+item['fileId']:
  raise ValueError('Unexpected delivery file URL')
 return item
projects=[]
states={'需求确认':'planning','实施中':'active','待验收':'acceptance','已交付':'completed'}
owner_names=['林晓','周宁','陈晨','王越']
for index,row in enumerate(references):
 name,customer,code,stage,_,owner_name,_,_,progress,date_text,_,budget=row
 status=states[stage]
 due=(date.fromisoformat('2026-'+date_text.replace('月','-').replace('日',''))+shift).isoformat()
 desc=context[customer]['outcome']
 project=pid(cmd('tpm:create_project',{'tpm_pj_code':code,'tpm_pj_name':name,'tpm_pj_customer':customer,'tpm_pj_customer_id':customers[customer],'tpm_pj_budget':int(budget.replace(',','')),'tpm_pj_owner_user':owners[owner_names.index(owner_name)],'tpm_pj_progress':60 if index==0 else progress,'tpm_pj_description':desc+'（虚构示例数据）','tpm_pj_start_date':(date(2026,9,8)+shift).isoformat(),'tpm_pj_end_date':due,'tpm_pj_priority':'high' if index==0 else 'medium','tpm_pj_risk_summary':context[customer]['risk'],'tpm_pj_next_action':context[customer]['nextAction']}))
 if index==0:cmd('tpm:update_progress',{'tpm_pj_progress':progress},project)
 if status!='planning':cmd('tpm:activate_project',pid=project)
 if status=='acceptance':cmd('tpm:submit_acceptance',pid=project)
 if status=='completed':cmd('tpm:complete_project',pid=project)
 ms=[]
 due_date=date.fromisoformat(due)
 for j,(title,criteria,offset) in enumerate([('需求范围确认','范围文档已由双方确认',30),('原型与方案评审','页面原型与技术方案已通过',20),('核心功能联调','核心业务场景与数据校验通过',10),('验收与上线','完成用户验收，准备上线',0)]):
  target=(due_date-timedelta(days=offset)).isoformat()
  mid=pid(cmd('tpm:create_milestone',{'tpm_ms_name':title,'tpm_ms_project_id':project,'tpm_ms_target_date':target,'tpm_ms_description':criteria}))
  if j < (4 if status=='completed' else 2 if status in ['active','acceptance'] else 0):cmd('tpm:reach_milestone',pid=mid)
  ms.append(mid)
 cover = None
 if os.environ.get('DELIVERY_NEW_LOCAL_HOME') == '1':
  picture = resources/'examples/covers'/f'{row[2]}.png'
  cover = upload_file(picture.name, picture.read_bytes(), 'image/png')['url']
 tasks=[]
 for title,offset,target_state in [('确认业务范围与验收清单',25,'done' if status!='planning' else 'todo'),('完成核心功能联调',7,'done' if status in ['acceptance','completed'] else 'in_progress' if status=='active' else 'todo'),('组织用户验收与交接',0,'done' if status=='completed' else 'in_review' if status=='acceptance' else 'todo')]:
  task=pid(cmd('tpm:create_task',{**({'tpm_ts_cover':cover} if cover else {}),'tpm_ts_title':customer+' · '+title,'tpm_ts_project_id':project,'tpm_ts_assignee':owner_name,'tpm_ts_start_date':(due_date-timedelta(days=offset+5)).isoformat(),'tpm_ts_due_date':(due_date-timedelta(days=offset)).isoformat(),'tpm_ts_description':context[customer]['outcome'],'tpm_ts_priority':'medium'}))
  if target_state!='todo':cmd('tpm:start_task',pid=task)
  if target_state in ['in_review','done']:cmd('tpm:review_task',pid=task)
  if target_state=='done':cmd('tpm:complete_task',pid=task)
  tasks.append(task)
 projects.append({'name':name,'pid':project,'code':code,'progress':progress,'milestones':ms,'tasks':tasks})
 if cover: projects[-1]['cover'] = cover

# Upload actual PDF fixtures and link them to the project; dates and sizes are real.
def sample_pdf(label):
 content=('BT /F1 12 Tf 40 760 Td ('+label+') Tj ET').encode('ascii')
 objects=[b'<< /Type /Catalog /Pages 2 0 R >>',b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',b'<< /Length '+str(len(content)).encode()+b' >>\nstream\n'+content+b'\nendstream']
 data=b'%PDF-1.4\n';offsets=[0]
 for i,obj in enumerate(objects,1):
  offsets.append(len(data));data+=str(i).encode()+b' 0 obj\n'+obj+b'\nendobj\n'
 xref=len(data);data+=b'xref\n0 6\n0000000000 65535 f \n'+b''.join(f'{v:010d} 00000 n \n'.encode() for v in offsets[1:])
 return data+b'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+str(xref).encode()+b'\n%%EOF\n'
files=[]
for name,label in [('项目需求范围说明.pdf','Approved reference fixture: scope and acceptance requirements.'),('技术实施方案.pdf','Approved reference fixture: implementation and integration plan.')]:
 data=sample_pdf(label)
 item=upload_file(name,data,'application/pdf')
 files.append({'name':name,'url':item['url'],'size':len(data),'type':'application/pdf','fileId':item['fileId']})
 (out/name).write_bytes(data)
cmd('tpm:update_project',{'tpm_pj_files':files},projects[0]['pid'])
relation=req('/api/file/relation','POST',{'entityType':'tpm_project','entityId':projects[0]['pid'],'fieldName':'tpm_pj_files','fileIds':[f['fileId'] for f in files]},h)
assert str(relation['code'])=='0',relation
receipts.append(relation)
report_template=json.loads((resources/'examples/customer-delivery-brief.report-template.json').read_text())
report=req('/api/report-definitions','POST',{'code':'customer_delivery_brief','title':report_template['dsl']['title'],'dsl':report_template['dsl']},h)
assert str(report['code'])=='0',report
board_template=json.loads((resources/'examples/dashboard-customer-delivery.json').read_text())
board=req('/api/dashboards','POST',board_template['dashboard'],h)
assert str(board['code'])=='0',board
published=req('/api/dashboards/'+board['data']['pid']+'/publish','POST',{},h)
assert str(published['code'])=='0',published
# Apply the same live dashboard only to the new demo administrator's personal home.
# The general-purpose seed also supports populated environments; never edit their home.
if os.environ.get('DELIVERY_NEW_LOCAL_HOME') == '1':
 home=req('/api/dashboards/workbench',headers=h)['data']
 template=json.loads(json.dumps(board_template['dashboard']))
 for widget in template['widgets']:
  widget['y'] += 2
 shortcuts = [
  {'label': label, 'path': path, 'icon': icon} for label, path, icon in [
   ('项目总览', '/p/tpm_project', 'Folder'), ('交付报价', '/p/atq_quote', 'FileText'),
   ('事项与排期', '/p/atq_line', 'Calendar'), ('团队任务', '/p/tpm_task', 'ListChecks'), ('里程碑', '/p/tpm_milestone', 'Flag')]]
 if approval_plan:
  shortcuts.append(dict(label='交付验收', path='/p/tpm_acceptance', icon='ClipboardCheck'))
 template['widgets'].insert(0, dict(id='delivery-actions', type='smart-shortcuts',
  componentType='smart-shortcuts', props={}, x=0, y=0, w=12, h=2,
  config=dict(title={'zh-CN':'客户交付', 'en-US':'Project delivery'},
              dataSource={'type':'static'}, shortcuts=shortcuts)))
 queue = json.loads((resources/'examples/team-queue.json').read_text())
 template['widgets'].extend(queue)
 tour_y = max(widget['y'] + widget['h'] for widget in template['widgets'])
 routes = json.loads((resources/'examples/platform-tour.json').read_text())
 template['widgets'].append(dict(id='platform-tour', type='smart-shortcuts',
  componentType='smart-shortcuts', props={}, x=0, y=tour_y, w=12, h=4,
  config=dict(title={'zh-CN':'探索平台', 'en-US':'Explore the platform'},
              dataSource={'type':'static'}, shortcuts=routes)))
 applied=req('/api/dashboards/'+home['pid'],'PUT',{
  'widgets':template['widgets'],'layoutConfig':template['layoutConfig']},h)
 assert str(applied['code'])=='0',applied
 reopened=req('/api/dashboards/workbench',headers=h)['data']
 assert [w['id'] for w in reopened['widgets']]==[w['id'] for w in template['widgets']]
 receipts.append(applied)
(out/'delivery-assets.json').write_text(json.dumps({'reportPid':report['data']['pid'],'dashboardPid':board['data']['pid'],'dashboardCode':board['data']['code']},ensure_ascii=False,indent=2))
(out/'seed-receipts.json').write_text(json.dumps(receipts,ensure_ascii=False,indent=2));(out/'fixture.json').write_text(json.dumps({'referenceDate':as_of.isoformat(),'fictional':True,'owner':owner,'owners':owners,'participants':participants,'viewerEmail':viewer_email,'customers':customers,'projects':projects},ensure_ascii=False,indent=2));print('Created the 8 reference customers/projects, 24 tasks and 32 milestones through commands')

if os.environ.get('DELIVERY_NEW_LOCAL_HOME') == '1':
    import shutil
    import quotation

    def call(path, data=None):
        response = req(path, 'GET' if data is None else 'POST', data, h)
        return m.response_data(response, path)

    def execute(code, payload, target=None):
        result = cmd(code, payload, target)
        return target or pid(result)

    import platform_tour
    tour = platform_tour.install(as_of, execute, call)
    (out/'platform-tour.json').write_text(json.dumps(tour, ensure_ascii=False, indent=2))
    import delivery_queue
    packages = delivery_queue.install(references, projects, owner_names, shift, execute, call)
    automation = platform_tour.install_automation(resources, packages, call)
    (out/'auto.json').write_text(json.dumps(automation))
    (out/'work-packages.json').write_text(json.dumps(packages, ensure_ascii=False, indent=2))
    print(f'Added {len(packages)} delivery tasks for the team queue')
    atlas = quotation.install(
        core/'plugins/component-atlas', as_of, customers['华辰制造'], projects[0]['pid'], participants[0]['userPid'], call,
        execute,
        lambda path, mime: upload_file(path.name, path.read_bytes(), mime))
    # Only the opt-in, fresh local demo owns these rule definitions.
    decision_receipts = []
    for definition in json.loads((resources/'examples/acceptance-decisions.json').read_text()):
        code = definition['decisionCode']
        call('/api/decision/definitions', definition)
        draft = call('/api/decision/definitions/' + code + '/versions', definition)
        version = '/api/decision/versions/' + draft['pid']
        if not call(version + '/validate', {})['valid']:
            raise ValueError('Invalid acceptance decision: ' + code)
        call(version + '/publish', dict(impactAcknowledged=True, note='Initialize local delivery example'))
        decision_receipts.append(dict(code=code, versionPid=draft['pid']))
    (out/'delivery-decisions.json').write_text(json.dumps(decision_receipts, indent=2))
    (out/'quotation.json').write_text(json.dumps(atlas, ensure_ascii=False, indent=2))
    root, web = out, os.environ.get('FRONTEND_BASE_URL',base).rstrip('/')
    shutil.copyfile(resources/'scripts/acceptance-matrix.json', root/'acceptance-matrix.json')
    fixture = json.loads((root/'fixture.json').read_text())
    assets = json.loads((root/'delivery-assets.json').read_text())
    projects = fixture['projects']
    if (len(projects), sum(len(p['tasks']) for p in projects), sum(len(p['milestones']) for p in projects)) != (8,24,32):
        raise SystemExit('Incomplete delivery sample. Inspect the setup receipt.')
    links = {
        'Home': '/home',
        'Field examples': '/p/showcase_all_fields',
        **tour['views'],
        'Archive workflow (disabled)': '/automation/' + automation['pid'],
        'Projects': '/p/tpm_project',
        projects[0]['name']: '/p/tpm_project/view/' + projects[0]['pid'],
        'Tasks': '/p/tpm_task',
        'Milestones': '/p/tpm_milestone',
        'Workspace': '/p/c/cde_delivery_workspace',
        'Dashboard': '/dashboards/view/' + assets['dashboardCode'],
        'Report': '/report-designer/' + assets['reportPid'],
        'Quotation': '/p/atq_quote/view/' + atlas['quotePid'],
        'Delivery views': '/p/atq_line',
        'Quotation dashboard': '/dashboards/view/' + atlas['dashboardCode'],
    }
    if approval_plan:
        record = approval.install(api, approval_plan, participants[0], projects[0]['pid'], execute,
                                  lambda: upload_file('acceptance.pdf', sample_pdf('Integration acceptance'), 'application/pdf'))
        links['Acceptance'] = '/p/tpm_acceptance/view/' + record
        (root/'case.json').write_text(json.dumps(dict(recordPid=record)))
        print('Submit the draft as administrator. Review as delivery-lin using the local sample password.')
    (root/'start.json').write_text(json.dumps(links, ensure_ascii=False, indent=2))
    print('Project delivery is ready. All eight projects and customers are fictional.')
    for label, path in links.items():
        print(f'{label}: {web}{path}')
    print(f'Setup receipt: {root}')
