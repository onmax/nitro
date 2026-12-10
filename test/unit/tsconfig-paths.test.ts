import type { Nitro } from "nitro/types";
import { describe, expect, it, vi } from "vitest";
import { tsconfigPaths } from "../../src/build/plugins/tsconfig-paths.ts";

function createNitro(paths: Record<string, string[]>): Nitro {
  return {
    options: {
      rootDir: "/project",
      typescript: {
        tsConfig: {
          compilerOptions: {
            baseUrl: ".",
            paths,
          },
        },
      },
    },
    logger: { warn: vi.fn() },
  } as unknown as Nitro;
}

describe("nitro:tsconfig-paths", () => {
  it("uses { include, exclude } regexes without lookahead in filter.id", () => {
    const plugin = tsconfigPaths(
      createNitro({ "~/*": ["./src/*"], "@exact": ["./src/exact.ts"] }),
      { "#alias": "/project/alias", "~/aliased/": "/project/aliased" }
    )!;
    const resolveId = plugin.resolveId as {
      filter: { id: { include: RegExp; exclude: RegExp } };
    };
    const { include, exclude } = resolveId.filter.id;

    expect(include).toBeInstanceOf(RegExp);
    expect(exclude).toBeInstanceOf(RegExp);
    expect(include.source).not.toContain("(?!");
    expect(exclude.source).not.toContain("(?!");

    expect(include.test("~/utils/foo")).toBe(true);
    expect(include.test("@exact")).toBe(true);
    expect(include.test("other-pkg")).toBe(false);

    expect(exclude.test("~/utils/foo")).toBe(false);
    expect(exclude.test("~/aliased/foo")).toBe(true);
    expect(exclude.test("#alias/foo")).toBe(true);
    expect(exclude.test("/abs/path")).toBe(true);
    expect(exclude.test("\0virtual")).toBe(true);
    expect(exclude.test("#nitro/virtual/app")).toBe(true);
    expect(exclude.test("node:fs")).toBe(true);
  });

  it("caches resolutions per specifier and kind, bypasses attributes, and clears on buildStart", async () => {
    const plugin = tsconfigPaths(createNitro({ "~/*": ["./src/*"] }), {})!;
    const { handler } = plugin.resolveId as {
      handler: (
        id: string,
        importer: string | undefined,
        options?: Record<string, unknown>
      ) => Promise<unknown>;
    };
    const buildStart = plugin.buildStart as () => void;

    const resolve = vi.fn(async (target: string) => ({ id: `${target}.ts` }));
    const ctx = { resolve };

    // Empty attributes object (default in Rollup/Rolldown) still hits cache
    const first = await handler.call(ctx, "~/utils/a", "/project/a.ts", {
      attributes: {},
      kind: "import-statement",
    });
    const second = await handler.call(ctx, "~/utils/a", "/project/b.ts", {
      attributes: {},
      kind: "import-statement",
    });
    expect(first).toEqual({ id: "/project/src/utils/a.ts" });
    expect(second).toEqual(first);
    expect(resolve).toHaveBeenCalledTimes(1);

    // Different import kind uses a separate cache entry
    await handler.call(ctx, "~/utils/a", "/project/b.ts", {
      attributes: {},
      kind: "require-call",
    });
    expect(resolve).toHaveBeenCalledTimes(2);

    // Non-empty import attributes bypass the cache
    await handler.call(ctx, "~/utils/a", "/project/b.ts", {
      attributes: { type: "json" },
      kind: "import-statement",
    });
    await handler.call(ctx, "~/utils/a", "/project/b.ts", {
      attributes: { type: "json" },
      kind: "import-statement",
    });
    expect(resolve).toHaveBeenCalledTimes(4);

    // buildStart clears the cache
    buildStart();
    await handler.call(ctx, "~/utils/a", "/project/a.ts", {
      attributes: {},
      kind: "import-statement",
    });
    expect(resolve).toHaveBeenCalledTimes(5);
  });
});
