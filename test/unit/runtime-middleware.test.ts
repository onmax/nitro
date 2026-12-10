import { describe, expect, it, vi } from "vitest";
import { HTTPError, composeMiddleware, mockEvent } from "h3";
import type { Middleware } from "h3";
import { headers as headersRule } from "h3/rules";
import { addRoute, createRouter } from "rou3";
import { compileRouter } from "rou3/compiler";

const { findRouteRules, onMatchRouteRules } = vi.hoisted(() => ({
  findRouteRules: vi.fn((_method: string, _pathname: string): unknown[] => []),
  onMatchRouteRules: vi.fn(),
}));

vi.mock("h3", async (importOriginal) => {
  const h3 = await importOriginal<typeof import("h3")>();
  return { ...h3, composeMiddleware: vi.fn(h3.composeMiddleware) };
});
vi.mock("h3/rules", async (importOriginal) => {
  const rules = await importOriginal<typeof import("h3/rules")>();
  return {
    ...rules,
    memoizeRouteRulesMatcher: (matcher: Parameters<typeof rules.memoizeRouteRulesMatcher>[0]) => {
      const memoized = rules.memoizeRouteRulesMatcher(matcher);
      return (method: string, pathname: string) => {
        onMatchRouteRules(method, pathname);
        return memoized(method, pathname);
      };
    },
  };
});
vi.mock("#nitro/virtual/routing", () => ({ findRouteRules }));
vi.mock("#nitro/virtual/app", () => ({
  createNitroApp: () => ({}),
  initNitroPlugins: () => {},
}));

const {
  createMethodNotAllowedMatcher,
  createRouteRulesMiddleware,
  createRoutedMiddleware,
  resolveEventRouteRules,
} = await import("../../src/runtime/internal/app.ts");

describe("runtime middleware wrappers", () => {
  it("are opted out of h3 tracing", () => {
    expect((createRouteRulesMiddleware() as any).__traced__).toBe(true);
    expect((createRoutedMiddleware(() => []) as any).__traced__).toBe(true);
  });

  it("route rules: calls next directly when no rule middleware matched", async () => {
    const middleware = createRouteRulesMiddleware();
    const next = vi.fn(() => "handler");
    expect(await middleware(mockEvent("/nothing"), next)).toBe("handler");
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("route rules: reuses the stashed match from resolveEventRouteRules once per request", async () => {
    findRouteRules.mockImplementation((_method: string, pathname: string) =>
      pathname === "/matched"
        ? [
            {
              data: [
                {
                  name: "headers",
                  route: "/matched",
                  options: { "x-rule": "matched" },
                  handler: headersRule,
                },
              ],
            },
          ]
        : pathname === "/rewritten"
          ? [
              {
                data: [
                  {
                    name: "headers",
                    route: "/rewritten",
                    options: { "x-rule": "rewritten" },
                    handler: headersRule,
                  },
                ],
              },
            ]
          : []
    );

    const middleware = createRouteRulesMiddleware();
    try {
      onMatchRouteRules.mockClear();
      const missEvent = mockEvent("/no-rule");
      resolveEventRouteRules(missEvent);
      expect(missEvent.context.routeRules).toEqual({});
      expect(await middleware(missEvent, () => "ok")).toBe("ok");
      expect(onMatchRouteRules).toHaveBeenCalledTimes(1);

      onMatchRouteRules.mockClear();
      const hitEvent = mockEvent("/matched");
      resolveEventRouteRules(hitEvent);
      expect(hitEvent.context.routeRules).toEqual({ headers: { "x-rule": "matched" } });
      expect(await middleware(hitEvent, () => "ok")).toBe("ok");
      expect(hitEvent.res.headers.get("x-rule")).toBe("matched");
      expect(onMatchRouteRules).toHaveBeenCalledTimes(1);

      onMatchRouteRules.mockClear();
      const rewrittenEvent = mockEvent("/no-rule");
      resolveEventRouteRules(rewrittenEvent);
      rewrittenEvent.url.pathname = "/rewritten";
      expect(await middleware(rewrittenEvent, () => "ok")).toBe("ok");
      expect(rewrittenEvent.res.headers.get("x-rule")).toBe("rewritten");
      expect(onMatchRouteRules).toHaveBeenCalledTimes(2);

      onMatchRouteRules.mockClear();
      const methodChangedEvent = mockEvent("/no-rule", { method: "GET" });
      resolveEventRouteRules(methodChangedEvent);
      Object.defineProperty(methodChangedEvent.req, "method", { value: "POST" });
      expect(await middleware(methodChangedEvent, () => "ok")).toBe("ok");
      expect(onMatchRouteRules).toHaveBeenCalledTimes(2);
    } finally {
      findRouteRules.mockImplementation(() => []);
    }
  });

  it("routed: composes the matched chain once per handler set and runs it in order", async () => {
    const calls: string[] = [];
    const a: Middleware = (event, next) => {
      calls.push("a");
      return next();
    };
    const b: Middleware = (event, next) => {
      calls.push("b");
      return next();
    };
    const entryA = { data: a };
    const entryB = { data: b };
    const find = vi.fn((_method: string, pathname: string) =>
      pathname.startsWith("/ab") ? [entryA, entryB] : pathname.startsWith("/a") ? [entryA] : []
    );
    const middleware = createRoutedMiddleware(find);

    const next = vi.fn(() => "handler");
    expect(await middleware(mockEvent("/ab/1"), next)).toBe("handler");
    expect(calls).toEqual(["a", "b"]);
    expect(await middleware(mockEvent("/ab/2"), next)).toBe("handler");
    expect(await middleware(mockEvent("/a/1"), next)).toBe("handler");
    expect(calls).toEqual(["a", "b", "a", "b", "a"]);
    expect(next).toHaveBeenCalledTimes(3);

    // No match: next is called without composing anything.
    expect(await middleware(mockEvent("/x"), next)).toBe("handler");
    expect(calls).toHaveLength(5);
    expect(next).toHaveBeenCalledTimes(4);
  });

  it("routed: reuses the composed chain across requests with a compiled router", async () => {
    const router = createRouter<Middleware>();
    addRoute(router, "", "/admin/**", (event, next) => next());
    addRoute(router, "", "/admin/users", (event, next) => next());
    const middleware = createRoutedMiddleware(compileRouter(router, { matchAll: true }));

    vi.mocked(composeMiddleware).mockClear();
    const next = vi.fn(() => "handler");
    for (let i = 0; i < 10; i++) {
      await middleware(mockEvent(`/admin/${i}`), next);
      await middleware(mockEvent("/admin/users"), next);
    }
    expect(next).toHaveBeenCalledTimes(20);
    expect(composeMiddleware).toHaveBeenCalledTimes(2);
  });

  it("routed: sets each middleware's own route params as it runs", async () => {
    const router = createRouter<Middleware>();
    const seen: Record<string, unknown> = {};
    const record =
      (name: string): Middleware =>
      (event, next) => {
        seen[name] = { ...event.context.middlewareParams };
        return next();
      };
    addRoute(router, "", "/:a/users", record("outer"));
    addRoute(router, "", "/api/:a", record("inner"));
    addRoute(router, "", "/api/users", record("static"));
    const middleware = createRoutedMiddleware(compileRouter(router, { matchAll: true }));

    await middleware(mockEvent("/api/users"), () => "handler");
    expect(seen).toEqual({
      outer: { a: "api" },
      inner: { a: "users" },
      static: { a: "users" },
    });

    // Cached chain: params come from the current request, not the first one.
    await middleware(mockEvent("/v1/users"), () => "handler");
    await middleware(mockEvent("/v2/users"), () => "handler");
    expect(seen.outer).toEqual({ a: "v2" });
  });

  it("routed: leaves `middlewareParams` unset when the match has no params", async () => {
    const router = createRouter<Middleware>();
    let params: unknown = "unset";
    addRoute(router, "", "/api/**", (event, next) => {
      params = event.context.middlewareParams;
      return next();
    });
    const middleware = createRoutedMiddleware(compileRouter(router, { matchAll: true }));
    await middleware(mockEvent("/api"), () => "handler");
    expect(params).toBeUndefined();
    await middleware(mockEvent("/api/a/b"), () => "handler");
    expect(params).toEqual({ 0: "a/b", _: "a/b" });
  });

  it("routed: a short-circuiting routed middleware stops the chain", async () => {
    const stop: Middleware = () => "stopped";
    const middleware = createRoutedMiddleware(() => [{ data: stop }]);
    const next = vi.fn();
    expect(await middleware(mockEvent("/a"), next)).toBe("stopped");
    expect(next).not.toHaveBeenCalled();
  });

  it("method not allowed: matches nothing when the path is not routed", () => {
    const find = createMethodNotAllowedMatcher(() => undefined, ["GET", "POST"]);
    expect(find("GET", "/x")).toBeUndefined();
  });

  it("method not allowed: responds with `405` and the allowed methods", () => {
    const routes: Record<string, string[]> = { "/x": ["DELETE", "GET", "PUT"], "/y": ["POST"] };
    const findRoute = vi.fn((method: string, pathname: string) =>
      routes[pathname]?.includes(method) ? {} : undefined
    );
    const find = createMethodNotAllowedMatcher(findRoute, ["DELETE", "GET", "POST", "PUT"]);
    const route = find("POST", "/x")!;
    expect(findRoute).not.toHaveBeenCalledWith("POST", "/x");
    const error = route.data.handler(mockEvent("/x", { method: "POST" })) as HTTPError;
    expect(error).toBeInstanceOf(HTTPError);
    expect(error.status).toBe(405);
    expect(error.headers?.get("allow")).toBe("DELETE, GET, PUT");
    expect(error.message).toBe("Method POST is not allowed for /x (allowed: DELETE, GET, PUT)");
  });
});
