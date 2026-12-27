import { normalizeObservation } from './contract.js';
export { normalizeObservation };
const unique = values => [...new Set(values)].sort();

function index(snapshot, repository) {
  const rows = snapshot === null ? [] : normalizeObservation(snapshot, repository).interfaces;
  return new Map(rows.map(row => [row.id, row]));
}

export function compareInterfaces(catalog, previous = null, current = null) {
  const before = index(previous, catalog.repository);
  const after = index(current, catalog.repository);
  const ids = unique([...catalog.behaviors.flatMap(item => item.interfaces), ...before.keys(), ...after.keys()]);
  return ids.map(id => {
    const was = before.get(id);
    const now = after.get(id);
    const behaviors = catalog.behaviors.filter(item => item.interfaces.includes(id));
    const behaviorIds = behaviors.map(item => item.id);
    const caseIds = catalog.cases.filter(item => item.behaviorIds.some(key => behaviorIds.includes(key)))
      .map(item => item.id);
    const componentIds = unique([...behaviors.flatMap(item => item.componentIds),
      ...(now?.componentIds ?? was?.componentIds ?? [])]);
    const comparable = Boolean(was?.available && now?.available);
    const added = comparable ? now.flags.filter(flag => !was.flags.includes(flag)) : [];
    const removed = comparable ? was.flags.filter(flag => !now.flags.includes(flag)) : [];
    const missing = now?.available ? now.required.filter(flag => !now.flags.includes(flag)) : [];
    const helpChanged = comparable && was.helpDigest !== now.helpDigest;
    // Lack of evidence does not establish removal or compatibility.
    let status = 'unknown';
    if (now) {
      if (!now.available) status = 'failed';
      else if (missing.length) status = 'missing';
      else if (!comparable) status = 'first';
      else if (added.length || removed.length || helpChanged) status = 'changed';
      else if (was.version !== now.version) status = 'version-only';
      else status = 'unchanged';
    }
    return {
      id, componentIds, behaviorIds, caseIds, status, added, removed, missing, helpChanged,
      dependency: (now ?? was)?.dependency ?? null,
      version: now?.version ?? null, previousVersion: was?.version ?? null,
      observedAt: now ? current.observedAt : null, previousAt: was ? previous.observedAt : null,
      flags: now?.flags ?? [], required: now?.required ?? [], usage: now?.usage ?? '',
      previousUsage: was?.usage ?? '', helpDigest: now?.helpDigest ?? null,
      previousHelpDigest: was?.helpDigest ?? null,
    };
  });
}
