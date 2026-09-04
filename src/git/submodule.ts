// Submodule machinery (magit-submodule.el port): .gitmodules parsing,
// populated-module discovery, the list-buffer columns and the remove safety
// ladder. Selection dwim (region > point > prompt; C-u = all suitable) is a
// caller concern — this module only answers "what exists".
import * as fs from 'fs';
import * as path from 'path';
import { GitContext } from '../commands/context';

export interface ModuleInfo {
  name: string;
  path: string;
  url?: string;
  branch?: string;
}

/** Parse .gitmodules entries (submodule.<name>.{path,url,branch}). */
export function parseGitmodules(ctx: GitContext): ModuleInfo[] {
  const file = path.join(ctx.repoRoot, '.gitmodules');
  if (!fs.existsSync(file)) return [];
  const r = ctx.run(['config', '--list', '-f', '.gitmodules']);
  const mods = new Map<string, ModuleInfo>();
  for (const line of r.stdout.split('\n')) {
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq);
    const val = line.slice(eq + 1).trim();
    const m = /^submodule\.(.+)\.(path|url|branch)$/.exec(key);
    if (!m) continue;
    const name = m[1]!;
    const rec = mods.get(name) ?? { name, path: '' };
    if (m[2] === 'path') rec.path = val;
    else if (m[2] === 'url') rec.url = val;
    else rec.branch = val;
    mods.set(name, rec);
  }
  return [...mods.values()].filter(m => m.path !== '');
}

/**
 * Module paths recorded as gitlinks in the index.
 *
 * Magit uses `magit-list-module-paths`, which deliberately ignores a
 * .gitmodules entry that is not represented by a 160000 index entry.
 */
export function listModulePaths(ctx: GitContext): string[] {
  const r = ctx.run(['ls-files', '--stage', '-z']);
  if (r.code !== 0) return [];
  return r.stdout.split('\0').flatMap(entry => {
    const tab = entry.indexOf('\t');
    if (tab < 0 || entry.slice(0, tab).split(/\s+/)[0] !== '160000') return [];
    return [entry.slice(tab + 1)];
  });
}

/** Modules with an initialized working directory (populated check). */
export function populatedModules(ctx: GitContext): ModuleInfo[] {
  return parseGitmodules(ctx).filter(m =>
    fs.existsSync(path.join(ctx.repoRoot, m.path, '.git')));
}

export interface ModuleRow {
  path: string;
  branch?: string;
  version?: string;
  url?: string;
}

/** Rows for the list buffer (magit-submodule-list-columns analog:
 * Path / Branch / Version / URL; the repolist count columns are omitted). */
export function listRows(ctx: GitContext): ModuleRow[] {
  return populatedModules(ctx).map(m => {
    const abs = path.join(ctx.repoRoot, m.path);
    let branch: string | undefined;
    let version: string | undefined;
    try {
      branch = ctx.run(['-C', abs, 'symbolic-ref', '--short', 'HEAD']).stdout.trim() || undefined;
      version = ctx.run(['-C', abs, 'describe', '--tags', '--always']).stdout.trim() || undefined;
    } catch { /* detached/bare module */ }
    return { path: m.path, branch, version, url: m.url };
  });
}

export interface RemoveSafety {
  /** Dirty modules omitted unless --force confirms them. */
  dirty: string[];
  clean: string[];
}

/**
 * Split modules into dirty/clean for `magit-submodule-remove` ([lisp]):
 * dirty = non-empty directory with uncommitted changes.
 */
export function removeSafetySplit(ctx: GitContext, modules: string[]): RemoveSafety {
  const dirty: string[] = [];
  const clean: string[] = [];
  for (const mod of modules) {
    const abs = path.join(ctx.repoRoot, mod);
    const isDirty = fs.existsSync(abs)
      && ctx.run(['-C', abs, 'status', '--porcelain', '--untracked-files=all']).stdout.trim() !== '';
    (isDirty ? dirty : clean).push(mod);
  }
  return { dirty, clean };
}

/** The module's gitdir under the superproject (.git/modules/<name>) when
 * present — absorbgitdirs moves nested gitdirs here before removal. */
export function moduleGitdir(ctx: GitContext, modulePath: string, moduleName?: string): string | undefined {
  const name = moduleName ?? parseGitmodules(ctx).find(m => m.path === modulePath)?.name
    ?? modulePath.split('/').filter(Boolean).pop()!;
  const modulesPath = ctx.run(['rev-parse', '--git-path', 'modules']);
  const modulesRoot = modulesPath.code === 0
    ? path.resolve(ctx.repoRoot, modulesPath.stdout.trim())
    : path.join(ctx.repoRoot, '.git', 'modules');
  const nested = path.join(modulesRoot, ...modulePath.split('/'));
  const byName = path.join(modulesRoot, ...name.split('/'));
  const moduleGit = path.join(ctx.repoRoot, modulePath, '.git');
  let linkedGitdir: string | undefined;
  try {
    if (fs.statSync(moduleGit).isFile()) {
      const match = /^gitdir:\s*(.+)$/im.exec(fs.readFileSync(moduleGit, 'utf8'));
      if (match) linkedGitdir = path.resolve(path.dirname(moduleGit), match[1]!.trim());
    }
  } catch { /* module may already be unpopulated */ }
  for (const candidate of [linkedGitdir, nested, byName]) {
    if (!candidate) continue;
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}
