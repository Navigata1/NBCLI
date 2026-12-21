import { readFileSync } from 'fs';
import { parse } from 'yaml';
import type { AnchorCollection, AnchorRule, AnchorSurface } from '../types/config';

const VALID_SURFACES = new Set<AnchorSurface>(['bash_or_exec', 'any_file', 'control_plane']);

export const normalizeRule = (rule: Record<string, unknown>): AnchorRule => {
  const patterns = Array.isArray(rule.patterns)
    ? (rule.patterns as string[])
    : typeof rule.pattern === 'string'
      ? [rule.pattern]
      : [];

  const normalized: AnchorRule = {
    id: String(rule.id ?? rule.name ?? 'anchor'),
    patterns,
    adjustment: Number(rule.adjustment ?? 0),
    reason: String(rule.reason ?? 'Anchor triggered'),
    target: (rule.target as AnchorRule['target']) ?? 'any',
    match: (rule.match as AnchorRule['match']) ?? undefined,
  };

  if (typeof rule.enforce === 'boolean') {
    normalized.enforce = rule.enforce;
  }

  if (typeof rule.surface === 'string' && VALID_SURFACES.has(rule.surface as AnchorSurface)) {
    normalized.surface = rule.surface as AnchorSurface;
  }

  return normalized;
};

export const normalizeAnchorCollection = (data: unknown): AnchorCollection => {
  if (Array.isArray(data)) {
    return {
      custom: data.map((rule) => normalizeRule(rule as Record<string, unknown>)),
    };
  }

  if (data && typeof data === 'object') {
    const collection: AnchorCollection = {};
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        collection[key] = value.map((rule) => normalizeRule(rule as Record<string, unknown>));
      }
    }
    return collection;
  }

  return {};
};

export const loadAnchorsFromFile = (filePath: string): AnchorCollection => {
  const raw = readFileSync(filePath, 'utf-8');
  const parsed = parse(raw);
  return normalizeAnchorCollection(parsed);
};

export const mergeAnchorCollections = (...collections: AnchorCollection[]): AnchorCollection => {
  const merged: AnchorCollection = {};
  for (const collection of collections) {
    for (const [category, rules] of Object.entries(collection)) {
      if (!merged[category]) merged[category] = [];
      merged[category].push(...rules);
    }
  }
  return merged;
};
