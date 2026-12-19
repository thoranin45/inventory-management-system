import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

import { isCrossOriginRequest } from "./cross-origin";
import { config, proxy } from "@/proxy";

const h = (entries: Record<string, string>) => new Headers(entries);

describe("isCrossOriginRequest", () => {
  it("never blocks safe methods, whatever the headers say", () => {
    for (const method of ["GET", "HEAD", "OPTIONS", "get"]) {
      expect(isCrossOriginRequest(method, h({ "sec-fetch-site": "cross-site", origin: "https://evil.example" }))).toBe(false);
    }
  });

  it("follows Sec-Fetch-Site when the browser sends it", () => {
    expect(isCrossOriginRequest("POST", h({ "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(isCrossOriginRequest("POST", h({ "sec-fetch-site": "none" }))).toBe(false);
    expect(isCrossOriginRequest("POST", h({ "sec-fetch-site": "same-site" }))).toBe(true);
    expect(isCrossOriginRequest("DELETE", h({ "sec-fetch-site": "cross-site" }))).toBe(true);
  });

  it("trusts Sec-Fetch-Site over a Host that a proxy rewrote", () => {
    // Behind Tailscale Funnel / nginx the Host may not match the browser's
    // origin; the browser's own same-origin verdict still lets the call pass.
    const headers = h({ "sec-fetch-site": "same-origin", origin: "https://laptop.example.ts.net", host: "127.0.0.1" });
    expect(isCrossOriginRequest("POST", headers)).toBe(false);
  });

  it("falls back to comparing Origin with the requested host (ports ignored)", () => {
    expect(isCrossOriginRequest("POST", h({ origin: "http://127.0.0.1:8090", host: "127.0.0.1" }))).toBe(false);
    expect(isCrossOriginRequest("PUT", h({ origin: "https://ims.example.com", host: "IMS.example.com:443" }))).toBe(false);
    expect(
      isCrossOriginRequest("POST", h({ origin: "https://ims.example.com", "x-forwarded-host": "ims.example.com", host: "frontend:3000" })),
    ).toBe(false);
    expect(isCrossOriginRequest("POST", h({ origin: "https://evil.example", host: "ims.example.com" }))).toBe(true);
    expect(isCrossOriginRequest("POST", h({ origin: "null", host: "ims.example.com" }))).toBe(true);
    expect(isCrossOriginRequest("POST", h({ origin: "https://ims.example.com" }))).toBe(true);
  });

  it("lets non-browser clients (no Origin, no Sec-Fetch-Site) through", () => {
    expect(isCrossOriginRequest("POST", h({ host: "ims.example.com" }))).toBe(false);
  });
});

describe("proxy", () => {
  it("covers every app API route and nothing else", () => {
    expect(config.matcher).toBe("/api/:path*");
  });

  it("answers a cross-site POST with 403 JSON, before any route runs", async () => {
    const req = new NextRequest("http://ims.example.com/api/bff/stock/out-fifo", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example" },
    });
    const res = proxy(req);
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({ success: false, message: "Cross-site request refused." });
  });

  it("passes a same-origin POST on to the route", () => {
    const req = new NextRequest("http://ims.example.com/api/auth/login", {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin", origin: "http://ims.example.com" },
    });
    const res = proxy(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("I2: lets LINE's server-to-server webhook POST reach its route (it checks the signature itself)", () => {
    const req = new NextRequest("https://ims.example.com/api/line/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-line-signature": "c2lnbmF0dXJl", "user-agent": "LineBotWebhook/2.0" },
      body: "{}",
    });
    const res = proxy(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });
});
