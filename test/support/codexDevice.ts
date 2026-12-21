import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json, text } from "node:stream/consumers";
import { isDeepStrictEqual } from "node:util";

export function mockCodexDevice(issued: {
  id_token: string;
  access_token: string;
  refresh_token: string;
  account_id: string;
}) {
  const client_id = "app_EMoamEEZ73f0CkXaXp7hrann";
  const device = { device_auth_id: "fixture-device", user_code: "ABCD-EFGH" };
  const authorization_code = "fixture-authorization";
  const code_verifier = "fixture-device-verifier-".repeat(2);
  const code_challenge = createHash("sha256").update(code_verifier).digest("base64url");
  const grant = {
    grant_type: "authorization_code",
    client_id,
    code: authorization_code,
    redirect_uri: "https://auth.openai.com/deviceauth/callback",
    code_verifier,
  };
  const steps = [
    {
      path: "/api/accounts/deviceauth/usercode",
      request: { client_id },
      response: { ...device, interval: "1" },
    },
    {
      path: "/api/accounts/deviceauth/token",
      request: device,
      response: { authorization_code, code_challenge, code_verifier },
    },
    {
      path: "/oauth/token",
      request: grant,
      response: { ...issued, expires_in: 3600, token_type: "bearer" },
    },
  ];
  return {
    async handle(req: IncomingMessage, res: ServerResponse, path: string) {
      const type = req.headers["content-type"]?.split(";")[0];
      // Refresh shares the token endpoint. Its JSON body belongs to the
      // renewal check, while device login exchanges a form exactly once.
      if (path === "/oauth/token" && type === "application/json") return false;
      const step = steps[0];
      assert(step?.path === path && req.url === path, "Unexpected device login request");
      assert(!req.headers.authorization && !req.headers.cookie, "Unexpected credentials during device login");
      const form = path === "/oauth/token";
      assert(
        type === (form ? "application/x-www-form-urlencoded" : "application/json"),
        "Invalid device login encoding",
      );
      const params = form ? new URLSearchParams(await text(req)) : undefined;
      const body = params ? Object.fromEntries(params) : await json(req).catch(() => undefined);
      assert(
        (!params || params.size === Object.keys(grant).length) && isDeepStrictEqual(body, step.request),
        "Invalid device login parameters",
      );
      assert(steps.shift() === step, "Concurrent device login requests");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(step.response));
      return true;
    },
    verify() {
      assert(steps.length === 0, "Incomplete device login");
    },
  };
}
