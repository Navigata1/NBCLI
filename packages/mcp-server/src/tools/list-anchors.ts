import { loadEffectivePolicy } from '@nsb/core';
import { getBuiltInAnchors } from '@nsb/anchors';

/** Expose the active workspace anchor library (built-ins + custom + permissions) so an agent can introspect policy. */
export const listAnchors = (root: string = process.cwd()) =>
  loadEffectivePolicy(root, { builtInAnchors: getBuiltInAnchors() }).anchors;
