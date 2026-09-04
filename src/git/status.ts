// Port of edamagit src/commands/statusCommands.ts internalMagitStatus
import * as fs from 'fs';
import * as path from 'path';
import { gitRun } from './runner';
import * as TextUtils from './textUtils';
import { GitTextUtils } from './textUtils';
import {
  MagitRepository, MagitBranch, MagitChange, Ref, RefType, Stash,
  MagitRemote, Commit, ChangeStatus, MagitCommitList, MagitUpstreamRef,
  MagitAmState, ModuleInfo, WorktreeInfo
} from './models';

const maxCommitsAheadBehind = 50;

export async function getCommit(repoRoot: string, hash: string, executable = 'git'): Promise<Commit> {
  const { stdout } = await gitRun(repoRoot, ['show', '--no-patch', `--format=${GitTextUtils.logFormat()}`, hash], undefined, executable);
  return GitTextUtils.parseGitLog(stdout)[0];
}

async function getRefs(repoRoot: string, executable = 'git'): Promise<Ref[]> {
  const refs: Ref[] = [];
  const { stdout } = await gitRun(repoRoot, ['for-each-ref', '--format=%(refname)%00%(objectname)', '--sort=refname'], undefined, executable);
  stdout.replace(/\n$/, '').split('\n').filter(Boolean).forEach(line => {
    const [full, commit] = line.split('\x00');
    if (full.startsWith('refs/heads/')) refs.push({ name: full.slice(11), commit, type: RefType.Head });
    else if (full.startsWith('refs/remotes/')) {
      const name = full.slice(13);
      const slash = name.indexOf('/');
      refs.push({ name, commit, type: RefType.RemoteHead, remote: name.slice(0, slash) });
    } else if (full.startsWith('refs/tags/')) refs.push({ name: full.slice(10), commit, type: RefType.Tag });
  });
  return refs;
}

async function getStashes(repoRoot: string, executable = 'git'): Promise<Stash[]> {
  try {
    const { stdout } = await gitRun(repoRoot, ['stash', 'list', '--format=%gd%x1f%H%x1f%gs'], undefined, executable);
    return stdout.replace(/\n$/, '').split('\n').filter(Boolean).map(line => {
      const [refName, hash, message] = line.split('\x1f');
      return { index: parseInt(refName.replace(/\D/g, '')), hash, message };
    });
  } catch { return []; }
}

async function getLog(repoRoot: string, maxEntries = 256, executable = 'git'): Promise<Commit[]> {
  try {
    const { stdout } = await gitRun(repoRoot,
      ['log', `--max-count=${maxEntries}`, '--format=' + GitTextUtils.logFormat()], undefined, executable);
    return GitTextUtils.parseGitLog(stdout);
  } catch { return []; }
}

async function diffFile(repoRoot: string, args: string[], executable = 'git'): Promise<string | undefined> {
  try {
    const { stdout } = await gitRun(repoRoot, [...args], undefined, executable);
    return stdout;
  } catch { return undefined; }
}

function toMagitChange(root: string, file: string, status: ChangeStatus, diff?: string, oldFile?: string): MagitChange {
  return {
    file, status, diff, oldFile,
    hunks: diff ? GitTextUtils.diffToHunks(diff, path.join(root, file)) : undefined
  };
}

async function getCommitRange(repoRoot: string, from: string, to: string, maxResults: number, executable = 'git'): Promise<MagitCommitList> {
  let out: string;
  try {
    ({ stdout: out } = await gitRun(repoRoot, ['log', '--format=format:%H', `${from}..${to}`, '-n', String(maxResults + 1)], undefined, executable));
  } catch { return { commits: [], truncated: false }; }
  const hashes = out.trim() ? out.trim().split('\n') : [];
  return {
    commits: await Promise.all(hashes.slice(0, maxResults).map(h => getCommit(repoRoot, h, executable))),
    truncated: hashes.length > maxResults
  };
}

async function upstreamStatus(repoRoot: string, HEAD: MagitBranch, kind: 'upstream' | 'pushRemote', executable = 'git'): Promise<MagitUpstreamRef | undefined> {
  try {
    let remoteName: string | undefined;
    if (kind === 'upstream') remoteName = HEAD.upstream?.remote;
    else remoteName = await getConfig(repoRoot, `branch.${HEAD.name}.pushRemote`, executable)
      ?? (await getConfig(repoRoot, 'remote.pushDefault', executable));
    if (!remoteName || !HEAD.name) return undefined;
    const fullRef = `${remoteName}/${HEAD.name}`;
    const refs = await getRefs(repoRoot, executable);
    const refCommit = refs.find(r => r.type === RefType.RemoteHead && r.name === fullRef)?.commit;
    if (!refCommit) return undefined;
    const ahead = await getCommitRange(repoRoot, fullRef, HEAD.name!, maxCommitsAheadBehind, executable);
    const behind = await getCommitRange(repoRoot, HEAD.name!, fullRef, maxCommitsAheadBehind, executable);
    return { remote: remoteName, name: HEAD.name!, hash: refCommit, ahead, behind };
  } catch { return undefined; }
}

export async function getConfig(repoRoot: string, key: string, executable = 'git'): Promise<string | undefined> {
  try {
    const { stdout } = await gitRun(repoRoot, ['config', key], undefined, executable);
    return stdout.replace(/\n$/, '');
  } catch { return undefined; }
}

function readIfExists(file: string): string | undefined {
  try { return fs.readFileSync(file, 'utf8'); } catch { return undefined; }
}

/** Resolve repository metadata through Git so linked worktrees and submodules
 * use their actual gitdir instead of assuming `<worktree>/.git` is a folder. */
async function gitPath(root: string, name: string, executable = 'git'): Promise<string> {
  const { stdout } = await gitRun(root, ['rev-parse', '--git-path', name], undefined, executable);
  const resolved = stdout.trim();
  if (!resolved) throw new Error(`git returned no path for ${name}`);
  return path.isAbsolute(resolved) ? resolved : path.resolve(root, resolved);
}

async function mergingStatus(root: string, executable = 'git'): Promise<ReturnType<typeof Object> | undefined> {
  let mergeHeadPath: string;
  let mergeMsgPath: string;
  try {
    [mergeHeadPath, mergeMsgPath] = await Promise.all([
      gitPath(root, 'MERGE_HEAD', executable), gitPath(root, 'MERGE_MSG', executable),
    ]);
  } catch { return undefined; }
  const mergeHeadText = readIfExists(mergeHeadPath);
  const mergeMsgText = readIfExists(mergeMsgPath);
  if (mergeHeadText && mergeMsgText) {
    const parsed = GitTextUtils.parseMergeStatus(mergeHeadText, mergeMsgText);
    if (parsed) {
      const [mergeHeadCommit, mergingBranches] = parsed;
      let commits: Commit[] = [];
      try {
        const { stdout } = await gitRun(root, ['rev-list', `HEAD..${mergeHeadCommit}`], undefined, executable);
        commits = (await Promise.all(stdout.replace(/\n$/, '').split('\n').filter(Boolean).map(c => getCommit(root, c, executable))));
      } catch { }
      return { mergingBranches, commits };
    }
  }
  return undefined;
}

async function rebasingStatus(root: string, executable = 'git'): Promise<any> {
  let rebaseApply: string;
  let rebaseMerge: string;
  try {
    [rebaseApply, rebaseMerge] = await Promise.all([
      gitPath(root, 'rebase-apply', executable), gitPath(root, 'rebase-merge', executable),
    ]);
  } catch { return undefined; }
  // an `applying` marker means git am, not a rebase (magit distinguishes too)
  if (fs.existsSync(path.join(rebaseApply, 'applying'))) return undefined;
  let dir: string | undefined;
  let interactive = false;
  if (fs.existsSync(rebaseApply) && fs.statSync(rebaseApply).isDirectory()) dir = rebaseApply;
  else if (fs.existsSync(rebaseMerge)) { dir = rebaseMerge; interactive = true; }
  if (!dir) return undefined;
  const origHead = readIfExists(path.join(dir, 'orig-head'))?.trim();
  let target = readIfExists(path.join(dir, 'head-name'))?.replace('refs/heads/', '').trim();
  let onto = readIfExists(path.join(dir, 'onto'))?.trim();
  // rebase-apply style fallback
  if (!onto) onto = readIfExists(path.join(rebaseApply, 'onto'))?.trim();
  const doneCommits: Commit[] = [];
  const todoCommits: Commit[] = [];
  if (interactive) {
    const todoText = readIfExists(path.join(rebaseMerge, 'git-rebase-todo'));
    todoCommits.push(...GitTextUtils.parseSequencerTodo(todoText));
    const doneText = readIfExists(path.join(rebaseMerge, 'done'));
    doneCommits.push(...GitTextUtils.parseSequencerTodo(doneText));
  } else if (dir === rebaseApply) {
    // non-interactive rebase: last = next patch number
    const last = parseInt(readIfExists(path.join(rebaseApply, 'last')) ?? '0');
    for (let i = 1; i <= last; i++) {
      const msg = readIfExists(path.join(rebaseApply, String(i).padStart(4, '0')));
      if (!msg) continue;
      const subjectMatch = /Subject: \[PATCH[^\]]*\]\s*(.*)/.exec(msg);
      doneCommits.push({ hash: '', message: subjectMatch?.[1] ?? '', parents: [] });
    }
  }
  return {
    target: target ?? '',
    onto: onto ?? '',
    origHead: origHead ?? '',
    interactive,
    done: doneCommits.filter(c => c.hash || c.message),
    todo: todoCommits
  };
}

async function sequencerStatus(root: string, kind: 'cherry' | 'revert', executable = 'git'): Promise<any> {
  let seqDir: string;
  try { seqDir = await gitPath(root, 'sequencer', executable); } catch { return undefined; }
  const todoText = readIfExists(path.join(seqDir, 'todo'));
  const headText = readIfExists(path.join(seqDir, 'head'));
  if (!todoText && !headText) return undefined;
  let commits: Commit[] = [];
  try {
    if (headText) {
      const hashes = (await gitRun(root, ['rev-list', `${headText.trim()}..HEAD`], undefined, executable)).stdout;
      commits = await Promise.all(hashes.split('\n').filter(Boolean).map(h => getCommit(root, h, executable)));
    }
  } catch { }
  return { commits };
}

async function amStatus(root: string, executable = 'git'): Promise<MagitAmState | undefined> {
  let rebaseApply: string;
  try { rebaseApply = await gitPath(root, 'rebase-apply', executable); } catch { return undefined; }
  if (!fs.existsSync(path.join(rebaseApply, 'applying'))) return undefined;
  const last = parseInt(readIfExists(path.join(rebaseApply, 'last')) ?? '0');
  const next = parseInt(readIfExists(path.join(rebaseApply, 'next')) ?? '1');
  return { total: Number.isFinite(last) ? last : undefined, done: Math.max(0, next - 1) };
}

async function bisectingStatus(root: string, executable = 'git'): Promise<any> {
  let bisectLogPath: string;
  let bisectTermsPath: string;
  try {
    [bisectLogPath, bisectTermsPath] = await Promise.all([
      gitPath(root, 'BISECT_LOG', executable), gitPath(root, 'BISECT_TERMS', executable),
    ]);
  } catch { return undefined; }
  const bisectLog = readIfExists(bisectLogPath);
  if (!bisectLog) return undefined;
  const termsFile = readIfExists(bisectTermsPath);
  let goodTerm = 'good', badTerm = 'bad';
  const termsM = /^git bisect (good|bad)-terms (\S+) (\S+)|^(\S+) (\S+)$/.exec(termsFile ?? '');
  void termsM;
  if (termsFile) {
    // BISECT_TERMS contains two lines: bad-term then good-term
    const parts = termsFile.split('\n').map(s => s.trim()).filter(Boolean);
    if (parts.length >= 2) { badTerm = parts[0]!; goodTerm = parts[1]!; }
  }
  let bad: string | undefined, firstBad: string | undefined, firstBadSubject: string | undefined;
  const goods: string[] = [];
  const logLines: string[] = [];
  for (const line of bisectLog.split('\n')) {
    logLines.push(line);
    const badStart = new RegExp(`^git bisect ${badTerm} (\\S+)`).exec(line)
      ?? /^# bad:\s*\[(.*)\]/.exec(line);
    const goodStart = new RegExp(`^git bisect ${goodTerm}(?: (\\S+))?`).exec(line);
    const firstBadM = /^# first bad commit: \[([0-9a-f]+)\]\s*(.*)$/.exec(line);
    if (badStart) bad = badStart[1];
    if (goodStart && goodStart[1]) goods.push(goodStart[1]);
    else if (/^# good:\s*\[(.*)\]/.exec(line)) goods.push(/^# good:\s*\[(.*)\]/.exec(line)![1]!);
    if (firstBadM) { firstBad = firstBadM[1]; firstBadSubject = firstBadM[2]; }
  }
  let remaining: number | undefined;
  const badTip = lastMarked(logLines, badTerm);
  const goodTip = [...goods].pop();
  if (badTip && goodTip) {
    try {
      const r = await gitRun(root, ['rev-list', '--count', `${goodTip}..${badTip}`], undefined, executable);
      remaining = parseInt(r.stdout.trim()) || 0;
    } catch { /* keep undefined */ }
  }
  return {
    bad, good: goodTip, terms: { good: goodTerm, bad: badTerm },
    logLines, firstBad, firstBadSubject, remaining,
  };
}

/** Last sha marked with the given term in BISECT_LOG. */
function lastMarked(logLines: string[], term: string): string | undefined {
  for (let i = logLines.length - 1; i >= 0; i--) {
    const m = new RegExp(`^git bisect ${term} ([0-9a-f]{7,40})`).exec(logLines[i]!);
    if (m) return m[1];
  }
  return undefined;
}

async function moduleInfos(root: string, executable = 'git'): Promise<ModuleInfo[]> {
  const modulesFile = path.join(root, '.gitmodules');
  if (!fs.existsSync(modulesFile)) return [];
  const text = fs.readFileSync(modulesFile, 'utf8');
  const infos: ModuleInfo[] = [];
  const sectionRe = /\[submodule "([^"]+)"\]([^\[]*)/g;
  let m: RegExpExecArray | null;
  while ((m = sectionRe.exec(text))) {
    const name = m[1]!;
    const body = m[2] ?? '';
    const pathM = /^\s*path\s*=\s*(.+)$/m.exec(body);
    const p = pathM?.[1]?.trim();
    if (!p) continue;
    let branch: string | undefined;
    let describe: string | undefined;
    try {
      branch = (await gitRun(root, ['-C', p, 'branch', '--show-current'], undefined, executable)).stdout.trim() || undefined;
    } catch { /* missing checkout */ }
    try {
      describe = (await gitRun(root, ['-C', p, 'describe', '--always', '--dirty'], undefined, executable)).stdout.trim() || undefined;
    } catch { /* keep undefined */ }
    infos.push({ name, path: p, branch, describe });
  }
  return infos;
}

export interface StatusOptions {
  /** magit-status-show-untracked-files ↔ git var (--untracked-files=X). */
  untrackedFiles?: 'no' | 'normal' | 'all';
  /** Git executable override used by foreign/linked worktree status probes. */
  executable?: string;
}

export async function internalMagitStatus(root: string, opts: StatusOptions = {}): Promise<MagitRepository> {
  const executable = opts.executable ?? 'git';
  // porcelain v2 gives index/worktree/merge/untracked states at once
  const statusArgs = ['status', '--porcelain=v2', '--branch'];
  statusArgs.push(`--untracked-files=${opts.untrackedFiles ?? 'all'}`);
  const { stdout: statusOut } = await gitRun(root, statusArgs, undefined, executable);

  const repo: MagitRepository = {
    root,
    repositoryName: path.basename(path.resolve(root)),
    workingTreeChanges: [],
    indexChanges: [],
    mergeChanges: [],
    untrackedFiles: [],
    unpushedCommits: [],
    unpulledCommits: [],
    stashes: [],
    log: [],
    branches: [],
    remotes: [],
    tags: [],
    refs: [],
    submodules: [],
    detached: false
  };

  let branchName: string | undefined;
  let upstreamName: string | undefined;
  let ahead = 0, behind = 0;
  let abHash: string | undefined;

  const wtFiles: Array<{ file: string, status: ChangeStatus, orig?: string }> = [];
  const idxFiles: Array<{ file: string, status: ChangeStatus, orig?: string }> = [];

  for (const line of statusOut.split('\n')) {
    if (line.startsWith('# branch.head ')) {
      const h = line.slice('# branch.head '.length);
      branchName = h === '(detached)' ? undefined : h;
      repo.detached = h === '(detached)';
    } else if (line.startsWith('# branch.upstream ')) upstreamName = line.slice('# branch.upstream '.length);
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) { ahead = parseInt(m[1]); behind = parseInt(m[2]); }
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const fields = line.split(' ');
      const xy = fields[1];
      const fileFieldIdx = line.startsWith('2 ') ? 9 : 8;
      const rest = line.split(' ').slice(fileFieldIdx).join(' ');
      let file = rest, orig: string | undefined;
      const renameSplit = rest.split('\t');
      if (renameSplit.length > 1) { orig = renameSplit[0]; file = renameSplit[1]; }
      const x = xy[0], y = xy[1];
      const st = (c: string) => (c === '.' ? undefined : c as ChangeStatus);
      const xst = st(x), yst = st(y);
      if (y === 'U' || x === 'U' || x === 'A' && y === 'A' || x === 'D' && y === 'D') {
        repo.mergeChanges.push(toMagitChange(root, file, ChangeStatus.Unmerged, undefined, orig));
      } else {
        if (yst) wtFiles.push({ file, status: yst, orig });
        if (xst) idxFiles.push({ file, status: xst, orig });
      }
      abHash = undefined;
    } else if (line.startsWith('u ')) {
      // u XY sub m1 m2 m3 mW h1 h2 h3 <path>
      const parts = line.split(' ');
      const file = parts.slice(10).join(' ');
      repo.mergeChanges.push(toMagitChange(root, file, ChangeStatus.Unmerged));
    } else if (line.startsWith('? ')) {
      repo.untrackedFiles.push({ file: line.slice(2), status: ChangeStatus.Untracked });
    }
  }

  void abHash;

  // diffs per file
  await Promise.all(wtFiles.map(async f => {
    const diff = f.status === ChangeStatus.Untracked
      ? undefined
      : await diffFile(root, ['diff', '--no-color', '--unified=3', '--', f.file], executable);
    repo.workingTreeChanges.push(toMagitChange(root, f.file, f.status, diff, f.orig));
  }));
  await Promise.all(idxFiles.map(async f => {
    const diff = await diffFile(root, ['diff', '--cached', '--no-color', '--', f.file], executable);
    repo.indexChanges.push(toMagitChange(root, f.file, f.status, diff, f.orig));
  }));

  // HEAD details
  repo.refs = await getRefs(root, executable);
  repo.branches = repo.refs.filter(r => r.type === RefType.Head);
  repo.tags = repo.refs.filter(r => r.type === RefType.Tag);

  const headRef = branchName ? repo.branches.find(b => b.name === branchName) : undefined;
  const headCommit = headRef?.commit ?? (await safeRevParse(root, 'HEAD', executable));

  if (branchName) {
    const HEAD: MagitBranch = { name: branchName, type: RefType.Head, commit: headCommit, ahead, behind };
    try { HEAD.commitDetails = await getCommit(root, headCommit!, executable); } catch { }
    if (upstreamName) {
      const slash = upstreamName.indexOf('/');
      HEAD.upstream = {
        remote: upstreamName.slice(0, slash),
        name: upstreamName.slice(slash + 1),
        rebase: (await getConfig(root, `branch.${branchName}.rebase`, executable)) === 'true'
      };
      const upCommit = repo.refs.find(r => r.type === RefType.RemoteHead && r.name === upstreamName)?.commit;
      if (upCommit) HEAD.upstream.hash = upCommit;
    }
    HEAD.tag = repo.tags.find(t => t.commit === headCommit);
    repo.HEAD = HEAD;

    // fetch ahead/behind commit lists in parallel-ish
    const tasks: Promise<void>[] = [];
    if (HEAD.upstream && (ahead > 0)) {
      tasks.push(getCommitRange(root, `${upstreamName}`, branchName, maxCommitsAheadBehind, executable)
        .then(l => { repo.unpushedCommits = l.commits; if (HEAD.upstream) HEAD.upstream.ahead = l; }));
    }
    if (HEAD.upstream && (behind > 0)) {
      tasks.push(getCommitRange(root, branchName, `${upstreamName}`, maxCommitsAheadBehind, executable)
        .then(l => { repo.untrackedFiles; repo.unpulledCommits = l.commits; if (HEAD.upstream) HEAD.upstream.behind = l; }));
    }
    await Promise.all(tasks);
    HEAD.pushRemote = await upstreamStatus(root, HEAD, 'pushRemote', executable);
  }

  repo.headCommit = headCommit;

  repo.stashes = await getStashes(root, executable);
  repo.log = headCommit ? await getLog(root, 256, executable) : [];
  repo.mergingState = await mergingStatus(root, executable);
  repo.rebasingState = await rebasingStatus(root, executable);
  repo.amState = await amStatus(root, executable);
  if (!repo.rebasingState && !repo.amState) {
    // sequencer dirs only matter when no rebase/am is running
    repo.cherryPickingState = await sequencerStatus(root, 'cherry', executable);
    repo.revertingState = await sequencerStatus(root, 'revert', executable);
  }
  repo.bisectState = await bisectingStatus(root, executable);
  repo.modules = await moduleInfos(root, executable);

  // worktrees (magit-insert-worktrees analog; hook inserts only when >1)
  try {
    const wt = await gitRun(root, ['worktree', 'list', '--porcelain'], undefined, executable);
    const infos: WorktreeInfo[] = [];
    let cur: WorktreeInfo | undefined;
    for (const line of wt.stdout.split('\n')) {
      if (line.startsWith('worktree ')) {
        if (cur) infos.push(cur);
        cur = { path: line.slice('worktree '.length), detached: false };
      } else if (line.startsWith('branch ') && cur) {
        cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
      } else if (line === 'detached' && cur) {
        cur.detached = true;
      }
    }
    if (cur) infos.push(cur);
    if (infos.length > 1) repo.worktrees = infos;
  } catch { /* keep undefined */ }

  // cherry markers for the status log sections (patch-id equivalence)
  if (repo.HEAD?.upstream && repo.unpushedCommits.length > 0) {
    try {
      const { stdout } = await gitRun(root, ['cherry', '-v', `${upstreamName}`, branchName!], undefined, executable);
      const markers: Record<string, '+' | '-'> = {};
      for (const line of stdout.split('\n').filter(Boolean)) {
        const marker = line.startsWith('+') ? '+' : '-';
        const hash = line.slice(1, 42).trim();
        if (hash) markers[hash] = marker;
      }
      repo.cherryMarkers = markers;
    } catch { /* keep undefined */ }
  }

  // remotes
  try {
    const { stdout: remotesOut } = await gitRun(root, ['remote', '-v'], undefined, executable);
    const seen = new Map<string, MagitRemote>();
    remotesOut.split('\n').filter(Boolean).forEach(line => {
      const [name, urlAndKind] = line.split('\t');
      const [url, kind] = urlAndKind.split(' ');
      let r = seen.get(name);
      if (!r) { r = { name, branches: [] }; seen.set(name, r); }
      if (kind?.startsWith('(fetch')) r.url = url;
      if (kind?.startsWith('(push')) r.pushUrl = url;
    });
    const remoteBranches = repo.refs.filter(r => r.type === RefType.RemoteHead);
    for (const r of seen.values()) {
      r.branches = remoteBranches.filter(rb => rb.remote === r.name && rb.name !== r.name + '/HEAD');
    }
    repo.remotes = [...seen.values()];
    repo.remoteName = repo.HEAD?.upstream?.remote ?? repo.remotes[0]?.name;
  } catch { }

  repo.userName = await getConfig(root, 'user.name', executable);

  // submodules
  const modulesFile = path.join(root, '.gitmodules');
  if (fs.existsSync(modulesFile)) {
    const text = fs.readFileSync(modulesFile, 'utf8');
    const matches = text.matchAll(/\[submodule "([^"]+)"\]/g);
    for (const m of matches) repo.submodules.push(m[1]);
  }

  return repo;
}

async function safeRevParse(root: string, rev: string, executable = 'git'): Promise<string | undefined> {
  try {
    const { stdout } = await gitRun(root, ['rev-parse', rev], undefined, executable);
    return stdout.trim();
  } catch { return undefined; }
}
