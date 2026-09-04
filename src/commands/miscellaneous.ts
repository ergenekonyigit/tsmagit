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
import * as worktreeOps from '../git/worktree';

// Compatibility exports for callers that historically imported these command
// helpers; the implementation now lives in the worktree machinery module.
export const listWorktrees = worktreeOps.listWorktrees;
export function worktreeDeletePlan(
  ctx: GitContext, entry: worktreeOps.WorktreeEntry, dirty: boolean,
): worktreeOps.WorktreeDeletePlan | undefined {
  return worktreeOps.worktreeDeletePlan(ctx, worktreeOps.listWorktrees(ctx), entry, dirty);
}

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
  streaming(args: string[], cwd?: string): Promise<number>;
  /** Suspend + run git with GIT_EDITOR pinned ([MAP:editor]). */
  editor(args: string[]): Promise<number>;
  openProcessView(): void;
  openForeignRepoStatus(root: string): Promise<void>;
  fileAtPoint(): string | undefined;
  showTextBuffer(title: string, text: string): void;
}

async function runEditor(ui: MiscUi, args: string[]): Promise<void> {
  const code = await ui.editor(args);
  if (code !== 0) throw new Error(`Editor exited with status ${code}`);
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
  if (editorTag) await runEditor(ui, wargs);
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
  await runEditor(ui, wargs);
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
  const ok = names.length > 1
    ? await ui.gatedConfirm({ action: 'delete-tags', pluralPrompt: 'Delete %d tags', items: names })
    : await ui.gatedConfirm({ action: 'delete-tags', prompt: `Delete ${names[0]}` });
  if (!ok) return;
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
    const ok = await ui.gatedConfirm({ action: 'delete-tags', prompt: local.length === 1
      ? `Delete ${local[0]} locally`
      : `${local.join(', ')}\n\nDelete ${local.length} tags locally` });
    if (!ok) local = undefined;
  } else local = undefined;
  if (remoteTags && remoteTags.length > 0) {
    const ok = await ui.gatedConfirm({ action: 'delete-tags', prompt: remoteTags.length === 1
      ? `Delete ${remoteTags[0]} from remote`
      : `${remoteTags.join(', ')}\n\nDelete ${remoteTags.length} tags from remote` });
    if (!ok) remoteTags = undefined;
  } else remoteTags = undefined;
  if (local && local.length > 0) ctx.runChecked(['tag', '-d', ...local]);
  if (remoteTags && remoteTags.length > 0) {
    const code = await ui.streaming(['push', remote, ...remoteTags.map(t => `:${t}`)]);
    if (code !== 0) throw new Error(`tag prune push failed (exit ${code})`);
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
  if (target[1]) wargs.push(`--ref=${notesOps.prefixNotesRef(target[1])}`);
  wargs.push('edit', target[0]);
  await runEditor(ui, wargs);
}

export async function notesRemove(ui: MiscUi, args: string[], obj?: string): Promise<void> {
  const target = obj ? [obj, notesRefArg(args) ?? ''] as [string, string] : await notesTarget(ui, args);
  if (!target) return;
  const wargs = ['notes'];
  if (target[1]) wargs.push(`--ref=${notesOps.prefixNotesRef(target[1])}`);
  wargs.push('remove', target[0]);
  await runEditor(ui, wargs);
}

/** `T p` — dry-run shows the process surface first, like upstream. */
export async function notesPrune(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const dry = args.includes('--dry-run');
  if (dry) ui.openProcessView();
  const code = await ui.streaming(['notes', 'prune', ...(dry ? ['--dry-run'] : [])]);
  if (code !== 0) throw new Error(`notes prune failed (exit ${code})`);
}

export async function notesMerge(ui: MiscUi, args: string[]): Promise<void> {
  const ref = await ui.prompt('Merge reference');
  if (!ref) return;
  const strategy = args.find(a => a.startsWith('--strategy='));
  const notesRef = notesRefArg(args);
  const refArg = notesRef ? [`--ref=${notesOps.prefixNotesRef(notesRef)}`] : [];
  await runEditor(ui, strategy
    ? ['-c', `notes.mergeStrategy=${strategy.slice('--strategy='.length)}`, 'notes', ...refArg, 'merge', ref]
    : ['notes', ...refArg, 'merge', ref]);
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
  const code = await ui.streaming(wargs);
  if (code !== 0) throw new Error(`submodule add failed (exit ${code})`);
  ctx.runChecked(['submodule', 'absorbgitdirs', path]);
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
  const code = await ui.streaming(wargs);
  if (code === 0) ui.say(SUBMODULE_VERBS[action]);
  else throw new Error(`${action} submodule operation failed (exit ${code})`);
}

/**
 * `o k` — remove safety ladder ([lisp] magit-submodule-remove): dirty
 * modules need --force (stashed as backup), gitdirs are NEVER touched
 * unless C-u offers deletion ([MAP:trash]; plain unlink by default, with
 * freedesktop Trash behind the config knob), nested gitdirs are absorbed into the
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
        ctx.runChecked(['-C', mod, 'stash', 'push', '-u', '-m', 'backup before removal of this module']);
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
  const gitdirs = new Map(work.map(mod => [mod, submoduleOps.moduleGitdir(ctx, mod)]));
  ctx.runChecked(['rm', ...force, '--', ...work]);
  if (ui.cus() > 0) {
    // C-u offers gitdir deletion; declining leaves them in .git/modules
    const ok = await ui.gatedConfirm(work.length === 1
      ? { prompt: `Delete gitdir of module ${work[0]}` }
      : { pluralPrompt: 'Delete gitdirs of %d modules', items: work });
    if (ok) {
      for (const mod of work) {
        const dir = gitdirs.get(mod);
        if (dir) worktreeOps.removePathWithPolicy(ctx, dir);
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
  if (set !== undefined) return validatePrefix(ctx, set);
  const input = await ui.prompt(`${verb} prefix`, '');
  if (!input) return undefined;
  return validatePrefix(ctx, input);
}

function validatePrefix(ctx: GitContext, input: string): string {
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

export async function sparseEnable(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  const idx = args.includes('--sparse-index') ? ['--sparse-index'] : [];
  const code = await ui.streaming(['sparse-checkout', 'init', '--cone', ...idx]);
  if (code !== 0) throw new Error(`sparse checkout enable failed (exit ${code})`);
}

export async function sparseSet(ctx: GitContext, ui: MiscUi): Promise<void> {
  const dirs = parseDirInput(await ui.prompt('Include these directories',
    sparseOps.revisionDirectories(ctx)[0] ?? ''));
  if (dirs.length === 0) return;
  sparseOps.autoEnable(ctx);
  const code = await ui.streaming(['sparse-checkout', 'set', ...dirs]);
  if (code !== 0) throw new Error(`sparse checkout set failed (exit ${code})`);
}

export async function sparseAdd(ctx: GitContext, ui: MiscUi): Promise<void> {
  const candidates = sparseOps.addableDirectories(ctx);
  const input = await ui.prompt('Add these directories', candidates[0] ?? '');
  const dirs = parseDirInput(input);
  if (dirs.length === 0) return;
  sparseOps.autoEnable(ctx);
  const code = await ui.streaming(['sparse-checkout', 'add', ...dirs]);
  if (code !== 0) throw new Error(`sparse checkout add failed (exit ${code})`);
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
export function bundleVerify(ui: MiscUi, file?: string): Promise<number> {
  return file ? ui.streaming(['bundle', 'verify', file]) : Promise.resolve(0);
}

export async function bundleVerifyFlow(ctx: GitContext, ui: MiscUi, args: string[]): Promise<void> {
  let file = ui.fileAtPoint();
  file = await ui.prompt('Verify bundle', file ?? '') || undefined;
  if (!file) return;
  const code = await ui.streaming(['bundle', 'verify', ...args, file]);
  if (code !== 0) throw new Error(`bundle verify failed (exit ${code})`);
}

/** `l` — heads captured into a text buffer by the caller. */
export function bundleListHeads(ctx: GitContext, file: string): string {
  const r = bundleOps.runBundle(ctx, 'list-heads', file);
  if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || 'bundle list-heads failed');
  return r.stdout;
}

/** `l` — list heads into a text view. */
export async function bundleListHeadsFlow(ctx: GitContext, ui: MiscUi): Promise<void> {
  let file = ui.fileAtPoint();
  file = await ui.prompt('List heads of bundle', file ?? '') || undefined;
  if (!file) return;
  const out = bundleListHeads(ctx, file);
  ui.showTextBuffer(`Bundle ${path.basename(file)}`, out.trim() || '(no refs)');
  ui.say(`Listed heads of ${file}`);
}

// ---------- Worktrees ----------

/** `Z b` — create a worktree for an existing branch/revision. */
export async function worktreeCheckout(ctx: GitContext, ui: MiscUi): Promise<void> {
  const dir = await ui.prompt('Worktree directory');
  if (!dir) return;
  const ref = await ui.pickRef('Branch', true);
  if (!ref) return;
  const target = worktreeOps.worktreePath(ctx, dir);
  const code = await ui.streaming(['worktree', 'add', target, ref]);
  if (code !== 0) throw new Error(`worktree checkout failed (exit ${code})`);
  await ui.openForeignRepoStatus(target);
  ui.say(`Status: ${ref}`);
}

/** `Z c` — create a new branch in a worktree from an explicit start point. */
export async function worktreeBranch(ctx: GitContext, ui: MiscUi): Promise<void> {
  const dir = await ui.prompt('Worktree directory');
  if (!dir) return;
  const branch = await ui.prompt('New branch name');
  if (!branch) return;
  const start = await ui.pickRef('Start point', true);
  if (!start) return;
  const target = worktreeOps.worktreePath(ctx, dir);
  const code = await ui.streaming(['worktree', 'add', '-b', branch, target, start]);
  if (code !== 0) throw new Error(`worktree branch creation failed (exit ${code})`);
  await ui.openForeignRepoStatus(target);
  ui.say(`Status: ${branch}`);
}

/**
 * `Z m` — move WORKTREE to DEST; the primary cannot move. When the launch
 * directory died with the move, the caller reopens status at DEST.
 */
export async function worktreeMove(
  ctx: GitContext, ui: MiscUi,
  worktree: string, dest: string, startCwd: string,
): Promise<{ movedTo?: string }> {
  const before = worktreeOps.listWorktrees(ctx);
  const primary = before[0];
  const stableRoot = worktreeOps.stableWorktreeRoot(before, ctx.repoRoot);
  const operationCtx = stableRoot === ctx.repoRoot ? ctx : new GitContext(stableRoot);
  operationCtx.executable = ctx.executable;
  operationCtx.invocationObserver = ctx.invocationObserver;
  const source = path.resolve(worktree);
  if (primary && worktreeOps.isPrimaryWorktree(before, source)) {
    throw new Error('You may not move the main working tree');
  }
  const entry = before.find(w => path.resolve(w.path) === source);
  const code = await ui.streaming(['worktree', 'move', source, dest], stableRoot);
  if (code !== 0) throw new Error(`worktree move failed (exit ${code})`);
  const destination = path.resolve(dest);
  const candidates = [
    destination,
    path.join(destination, path.basename(source)),
  ];
  const after = worktreeOps.listWorktrees(operationCtx);
  const moved = after.find(w => {
    if (!candidates.includes(path.resolve(w.path))) return false;
    return !source || path.resolve(w.path) !== source;
  }) ?? after.find(w => {
    if (!entry || path.resolve(w.path) === source) return false;
    return w.head === entry.head && w.branch === entry.branch;
  });
  // cwd gone with the move ⇒ the old status view is dead [lisp]
  return { movedTo: fs.existsSync(startCwd) ? undefined : moved?.path };
}

/** Prompt and execute `Z m`; kept in the MiscUi flow seam. */
export async function worktreeMoveFlow(
  ctx: GitContext, ui: MiscUi, selected: string | undefined, startCwd: string,
): Promise<void> {
  const entries = worktreeOps.listWorktrees(ctx).slice(1);
  const paths = entries.map(w => w.path);
  const picked = await ui.pickFrom(paths, 'Move worktree', selected ? { fallbackDefault: selected } : undefined);
  if (!picked) return;
  const destination = await ui.prompt('Move worktree to: ');
  if (!destination) return;
  const dest = path.resolve(ctx.repoRoot, destination);
  const result = await worktreeMove(ctx, ui, picked, dest, startCwd);
  const movedTo = result.movedTo;
  if (movedTo) {
    await ui.openForeignRepoStatus(movedTo);
    ui.say(`Moved to ${movedTo}`);
  } else {
    ui.say(`Moved ${picked} to ${dest}`);
  }
}

/** `Z k` — confirm, remove and prune a non-primary worktree. */
export async function worktreeDelete(
  ctx: GitContext, ui: MiscUi, selected?: string, startCwd = process.cwd(),
): Promise<void> {
  const entries = worktreeOps.listWorktrees(ctx).slice(1);
  const allEntries = worktreeOps.listWorktrees(ctx);
  const stableRoot = worktreeOps.stableWorktreeRoot(allEntries, ctx.repoRoot);
  const paths = entries.map(w => w.path);
  const worktree = selected ?? await ui.pickFrom(paths, 'Delete worktree');
  if (!worktree) return;
  const entry = entries.find(w => path.resolve(w.path) === path.resolve(worktree));
  if (!entry) throw new Error(`Unknown worktree ${worktree}`);
  const dirty = worktreeOps.worktreeDirty(ctx, entry);
  const plan = worktreeOps.worktreeDeletePlan(ctx, allEntries, entry, dirty);
  if (!plan) {
    const code = await ui.streaming(['worktree', 'prune'], stableRoot);
    if (code !== 0) throw new Error(`worktree prune failed (exit ${code})`);
    return;
  }
  if (!(await ui.gatedConfirm({
    action: 'delete-worktrees',
    prompt: plan.prompt.replace(/\?\s*$/, ''),
  }))) return;
  worktreeOps.removePathWithPolicy(ctx, entry.path);
  const code = await ui.streaming(['worktree', 'prune'], stableRoot);
  if (code !== 0) throw new Error(`worktree prune failed (exit ${code})`);
  if (!fs.existsSync(startCwd)) {
    const primary = worktreeOps.listWorktrees(new GitContext(stableRoot))[0]?.path;
    if (primary) await ui.openForeignRepoStatus(primary);
  }
  ui.say(`${plan.verb === 'Trash' ? 'Trashed' : 'Deleted'} ${path.basename(entry.path)}`);
}

/** `Z g` — visit the real status view of a worktree. */
export async function worktreeStatus(
  ctx: GitContext, ui: MiscUi, selected?: string,
): Promise<void> {
  const paths = worktreeOps.listWorktrees(ctx).map(w => w.path);
  const worktree = selected ?? await ui.pickFrom(paths, 'Visit worktree');
  if (worktree) await ui.openForeignRepoStatus(worktree);
}

/**
 * `Z k` uses the worktree machinery for primary/locked/dirty safety and the
 * configured unlink-vs-trash policy; this module only prompts and dispatches.
 */


// ---------- Wip ----------

/** Trigger entry used by the TUI hooks ([MAP:wip]); silent best-effort. */
export function wipSnapshot(ctx: GitContext, task: wipOps.WipTask): void {
  if (!wipOps.enabledP(ctx)) return;
  try { wipOps.wipCommit(ctx); } catch { /* snapshot is best-effort */ }
  void task;
}
