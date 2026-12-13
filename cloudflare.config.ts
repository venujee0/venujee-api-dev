import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ isPreview }) => ({
  accountId: "9dabfb4527976198fdd5762f58063eeb",
  worker: {
    name: "venujee-api-dev",
    compatibilityDate: "2026-12-13",
    entrypoint,
    env: {
      HYPERDRIVE: bindings.hyperdrive({
        id: isPreview
          ? "07c7b23aa0fe49bfba4e56fb81a531dd"
          : "8bf3d5ed53bf44acad3d66e05d3dab2c",
        dev: { remote: true },
      }),
    },
  },
}));
