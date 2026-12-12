import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { proxy } from "@/proxy";

function request(method: string, headers: Record<string, string>) {
  return new NextRequest("https://example.com/api/transactions", { method, headers });
}

describe("read-only API token proxy", () => {
  it.each(["POST", "PATCH", "DELETE", "PUT", "OPTIONS"])(
    "rejects %s before token validation",
    async (method) => {
      const response = proxy(request(method, { authorization: "Bearer zowl_pat_unknown" }));
      expect(response?.status).toBe(403);
      expect(await response?.json()).toEqual({
        error: {
          code: "READ_ONLY_TOKEN",
          message: "This API token only allows GET and HEAD requests",
        },
      });
    },
  );

  it("recognizes bearer whitespace and localizes the error", async () => {
    const headers = {
      authorization: "\u00a0Bearer  \tzowl_pat_",
      "accept-language": "zh-CN",
    };
    const response = proxy(request("POST", headers));
    expect((await response?.json()).error.message).toBe("此 API 令牌仅允许 GET 和 HEAD 请求");
    const english = proxy(request("POST", { ...headers, cookie: "zemoney-locale=en" }));
    expect((await english?.json()).error.message).toBe(
      "This API token only allows GET and HEAD requests",
    );
  });

  it.each(["GET", "HEAD"])("passes through %s", (method) => {
    expect(proxy(request(method, { authorization: "Bearer zowl_pat_example" }))).toBeUndefined();
  });

  it.each<Record<string, string>>([
    {},
    { authorization: "Bearer session-token" },
    { authorization: "Bearer session-zowl_pat_example" },
    { authorization: "Basic zowl_pat_example" },
    { authorization: "Bearerzowl_pat_example" },
  ])("passes through other credentials %j", (headers) => {
    expect(proxy(request("POST", headers))).toBeUndefined();
  });
});
