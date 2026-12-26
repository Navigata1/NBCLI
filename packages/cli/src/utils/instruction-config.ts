import { readFileSync } from 'fs';
import { parseDocument } from 'yaml';
import type { GovernanceConfig } from '@nsb/core';
import { formatAjvErrors, validateGovernanceConfig } from '@nsb/schema';
import { log } from './logger';

/** Keep malformed YAML and parser output out of generator diagnostics. */
export function readInstructionConfig(file: string) {
  try {
    const document = parseDocument(readFileSync(file, 'utf8'), { logLevel: 'error' });
    if (!document.errors.length && !document.warnings.length) {
      const config = document.toJS();
      const validation = validateGovernanceConfig(config);
      if (validation.valid) return { config: config as GovernanceConfig, errors: [] };
      return { config: undefined, errors: formatAjvErrors(validation.errors) };
    }
  } catch {
    // Treat unavailable configuration like a failed parse. Never select fallback tools.
  }
  return { config: undefined, errors: ['Cannot read a valid governance configuration.'] };
}

export function requireInstructionConfig(file: string): GovernanceConfig | undefined {
  const { config, errors } = readInstructionConfig(file);
  if (!config) {
    log.error(`BLOCKED — Invalid governance config. ${errors.join(' ')}`);
    process.exitCode = 1;
  }
  return config;
}
