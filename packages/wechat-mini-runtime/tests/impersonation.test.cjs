"use strict";

const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const test = require("node:test");
const { withImpersonatedSession } = require("../tools/index.cjs");

async function fixture(t, { failEnd = false } = {}) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const buffers = [];
    for await (const buffer of request) buffers.push(buffer);
    requests.push({
      path: request.url,
      authorization: request.headers.authorization,
      body: JSON.parse(Buffer.concat(buffers)),
    });
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/api/impersonation-sessions") {
      response.end(JSON.stringify({
        code: "0",
        data: {
          sessionPid: "session-a",
          jwt: "issued-test-token",
          clientType: "wechat_mini",
          targetMemberPid: "membership-a",
          targetUserPid: "user-a",
          expiresAt: "2026-12-09T12:00:00Z",
        },
      }));
      return;
    }
    response.statusCode = failEnd ? 409 : 200;
    response.end(JSON.stringify({ code: failEnd ? "failure" : "0", data: {} }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const expectedIdentity = { userPid: "user-a", tenantId: "tenant-a", productRole: "tester" };
  const lifecycle = [];
  const options = {
    apiBaseUrl: `http://127.0.0.1:${server.address().port}`,
    adminToken: "administrator-test-token",
    memberPid: "membership-a",
    reason: "Verify a local test account",
    reference: "mini-program-test",
    expectedIdentity,
    clearSession: async () => { lifecycle.push("clear"); },
    installSession: async (token) => {
      assert.equal(token, "issued-test-token");
      lifecycle.push("install");
    },
    readIdentity: async () => {
      lifecycle.push("identify");
      return expectedIdentity;
    },
  };
  return { requests, lifecycle, options };
}

function assertEnded(requests) {
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], {
    path: "/api/impersonation-sessions/current/end",
    authorization: "Bearer issued-test-token",
    body: {},
  });
}

test("runs only with the expected identity and ends the issued session", async (t) => {
  const { options, requests, lifecycle } = await fixture(t);
  const result = await withImpersonatedSession(options, async (identity) => {
    lifecycle.push("run");
    assert.deepEqual(identity, { sessionPid: "session-a", expiresAt: "2026-12-09T12:00:00Z" });
    return "captured";
  });

  assert.equal(result, "captured");
  assert.deepEqual(lifecycle, ["clear", "install", "identify", "run", "clear"]);
  assert.deepEqual(requests[0], {
    path: "/api/impersonation-sessions",
    authorization: "Bearer administrator-test-token",
    body: {
      targetMemberPid: "membership-a",
      authorizationMethod: "offline",
      reason: "Verify a local test account",
      reference: "mini-program-test",
      clientType: "wechat_mini",
    },
  });
  assertEnded(requests);
});

test("identity mismatch prevents the callback and ends the issued session", async (t) => {
  const { options, requests, lifecycle } = await fixture(t);
  options.readIdentity = async () => ({ ...options.expectedIdentity, productRole: "other" });
  await assert.rejects(withImpersonatedSession(options, () => assert.fail("must not run")),
    /identity mismatch: productRole/);
  assert.deepEqual(lifecycle, ["clear", "install", "clear"]);
  assertEnded(requests);
});

test("action and cleanup failures remain visible and local state is cleared", async (t) => {
  const { options, requests, lifecycle } = await fixture(t, { failEnd: true });
  const failure = new Error("test action failed");
  await assert.rejects(withImpersonatedSession(options, async () => { throw failure; }), (error) => {
    assert(error instanceof AggregateError);
    assert.equal(error.errors[0], failure);
    assert.match(error.errors[1].message, /HTTP 409/);
    return true;
  });
  assert.deepEqual(lifecycle, ["clear", "install", "identify", "clear"]);
  assertEnded(requests);
});

test("remote origins are rejected before touching client state", async (t) => {
  const { options, requests, lifecycle } = await fixture(t);
  options.apiBaseUrl = "https://mini-test.invalid";
  await assert.rejects(withImpersonatedSession(options, () => assert.fail("must not run")),
    /local backend origin/);
  assert.deepEqual(requests, []);
  assert.deepEqual(lifecycle, []);
});
