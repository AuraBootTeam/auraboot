import { useCallback, useMemo, useRef, useState } from 'react';
import {
  applyFormFill,
  undoFormFill,
  type FormFillField,
  type FormFillResult,
  type FormFillTarget,
} from './formFill';

export function useFormFill(
  identity: string,
  modelCode: string,
  fields: FormFillField[],
  values: Record<string, unknown>,
  setValues: (values: Record<string, unknown>) => void,
  ready: boolean,
) {
  const latest = useRef({ identity, fields, values, setValues, ready });
  latest.current = { identity, fields, values, setValues, ready };
  const [receipt, setReceipt] = useState<{
    identity: string;
    result: FormFillResult;
    placement?: 'form' | 'chat';
  } | null>(null);
  const receiptRef = useRef(receipt);
  const undo = useCallback(() => {
    const current = latest.current;
    const previous = receiptRef.current;
    if (!previous || previous.identity !== current.identity) return;
    const next = undoFormFill(current.values, previous.result.applied);
    current.values = next;
    current.setValues(next);
    receiptRef.current = null;
    setReceipt(null);
  }, []);
  // Revalidate every suggestion against the latest writable schema. The
  // original extraction must never clobber a subsequent manual edit.
  const reviewField = useCallback((code: string, decision: 'accept' | 'keep' | 'revert') => {
    const current = latest.current;
    const previous = receiptRef.current;
    if (
      !previous ||
      previous.identity !== current.identity ||
      !current.ready ||
      previous.placement === 'chat'
    )
      return;
    const original = previous.result;
    const applied = { ...original.applied };
    const suggestions = { ...original.suggestions };
    let values = current.values;
    if (decision === 'revert') {
      if (
        !Object.hasOwn(applied, code) ||
        !current.fields.some((f) => f.code === code && !f.locked)
      )
        return;
      values = undoFormFill(values, { [code]: applied[code] });
      delete applied[code];
    } else {
      if (!original.conflicts.includes(code)) return;
      if (decision === 'accept') {
        if (!Object.is(values[code], original.values[code])) return;
        const verified = applyFormFill(
          {},
          current.fields,
          { [code]: suggestions[code] },
          original.reviews ? { [code]: original.reviews[code] } : undefined,
        );
        if (!Object.hasOwn(verified.applied, code)) return;
        applied[code] = {
          before: applied[code] ? applied[code].before : values[code],
          after: suggestions[code],
        };
        values = { ...values, [code]: suggestions[code] };
      }
      delete suggestions[code];
    }
    if (values !== current.values) {
      current.values = values;
      current.setValues(values);
    }
    const next = {
      ...previous,
      result: {
        ...original,
        applied,
        suggestions,
        conflicts: original.conflicts.filter((key) => key !== code),
      },
    };
    receiptRef.current = next;
    setReceipt(next);
  }, []);
  const target = useMemo<FormFillTarget>(() => {
    const targetId = crypto.randomUUID();
    return {
      snapshot: () => ({
        targetId,
        modelCode,
        fields: latest.current.ready ? latest.current.fields : [],
        currentDate: new Intl.DateTimeFormat('en-CA', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date()),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      apply: (patch, reviews, placement = 'form') => {
        const current = latest.current;
        if (current.identity !== identity) throw new Error('ai.fill.target_changed');
        const result = applyFormFill(
          current.values,
          current.ready ? current.fields : [],
          patch,
          reviews,
        );
        current.values = result.values;
        current.setValues(result.values);
        const previous = receiptRef.current;
        const nextReceipt = {
          identity,
          placement,
          result: {
            ...result,
            applied: {
              ...(placement !== 'chat' && previous?.identity === identity
                ? previous.result.applied
                : {}),
              ...result.applied,
            },
          },
        };
        receiptRef.current = nextReceipt;
        setReceipt(nextReceipt);
        return result;
      },
      undo,
    };
  }, [identity, modelCode, undo]);
  return {
    target,
    reviewField,
    receipt: receipt?.identity === identity && receipt.placement !== 'chat' ? receipt.result : null,
    undo,
  };
}
