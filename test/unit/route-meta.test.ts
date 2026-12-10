import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import type { Nitro } from "nitro/types";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { routeMeta } from "../../src/build/plugins/route-meta.ts";

describe("nitro:route-meta", () => {
  let dir: string;
  let plainFile: string;
  let metaFile: string;
  let commentOnlyFile: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "nitro-route-meta-"));
    plainFile = join(dir, "plain.ts");
    metaFile = join(dir, "with-meta.ts");
    commentOnlyFile = join(dir, "comment-only.ts");
    writeFileSync(plainFile, `export default () => "hello";\n`);
    writeFileSync(
      metaFile,
      [
        `import { defineRouteMeta } from "nitro";`,
        `defineRouteMeta({ openAPI: { summary: "Hello", tags: ["test"] } });`,
        `export default () => "hello";`,
      ].join("\n")
    );
    writeFileSync(commentOnlyFile, `// mentions defineRouteMeta\nexport default () => "hello";\n`);
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function createPlugin() {
    const nitro = {
      options: { rootDir: dir },
      logger: { warn: vi.fn() },
    } as unknown as Nitro;
    return await routeMeta(nitro);
  }

  it("uses { include, exclude } without lookahead in resolveId filter", async () => {
    const plugin = await createPlugin();
    const { include, exclude } = plugin.resolveId.filter.id as {
      include: RegExp;
      exclude: RegExp;
    };

    expect(include).toBeInstanceOf(RegExp);
    expect(exclude).toBeInstanceOf(RegExp);
    expect(include.source).not.toContain("(?!");
    expect(exclude.source).not.toContain("(?!");

    expect(include.test("/routes/index.ts?meta")).toBe(true);
    expect(include.test("/routes/index.ts")).toBe(false);
    expect(exclude.test("\0virtual?meta")).toBe(true);
    expect(exclude.test("/routes/index.ts?meta")).toBe(false);

    const resolve = vi.fn(async (id: string) => ({ id }));
    expect(
      await plugin.resolveId.handler.call(
        { resolve } as any,
        "\0virtual?meta",
        undefined,
        {} as any
      )
    ).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();

    expect(
      await plugin.resolveId.handler.call(
        { resolve } as any,
        `${plainFile}?meta`,
        undefined,
        {} as any
      )
    ).toBe(`\0nitro:route-meta:${plainFile}`);
  });

  it("short-circuits in load when file has no defineRouteMeta", async () => {
    const plugin = await createPlugin();
    const id = `\0nitro:route-meta:${plainFile}`;

    const loaded = plugin.load.handler.call({} as any, id);
    expect(loaded).toEqual({
      code: "export default null;",
      map: null,
      moduleType: "js",
    });

    expect(plugin.transform.filter.code).toBe("defineRouteMeta");
    const transformed = plugin.transform.handler.call(
      { warn: vi.fn() } as any,
      "export default null;",
      id
    );
    expect(transformed).toBeUndefined();
  });

  it("loads and extracts metadata for files with defineRouteMeta", async () => {
    const plugin = await createPlugin();
    const id = `\0nitro:route-meta:${metaFile}`;

    const loaded = plugin.load.handler.call({} as any, id);
    expect(typeof loaded).toBe("string");

    const transformed = plugin.transform.handler.call(
      { warn: vi.fn() } as any,
      loaded as string,
      id
    );
    expect(transformed).toEqual({
      code: `export default ${JSON.stringify({ openAPI: { summary: "Hello", tags: ["test"] } })};`,
      map: null,
      moduleType: "js",
    });
  });

  it("returns null metadata when defineRouteMeta only appears in comments", async () => {
    const plugin = await createPlugin();
    const id = `\0nitro:route-meta:${commentOnlyFile}`;

    const loaded = plugin.load.handler.call({} as any, id);
    expect(typeof loaded).toBe("string");

    const transformed = plugin.transform.handler.call(
      { warn: vi.fn() } as any,
      loaded as string,
      id
    );
    expect(transformed).toEqual({
      code: "export default null;",
      map: null,
      moduleType: "js",
    });
  });
});
