import { getBuiltInAnchors } from '@nsb/anchors';
import { loadEffectivePolicy, PolicyLoadError, type HookProfile } from '@nsb/core';
import { log } from './logger';
import { emitJson } from './output';

/** Eval and export must stop before scoring fixtures or emitting a partial policy. */
export function loadCommandPolicy(
  root: string,
  options: { profile?: HookProfile; json?: boolean } = {},
) {
  try {
    return loadEffectivePolicy(root, {
      builtInAnchors: getBuiltInAnchors(),
      profileOverride: options.profile,
    });
  } catch (error) {
    const code = error instanceof PolicyLoadError ? error.code : 'invalid_policy';
    if (options.json) emitJson({ error: code });
    else log.error(`Cannot load project policy (${code}).`);
    process.exitCode = 1;
    return undefined;
  }
}
