// Miscellaneous command flows (M5): tagging, notes, submodules, subtree,
// sparse checkouts, bundles and worktree plumbing. Multi-step prompt flows
// live here so execCommand stays prompt+dispatch (machinery-first split per
// the M3/M4 review trajectory). UI access goes through the MiscUi seam.
import * as fs from 'fs';
import * as path from 'path';
import type { ConfirmRequest } from '../ui/confirm';
import { GitContext } from './context';
import * as tagOps from '../git/tag';
import * as notesOps from '../git/notes';
import * as submoduleOps from '../git/submodule';
import * as subtreeOps from '../git/subtree';
import * as sparseOps from '../git/sparse';
import * as bundleOps from '../git/bundle';
import * as wipOps from '../git/wip';

/** The TUI surface the flows need (structurally satisfied by TuiApp). */
export interface MiscUi {
  cus(): number;
  prompt(text: string, def?: string): Promise<string>;
  pickFrom(items: string[], prompt: string, opts?: { fallbackDefault?: string }): Promise<string | undefined>;
  pickRef(prompt: string, includeHEAD?: boolean): Promise<string | undefined>;
  pickRemote(prompt: string): Promise<string | undefined>;
  confirm(prompt: string): Promise<boolean>;
  gatedConfirm(req: ConfirmRequest): Promise<boolean>;
  say(msg: string): void;
  /** Streaming git run ([MAP:process]); output lands in the process log. */
  streaming(args: string[], cwd?: string): Promise<void>;
  /** Suspend + run git with GIT_EDITOR pinned ([MAP:editor]). */
  editor(args: string[]): Promise<number>;
  openProcessView(): void;
}

// ---------- Tagging ----------

/** `t t` — create tag NAME at REV; C-u or -a ⇒ annotated ($EDITOR message). */
export async function tagCreate(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const name = await ui.prompt('Create tag');
  if (!name) return;
  const at = await ui.pickRef('Place tag on', true);
  if (!at) return;
  const wargs = ['tag', ...args];
  if (ui.cus() > 0 && !args.includes('--annotate')) wargs.push('--annotate');
  wargs.push(name, at);
  // annotated/edit/signed tags compose their message in $EDITOR ([MAP:editor])
  const editorTag = wargs.some(a =>
    a === '--annotate' || a === '--edit' || a === '--sign'
    || a === '--local-user' || a.startsWith('--local-user='));
  if (editorTag) await ui.editor(wargs);
  else {
    const r = ctx.run(wargs);
    if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || 'tag failed');
    ui.say(`Tagged ${name}`);
  }
}

/**
 * `t r` — release tag dwim ([lisp] magit-tag-release): initial input =
 * highest existing release tag; annotated variants get a message proposed
 * from the previous tag's message with the new version substituted.
 */
export async function tagRelease(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const proposal = await tagOps.proposeRelease(ctx, args, {
    readString: (p, i) => ui.prompt(p, i),
  });
  if (!proposal) return;
  const wargs = ['tag', ...args];
  if (proposal.forceEdit && !args.includes('--edit')) wargs.push('--edit');
  if (proposal.msg) wargs.push('-m', proposal.msg);
  wargs.push(proposal.tag);
  // [lisp] runs through with-editor so --edit/-a seed TAG_EDITMSG
  await ui.editor(wargs);
}

/** `t k` — region multi-delete ("Delete %d tags") else single defaulting to
 * the tag at point (TAGS comes from the caller's region scan). */
export async function tagDelete(ctx: GitContext, ui: MiscUi, tags?: string[]): Promise<void> {
  let names = tags;
  if (!names) {
    const t = await ui.prompt('Delete tag');
    names = t ? [t] : [];
  }
  if (names.length === 0) return;
  if (names.length > 1) {
    const ok = await ui.gatedConfirm({ pluralPrompt: 'Delete %d tags', items: names });
    if (!ok) return;
  }
  ctx.runChecked(['tag', '-d', ...names]);
  ui.say(names.length === 1 ? `Deleted ${names[0]}` : `Deleted ${names.length} tags`);
}

/**
 * `t p` — bidirectional prune vs REMOTE: two independent confirms
 * ("Delete %s locally" / "Delete %d tags locally", "… from remote"),
 * declining one direction keeps the other alive ('noabort' semantics).
 */
export async function tagPrune(ctx: GitContext, ui: MiscUi): Promise<void> {
  const remote = await ui.pickRemote('Prune tags using remote');
  if (!remote) return;
  const sets = tagOps.pruneSets(ctx, remote);
  if (sets === 'error') throw new Error(`Cannot list tags of ${remote}`);
  if (sets.localOnly.length === 0 && sets.remoteOnly.length === 0) {
    ui.say('Same tags exist locally and remotely');
    return;
  }
  let local: string[] | undefined = sets.localOnly;
  let remoteTags: string[] | undefined = sets.remoteOnly;
  if (local && local.length > 0) {
    const ok = await ui.confirm(local.length === 1
      ? `Delete ${local[0]} locally? `
      : `${local.join(', ')}\n\nDelete ${local.length} tags locally? `);
    if (!ok) local = undefined;
  } else local = undefined;
  if (remoteTags && remoteTags.length > 0) {
    const ok = await ui.confirm(remoteTags.length === 1
      ? `Delete ${remoteTags[0]} from remote? `
      : `${remoteTags.join(', ')}\n\nDelete ${remoteTags.length} tags from remote? `);
    if (!ok) remoteTags = undefined;
  } else remoteTags = undefined;
  if (local && local.length > 0) ctx.runChecked(['tag', '-d', ...local]);
  if (remoteTags && remoteTags.length > 0) {
    await ui.streaming(['push', remote, ...remoteTags.map(t => `:${t}`)]);
  }
}

// ---------- Notes ----------

function notesRefArg(args: string[]): string | undefined {
  const r = args.find(a => a.startsWith('--ref='));
  return r ? r.slice('--ref='.length) : undefined;
}

/** `T T` / `T r` share this arg shape ([lisp] magit-notes-read-args). */
async function notesTarget(ui: MiscUi, args: string[]): Promise<[string, string] | undefined> {
  const obj = await ui.pickRef('Edit notes', true);
  if (!obj) return undefined;
  return [obj, notesRefArg(args) ?? ''];
}

export async function notesEdit(ui: MiscUi, args: string[], obj?: string): Promise<void> {
  const target = obj ? [obj, notesRefArg(args) ?? ''] as [string, string] : await notesTarget(ui, args);
  if (!target) return;
  const wargs = ['notes'];
  if (target[1]) wargs.push(`--ref=${target[1]}`);
  wargs.push('edit', target[0]);
  await ui.editor(wargs);
}

export async function notesRemove(ui: MiscUi, args: string[], obj?: string): Promise<void> {
  const target = obj ? [obj, notesRefArg(args) ?? ''] as [string, string] : await notesTarget(ui, args);
  if (!target) return;
  const wargs = ['notes'];
  if (target[1]) wargs.push(`--ref=${target[1]}`);
  wargs.push('remove', target[0]);
  await ui.editor(wargs);
}

/** `T p` — dry-run shows the process surface first, like upstream. */
export function notesPrune(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const dry = args.includes('--dry-run');
  if (dry) ui.openProcessView();
  return ui.streaming(['notes', 'prune', ...(dry ? ['--dry-run'] : [])]);
}

export async function notesMerge(ui: MiscUi, args: string[]): Promise<void> {
  const ref = await ui.prompt('Merge reference');
  if (!ref) return;
  const strategy = args.find(a => a.startsWith('--strategy='));
  await ui.editor(strategy
    ? ['-c', `notes.mergeStrategy=${strategy.slice('--strategy='.length)}`, 'notes', 'merge', ref]
    : ['notes', 'merge', ref]);
}

export function notesMergeCommit(ui: MiscUi): Promise<number> {
  return ui.editor(['notes', 'merge', '--commit']);
}

export function notesMergeAbort(ui: MiscUi): Promise<number> {
  return ui.editor(['notes', 'merge', '--abort']);
}

/** Variable infixes c/C/d/D (multi-value comma input; empty unsets). */
export async function notesSetVariable(
  ctx: GitContext, ui: MiscUi, variable: string, globalScope: boolean,
): Promise<void> {
  const scopeLabel = globalScope ? 'global' : 'local';
  const prev = notesOps.getVariable(ctx, variable, globalScope);
  const input = await ui.prompt(`Set ${scopeLabel} ${variable} to`, prev.join(', '));
  const values = input.split(/,\s*/).map(s => s.trim()).filter(Boolean);
  notesOps.setVariable(ctx, variable, values, globalScope);
  ui.say(values.length ? `${variable} = ${values.join(', ')}` : `Unset ${variable}`);
}

// ---------- Submodules ----------

/** Resolve modules: C-u all suitable > selection/point > prompt [lisp]. */
async function resolveModules(
  ctx: GitContext, ui: MiscUi, selected: string[] | undefined,
  candidates = submoduleOps.listModulePaths(ctx),
): Promise<string[]> {
  if (ui.cus() > 0) return candidates;
  if (selected && selected.length > 0) return selected;
  const m = await ui.pickFrom(candidates, 'Select module');
  return m ? [m] : [];
}

function suitableModules(ctx: GitContext, action: SubmoduleSelectionAction): string[] {
  const all = submoduleOps.listModulePaths(ctx);
  const populated = new Set(submoduleOps.populatedModules(ctx).map(m => m.path));
  switch (action) {
    case 'register':
    case 'populate':
      return all.filter(m => !populated.has(m));
    case 'update':
    case 'synchronize':
    case 'fetch':
      return all.filter(m => populated.has(m));
    case 'depopulate':
    case 'remove':
      return all;
  }
}

/** `o a` — add URL as module at PATH (path defaults from the url). */
export async function submoduleAdd(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const url = await ui.prompt('Add submodule (remote url)');
  if (!url) return;
  const suggested = url.replace(/\.git$/, '').split('/').filter(Boolean).pop() ?? '';
  const path = await ui.prompt('Add submodules at path: ', suggested);
  if (!path) return;
  const name = await ui.prompt('Submodule name', path);
  const wargs = ['submodule', 'add', ...args.filter(a => a === '--force')];
  if (name) wargs.push('--name', name);
  wargs.push('--', url, path);
  await ui.streaming(wargs);
  ctx.run(['submodule', 'absorbgitdirs', path]);
}

type SubmoduleBulkAction = 'register' | 'populate' | 'update' | 'synchronize' | 'depopulate' | 'fetch';
type SubmoduleSelectionAction = SubmoduleBulkAction | 'remove';

const SUBMODULE_VERBS: Record<SubmoduleBulkAction, string> = {
  register: 'Registered',
  populate: 'Populated',
  update: 'Updated',
  synchronize: 'Synchronized',
  depopulate: 'Depopulated',
  fetch: 'Fetched',
};

/** register/populate/update/synchronize/depopulate over resolved modules. */
export async function submoduleBulk(
  ctx: GitContext, ui: MiscUi, action: SubmoduleBulkAction,
  selected: string[] | undefined, args: string[],
): Promise<void> {
  const modules = await resolveModules(ctx, ui, selected, suitableModules(ctx, action));
  if (modules.length === 0) return;
  const gitArgs: Record<SubmoduleBulkAction, string[]> = {
    register: ['submodule', 'init'],
    populate: ['submodule', 'update', '--init'],
    update: ['submodule', 'update'],
    synchronize: ['submodule', 'sync'],
    depopulate: ['submodule', 'deinit'],
    fetch: ['fetch', '--recurse-submodules'],
  };
  const allowed: Record<SubmoduleBulkAction, string[]> = {
    register: [],
    populate: ['--recursive'],
    update: ['--force', '--recursive', '--no-fetch', '--checkout', '--rebase', '--merge', '--remote'],
    synchronize: ['--recursive'],
    depopulate: ['--force'],
    fetch: [],
  };
  const pass = args.filter(a => allowed[action]!.includes(a));
  const wargs = [...gitArgs[action], ...pass];
  if (action !== 'fetch') wargs.push('--', ...modules);
  await ui.streaming(wargs);
  ui.say(SUBMODULE_VERBS[action]);
}

/**
 * `o k` — remove safety ladder ([lisp] magit-submodule-remove): dirty
 * modules need --force (stashed as backup), gitdirs are NEVER touched
 * unless C-u offers deletion ([MAP:trash]; plain unlink — the port ships no
 * Trash backend anywhere yet), nested gitdirs are absorbed into the
 * superproject gitdir first.
 */
export async function submoduleRemove(
  ctx: GitContext, ui: MiscUi, selected: string[] | undefined, args: string[],
): Promise<void> {
  const modules = await resolveModules(ctx, ui, selected, suitableModules(ctx, 'remove'));
  if (modules.length === 0) return;
  if (ui.cus() > 0 || (selected && selected.length > 1)) {
    const ok = await ui.gatedConfirm({ pluralPrompt: 'Remove %d modules', items: modules });
    if (!ok) return;
  }
  const { dirty, clean } = submoduleOps.removeSafetySplit(ctx, modules);
  let work = clean;
  if (dirty.length > 0) {
    if (args.includes('--force')) {
      const ok = await ui.gatedConfirm(dirty.length === 1
        ? { prompt: `Remove dirty module ${dirty[0]}` }
        : { pluralPrompt: 'Remove %d dirty modules', items: dirty });
      if (!ok) return;
      for (const mod of dirty) {
        ctx.run(['-C', mod, 'stash', 'push', '-m', 'backup before removal of this module']);
      }
      work = [...work, ...dirty];
    } else {
      ui.say(dirty.length === 1
        ? `Omitting module ${dirty[0]}, it has uncommitted changes`
        : `Omitting ${dirty.length} modules with uncommitted changes: ${dirty.join(', ')}`);
    }
  }
  if (work.length === 0) return;
  ctx.runChecked(['submodule', 'absorbgitdirs', '--', ...work]);
  const force = args.filter(a => a === '--force');
  ctx.runChecked(['submodule', 'deinit', ...force, '--', ...work]);
  ctx.runChecked(['rm', ...force, '--', ...work]);
  if (ui.cus() > 0) {
    // C-u offers gitdir deletion; declining leaves them in .git/modules
    const ok = await ui.gatedConfirm(work.length === 1
      ? { prompt: `Delete gitdir of module ${work[0]}` }
      : { pluralPrompt: 'Delete gitdirs of %d modules', items: work });
    if (ok) {
      for (const mod of work) {
        const dir = submoduleOps.moduleGitdir(ctx, mod);
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
  ui.say(work.length === 1 ? `Removed ${work[0]}` : `Removed ${work.length} modules`);
}

// ---------- Subtree ----------

async function resolvePrefix(
  ctx: GitContext, ui: MiscUi, args: string[], verb: string,
): Promise<string | undefined> {
  // --prefix= set in the transient suppresses prompting ([lisp] dwim)
  const set = subtreeOps.prefixOf(args);
  if (set !== undefined) return set;
  const input = await ui.prompt(`${verb} prefix`, '');
  if (!input) return undefined;
  const root = path.resolve(ctx.repoRoot);
  const absolute = path.resolve(root, input);
  if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) {
    throw new Error(`${input} isn't inside the repository at ${ctx.repoRoot}`);
  }
  return path.relative(root, absolute) || '.';
}

async function runSubtree(
  ctx: GitContext, ui: MiscUi, action: subtreeOps.SubtreeAction,
  args: string[], rest: string[],
): Promise<void> {
  const prefix = await resolvePrefix(ctx, ui, args, action.charAt(0).toUpperCase() + action.slice(1));
  if (!prefix) return;
  const r = subtreeOps.run(ctx, action, prefix, subtreeOps.actionArgs(args), rest);
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || `subtree ${action} failed`);
  ui.say(`${action.charAt(0).toUpperCase()}${action.slice(1)}ed subtree ${prefix}`);
}

export async function subtreeAdd(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const repo = await ui.prompt('From repository');
  if (!repo) return;
  const ref = await ui.prompt('Ref');
  if (!ref) return;
  await runSubtree(ctx, ui, 'add', args, [repo, ref]);
}

export async function subtreeAddCommit(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const commit = await ui.prompt('Commit');
  if (!commit) return;
  await runSubtree(ctx, ui, 'add', args, [commit]);
}

export async function subtreeMerge(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const commit = await ui.prompt('Commit');
  if (!commit) return;
  await runSubtree(ctx, ui, 'merge', args, [commit]);
}

export async function subtreePull(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const repo = await ui.prompt('From repository');
  if (!repo) return;
  const ref = await ui.prompt('Ref');
  if (!ref) return;
  await runSubtree(ctx, ui, 'pull', args, [repo, ref]);
}

export async function subtreePush(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const repo = await ui.prompt('To repository');
  if (!repo) return;
  const ref = await ui.prompt('To reference');
  if (!ref) return;
  await runSubtree(ctx, ui, 'push', args, [repo, ref]);
}

export async function subtreeSplit(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const commit = await ui.prompt('Commit');
  if (!commit) return;
  await runSubtree(ctx, ui, 'split', args, [commit]);
}

// ---------- Sparse checkouts ----------

function parseDirInput(input: string): string[] {
  return input.split(/[,\s]+/).map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
}

export function sparseEnable(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const idx = args.includes('--sparse-index') ? ['--sparse-index'] : [];
  return ui.streaming(['sparse-checkout', 'init', '--cone', ...idx]);
}

export async function sparseSet(ctx: GitContext, ui: MiscUi): Promise<void> {
  const dirs = parseDirInput(await ui.prompt('Include these directories',
    sparseOps.revisionDirectories(ctx)[0] ?? ''));
  if (dirs.length === 0) return;
  sparseOps.autoEnable(ctx);
  await ui.streaming(['sparse-checkout', 'set', ...dirs]);
}

export async function sparseAdd(ctx: GitContext, ui: MiscUi): Promise<void> {
  const candidates = sparseOps.addableDirectories(ctx);
  const input = await ui.prompt('Add these directories', candidates[0] ?? '');
  const dirs = parseDirInput(input);
  if (dirs.length === 0) return;
  sparseOps.autoEnable(ctx);
  await ui.streaming(['sparse-checkout', 'add', ...dirs]);
}

// ---------- Bundle ----------

/** `c` inside the bundle-create transient: FILE + zero-or-more refnames. */
export async function bundleCreate(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const base = ctx.repoRoot.split('/').filter(Boolean).pop() ?? 'bundle';
  const file = await ui.prompt('Create bundle', `${base}.bundle`);
  if (!file) return;
  const refnames = (await ui.prompt('Refnames (zero or more)', ''))
    .split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
  const r = bundleOps.runBundle(ctx, 'create', file, refnames, args);
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || 'bundle create failed');
  ui.say(`Created ${file}`);
}

/** `t` — tracked bundle: metadata rides in tag message after the marker. */
export async function bundleCreateTracked(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const current = ctx.run(['branch', '--show-current']).stdout.trim();
  const tag = await ui.prompt('Track bundle using tag');
  if (!tag) return;
  const branch = await ui.prompt('Bundle branch', current || undefined);
  if (!branch) return;
  const extraRefs = (await ui.prompt('Additional refnames (zero or more)', ''))
    .split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
  const file = await ui.prompt('File', `${tag}.bundle`);
  if (!file) return;
  const refs = branch === current ? ['HEAD', ...extraRefs] : extraRefs;
  const r = bundleOps.runBundle(ctx, 'create', file, [branch, ...refs], args);
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || 'bundle create failed');
  const msg = bundleOps.formatTrackingMeta({ file, branch, refs, args });
  ctx.runChecked(['tag', '--force', tag, branch, '-m', msg]);
  ui.say(`Created ${file} tracked by ${tag}`);
}

/** `u` — recreate from tag metadata; rewrite preserves the full message. */
export async function bundleUpdateTracked(ctx: GitContext, ui: MiscUi): Promise<void> {
  const tag = await ui.prompt('Update bundle tracked by tag');
  if (!tag) return;
  const message = bundleOps.tagMessage(ctx, tag);
  const meta = bundleOps.parseTrackingMeta(message);
  if (!meta) throw new Error(`Tag ${tag} does not appear to track a bundle`);
  const range = `${tag}..${meta.branch}`;
  const r = bundleOps.runBundle(ctx, 'create', meta.file, [range, ...meta.refs], meta.args);
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || 'bundle create failed');
  ctx.runChecked(['tag', '--force', tag, meta.branch, '-m', message!]);
  ui.say(`Updated ${meta.file}`);
}

/** `v` — verify into the process surface ([MAP:process]). */
export function bundleVerify(ui: MiscUi, file?: string): Promise<void> {
  return file ? ui.streaming(['bundle', 'verify', file]) : Promise.resolve();
}

/** `l` — heads captured into a text buffer by the caller. */
export function bundleListHeads(ctx: GitContext, file: string): string {
  const r = bundleOps.runBundle(ctx, 'list-heads', file);
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || 'bundle list-heads failed');
  return r.stdout;
}

// ---------- Worktrees ----------

export interface WorktreeEntry {
  path: string;
  head: string;
  branch?: string;
  bare: boolean;
  detached: boolean;
  locked?: string | true;
}

/** `git worktree --porcelain list` parser (primary first, like upstream). */
export function listWorktrees(ctx: GitContext): WorktreeEntry[] {
  const out: WorktreeEntry[] = [];
  let cur: Partial<WorktreeEntry> = {};
  for (const line of ctx.run(['worktree', 'list', '--porcelain']).stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (cur.path) out.push(cur as WorktreeEntry);
      cur = { path: line.slice('worktree '.length), bare: false, detached: false };
    } else if (line.startsWith('HEAD ')) cur.head = line.slice(5).trim();
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).trim();
    else if (line === 'bare') cur.bare = true;
    else if (line === 'detached') cur.detached = true;
    else if (line === 'locked') cur.locked = true;
    else if (line.startsWith('locked ')) cur.locked = line.slice(7).trim();
  }
  if (cur.path) out.push(cur as WorktreeEntry);
  return out;
}

/**
 * `Z m` — move WORKTREE to DEST; the primary cannot move. When the launch
 * directory died with the move, the caller reopens status at DEST.
 */
export async function worktreeMove(
  ctx: GitContext, ui: MiscUi,
  worktree: string, dest: string, startCwd: string,
): Promise<{ movedTo?: string }> {
  const primary = listWorktrees(ctx)[0];
  if (primary && path.resolve(worktree) === path.resolve(primary.path)) {
    throw new Error('You may not move the main working tree');
  }
  await ui.streaming(['worktree', 'move', worktree, dest]);
  // cwd gone with the move ⇒ the old status view is dead [lisp]
  return { movedTo: fs.existsSync(startCwd) ? undefined : dest };
}

export interface WorktreeDeletePlan {
  verb: 'Delete' | 'Trash';
  prompt: string;
  lockedError?: string;
}

/**
 * `Z k` plan ([lisp]): primary undeletable, locked errors with its reason,
 * uncommitted changes append "despite uncommitted changes", trash knob
 * flips the verb ([MAP:trash]: unlink default).
 */
export function worktreeDeletePlan(
  ctx: GitContext, entry: WorktreeEntry, dirty: boolean,
): WorktreeDeletePlan | undefined {
  const primary = listWorktrees(ctx)[0]!;
  if (entry.path === primary.path) {
    throw new Error(`Deleting ${entry.path} would delete the shared .git directory`);
  }
  if (entry.locked) {
    const reason = typeof entry.locked === 'string' ? ` [reason: ${entry.locked}]` : '';
    throw new Error(`Cannot delete locked ${entry.path}${reason}`);
  }
  if (!fs.existsSync(entry.path)) return undefined; // pruned below
  const useTrash = ctx.config('tsmagit.delete-to-trash') === 't';
  const verb = useTrash ? 'Trash' : 'Delete';
  return {
    verb,
    prompt: `${verb} worktree "${entry.path.split('/').filter(Boolean).pop()}"${dirty ? ' despite uncommitted changes' : ''}? `,
  };
}


// ---------- Wip ----------

/** Trigger entry used by the TUI hooks ([MAP:wip]); silent best-effort. */
export function wipSnapshot(ctx: GitContext, task: wipOps.WipTask): void {
  if (!wipOps.enabledP(ctx)) return;
  try { wipOps.wipCommit(ctx); } catch { /* snapshot is best-effort */ }
  void task;
}
