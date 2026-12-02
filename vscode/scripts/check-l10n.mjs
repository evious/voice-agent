import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"

// Fails when a translation is missing or when the code asks for a string that
// is not in the base bundle. Catches half-translated locales before packaging.

const root = path.dirname(import.meta.dirname)
const l10nDir = path.join(root, "l10n")
const base = JSON.parse(readFileSync(path.join(l10nDir, "bundle.l10n.json"), "utf8"))
const keys = new Set(Object.keys(base))
let failed = false

for (const file of readdirSync(l10nDir)) {
  if (!file.startsWith("bundle.l10n.") || file === "bundle.l10n.json" || !file.endsWith(".json")) continue
  const bundle = JSON.parse(readFileSync(path.join(l10nDir, file), "utf8"))
  const missing = [...keys].filter((key) => !(key in bundle))
  const extra = Object.keys(bundle).filter((key) => !keys.has(key))
  if (missing.length > 0) {
    console.error(`${file}: missing ${missing.length} keys, e.g. ${missing.slice(0, 3).join(" | ")}`)
    failed = true
  }
  if (extra.length > 0) {
    console.error(`${file}: ${extra.length} keys not in the base bundle`)
    failed = true
  }
}

for (const source of ["src/extension.ts", "src/settings.ts"]) {
  const text = readFileSync(path.join(root, source), "utf8")
  for (const match of text.matchAll(/l10n\.t\(\s*"([^"]+)"/g)) {
    if (!keys.has(match[1])) {
      console.error(`${source}: key not in bundle.l10n.json -> ${match[1]}`)
      failed = true
    }
  }
}

if (failed) process.exit(1)
console.log(`l10n ok: ${keys.size} keys, ${readdirSync(l10nDir).filter((f) => f.startsWith("bundle.l10n.")).length - 1} locales`)
