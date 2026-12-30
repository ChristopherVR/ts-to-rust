// The directory whose `node_modules` a project's packages are looked up to: the project's own, or
// the root of the workspace the project belongs to. npm, Yarn, bun and pnpm hoist the packages of
// a workspace's members to its root, where Node.js finds them. An ancestor counts only when its
// manifest declares workspaces that include the project, so a package that merely happens to be
// installed above the project is still not found.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const slashes = path => path.replaceAll('\\', '/');

// Whether the path segments `parts` match the segments of a workspace pattern (`packages/*`, `**`).
function matches(pattern, parts) {
  if (!pattern.length) return !parts.length;
  const [first, ...rest] = pattern;
  if (first === '**') return matches(rest, parts) || parts.length > 0 && matches(pattern, parts.slice(1));
  if (!parts.length) return false;
  const segment = new RegExp(`^${first.split('*').map(part => part.replace(/[\\^$.+?()[\]{}|]/gu, '\\$&')).join('[^/]*')}$`, 'u');
  return segment.test(parts[0]) && matches(rest, parts.slice(1));
}

// The `packages:` list of a pnpm-workspace.yaml: block items or a flow list of plain or quoted text.
function pnpmPackages(text) {
  const unquote = item => item.trim().replace(/^(['"])(.*)\1$/u, '$2');
  const lines = text.split(/\r?\n/u).map(line => line.replace(/(^|\s)#.*$/u, '').trimEnd());
  const at = lines.findIndex(line => /^packages:/u.test(line));
  if (at < 0) return [];
  const flow = /^packages:\s*\[(.*)\]$/u.exec(lines[at]);
  if (flow) return flow[1].split(',').map(unquote).filter(Boolean);
  const items = [];
  for (const line of lines.slice(at + 1)) {
    const item = /^\s*-\s+(.+)$/u.exec(line);
    if (item) items.push(unquote(item[1]));
    else if (line) break;
  }
  return items;
}

// The workspace patterns `directory` declares, or undefined.
function declared(directory) {
  const pnpm = join(directory, 'pnpm-workspace.yaml');
  if (existsSync(pnpm)) return pnpmPackages(readFileSync(pnpm, 'utf8'));
  const manifest = join(directory, 'package.json');
  if (!existsSync(manifest)) return undefined;
  let data;
  try {
    data = JSON.parse(readFileSync(manifest, 'utf8'));
  } catch {
    return undefined;
  }
  const workspaces = Array.isArray(data?.workspaces) ? data.workspaces : data?.workspaces?.packages;
  return Array.isArray(workspaces) ? workspaces.filter(item => typeof item === 'string') : undefined;
}

export function workspaceRoot(project) {
  const start = realpathSync.native(project);
  // The project's directory and those above it, up to the one tested: the member may hold the
  // project's configuration in a subdirectory.
  const inside = [start];
  for (let directory = dirname(start); directory !== dirname(directory); directory = dirname(directory)) {
    const patterns = declared(directory);
    if (patterns) {
      const segments = pattern => slashes(pattern).replace(/^\.\//u, '').replace(/\/+$/u, '').split('/').filter(Boolean);
      // (A member is a package: a directory between that only matches the pattern is none.)
      const included = path => {
        if (!existsSync(join(path, 'package.json'))) return false;
        const parts = slashes(relative(directory, path)).split('/');
        let result = false;
        for (const pattern of patterns) {
          const excludes = pattern.startsWith('!');
          if (matches(segments(excludes ? pattern.slice(1) : pattern), parts)) result = !excludes;
        }
        return result;
      };
      if (inside.some(included)) return directory;
    }
    inside.push(directory);
  }
  return start;
}
