// Conversion reports: every feature that was approximated or not converted, with counts
// and a few example locations. Shared by SWF import and, later, SWF export.

const MAX_LOCATIONS = 5;

export function createReport(source) {
  const entries = new Map();
  return {
    /** Record one occurrence. `severity` is "approximated" or "dropped". */
    add(severity, feature, where) {
      const key = `${severity}:${feature}`;
      let entry = entries.get(key);
      if (!entry) entries.set(key, entry = { severity, feature, count: 0, where: [] });
      entry.count++;
      if (where && entry.where.length < MAX_LOCATIONS && !entry.where.includes(where)) entry.where.push(where);
    },
    approximated(feature, where) { this.add('approximated', feature, where); },
    dropped(feature, where) { this.add('dropped', feature, where); },
    finish(summary) {
      const order = { dropped: 0, approximated: 1 };
      return {
        source,
        time: new Date().toISOString(),
        summary,
        entries: [...entries.values()].sort((a, b) => order[a.severity] - order[b.severity] || b.count - a.count),
      };
    },
  };
}
