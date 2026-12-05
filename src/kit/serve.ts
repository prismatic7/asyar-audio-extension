import { extensionBridge } from 'asyar-sdk/worker';
import { CommandArgs, hud, ServiceHost } from './exec';

/**
 * Register manifest-declared `mode: "background"` commands.
 *
 * Two registrations are needed in this launcher build:
 *
 *  1. `extensionBridge.registerExtensionImplementation(id, impl)` — the
 *     dispatch target. Its `executeCommand(commandId, args)` receives the bare
 *     command id (e.g. `doctor`, not `com.you.ext.doctor`).
 *  2. `context.registerCommand(id, handler)` per command — this is what makes
 *     the host keep a worker iframe mounted. Bridge-only registration leaves
 *     the iframe unmounted: the host still reports
 *     `[dispatcher] ← outcome=readyDeliverNow`, but nothing runs.
 */

export type Handler = (args: CommandArgs) => Promise<string>;

export interface CommandHost extends ServiceHost {
  setExtensionId(id: string): void;
  registerCommand(id: string, handler: { execute: (args?: unknown) => Promise<void> }): void;
}

export function serveCommands(
  context: CommandHost,
  extensionId: string,
  manifest: unknown,
  handlers: Record<string, Handler>,
): void {
  const run = async (id: string, raw: unknown): Promise<void> => {
    const handler = handlers[id];
    if (!handler) return;
    try {
      const message = await handler((raw ?? {}) as CommandArgs);
      if (message) await hud(context, message);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await hud(context, `${id}: ${message}`).catch(() => undefined);
    }
  };

  const impl = {
    onUnload: () => undefined,
    async initialize() {
      return undefined;
    },
    async activate() {
      return undefined;
    },
    async deactivate() {
      return undefined;
    },
    async executeCommand(commandId: string, raw?: unknown) {
      await run(commandId, raw);
      return undefined;
    },
  };

  try {
    context.setExtensionId(extensionId);
    extensionBridge.registerManifest(manifest as never);

    // The host may address the worker by an id derived from the iframe origin,
    // which need not equal the manifest id. Register under both.
    const hostId = typeof window !== 'undefined' ? window.location.hostname : '';
    if (hostId && hostId !== extensionId) {
      extensionBridge.registerExtensionImplementation(hostId, impl as never);
    }
    extensionBridge.registerExtensionImplementation(extensionId, impl as never);

    for (const id of Object.keys(handlers)) {
      context.registerCommand(id, {
        execute: async (raw?: unknown) => run(id, raw),
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    void hud(context, `${extensionId} registration: ${message}`).catch(() => undefined);
  }
}
