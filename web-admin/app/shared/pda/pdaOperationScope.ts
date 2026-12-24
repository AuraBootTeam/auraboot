export const PDA_ACTOR_HEADER = 'X-Aura-PDA-Actor';
export const PDA_REPLAY_HEADER = 'X-Aura-PDA-Replay';

export const PDA_COMMAND_KINDS = {
  'inv:pda_queue_offline': 'queue',
  'inv:confirm_warehouse_in': 'receive',
  'inv:putaway_confirm': 'putaway',
  'inv:record_replenishment_progress': 'replenishment',
  'inv:record_issue_pick': 'pick',
  'inv:submit_blind_stock_count': 'stockcheck',
  'inv:record_blind_stock_count': 'stockcheck',
} as const;

export function pdaCommandKind(code: string): string | undefined {
  if (!Object.hasOwn(PDA_COMMAND_KINDS, code)) return undefined;
  return PDA_COMMAND_KINDS[code as keyof typeof PDA_COMMAND_KINDS];
}

let activeActor: string | null = null;

export function pdaActorIdentity(user: { pid?: unknown; tenantId?: unknown } | null): string | null {
  const pid = String(user?.pid ?? '');
  const tenant = String(user?.tenantId ?? '');
  return /^[A-Za-z0-9_-]{1,64}$/.test(pid) && /^[0-9]+$/.test(tenant) ? tenant + ':' + pid : null;
}

export function setPdaActor(actor: string | null): void {
  activeActor = actor;
}

export function currentPdaActor(): string | null {
  return activeActor;
}
