import { build } from "esbuild"

// The extension bundles the voice-agent core from ../../src, so the buttons
// control the recorder in-process instead of shelling out per click.
await build({
  entryPoints: ["src/extension.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  outfile: "out/extension.js",
  sourcemap: true,
  logLevel: "info",
})
