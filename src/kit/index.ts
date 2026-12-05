/**
 * @prismatic7/asyar-kit — the shared surface for background-only Asyar
 * extensions in this monorepo.
 *
 * Two files carry the real content:
 *
 *  - `exec.ts`  — argv-only spawns, the `/bin/sh` escape hatch for binaries the
 *                 host does not auto-trust, clipboard writes, HUD helpers.
 *  - `serve.ts` — the double registration a background command needs before
 *                 the host will dispatch to it.
 *
 * Re-exported wholesale rather than curated: plugins import whichever helper
 * they need, and a helper dropped from this barrel is a silent breakage at
 * bundle time.
 */
export * from './exec';
export * from './serve';
