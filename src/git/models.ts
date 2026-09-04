// Models ported from edamagit src/models/*
export interface Commit {
  hash: string;
  message: string; // subject line
  parents: string[];
  authorName?: string;
  authorEmail?: string;
  authorDate?: string;
  body?: string;
}

export interface Ref {
  name: string;
  commit?: string;
  type: RefType;
  remote?: string;
}

export enum RefType { Head = 0, RemoteHead = 1, Tag = 2 }

export interface MagitChangeHunk {
  diff: string;
  diffHeader: string;
  file: string;
}

export interface MagitChange {
  file: string; // relative path
  oldFile?: string; // for renames
  status: ChangeStatus;
  hunks?: MagitChangeHunk[];
  diff?: string;
  unmerged?: boolean;
}

export enum ChangeStatus {
  Modified = 'M',
  Added = 'A',
  Deleted = 'D',
  Renamed = 'R',
  Copied = 'C',
  Untracked = '?',
  Unmerged = 'U',
  TypeChanged = 'T'
}

export interface MagitUpstreamRef {
  remote: string;
  name: string;
  hash?: string;
  commit?: string;
  ahead?: MagitCommitList;
  behind?: MagitCommitList;
  rebase?: boolean;
}

export interface MagitCommitList {
  commits: Commit[];
  truncated: boolean;
}

export interface MagitBranch extends Ref {
  commitDetails?: Commit;
  upstream?: MagitUpstreamRef;
  pushRemote?: MagitUpstreamRef;
  tag?: Ref;
  ahead?: number;
  behind?: number;
}

export interface Stash {
  index: number;
  hash: string;
  message: string;
}

export interface MagitRemote {
  name: string;
  url?: string;
  pushUrl?: string;
  branches: Ref[];
}

export interface MagitMergingState {
  mergingBranches: string[];
  commits: Commit[];
}

export interface MagitRebasingState {
  target: string;
  onto: string;
  done: Commit[];
  todo: Commit[];
  origHead: string;
  interactive: boolean;
}

export interface MagitCherryPickingState { commits: Commit[] }
export interface MagitRevertingState { commits: Commit[] }

export interface MagitBisectState {
  bad?: string;
  good?: string;
  log?: Commit[];
  /** Bisect terms (BISECT_TERMS; defaults good/bad). */
  terms?: { good: string; bad: string };
  /** Raw BISECT_LOG lines (drives the Bisect Log section). */
  logLines?: string[];
  firstBad?: string;
  firstBadSubject?: string;
  /** Commits left to test between the current good..bad tips. */
  remaining?: number;
}

export interface MagitAmState {
  total?: number;
  done?: number;
}

export interface ModuleInfo {
  name: string;
  path: string;
  branch?: string;
  describe?: string;
}

/** Worktree row for the status hook (magit-insert-worktrees analog). */
export interface WorktreeInfo {
  path: string;
  branch?: string;
  detached: boolean;
}

export interface MagitRepository {
  root: string;
  headCommit?: string;
  /** Optional status diagnostics/header values collected by the status probe. */
  statusError?: string;
  repositoryName?: string;
  remoteName?: string;
  userName?: string;
  HEAD?: MagitBranch;
  workingTreeChanges: MagitChange[];
  indexChanges: MagitChange[];
  mergeChanges: MagitChange[];
  untrackedFiles: MagitChange[];
  unpushedCommits: Commit[];
  unpulledCommits: Commit[];
  stashes: Stash[];
  log: Commit[];
  rebasingState?: MagitRebasingState;
  amState?: MagitAmState;
  modules?: ModuleInfo[];
  /** Present when more than one worktree exists (hook inserts only then). */
  worktrees?: WorktreeInfo[];
  /** hash -> cherry marker ('+' unmatched / '-' patch-id equivalent). */
  cherryMarkers?: Record<string, '+' | '-'>;
  mergingState?: MagitMergingState;
  cherryPickingState?: MagitCherryPickingState;
  revertingState?: MagitRevertingState;
  bisectState?: MagitBisectState;
  branches: Ref[];
  remotes: MagitRemote[];
  tags: Ref[];
  refs: Ref[];
  submodules: string[];
  detached: boolean;
  rebaseInProgress?: boolean;
  mergeInProgress?: boolean;
}
