import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { rolldown } from "rolldown";
import { rollup } from "rollup";
import type { Nitro } from "nitro/types";
import { describe, expect, it } from "vitest";
import { serverMain } from "../../src/build/plugins/server-main.ts";

describe("nitro:server-main", () => {
  it("injects __nitro_main__ via banner on entry chunks only without renderChunk", async () => {
    const plugin = serverMain({} as Nitro);
    expect(plugin.renderChunk).toBeUndefined();
    expect(typeof plugin.banner).toBe("function");

    const dir = mkdtempSync(join(tmpdir(), "nitro-server-main-"));
    try {
      writeFileSync(join(dir, "entry.mjs"), `export const load = () => import("./chunk.mjs");\n`);
      writeFileSync(join(dir, "chunk.mjs"), `export const value = 42;\n`);

      for (const bundler of [rolldown, rollup] as const) {
        const bundle = await bundler({
          input: join(dir, "entry.mjs"),
          plugins: [plugin as any],
        });
        const { output } = await bundle.generate({
          format: "esm",
          banner: "/* user banner */",
        });
        const entry = output.find((c) => c.type === "chunk" && c.isEntry)!;
        const nonEntry = output.find((c) => c.type === "chunk" && !c.isEntry)!;

        expect(entry.type === "chunk" && entry.code).toContain("/* user banner */");
        expect(entry.type === "chunk" && entry.code).toContain(
          "globalThis.__nitro_main__ = import.meta.url;"
        );
        expect(nonEntry.type === "chunk" && nonEntry.code).not.toContain("__nitro_main__");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
