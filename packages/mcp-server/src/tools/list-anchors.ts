import { loadEffectivePolicy } from '@nsb/core';
import { getBuiltInAnchors } from '@nsb/anchors';

/** Return the active library. Propagate PolicyLoadError instead of advertising an empty fallback. */
export const listAnchors = (root: string = process.cwd()) =>
  loadEffectivePolicy(root, { builtInAnchors: getBuiltInAnchors() }).anchors;
