// Information About In-Progress Rebase: the relation-word table ported
// from magit-sequence.el `magit-sequence-insert-sequence`. Commits split
// at HEAD into done/pending; the stopped-at commit is classified via
// hash/tree/patch-id comparison into void/join/stop/same/goal/work/poof/
// gone; faces map to color coding (stop=green, part=yellow, head=blue,
// drop=red, done/onto=gray).
import * as fs from 'fs';
import { GitContext } from '../commands/context';
import { worktreeTree } from './stash';
import { gitMetadataPath } from './repositoryPaths';

export type SequenceFace = 'pick' | 'stop' | 'part' | 'head' | 'drop' | 'done' | 'onto';

export interface RelationEntry {
  word: string;
  face: SequenceFace;
}

export interface RebaseSequenceInfo {
  /** done commit hash -> relation word + face. */
  entries: Map<string, RelationEntry>;
  /** The onto line (hash -> word "onto"). */
  onto?: { hash: string };
}

function fileLine(ctx: GitContext, rel: string): string | undefined {
  try {
    const target = gitMetadataPath(ctx, rel);
    if (!target) return undefined;
    const t = fs.readFileSync(target, 'utf8');
    return t.split('\n')[0]?.trim() || undefined;
  } catch { return undefined; }
}

function patchIdOfDiff(ctx: GitContext, diffArgs: string[]): string | undefined {
  const d = ctx.run(['diff-tree', '-p', '--root', ...diffArgs]);
  if (!d.stdout.trim()) return undefined;
  const id = ctx.run(['patch-id', '--stable'], d.stdout);
  return id.stdout.split(' ')[0] || undefined;
}

/** Patch-id of one commit against its first parent (magit-patch-id analog). */
function patchId(ctx: GitContext, rev: string): string | undefined {
  return patchIdOfDiff(ctx, [rev, '--']);
}

/** Patch-id of a bare tree against parent rev. */
function patchIdTree(ctx: GitContext, tree: string, parent: string): string | undefined {
  return patchIdOfDiff(ctx, [parent, tree]);
}

function treesEqual(ctx: GitContext, a: string, b: string): boolean {
  const ta = ctx.run(['rev-parse', `${a}^{tree}`]).stdout.trim();
  const tb = ctx.run(['rev-parse', `${b}^{tree}`]).stdout.trim();
  return !!ta && ta === tb;
}

/**
 * Compute relations for a running interactive/non-interactive rebase.
 * Port of magit-sequence-insert-sequence (done half + stop classification).
 */
export function computeRebaseRelations(
  ctx: GitContext,
  opts: { interactive: boolean },
): RebaseSequenceInfo | undefined {
  const dir = opts.interactive ? 'rebase-merge' : 'rebase-apply';
  const root = ctx.repoRoot;
  const rebaseDir = gitMetadataPath(ctx, dir);
  if (!rebaseDir || !fs.existsSync(rebaseDir)) return undefined;
  const stopRaw = fileLine(ctx, `${dir}/stopped-sha`)
    ?? fileLine(ctx, `${dir}/original-commit`);
  const ontoRef = fileLine(ctx, `${dir}/onto`);
  const onto = ontoRef ? ctx.revParse(ontoRef) : ctx.revParse('HEAD');
  const head = ctx.revParse('HEAD')!;
  // original hash of the currently rewritten commit (last done-file entry)
  let origHash: string | undefined;
  try {
    const donePath = gitMetadataPath(ctx, `${dir}/done`);
    if (!donePath) throw new Error('missing rebase done file');
    const doneText = fs.readFileSync(donePath, 'utf8')
      .split('\n').filter(Boolean);
    for (let i = doneText.length - 1; i >= 0; i--) {
      const m = /^(?:pick|reword|edit|squash|fixup)\s+(\S+)/.exec(doneText[i]!);
      if (m) { origHash = ctx.revParse(m[1]); break; }
    }
  } catch { /* non-interactive */ }

  const entries = new Map<string, RelationEntry>();
  const logOut = ctx.run(['log', '--format=%H%x00%h%x00%s', ...(onto ? [`${onto}..HEAD`] : [])]).stdout;
  const done = logOut.split('\n').filter(Boolean).map(l => {
    const [hash, abbrev, subject] = l.split('\x00');
    return { hash: hash!, abbrev: abbrev!, subject: subject ?? '' };
  });

  // classify the stopped-at commit when it has no reincarnation yet
  let resolvedStop: string | undefined;
  if (stopRaw) {
    const stop = ctx.revParse(stopRaw);
    if (stop && !done.some(d => d.hash === stop)) {
      const id = patchId(ctx, stop);
      const match = id ? done.find(d => patchId(ctx, d.hash) === id) : undefined;
      if (match) {
        resolvedStop = match.hash; // its reincarnation lives on
      } else {
        let word: string;
        if (unmergedPresent(ctx)) word = 'join';
        else if (ctx.run(['status', '--porcelain']).stdout.trim() !== '') {
          // could still reach the same state by committing
          const stagedTree = ctx.run(['write-tree']).stdout.trim();
          const unstagedTree = worktreeTree(ctx);
          const goal = (stagedTree && treesEqualTree(ctx, stagedTree, stop))
            || (unstagedTree && treesEqualTree(ctx, unstagedTree, stop));
          const same = (stagedTree && id && patchIdTree(ctx, stagedTree, head) === id)
            || (unstagedTree && id && patchIdTree(ctx, unstagedTree, head) === id);
          word = goal ? 'goal' : same ? 'same' : 'work';
        } else if (done.some(d => treesEqual(ctx, d.hash, stop))) {
          word = 'poof'; // gone, but all changes still in effect
        } else {
          word = 'gone';
        }
        entries.set(stop, { word, face: word === 'join' || word === 'goal' || word === 'same' || word === 'work' ? 'part' : 'drop' });
      }
    } else if (stop) {
      resolvedStop = stop;
    }
  }

  for (const d of done) {
    if (resolvedStop && d.hash === resolvedStop) {
      // didn't die in the first place / reincarnation at HEAD
      const isStopWord = d.hash === head && origHash !== undefined
        && patchId(ctx, d.hash) === patchId(ctx, origHash);
      entries.set(d.hash, { word: isStopWord ? 'stop' : 'like', face: 'stop' });
    } else if (d.hash === head) {
      entries.set(d.hash, { word: 'done', face: 'head' });
    } else {
      entries.set(d.hash, { word: 'done', face: 'done' });
    }
  }
  return { entries, onto: onto ? { hash: onto } : undefined };
}

function treesEqualTree(ctx: GitContext, treeOid: string, rev: string): boolean {
  const rt = ctx.run(['rev-parse', `${rev}^{tree}`]).stdout.trim();
  return !!rt && rt === treeOid;
}

function unmergedPresent(ctx: GitContext): boolean {
  return ctx.run(['ls-files', '--unmerged']).stdout.trim() !== '';
}
