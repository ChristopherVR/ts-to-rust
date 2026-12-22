// The names a date format gives one IANA time zone over time (`timeZoneName: 'short'` or `'long'`
// and the long and full time styles), read from ICU during conversion.

const HALF_DAY = 43_200_000;
// The first zone transitions of the time zone database are in the 1840s; every transition that is
// not the repetition of a yearly rule is before 2038 but for Morocco's, which its offsets name.
const FIRST = Date.UTC(1840, 0);
const UNTIL = Date.UTC(2038, 0);

const cache = new Map();

/// `{ labels, starts: [[time, label]], offsets: [[seconds, label]], until }`: `starts` is the
/// label in effect from each instant (the first also before it), up to `until`; from then on the
/// zone's offset selects the label through `offsets`. Returns undefined where it does not.
export function zoneLabels(tags, config, timeZone, normalize) {
  const key = JSON.stringify([tags, config, timeZone]);
  let found = cache.get(key);
  if (!found) {
    found = read(new Intl.DateTimeFormat(tags, { ...config, timeZone }), timeZone);
    cache.set(key, found);
  }
  return found.offsets && { ...found, labels: found.labels.map(normalize) };
}

function read(format, timeZone) {
  const name = time => format.formatToParts(time).find(part => part.type === 'timeZoneName')?.value ?? '';
  const labels = [];
  const index = label => {
    let at = labels.indexOf(label);
    if (at < 0) at = labels.push(label) - 1;
    return at;
  };
  let current = name(FIRST);
  const starts = [[FIRST, index(current)]];
  for (let time = FIRST + HALF_DAY; time < UNTIL; time += HALF_DAY) {
    const next = name(time);
    if (next === current) continue;
    let before = time - HALF_DAY, after = time;
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (name(middle) === current) before = middle;
      else after = middle;
    }
    current = name(after);
    starts.push([after, index(current)]);
    // A second change within the same half day is found from the first.
    time = after;
  }
  const offset = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' });
  const seconds = time => {
    const text = offset.formatToParts(time).find(part => part.type === 'timeZoneName').value;
    const match = /^GMT(?:([+-])(\d\d):(\d\d)(?::(\d\d))?)?$/u.exec(text);
    if (!match?.[1]) return 0;
    return (match[1] === '-' ? -1 : 1) * (match[2] * 3600 + match[3] * 60 + Number(match[4] ?? 0));
  };
  const offsets = new Map();
  for (let time = Date.UTC(2037, 0); time < UNTIL; time += HALF_DAY) {
    const at = seconds(time);
    const label = index(name(time));
    if (offsets.has(at) && offsets.get(at) !== label) return {};
    offsets.set(at, label);
  }
  return { labels, starts, offsets: [...offsets], until: UNTIL };
}
