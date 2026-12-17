// Decoding tables for the multi-byte encodings Node.js decodes with ICU's own converters (Shift_JIS,
// EUC-JP, Big5, EUC-KR), derived at conversion from the compiler's Node.js (docs/language/host-apis.md#textdecoder).
//
// ICU's tables and error handling differ from WHATWG's (and encoding_rs's): Node.js decodes Big5
// 0x88 0x62 as U+F325, EUC-KR 0x81 as U+0081, Shift_JIS 0x80 as U+FFFD. So the compiler asks its own
// decoder: which bytes start a sequence, what each two- or three-byte sequence decodes to, and
// which bytes an invalid sequence leaves to decode again. The run-time decoder
// (native/src/host/encoding.rs, `table_chunk`) follows the table; `decodeModel` is the same
// decoder in JavaScript (test/text-decode-legacy.test.mjs checks it on every two-byte input).
//
// Layout (UTF-16 units): [0] 'L'; [1, 257) each byte alone (READ_MORE for a lead byte); [257, 513)
// each lead byte's row number (from 1); [513] the count of three-byte prefixes, then (lead,
// second, row) for each; then the rows, 257 units each: what each next byte gives (a unit, or
// AGAIN_ONE, AGAIN_TWO or READ_MORE), then what the unfinished sequence gives at the end.

export const TABLE_ENCODINGS = new Set(['shift_jis', 'euc-jp', 'big5', 'euc-kr', 'iso-2022-jp']);

// Markers: U+FFFD, then decode the last byte (or last two bytes) again; and a longer sequence.
const AGAIN_ONE = 0xffff;
const AGAIN_TWO = 0xfffe;
const READ_MORE = 0xfffc;
const MARKERS = new Set([AGAIN_ONE, AGAIN_TWO, READ_MORE]);

// The bytes that follow a sequence when the probes check that it is complete.
const FOLLOWERS = [0x20, 0x41, 0x7f, 0x80, 0x8e, 0x8f, 0xa0, 0xa1, 0xb0, 0xc8, 0xe0, 0xfd, 0xfe, 0xff];

const cache = new Map();

export function decodingTable(encoding) {
  if (cache.has(encoding)) return cache.get(encoding);
  if (encoding === 'iso-2022-jp') {
    const table = jisTable();
    cache.set(encoding, table);
    return table;
  }
  const decoder = new TextDecoder(encoding);
  const decode = bytes => decoder.decode(new Uint8Array(bytes));
  const unit = text => {
    if (text.length !== 1 || MARKERS.has(text.charCodeAt(0))) throw new Error(`TextDecoder: ${encoding} decodes to ${JSON.stringify(text)}, which the table cannot hold`);
    return text.charCodeAt(0);
  };
  // What a sequence `prefix + [byte]` does: decodes to one unit, gives U+FFFD and leaves its last
  // bytes to decode again, or continues.
  const classify = (prefix, byte) => {
    const sequence = [...prefix, byte];
    const whole = decode(sequence);
    for (let start = prefix.length; start >= 1; start--) {
      const rest = sequence.slice(start);
      if (whole === '\ufffd' + decode(rest) && FOLLOWERS.every(next => decode([...sequence, next]) === '\ufffd' + decode([...rest, next]))) {
        return rest.length === 1 ? AGAIN_ONE : AGAIN_TWO;
      }
    }
    if (FOLLOWERS.every(next => decode([...sequence, next]) === whole + decode([next]))) return unit(whole);
    return READ_MORE;
  };
  const singles = [];
  const leads = [];
  for (let byte = 0; byte < 256; byte++) {
    const alone = decode([byte]);
    let lead = false;
    for (let next = 0; next < 256 && !lead; next++) lead = decode([byte, next]) !== alone + decode([next]);
    if (lead) leads.push(byte);
    singles.push(lead ? READ_MORE : unit(alone));
  }
  const rows = [];
  const prefixes = [];
  const rowOf = new Array(256).fill(0);
  for (const lead of leads) {
    const row = [];
    for (let next = 0; next < 256; next++) row.push(classify([lead], next));
    row.push(unit(decode([lead])));
    rows.push(row);
    rowOf[lead] = rows.length;
  }
  for (const lead of leads) {
    rows[rowOf[lead] - 1].forEach((entry, second) => {
      if (entry !== READ_MORE || second === 256) return;
      const row = [];
      for (let next = 0; next < 256; next++) {
        const entry = classify([lead, second], next);
        if (entry === READ_MORE) throw new Error(`TextDecoder: ${encoding} has sequences longer than three bytes`);
        row.push(entry);
      }
      const end = decode([lead, second]);
      row.push(end.length === 1 ? unit(end) : end === '\ufffd' + decode([second]) ? AGAIN_ONE : unit(end));
      rows.push(row);
      prefixes.push(lead, second, rows.length);
    });
  }
  const table = ['L'.charCodeAt(0), ...singles, ...rowOf, prefixes.length / 3, ...prefixes, ...rows.flat()];
  cache.set(encoding, table);
  return table;
}

// ISO-2022-JP: the run-time decoder is ICU's state machine (native/src/host/encoding.rs,
// `iso2022jp_chunk`), which looks JIS X 0208 up in ICU's Shift_JIS table. The table holds what
// each of its 94 x 94 two-byte codes decodes to (U+FFFD when unassigned), after 'J'.
function jisTable() {
  const decoder = new TextDecoder('iso-2022-jp');
  const table = ['J'.charCodeAt(0)];
  for (let lead = 0x21; lead <= 0x7e; lead++) {
    for (let trail = 0x21; trail <= 0x7e; trail++) {
      const text = decoder.decode(Uint8Array.of(0x1b, 0x24, 0x42, lead, trail));
      if (text.length !== 1 || text.charCodeAt(0) >= 0xd800 && text.charCodeAt(0) < 0xe000) {
        throw new Error(`TextDecoder: iso-2022-jp decodes to ${JSON.stringify(text)}, which the table cannot hold`);
      }
      table.push(text.charCodeAt(0));
    }
  }
  return table;
}

// The run-time decoder over a table (one-shot, non-fatal): for tests.
export function decodeModel(table, bytes) {
  const row = (r, index) => table[514 + table[513] * 3 + (r - 1) * 257 + index];
  const prefixRow = (lead, second) => {
    for (let at = 514; at < 514 + table[513] * 3; at += 3) if (table[at] === lead && table[at + 1] === second) return table[at + 2];
    return 0;
  };
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const lead = bytes[i];
    const single = table[1 + lead];
    if (single !== READ_MORE) { out += String.fromCharCode(single); i++; continue; }
    const r = table[257 + lead];
    if (i + 1 >= bytes.length) { out += String.fromCharCode(row(r, 256)); i++; continue; }
    const entry = row(r, bytes[i + 1]);
    if (entry === AGAIN_ONE) { out += '\ufffd'; i++; continue; }
    if (entry !== READ_MORE) { out += String.fromCharCode(entry); i += 2; continue; }
    const r3 = prefixRow(lead, bytes[i + 1]);
    if (i + 2 >= bytes.length) {
      const end = row(r3, 256);
      if (end === AGAIN_ONE) { out += '\ufffd'; i++; } else { out += String.fromCharCode(end); i += 2; }
      continue;
    }
    const third = row(r3, bytes[i + 2]);
    if (third === AGAIN_ONE) { out += '\ufffd'; i += 2; } else if (third === AGAIN_TWO) { out += '\ufffd'; i++; } else { out += String.fromCharCode(third); i += 3; }
  }
  return out;
}
