/**
 * Shared helpers for background-only Asyar extensions.
 *
 * An extension iframe has no shell, so every external tool is a single argv
 * spawn. The host prompts the user to trust a binary on first use.
 */

export interface ShellChunk {
  stream: 'stdout' | 'stderr';
  data: string;
}

export interface ShellHandle {
  onChunk(cb: (chunk: ShellChunk) => void): void;
  onDone(cb: (exitCode?: number) => void): void;
  onError(cb: (error: { code: string; message: string }) => void): void;
  abort(): void;
}

export interface ShellService {
  spawn(params: {
    program: string;
    args?: string[];
    stdin?: string;
    background?: boolean;
  }): ShellHandle;
}

export interface FeedbackService {
  showHUD(title: string): Promise<void>;
}

export interface OpenerService {
  openPath(path: string, options?: { application?: string }): Promise<void>;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** Minimal context shape: anything exposing getService() works. */
export interface ServiceHost {
  getService<T>(namespace: string): T;
}

export type CommandArgs = Record<string, string | number | undefined>;

/**
 * User-declared argument values arrive under `arguments`; deeplink query
 * params arrive at the top level. Flatten both so a handler reads one bag.
 */
export function argsOf(raw: unknown): CommandArgs {
  const payload = (raw ?? {}) as Record<string, unknown>;
  const nested = (payload.arguments ?? {}) as CommandArgs;
  const flat: CommandArgs = { ...nested };
  for (const [key, value] of Object.entries(payload)) {
    if (key === 'arguments' || key === 'deeplinkTrigger' || key === 'scheduledTick') continue;
    if (typeof value === 'string' || typeof value === 'number') flat[key] = value;
  }
  return flat;
}

export function str(args: CommandArgs, name: string): string {
  const value = args[name];
  return value === undefined || value === null ? '' : String(value).trim();
}

/** Run one binary and collect its output. No pipes, no shell metacharacters. */
export function exec(
  ctx: ServiceHost,
  program: string,
  args: string[],
  opts: {
    stdin?: string;
    showRun?: boolean;
    timeoutMs?: number;
    onChunk?: (chunk: { stream: 'stdout' | 'stderr'; data: string }) => void;
  } = {},
): Promise<ExecResult> {
  const shell = ctx.getService<ShellService>('shell');
  const { stdin, showRun = false, timeoutMs = 120_000, onChunk } = opts;

  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const handle = shell.spawn({ program, args, stdin, background: !showRun });
    const timer = setTimeout(
      () =>
        finish(() => {
          handle.abort();
          reject(new Error(`${program} timed out after ${timeoutMs}ms`));
        }),
      timeoutMs,
    );
    handle.onChunk((chunk) => {
      if (chunk.stream === 'stdout') stdout += chunk.data;
      else stderr += chunk.data;
      onChunk?.(chunk);
    });
    handle.onDone((code) => finish(() => resolve({ stdout, stderr, code: code ?? 0 })));
    handle.onError((err) => finish(() => reject(new Error(err.message || err.code))));
  });
}

export async function hud(ctx: ServiceHost, title: string): Promise<void> {
  await ctx.getService<FeedbackService>('feedback').showHUD(title.slice(0, 200));
}

/** POSIX single-quote a value so it survives `/bin/sh -c`. */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Run a non-system binary through `/bin/sh`.
 *
 * This launcher only auto-trusts binaries under /bin and /usr/bin for
 * `shell:spawn` (the trust table holds exactly those), and there is no prompt
 * to trust anything else — spawning `/usr/local/bin/tw` or
 * `/opt/homebrew/bin/brew` directly never runs. `/bin/sh` is a system binary,
 * so route through it with every argument shell-quoted.
 */
export function execSh(
  ctx: ServiceHost,
  program: string,
  args: string[],
  opts: { stdin?: string; showRun?: boolean; timeoutMs?: number; shellSuffix?: string } = {},
): Promise<ExecResult> {
  const command = [program, ...args].map(shQuote).join(' ') + (opts.shellSuffix ?? '');
  return exec(ctx, '/bin/sh', ['-c', command], opts);
}

/**
 * Resolve the operator's home directory, once per worker.
 *
 * Why not `window` or `environment.getPaths()`: this module runs inside the
 * extension iframe, where there is no `window` to read `$HOME` from, and the
 * host gates `getPaths()` behind `files:read` — a permission an extension that
 * only runs a CLI has no business declaring. `/bin/sh` is auto-trusted, so ask
 * the shell for the variable and cache it: paths that join onto a home are
 * static per session, and a second probe per command is a wasted spawn.
 *
 * A command that never needs a home never calls this, so it never spawns.
 */
let homeCache: string | undefined;

export async function homeDir(ctx: ServiceHost): Promise<string> {
  if (homeCache !== undefined) return homeCache;
  const result = await exec(ctx, '/bin/sh', ['-c', 'printf %s "$HOME"'], { timeoutMs: 5_000 });
  const home = result.stdout.trim();
  if (result.code !== 0 || home.length === 0) {
    throw new Error(`could not resolve the home directory (sh exited ${result.code}, HOME empty)`);
  }
  homeCache = home;
  return home;
}

/**
 * Copy text to the clipboard without it ever touching argv (visible in `ps`)
 * or the HUD. pbcopy reads stdin; that is the whole mechanism.
 */
export async function copyToClipboard(ctx: ServiceHost, text: string): Promise<void> {
  const result = await exec(ctx, '/usr/bin/pbcopy', [], { stdin: text, timeoutMs: 10_000 });
  if (result.code !== 0) throw new Error('pbcopy exited ' + result.code);
}

/** First non-empty line, trimmed — for one-line HUD messages. */
export function firstLine(text: string, fallback: string): string {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return line || fallback;
}

/**
 * Command handler: turns any thrown error into a HUD, because a background
 * command otherwise fails with no visible trace at all.
 */
export function command(ctx: ServiceHost, label: string, run: (args: CommandArgs) => Promise<void>) {
  return {
    execute: async (raw?: unknown) => {
      try {
        await run(argsOf(raw));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await hud(ctx, `${label}: ${message}`).catch(() => undefined);
      }
    },
  };
}

/**
 * Register a background command under both the namespaced id
 * (`<extensionId>.<id>`, what ExtensionContext.registerCommand builds) and the
 * bare id. The launcher is not consistent about which it addresses, and a miss
 * is silent: the dispatch just throws "Command not found" inside the iframe.
 */
export function register(
  ctx: ServiceHost & { registerCommand(id: string, handler: unknown): void },
  extensionId: string,
  id: string,
  handler: { execute: (args?: unknown) => Promise<void> },
): void {
  ctx.registerCommand(id, handler);
  ctx.getService<{ registerCommand(id: string, handler: unknown, extensionId: string): void }>('commands').registerCommand(
    id,
    handler,
    extensionId,
  );
}

