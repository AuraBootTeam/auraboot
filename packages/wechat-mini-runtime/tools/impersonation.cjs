"use strict";

async function command(origin, path, bearer, payload, timeoutMs) {
  const response = await fetch(new URL(path, origin), {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const envelope = await response.json().catch(() => null);
  if (!response.ok || String(envelope?.code) !== "0")
    throw new Error(`Impersonation command failed (HTTP ${response.status})`);
  return envelope.data;
}

async function withImpersonatedSession({
  apiBaseUrl, adminToken, memberPid, reason, reference, expectedIdentity,
  clearSession, installSession, readIdentity, timeoutMs = 10000,
}, run) {
  const origin = new URL(apiBaseUrl);
  if (!["http:", "https:"].includes(origin.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname) ||
      origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash)
    throw new Error("Impersonation testing requires a local backend origin");
  if (![adminToken, memberPid, reason, expectedIdentity?.userPid, expectedIdentity?.tenantId]
    .every(value => typeof value === "string" && value.trim()))
    throw new Error("Administrator session and expected local test identity are required");

  let session, result;
  const failures = [];
  try {
    await clearSession();
    session = await command(origin, "/api/impersonation-sessions", adminToken, {
      targetMemberPid: memberPid, authorizationMethod: "offline", reason, reference,
      clientType: "wechat_mini",
    }, timeoutMs);
    if (!session?.jwt || !session.sessionPid || session.clientType !== "wechat_mini" ||
        session.targetMemberPid !== memberPid || session.targetUserPid !== expectedIdentity.userPid)
      throw new Error("Issued impersonation session does not match the expected member");
    await installSession(session.jwt);
    const actual = await readIdentity();
    for (const [field, expected] of Object.entries(expectedIdentity)) {
      if (actual?.[field] !== expected)
        throw new Error(`Impersonation identity mismatch: ${field}`);
    }
    result = await run({ sessionPid: session.sessionPid, expiresAt: session.expiresAt });
  } catch (error) {
    failures.push(error);
  }

  const cleanup = [];
  if (session?.jwt) {
    try {
      await command(origin, "/api/impersonation-sessions/current/end", session.jwt, {}, timeoutMs);
    } catch (error) {
      cleanup.push(error);
    }
  }
  try {
    await clearSession();
  } catch (error) {
    cleanup.push(error);
  }
  if (cleanup.length)
    throw new AggregateError([...failures, ...cleanup], "Impersonation cleanup failed");
  if (failures.length) throw failures[0];
  return result;
}

module.exports = { withImpersonatedSession };
