import { useState, type FormEvent } from 'react';
import { Smartphone } from 'lucide-react';
import { useI18n } from '~/contexts/I18nContext';
import { post } from '~/shared/services/http-client';
import { ResultHelper } from '~/utils/type';
import { Button } from '~/ui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/ui/ui/dialog';

type Step = 'closed' | 'number' | 'code';

function mask(phone: string) {
  return `${phone.slice(0, 3)} •••• ${phone.slice(-4)}`;
}

export function MemberPhoneBinding({ memberPid, loginName, current, canManage, onUpdate }: {
  memberPid: string;
  loginName?: string | null;
  current?: string | null;
  canManage: boolean;
  onUpdate: () => Promise<void>;
}) {
  const { locale } = useI18n();
  const l = (zh: string, en: string) => locale.startsWith('zh') ? zh : en;
  const [step, setStep] = useState<Step>('closed');
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function close() {
    if (busy) return;
    setStep('closed');
    setMobile('');
    setCode('');
    setError('');
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canManage || busy || step === 'closed') return;
    const verifying = step === 'code';
    setError('');
    setBusy(true);
    const destination = mobile.trim();
    try {
      const action = verifying ? 'confirm' : 'send-code';
      const result = await post(`/api/tenant/members/${encodeURIComponent(memberPid)}/mobile/${action}`,
        verifying ? { mobile:destination, code } : { mobile:destination });
      if (!ResultHelper.isSuccess(result)) {
        const errorCode = String(result.code);
        if (errorCode === '10002') {
          setError(l('这个号码已被其他账号使用。','This number is already in use by another account.'));
        } else if (errorCode === '403' || result.httpStatus === 403) {
          setError(l('当前账号或权限不支持此处修改手机号。','This account or permission does not allow a change here.'));
        } else {
          setError(verifying ? l('验证未通过，请核对验证码或重新发送。','Verification failed. Check the code or request another.')
            : l('发送失败，请检查手机号码后重试。','Could not send the code. Check the phone number and try again.'));
        }
        return;
      }
      if (verifying) {
        setStep('closed');
        setMobile('');
        setCode('');
        await onUpdate();
      } else {
        setMobile(destination);
        setStep('code');
      }
    } catch {
      setError(l('操作失败，请重试。','Could not complete the operation. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  const label = current ? l('换绑手机号','Change phone number') : l('绑定手机号','Bind phone number');
  return (
    <div className="bg-subtle mt-5 flex flex-wrap items-center justify-between gap-4 rounded-card border p-4" data-testid="member-account-mobile">
      <div>
        <p className="text-text text-sm font-semibold">{l('账号手机号','Account phone number')}</p>
        <p className="text-text mt-0.5 text-sm tabular-nums">{current ? mask(current) : l('未绑定','Not bound')}</p>
        <p className="text-text-2 mt-0.5 text-xs">{l('用于短信验证码登录。','Used for SMS sign-in.')}</p>
      </div>
      {canManage && <Button size="sm" onClick={() => setStep('number')}>
        <Smartphone aria-hidden className="size-4" />{label}
      </Button>}
      <Dialog open={canManage && step !== 'closed'} onOpenChange={open => { if (!open) close(); }}>
        <DialogContent>
          <form onSubmit={submit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>{step === 'code' ? l('验证新手机号','Verify new phone number') : label}</DialogTitle>
              <DialogDescription>{step === 'code' ? mask(mobile)
              : [loginName, current
                ? l(`当前账号手机号 · ${mask(current)}`, `Current account phone · ${mask(current)}`)
                : l('当前账号未绑定手机号','This account has no phone number')].filter(Boolean).join(' · ')}</DialogDescription>
            </DialogHeader>
            {step === 'number' ? <label className="block space-y-1 text-sm">
              <span>{l('新手机号','New phone number')}</span>
              <input type="tel" autoComplete="tel" required maxLength={16} pattern="[+]?[0-9]{10,15}"
                placeholder={l('输入新手机号','Enter the new phone number')}
                className="block w-full rounded-md border bg-background p-2"
                value={mobile} onChange={event => setMobile(event.target.value)} />
            </label> : <label className="block space-y-1 text-sm">
              <span>{l('验证码','Verification code')}</span>
              <input type="text" inputMode="numeric" autoComplete="one-time-code" required minLength={6} maxLength={6}
                pattern="[0-9]{6}" className="block w-full rounded-md border bg-background p-2"
                value={code} onChange={event => setCode(event.target.value)} />
            </label>}
            {step === 'number' && <p className="bg-subtle text-text-2 rounded-control border p-3 text-sm">
              {l('验证新号码后更新登录手机号。人员档案的工作联系电话保持原值。','Verify the new sign-in number. The work phone on the personnel record keeps its current value.')}
            </p>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter>
              {step === 'code' && <Button type="button" variant="ghost" disabled={busy}
                onClick={() => { setStep('number'); setCode(''); setError(''); }}>{l('返回修改','Edit number')}</Button>}
              <Button type="button" variant="outline" disabled={busy} onClick={close}>{l('取消','Cancel')}</Button>
              <Button type="submit" disabled={busy}>{step === 'code' ? l('确认绑定','Confirm binding') : l('发送验证码','Send code')}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
