import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { clearClientSignalLogs, recordClientSignalLog } from "../utils/deni/clientSignalLog";

const env = {
  NODE_ENV: "production",
  ACCESS_LOG_ENABLED: "false",
  CLIENT_SIGNAL_ALLOWED_LOG_ENABLED: "false",
  RATE_LIMIT_ENABLED: "false",
  FLIXA_AUTH_DISABLED: "false",
  ADMIN_USER: "admin",
  ADMIN_PASSWORD: "admin-logs-fixture-password",
  ADMIN_SESSION_SECRET: "local-admin-logs-session-fixture-key",
  ADMIN_COOKIE_SECURE: "true",
  ADMIN_IP_ALLOWLIST: "",
};
const original = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
let app: typeof import("../app").default;

before(async () => {
  Object.assign(process.env, env);
  ({ default: app } = await import("../app"));
});

after(() => {
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  clearClientSignalLogs();
});

async function signIn(): Promise<{ headers: { Cookie: string } }> {
  const response = await app.request("https://localhost/admin/login", {
    method: "POST",
    body: new URLSearchParams({ username: env.ADMIN_USER, password: env.ADMIN_PASSWORD }),
  });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/admin/logs");
  const cookie = response.headers.get("set-cookie");
  assert.ok(cookie);
  return { headers: { Cookie: cookie.split(";")[0]! } };
}

test("protects the logs page and redirects the former lookup page", async () => {
  const anonymous = await app.request("/admin/logs");
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get("location"), "/admin/login?next=%2Fadmin%2Flogs");
  assert.equal(
    (await app.request("/admin/lookup/api", { headers: { Accept: "application/json" } })).status,
    401,
  );

  const session = await signIn();
  const legacy = await app.request("/admin/lookup", session);
  assert.equal(legacy.status, 302);
  assert.equal(legacy.headers.get("location"), "/admin/logs?view=client");
  const logs = await app.request("/admin/logs", session);
  assert.equal(logs.status, 200);
  assert.equal(logs.headers.get("cache-control"), "no-store");
  assert.match(await logs.text(), /<title>Logs · Flixa Admin<\/title>/);
});

test("filters production API errors even with console access logs off", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const error = t.mock.method(console, "error", () => {});
  const session = await signIn();
  const missingKey = await app.request("/v1/models?token=private-query-value", {
    headers: { "x-private-test": "private-header-value" },
  });
  assert.equal(missingKey.status, 401);
  assert.equal(
    ((await missingKey.json()) as { error: { code: string } }).error.code,
    "missing_api_key",
  );
  assert.equal((await app.request("/v1/not-a-real-route")).status, 404);
  assert.equal((await app.request("/outside-api")).status, 404);
  assert.equal((await app.request("/health")).status, 200);

  const recent = await (await app.request("/admin/logs", session)).text();
  assert.match(recent, /<td>GET \/v1\/models<\/td>/);
  assert.match(recent, /<td>GET \/v1\/not-a-real-route<\/td>/);
  assert.doesNotMatch(recent, /private-query-value|private-header-value|outside-api|GET \/health/);

  const filtered = await (
    await app.request("/admin/logs?range=5m&path=models&status=401&code=missing_api_key", session)
  ).text();
  assert.match(filtered, /<td>GET \/v1\/models<\/td>/);
  assert.match(filtered, /<td>missing_api_key<\/td>/);
  assert.doesNotMatch(filtered, /not-a-real-route/);
  assert.equal(log.mock.callCount(), 0);
  assert.equal(error.mock.callCount(), 0);
});

test("shows client decisions without losing header details or rendering them as markup", async () => {
  const entry = {
    userId: "logs-user",
    method: "GET",
    path: "/v1/models",
    client: "flixa",
    allowed: true,
    outcome: "allowed",
    headers: { "user-agent": "Flixa <preview>&" },
  } as const;
  recordClientSignalLog({
    ...entry,
    headers: { "user-agent": "old-client" },
    at: "2020-01-01T00:00:00.000Z",
  });
  recordClientSignalLog(entry);

  const response = await app.request(
    "/admin/logs?view=client&range=5m&outcome=allowed&userId=logs-user",
    await signIn(),
  );
  assert.equal(response.status, 200);
  const page = await response.text();
  assert.match(page, /<td>logs-user<\/td>/);
  assert.match(page, /<td>allowed<\/td>/);
  assert.match(page, /<summary>Show headers<\/summary>/);
  assert.match(page, /Flixa &lt;preview&gt;&amp;/);
  assert.doesNotMatch(page, /old-client|<preview>/);
});
