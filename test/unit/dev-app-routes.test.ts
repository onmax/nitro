import type { Nitro } from "nitro/types";
import { joinURL } from "ufo";
import { describe, expect, it, vi } from "vitest";
import { NitroDevApp } from "../../src/dev/app.ts";
import defaultDevErrorHandler from "../../src/runtime/internal/error/dev.ts";

describe.each(["/", "/app/"])("NitroDevApp.hasRoute (baseURL: %s)", (baseURL) => {
  const url = (path: string) => joinURL(baseURL, path);
  const handler = () => "ok";
  const app = new NitroDevApp({
    logger: console,
    options: {
      baseURL,
      devHandlers: [
        { route: url("/_dev/**"), handler },
        { route: url("/_get/**"), method: "get", handler },
        { route: url("/_mw"), middleware: true, handler },
        { route: url("/**"), handler },
        { route: url("/**:slug"), handler },
      ],
      publicAssets: [
        { dir: "/tmp/pub", baseURL: "/pub", fallthrough: false },
        { dir: "/tmp/ft", baseURL: "/ft", fallthrough: true },
        { dir: "/tmp/root", baseURL: "/", fallthrough: false },
      ],
      devProxy: {
        [url("/_proxy/**")]: { target: "http://127.0.0.1:1" },
      },
    },
  } as unknown as Nitro);

  it("matches dev handler routes", () => {
    expect(app.hasRoute("GET", url("/_dev/a.woff2"))).toBe(true);
    expect(app.hasRoute("post", url("/_dev/a"))).toBe(true);
  });

  it("matches dev handler methods", () => {
    expect(app.hasRoute("GET", url("/_get/a"))).toBe(true);
    expect(app.hasRoute("get", url("/_get/a"))).toBe(true);
    expect(app.hasRoute("HEAD", url("/_get/a"))).toBe(true);
    expect(app.hasRoute("POST", url("/_get/a"))).toBe(false);
  });

  it("matches dev proxies", () => {
    expect(app.hasRoute("GET", url("/_proxy/a.js"))).toBe(true);
  });

  it("skips middleware and root catch-alls", () => {
    expect(app.hasRoute("GET", url("/_mw"))).toBe(false);
    expect(app.hasRoute("GET", url("/other.js"))).toBe(false);
  });

  it("matches files under public asset dirs without fallthrough", () => {
    expect(app.hasRoute("GET", url("/pub/x.txt"))).toBe(true);
    expect(app.hasRoute("GET", url("/pub/a/b"))).toBe(true);
    expect(app.hasRoute("GET", url("/pub"))).toBe(false);
    expect(app.hasRoute("GET", url("/pub/"))).toBe(false);
    expect(app.hasRoute("GET", url("/ft/x.txt"))).toBe(false);
  });
});

describe("NitroDevApp catch-all handler", () => {
  it("returns an empty 404 without invoking devErrorHandler for unmatched routes", async () => {
    const devErrorHandler = vi.fn(defaultDevErrorHandler);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const app = new NitroDevApp(
        {
          logger: console,
          options: {
            baseURL: "/",
            devErrorHandler,
            devHandlers: [
              {
                route: "/_dev/ok",
                method: "GET",
                handler: () => "ok",
              },
              {
                route: "/_dev/fail",
                handler: () => {
                  throw new Error("boom");
                },
              },
            ],
            publicAssets: [{ dir: "/tmp/nonexistent-pub", baseURL: "/pub", fallthrough: false }],
            devProxy: {},
          },
        } as unknown as Nitro,
        () => new Response(null, { status: 404 })
      );

      const miss = await app.fetch(new Request("http://localhost/unmatched"));
      expect(miss.status).toBe(404);
      expect(miss.body).toBeNull();
      expect(await miss.text()).toBe("");
      expect(devErrorHandler).not.toHaveBeenCalled();

      const headRes = await app.fetch(new Request("http://localhost/_dev/ok", { method: "HEAD" }));
      expect(headRes.status).toBe(200);
      expect(devErrorHandler).not.toHaveBeenCalled();

      const assetMiss = await app.fetch(new Request("http://localhost/pub/missing.js"));
      expect(assetMiss.status).toBe(404);
      expect(devErrorHandler).toHaveBeenCalledTimes(1);

      const errRes = await app.fetch(new Request("http://localhost/_dev/fail"));
      expect(errRes.status).toBe(500);
      expect(devErrorHandler).toHaveBeenCalledTimes(2);
      expect(await errRes.text()).toContain("boom");
    } finally {
      consoleError.mockRestore();
    }
  });

  it("gives explicit user catch-all devHandlers precedence over catchAllHandler", async () => {
    const app = new NitroDevApp(
      {
        logger: console,
        options: {
          baseURL: "/",
          devHandlers: [{ route: "/**", handler: () => "from-dev-handler" }],
          publicAssets: [],
          devProxy: {},
        },
      } as unknown as Nitro,
      () => new Response(null, { status: 404 })
    );

    const res = await app.fetch(new Request("http://localhost/anything"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("from-dev-handler");
  });
});
