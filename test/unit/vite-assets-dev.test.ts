import { describe, expect, it } from "vitest";
import { nitroAssetsDevPatches } from "../../src/build/vite/_assets-dev.ts";

describe("nitro:assets-import:css-link-self-accept", () => {
  const plugin = nitroAssetsDevPatches().find(
    (p) => p.name === "nitro:assets-import:css-link-self-accept"
  )!;

  it("only applies to the client environment", () => {
    expect(plugin.applyToEnvironment).toBeTypeOf("function");
    const env = (name: string) =>
      ({ name }) as Parameters<NonNullable<typeof plugin.applyToEnvironment>>[0];
    expect(plugin.applyToEnvironment!(env("client"))).toBe(true);
    expect(plugin.applyToEnvironment!(env("ssr"))).toBe(false);
    expect(plugin.applyToEnvironment!(env("nitro"))).toBe(false);
    expect(plugin.applyToEnvironment!(env("rsc"))).toBe(false);
  });

  it("filters transform to direct requests", () => {
    const transform = plugin.transform as { filter?: { id?: RegExp } };
    const idFilter = transform.filter?.id;
    expect(idFilter).toBeInstanceOf(RegExp);

    for (const id of [
      "/app/style.css?direct",
      "/app/style.css?direct=",
      "/app/style.css?lang=css&direct",
      "/app/style.css?direct&t=123",
    ]) {
      expect(idFilter!.test(id), id).toBe(true);
    }

    for (const id of [
      "/app/style.css",
      "/app/main.ts",
      "/app/style.css?inline",
      "/app/style.css?indirect",
      "/app/style.css?direct=1",
    ]) {
      expect(idFilter!.test(id), id).toBe(false);
    }
  });
});
