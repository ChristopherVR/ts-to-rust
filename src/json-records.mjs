// `JSON.stringify` of records that are objects with identity (their fields change): each is
// written under its lock, in the order its object holds its properties.

// Whether a record type can lead back to itself, so that an object may hold itself. The
// generated code then checks for a circular structure as it writes.
// `held` gives a field type with shared collections replaced by what they hold.
export function recordCycle(record, records, held) {
  const fieldsOf = name => records.find(candidate => candidate.name === name)?.fields ?? [];
  const named = name => fieldsOf(name).flatMap(field => [...held(String(field.type)).matchAll(/(?:record|class)<([\w$]+)>/gu)]
    .map(match => match[1]));
  const seen = new Set();
  return (function reaches(name) {
    return named(name).some(next => {
      if (next === record) return true;
      if (seen.has(next)) return false;
      seen.add(next);
      return reaches(next);
    });
  })(record);
}
