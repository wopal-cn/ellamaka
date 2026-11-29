/**
 * The native/attach boundary facts for the `run` command.
 *
 * `run` is permanently native: it never mounts DSH and `--attach` never needs
 * a local project instance. Keeping the two decisions as pure predicates lets
 * the CLI entry and the command definition share one source of truth, and lets
 * tests prove the behavior without string-matching the entry sources.
 */
export interface RunInstanceArgs {
  readonly attach?: string
  readonly dir?: string
}

/** Connect-to-server mode (`--attach`) needs no local InstanceContext. */
export function runNeedsLocalInstance(args: RunInstanceArgs): boolean {
  return !args.attach
}

/**
 * The built-in DSH tools override a command forces onto the process.
 *
 * `run` disables the sandbox tools unconditionally regardless of the Space
 * request; every other command leaves the inherited value untouched.
 */
export function dshToolsOverrideForCommand(command: string): "0" | undefined {
  return command === "run" ? "0" : undefined
}
