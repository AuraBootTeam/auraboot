import { expect, type APIRequestContext, type Response } from '@playwright/test';

// Independently follow the original run. A 202 response is not a page count.
export async function sealedRun(
  client: APIRequestContext,
  response: Pick<Response, 'status' | 'json'>,
) {
  expect([200, 202]).toContain(response.status());
  const initial = (await response.json()).data;
  expect(initial.runId).toBeTruthy();
  let current = initial;
  const deadline = Date.now() + 30000;
  while (['QUEUED', 'RUNNING', 'WAIT_RETRY'].includes(current.state)) {
    if (Date.now() >= deadline) throw Error('Seal timeout: ' + initial.runId);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const next = await client.get('/api/report-runs/' + initial.runId, {
      timeout: Math.max(1, deadline - Date.now()),
    });
    expect(next.ok()).toBeTruthy();
    current = (await next.json()).data;
    expect(current.runId).toBe(initial.runId);
  }
  expect(current.state, current.error || initial.runId).toBe('SUCCEEDED');
  expect(current.pages).toBeGreaterThan(0);
  return current;
}
