// A package typed for one program of a batch, used again for the next that gives the same answers.
//
// What a package's code is typed as depends on the program that uses it, by what inference and
// lowering ask of it: whether it names a member, and with what it calls a declared function. Each
// question is kept with its answer. A later program answers the kept questions first, and where
// every answer is the same the typing is too: the questions are asked in an order the answers
// before them decide. Only kept while the files on disk are taken as unchanged
// (`withFilesUnchanged`) or on disk (`store`, src/package-store.mjs), and only for a package that could
// be typed.
import ts from 'typescript';
import { signatureKey } from './infer.mjs';
import { strip } from './js-model.mjs';
import { rememberedPackages } from './lib-cache.mjs';

// The typings kept of one package imported one way.
const KEPT = 16;

const plain = value => value instanceof Map ? { map: [...value].map(([key, item]) => [key, plain(item)]) }
  : value instanceof Set ? { set: [...value] } : value === undefined ? { undefined: true }
  : value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value).map(([key, item]) => [key, plain(item)]) : value;

// What inference reads of the calls of one declared function (`callerArguments`).
function callFacts(calls) {
  if (!calls) return 'none';
  const { sites, ...facts } = calls;
  return JSON.stringify([plain(facts), sites.map(({ name, count }) => {
    // (Of its first argument, only a string written there selects a copy of the method.)
    const call = name.parent.parent;
    if (!ts.isCallExpression(call)) return [name.text, count, false];
    const first = call.arguments.length ? strip(call.arguments[0]) : undefined;
    return [name.text, count, first && ts.isStringLiteralLike(first) ? { text: first.text } : null];
  })]);
}

// The answers of one program. `usedNames(consumerMethods)`: the names it uses once its calls of the
// methods in `consumerMethods` name the copies inference made.
function answersOf(argumentsAt, memberNames, usedNames) {
  let used;
  return {
    renamed(consumerMethods) { used = usedNames(consumerMethods); },
    member: name => memberNames.has(name),
    used: name => used.has(name),
    value: name => argumentsAt.valueNames.has(name),
    read: name => argumentsAt.memberNames.has(name),
    called: key => argumentsAt.has(key),
    calls: key => callFacts(argumentsAt.get(key)),
    selected: () => JSON.stringify(argumentsAt.selected.map(({ decl }) => signatureKey(decl))),
  };
}

// `type({ argumentsAt, memberNames, used })` types the package from what it is given and returns
// { environment, files, wrappers, consumerMethods }; `used(consumerMethods)` gives the names used.
export function typedOnce(identity, { argumentsAt, memberNames, usedNames }, type, store) {
  const packages = rememberedPackages() ?? (store && new Map());
  if (!packages || !argumentsAt) return type({ argumentsAt, memberNames, used: usedNames });
  const key = JSON.stringify(identity);
  if (!packages.has(key)) packages.set(key, store?.read() ?? []);
  const kept = packages.get(key);
  const answers = answersOf(argumentsAt, memberNames, usedNames);

  for (const typing of kept) {
    if (!typing.before.every(([kind, asked, answer]) => answers[kind](asked) === answer)) continue;
    // (The same calls, in this program.)
    const consumerMethods = new Map(typing.sites.map(([call, index, name]) => [argumentsAt.get(call).sites[index].name, name]));
    if (typing.after.length) answers.renamed(consumerMethods);
    if (!typing.after.every(([kind, asked, answer]) => answers[kind](asked) === answer)) continue;
    kept.splice(kept.indexOf(typing), 1);
    kept.unshift(typing);
    return { ...typing.result, consumerMethods };
  }

  // Questions about the names used once methods are renamed come last: what was renamed is known then.
  const before = [], after = [], given = new Map();
  const ask = (kind, asked) => {
    const question = kind + ' ' + asked;
    if (given.has(question)) return given.get(question);
    const answer = answers[kind](asked);
    given.set(question, answer);
    (kind === 'used' ? after : before).push([kind, asked, answer]);
    return answer;
  };
  const names = kind => ({ has: name => ask(kind, name) });
  const sites = new Map();
  let renames = 0;
  const result = type({
    memberNames: names('member'),
    used(consumerMethods) {
      renames++;
      answers.renamed(consumerMethods);
      return names('used');
    },
    argumentsAt: {
      valueNames: names('value'),
      memberNames: names('read'),
      has: call => ask('called', call),
      get(call) {
        ask('calls', call);
        const calls = argumentsAt.get(call);
        calls?.sites.forEach(({ name }, index) => sites.set(name, [call, index]));
        return calls;
      },
      get selected() {
        ask('selected', '');
        return argumentsAt.selected;
      },
    },
  });
  const renamed = [...result.consumerMethods].map(([name, text]) => [...sites.get(name) ?? [], text]);
  if (renames < 2 && renamed.every(item => item.length === 3)) {
    kept.unshift({ before, after, sites: renamed, result });
    kept.splice(KEPT);
    store?.write(kept);
  }
  return result;
}
