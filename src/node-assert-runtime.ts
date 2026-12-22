// Node.js 24's lib/internal/assert/assertion_error.js and myers_diff.js, for the messages of
// failed assertions (src/node-assert.mjs adds these functions to the module using node:assert,
// each only where it is used).

// @part error
function __tsrAssertionError(message: string): Error {
  const error = new Error(message);
  error.name = 'AssertionError';
  return error;
}

// @part colors
function __tsrColors(): boolean {
  const force = process.env.FORCE_COLOR;
  if (force !== undefined) return force === '' || force === '1' || force === 'true' || force === '2' || force === '3';
  return process.stderr.isTTY === true && !process.env.NODE_DISABLE_COLORS && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
}

// @part myers
// The operations of the shortest edit from `expected` to `actual`, last first: -1 delete, 0
// keep, 1 insert, with the line each is about.
function __tsrMyers(actual: string[], expected: string[], commas: boolean): { operation: number; value: string }[] {
  const max = actual.length + expected.length;
  const v = new Map<number, number>();
  const trace: Map<number, number>[] = [];
  const same = (a: string, b: string): boolean => a === b || commas && (a + ',' === b || a === b + ',');
  let found = false;
  for (let level = 0; level <= max && !found; level++) {
    trace.push(new Map(v));
    for (let diagonal = -level; diagonal <= level; diagonal += 2) {
      const offset = diagonal + max;
      const previous = v.get(offset - 1) ?? 0;
      const next = v.get(offset + 1) ?? 0;
      let x = diagonal === -level || diagonal !== level && previous < next ? next : previous + 1;
      let y = x - diagonal;
      while (x < actual.length && y < expected.length && same(actual[x]!, expected[y]!)) {
        x++;
        y++;
      }
      v.set(offset, x);
      if (x >= actual.length && y >= expected.length) {
        found = true;
        break;
      }
    }
  }
  let x = actual.length;
  let y = expected.length;
  const result: { operation: number; value: string }[] = [];
  for (let level = trace.length - 1; level >= 0; level--) {
    const at = trace[level]!;
    const diagonal = x - y;
    const offset = diagonal + max;
    const previousDiagonal = diagonal === -level || diagonal !== level && (at.get(offset - 1) ?? 0) < (at.get(offset + 1) ?? 0)
      ? diagonal + 1 : diagonal - 1;
    const previousX = at.get(previousDiagonal + max) ?? 0;
    const previousY = previousX - previousDiagonal;
    while (x > previousX && y > previousY) {
      const item = actual[x - 1]!;
      const value = commas && !item.endsWith(',') ? expected[y - 1]! : item;
      result.push({ operation: 0, value });
      x--;
      y--;
    }
    if (level > 0) {
      if (x > previousX) {
        result.push({ operation: 1, value: actual[--x]! });
      } else {
        result.push({ operation: -1, value: expected[--y]! });
      }
    }
  }
  return result;
}

// The lines of an edit, and whether lines were left out of them.
function __tsrPrintDiff(diff: { operation: number; value: string }[], colors: boolean): { text: string; skipped: boolean } {
  const white = colors ? '\u001b[39m' : '';
  const green = colors ? '\u001b[32m' : '';
  const red = colors ? '\u001b[31m' : '';
  const blue = colors ? '\u001b[34m' : '';
  let message = '';
  let skipped = false;
  let kept = 0;
  for (let index = diff.length - 1; index >= 0; index--) {
    const { operation, value } = diff[index]!;
    const previous = index < diff.length - 1 ? diff[index + 1]!.operation : 2;
    if (previous === 0 && operation !== previous) {
      if (kept === 6) {
        message += `${white}  ${diff[index + 1]!.value}\n`;
      } else if (kept === 7) {
        message += `${white}  ${diff[index + 2]!.value}\n`;
        message += `${white}  ${diff[index + 1]!.value}\n`;
      } else if (kept >= 8) {
        message += `${blue}...${white}\n`;
        message += `${white}  ${diff[index + 1]!.value}\n`;
        skipped = true;
      }
      kept = 0;
    }
    if (operation === 1) {
      message += `${green}+${white} ${value}\n`;
    } else if (operation === -1) {
      message += `${red}-${white} ${value}\n`;
    } else {
      if (kept < 5) message += `${white}  ${value}\n`;
      kept++;
    }
  }
  return { text: '\n' + message.trimEnd(), skipped };
}

// The characters of two strings as one colored line.
function __tsrPrintChars(diff: { operation: number; value: string }[]): string {
  let message = '';
  for (let index = diff.length - 1; index >= 0; index--) {
    const { operation, value } = diff[index]!;
    const color = operation === 1 ? '\u001b[32m' : operation === -1 ? '\u001b[31m' : '\u001b[39m';
    message += `${color}${value}\u001b[39m`;
  }
  return '\n' + message;
}

// @part equalDiff
// `createErrDiff`: the message of a failed strictEqual or deepStrictEqual. `objects`: whether
// both values are objects; `strings`: whether both are strings; `quoted`: how many of the two
// are strings; `zeros`: whether both are 0.
function __tsrEqualDiff(inspectedActual: string, inspectedExpected: string, message: string | undefined, operator: string,
  objects: boolean, strings: boolean, quoted: number, zeros: boolean): string {
  const colors = __tsrColors();
  const white = colors ? '\u001b[39m' : '';
  const green = colors ? '\u001b[32m' : '';
  const red = colors ? '\u001b[31m' : '';
  const actual = inspectedActual.split('\n');
  const expected = inspectedExpected.split('\n');
  const readable = operator === 'strictEqual'
    ? objects ? 'Expected "actual" to be reference-equal to "expected":' : 'Expected values to be strictly equal:'
    : 'Expected values to be strictly deep-equal:';
  let title = operator === 'strictEqual' && objects ? 'strictEqualObject' : operator;
  let header = `${green}+ actual${white} ${red}- expected${white}`;
  let body = '';
  let skipped = false;
  if (actual.length === 1 && expected.length === 1 && !objects) {
    const left = actual[0]!;
    const right = expected[0]!;
    if (left.length + right.length - 2 * quoted <= 12 && !zeros) {
      body = `${left} !== ${right}`;
      header = '';
    } else if (strings && colors) {
      body = __tsrPrintChars(__tsrMyers(left.split(''), right.split(''), false));
      header = `${green}actual${white} ${red}expected${white}`;
    } else {
      body = `\n${green}+${white} ${left}\n${red}- ${white}${right}`;
      const width = process.stderr.isTTY ? process.stderr.columns ?? 80 : 80;
      if (strings && left.length + right.length <= width) {
        let indicator = -1;
        for (let i = 0; i < left.length; i++) {
          if (left[i] !== right[i]) {
            if (i >= 3) indicator = i;
            break;
          }
        }
        if (indicator !== -1) body += `\n${' '.repeat(indicator + 2)}^`;
      }
    }
  } else if (inspectedActual === inspectedExpected) {
    title = 'notIdentical';
    if (actual.length > 50) {
      body = actual.slice(0, 50).join('\n') + '\n...}';
      skipped = true;
    } else {
      body = actual.join('\n');
    }
    header = '';
  } else {
    const printed = __tsrPrintDiff(__tsrMyers(actual, expected, objects), colors);
    body = printed.text;
    skipped = printed.skipped;
  }
  const heading = message ? message : title === 'notIdentical' ? 'Values have same structure but are not reference-equal:' : readable;
  return `${heading}\n${header}${skipped ? '\n... Skipped lines' : ''}\n${body}\n`;
}

// @part unequal
// The message of a failed notStrictEqual or notDeepStrictEqual.
function __tsrUnequal(inspected: string, operator: string): string {
  const base = operator === 'notStrictEqualObject' ? 'Expected "actual" not to be reference-equal to "expected":'
    : operator === 'notStrictEqual' ? 'Expected "actual" to be strictly unequal to:'
    : 'Expected "actual" not to be strictly deep-equal to:';
  let lines = inspected.split('\n');
  if (lines.length > 50) {
    lines = lines.slice(0, 46);
    lines.push(__tsrColors() ? '\u001b[34m...\u001b[39m' : '...');
  }
  if (lines.length === 1) {
    const only = lines[0]!;
    return `${base}${only.length > 5 ? '\n\n' : ' '}${only}`;
  }
  return `${base}\n\n${lines.join('\n')}\n`;
}

// @part loose
// The message of a failed legacy equal or notEqual.
function __tsrLoose(actual: string, expected: string, operator: string): string {
  const left = actual.length > 512 ? actual.slice(0, 509) + '...' : actual;
  const right = expected.length > 512 ? expected.slice(0, 509) + '...' : expected;
  return `${left} ${operator} ${right}`;
}
