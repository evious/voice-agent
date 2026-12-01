export interface ParsedArgs {
  command: string | undefined
  positionals: string[]
  flags: Map<string, string | true>
}

/**
 * Minimal, dependency-free parser.
 *
 * Supports `--key value`, `--key=value`, `-h` and positional arguments. A
 * `--flag` followed by another `-flag` is treated as boolean.
 */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  const flags = new Map<string, string | true>()
  const positionals: string[] = []
  let command: string | undefined

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === undefined) continue

    if (arg.startsWith("--") && arg.includes("=")) {
      const separator = arg.indexOf("=")
      const key = arg.slice(0, separator)
      flags.set(key, arg.slice(separator + 1))
      continue
    }

    if (arg.startsWith("-")) {
      const next = argv[index + 1]
      // `-1` is a value, `-v` is another flag.
      const isNegativeNumber = next !== undefined && /^-\d/.test(next)
      if (next !== undefined && (!next.startsWith("-") || isNegativeNumber)) {
        flags.set(arg, next)
        index += 1
      } else {
        flags.set(arg, true)
      }
      continue
    }

    if (command === undefined) command = arg
    else positionals.push(arg)
  }

  return { command, positionals, flags }
}

function find(flags: Map<string, string | true>, names: readonly string[]): string | true | undefined {
  for (const name of names) {
    const value = flags.get(name)
    if (value !== undefined) return value
  }
  return undefined
}

export function hasFlag(args: ParsedArgs, ...names: string[]): boolean {
  return find(args.flags, names) !== undefined
}

export function stringFlag(args: ParsedArgs, ...names: string[]): string | undefined {
  const value = find(args.flags, names)
  return typeof value === "string" ? value : undefined
}

export function numberFlag(args: ParsedArgs, ...names: string[]): number | undefined {
  const value = stringFlag(args, ...names)
  if (value === undefined) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}
