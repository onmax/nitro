import type { Nitro } from "nitro/types";
import type { Plugin } from "rollup";

export function serverMain(_nitro: Nitro): Plugin {
  return {
    name: "nitro:server-main",
    banner(chunk) {
      return chunk.isEntry ? "globalThis.__nitro_main__ = import.meta.url;" : "";
    },
  };
}
