// Complete transient menu map, 1:1 port of magit's dispatch + submenus
// (extracted from magit lisp/*.el transient-define-prefix forms).
// Levels follow .scratch/magit-kickoff/research/transient-levels.md: default
// visibility is level <= 4; expert suffixes carry their declared 5–7 levels
// and level-0 rows stay invisible ([MAP:transient] v1 omissions).
import { Menu } from './engine';

export interface TransientEnv {
  currentBranch?: string;
  currentRemote?: string;
  mergeInProgress: boolean;
  rebaseInProgress: boolean;
  sequencerInProgress: boolean;
  amInProgress: boolean;
  bisectInProgress: boolean;
  /** magit-pull-or-fetch opt-in merged popup. */
  pullOrFetch: boolean;
  /** Notes merge in progress (.git/NOTES_MERGE_WORKTREE) swaps T groups. */
  notesMerging: boolean;
  /** Wip mode state gates the log popup's Wiplog group [MAP:wip]. */
  wipMode: boolean;
  /** Sparse-checkout enabled state gates the > prefix groups. */
  sparseEnabled: boolean;
}

const m = (name: string, title: string, groups: Menu['groups'], extra?: Partial<Menu>): Menu =>
  ({ name, title, groups, ...extra });

export function buildDispatch(env: TransientEnv): Record<string, Menu> {
  const menus: Record<string, Menu> = {};
  const ifBranch = env.currentBranch !== undefined;
  const ifRemote = env.currentRemote !== undefined;

  // ---- top-level dispatch (? key) — mirrors magit-dispatch ----
  menus['dispatch'] = m('dispatch', 'Transient and dwim commands', [
    {
      columns: 2,
      when: () => true,
      bindings: [
        { kind: 'submenu', key: 'A', description: 'Apply (cherry-pick)', menu: 'cherry-pick' },
        { kind: 'submenu', key: 'b', description: 'Branching', menu: 'branch' },
        { kind: 'submenu', key: 'B', description: 'Bisecting', menu: 'bisect' },
        { kind: 'submenu', key: 'c', description: 'Committing', menu: 'commit' },
        { kind: 'command', key: 'C', description: 'Clone', command: 'clone' },
        { kind: 'submenu', key: 'd', description: 'Diffing', menu: 'diff' },
        { kind: 'submenu', key: 'D', description: 'Diff (change)', menu: 'diff-refresh' },
        { kind: 'submenu', key: 'E', description: 'Ediffing', menu: 'ediff' },
        { kind: 'submenu', key: 'f', description: 'Fetching', menu: 'fetch', when: () => !env.pullOrFetch },
        { kind: 'submenu', key: 'C-f', description: 'File commands', menu: 'file-dispatch' },
        { kind: 'submenu', key: 'F', description: env.pullOrFetch ? 'Pull and fetch' : 'Pulling', menu: 'pull' },
        { kind: 'command', key: 'g', description: 'Refresh current buffer', command: 'refresh' },
        { kind: 'command', key: 'G', description: 'Refresh all buffers', command: 'refresh-all' },
        { kind: 'submenu', key: 'i', description: 'Ignore', menu: 'ignore' },
        { kind: 'command', key: 'I', description: 'Init', command: 'init' },
        { kind: 'command', key: 'J', description: 'Display buffer', command: 'display-repository-buffer' },
        { kind: 'submenu', key: 'l', description: 'Logging', menu: 'log' },
        { kind: 'submenu', key: 'L', description: 'Log (change)', menu: 'log-refresh' },
        { kind: 'submenu', key: 'm', description: 'Merging', menu: 'merge' },
        { kind: 'submenu', key: 'M', description: 'Remoting', menu: 'remote' },
        { kind: 'submenu', key: 'o', description: 'Submodules', menu: 'submodule' },
        { kind: 'submenu', key: 'O', description: 'Subtrees', menu: 'subtree' },
        { kind: 'submenu', key: 'P', description: 'Pushing', menu: 'push' },
        // Port-added binding (upstream is M-x only; decision recorded in the
        // issue 16 addendum) — bundle has no key anywhere in 4.7.0 lisp.
        { kind: 'submenu', key: 'R', description: 'Bundle', menu: 'bundle' },
        { kind: 'submenu', key: 'r', description: 'Rebasing', menu: 'rebase' },
        { kind: 'submenu', key: 't', description: 'Tagging', menu: 'tag' },
        { kind: 'submenu', key: 'T', description: 'Notes', menu: 'notes' },
        { kind: 'submenu', key: 'V', description: 'Reverting', menu: 'revert' },
        { kind: 'submenu', key: 'w', description: 'Apply patches (am)', menu: 'am' },
        { kind: 'submenu', key: 'W', description: 'Format patches', menu: 'patch' },
        { kind: 'submenu', key: 'X', description: 'Resetting', menu: 'reset' },
        { kind: 'submenu', key: 'y', description: 'Show Refs', menu: 'show-refs' },
        { kind: 'command', key: 'Y', description: 'Cherries', command: 'cherries' },
        { kind: 'submenu', key: 'z', description: 'Stashing', menu: 'stash' },
        { kind: 'submenu', key: 'Z', description: 'Worktrees', menu: 'worktree' },
        { kind: 'submenu', key: '!', description: 'Run', menu: 'run' },
      ],
    },
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 's', description: 'Stage', command: 'stage' },
        { kind: 'command', key: 'S', description: 'Stage all', command: 'stage-all' },
        { kind: 'command', key: 'u', description: 'Unstage', command: 'unstage' },
        { kind: 'command', key: 'U', description: 'Unstage all', command: 'unstage-all' },
        { kind: 'command', key: 'a', description: 'Apply', command: 'apply' },
        { kind: 'command', key: 'v', description: 'Reverse', command: 'reverse' },
        { kind: 'command', key: 'k', description: 'Discard', command: 'discard' },
        { kind: 'command', key: 'x', description: 'Reset quickly', command: 'reset-quickly' },
        { kind: 'command', key: 'q', description: 'Bury / quit buffer', command: 'quit' },
      ],
    },
  ]);

  menus['file-dispatch'] = m('file-dispatch', 'File commands', [
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 's', description: 'Stage file', command: 'file-stage' },
        { kind: 'command', key: 'u', description: 'Unstage file', command: 'file-unstage' },
        { kind: 'command', key: 'k', description: 'Discard/delete file', command: 'file-discard' },
        { kind: 'command', key: 'd', description: 'Diff file', command: 'file-diff' },
        { kind: 'command', key: 'l', description: 'Log file', command: 'file-log' },
        { kind: 'command', key: 'b', description: 'Blame file', command: 'file-blame' },
        { kind: 'submenu', key: 'B', description: 'Blame options', menu: 'blame' },
        { kind: 'command', key: 'c', description: 'Checkout file', command: 'file-checkout' },
      ],
    },
  ]);

  menus['blame'] = m('blame', 'Blaming', [
    {
      columns: 2,
      title: 'Arguments',
      bindings: [
        { kind: 'argument', key: '-w', description: 'Ignore whitespace', arg: '-w' },
        { kind: 'argument', key: '-r', description: 'Show root commits', arg: '--root' },
        { kind: 'argument', key: '-P', description: 'First parent only', arg: '--first-parent' },
        { kind: 'argument', key: '-M', description: 'Detect moved lines', arg: '-M' },
        { kind: 'argument', key: '-C', description: 'Detect copied lines', arg: '-C' },
      ],
    },
    {
      columns: 2,
      title: 'Actions',
      bindings: [
        { kind: 'command', key: 'b', description: 'Addition', command: 'blame-addition' },
        { kind: 'command', key: 'r', description: 'Removal', command: 'blame-removal' },
        { kind: 'command', key: 'f', description: 'Reverse', command: 'blame-reverse' },
        { kind: 'command', key: 'e', description: 'Echo', command: 'blame-echo' },
        { kind: 'command', key: 'q', description: 'Quit blame', command: 'blame-quit' },
      ],
    },
  ]);

  // ---- b: branch — magit-branch ----
  menus['branch'] = m('branch', 'Head branches', [
    {
      columns: 1,
      title: 'Variables',
      when: () => ifBranch,
      bindings: [
        { kind: 'command', key: 'd', description: 'description', command: 'branch-edit-description' },
        { kind: 'command', key: 'u', description: 'upstream (merge/remote)', command: 'branch-set-upstream' },
        { kind: 'command', key: 'R', description: 'pull.rebase', command: 'branch-toggle-rebase', when: () => ifBranch },
        { kind: 'command', key: 'P', description: 'remote.pushDefault', command: 'branch-set-pushdefault', when: () => ifBranch },
        { kind: 'command', key: 'B', description: 'Update default branch', command: 'branch-update-default', when: () => env.currentRemote !== undefined },
      ],
    },
    {
      columns: 1,
      title: 'Actions',
      bindings: [
        { kind: 'command', key: 'b', description: 'Checkout branch/revision', command: 'branch-checkout' },
        { kind: 'command', key: 'l', description: 'Checkout local branch', command: 'branch-checkout-local' },
        { kind: 'command', key: 'c', description: 'Checkout new branch', command: 'branch-create-checkout' },
        { kind: 'command', key: 'n', description: 'Create new branch', command: 'branch-create' },
        { kind: 'command', key: 's', description: 'Create new spin-off branch', command: 'branch-spinoff' },
        { kind: 'command', key: 'S', description: 'Create new spin-out branch', command: 'branch-spinout' },
        { kind: 'submenu', key: 'C', description: 'Configure', menu: 'branch-config-vars' },
        { kind: 'command', key: 'm', description: 'Rename branch', command: 'branch-rename' },
        { kind: 'command', key: 'x', description: 'Reset branch to revision', command: 'branch-reset' },
        { kind: 'command', key: 'k', description: 'Delete branch', command: 'branch-delete' },
        { kind: 'command', key: 'U', description: 'Unset upstream', command: 'branch-unset-upstream' },
        // leveled-in-lisp suffixes surfaced at the default level (M3 ruling):
        // o=orphan checkout, r=checkout remote ref, w/W=worktree, h/H=shelve
        { kind: 'command', key: 'o', description: 'Checkout orphan branch', command: 'branch-orphan' },
        { kind: 'command', key: 'O', description: 'Checkout or create branch (dwim)', command: 'branch-or-checkout' },
        { kind: 'command', key: 'r', description: 'Checkout remote ref (fetch + FETCH_HEAD)', command: 'branch-checkout-remote' },
        { kind: 'submenu', key: 'w', description: 'Worktree', menu: 'worktree' },
        { kind: 'command', key: 'W', description: 'Create worktree branch', command: 'worktree-branch' },
        { kind: 'command', key: 'h', description: 'Shelve branch', command: 'branch-shelve' },
        { kind: 'command', key: 'H', description: 'Unshelve branch', command: 'branch-unshelve' },
      ],
    },
  ]);

  // ---- B: bisect — magit-bisect ----
  const bisectRunning = () => env.bisectInProgress;
  menus['bisect'] = m('bisect', 'Bisecting', [
    {
      columns: 2,
      when: () => !bisectRunning(),
      bindings: [
        { kind: 'command', key: 'b', description: 'Bad', command: 'bisect-bad' },
        { kind: 'command', key: 'g', description: 'Good', command: 'bisect-good' },
        { kind: 'command', key: 'k', description: 'Skip', command: 'bisect-skip' },
        { kind: 'command', key: 'm', description: 'Mark', command: 'bisect-mark', level: 6 },
        { kind: 'command', key: 'r', description: 'Reset', command: 'bisect-reset' },
        { kind: 'command', key: 'S', description: 'Start', command: 'bisect-start' },
        { kind: 'command', key: 'l', description: 'Log', command: 'bisect-log' },
      ],
    },
    {
      columns: 2,
      when: () => bisectRunning(),
      bindings: [
        { kind: 'command', key: 'b', description: 'Bad', command: 'bisect-bad' },
        { kind: 'command', key: 'g', description: 'Good', command: 'bisect-good' },
        { kind: 'command', key: 'k', description: 'Skip', command: 'bisect-skip' },
        { kind: 'command', key: 'r', description: 'Reset', command: 'bisect-reset' },
        { kind: 'command', key: 'l', description: 'Log', command: 'bisect-log' },
      ],
    },
  ]);

  // ---- c: commit — magit-commit ----
  // [lisp magit-commit.el]: -v ships pre-enabled (:value); c A=alter,
  // c n=augment, c W=revise; F/S are instant fixup/squash.
  menus['commit'] = m('commit', 'Head => index', [
    {
      columns: 2,
      bindings: [
        { kind: 'argument', key: '-a', description: 'Stage all modified and deleted', arg: '--all' },
        { kind: 'argument', key: '-e', description: 'Allow empty', arg: '--allow-empty' },
        { kind: 'argument', key: '-v', description: 'Show diff of what is committed', arg: '--verbose', on: true },
        { kind: 'argument', key: '-n', description: 'No verify (bypass hooks)', arg: '--no-verify' },
        { kind: 'argument', key: '-R', description: 'Claim authorship and reset author date', arg: '--reset-author' },
        { kind: 'option', key: '-A', description: 'Author', arg: '--author=' },
        { kind: 'option', key: '-D', description: 'Date', arg: '--date=' },
        { kind: 'argument', key: '-s', description: 'Add Signed-off-by line', arg: '--signoff' },
        { kind: 'option', key: '-S', description: 'Sign using gpg', arg: '--gpg-sign=' },
        { kind: 'option', key: '-C', description: 'Reuse message from commit', arg: '--reuse-message=' },
        { kind: 'command', key: 'c', description: 'Commit', command: 'commit-create' },
        { kind: 'command', key: 'a', description: 'Amend', command: 'commit-amend' },
        { kind: 'command', key: 'e', description: 'Extend', command: 'commit-extend' },
        { kind: 'command', key: 'w', description: 'Reword', command: 'commit-reword' },
        { kind: 'command', key: 'f', description: 'Fixup', command: 'commit-fixup' },
        { kind: 'command', key: 'F', description: 'Instant fixup', command: 'commit-instant-fixup' },
        { kind: 'command', key: 's', description: 'Squash', command: 'commit-squash' },
        { kind: 'command', key: 'S', description: 'Instant squash', command: 'commit-instant-squash' },
        { kind: 'command', key: 'A', description: 'Alter', command: 'commit-alter' },
        { kind: 'command', key: 'n', description: 'Augment', command: 'commit-augment' },
        { kind: 'command', key: 'W', description: 'Revise', command: 'commit-revise' },
      ],
    },
  ]);

  // ---- C: clone — magit-clone ----
  menus['clone'] = m('clone', 'Clone repository', [
    {
      columns: 2,
      bindings: [
        { kind: 'option', key: '-o', description: 'Origin name', arg: '--origin=' },
        { kind: 'option', key: '-b', description: 'Checkout branch', arg: '--branch=' },
        { kind: 'option', key: '-c', description: 'Clone config', arg: '--config=' },
        { kind: 'argument', key: '-r', description: 'Recurse submodules', arg: '--recurse-submodules' },
        { kind: 'argument', key: '-T', description: 'No tags', arg: '--no-tags' },
        { kind: 'option', key: '-G', description: 'Separate git dir', arg: '--separate-git-dir=' },
        { kind: 'option', key: '-R', description: 'Reference repository', arg: '--reference=' },
        { kind: 'argument', key: '-D', description: 'Dissociate reference', arg: '--dissociate' },
        { kind: 'command', key: 'C', description: 'regular', command: 'clone-regular' },
        { kind: 'command', key: 's', description: 'shallow', command: 'clone-shallow' },
        { kind: 'command', key: '>', description: 'sparse', command: 'clone-sparse' },
        { kind: 'command', key: 'b', description: 'bare', command: 'clone-bare' },
        { kind: 'command', key: 'm', description: 'mirror', command: 'clone-mirror' },
        { kind: 'command', key: 'd', description: 'shallow since date', command: 'clone-shallow-since' },
        { kind: 'command', key: 'e', description: 'shallow excluding branch', command: 'clone-shallow-exclude' },
      ],
    },
  ]);

  // ---- d: diff — magit-diff ----
  menus['diff'] = m('diff', 'Diffing', [
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 'd', description: 'Dwim', command: 'diff-dwim' },
        { kind: 'command', key: 'u', description: 'Diff unstaged', command: 'diff-unstaged' },
        { kind: 'command', key: 's', description: 'Diff staged', command: 'diff-staged' },
        { kind: 'command', key: 'w', description: 'Diff worktree', command: 'diff-worktree' },
        { kind: 'command', key: 'r', description: 'Diff range', command: 'diff-range' },
        { kind: 'command', key: 'p', description: 'Diff paths', command: 'diff-paths' },
        { kind: 'command', key: 'c', description: 'Show commit', command: 'show-commit' },
        { kind: 'command', key: 't', description: 'Show stash', command: 'stash-show-prompt' },
        { kind: 'submenu', key: 'D', description: 'Diff (change)', menu: 'diff-refresh' },
        { kind: 'submenu', key: 'R', description: 'Refresh diff buffer args', menu: 'diff-refresh' },
      ],
    },
  ]);

  menus['diff-refresh'] = m('diff-refresh', 'Change diff arguments', [
    {
      columns: 2,
      bindings: [
        { kind: 'argument', key: '-w', description: 'Ignore whitespace', arg: '-w' },
        { kind: 'argument', key: '-b', description: 'Ignore whitespace changes', arg: '-b' },
        { kind: 'argument', key: '-M', description: 'Detect renames', arg: '-M' },
        { kind: 'argument', key: '-C', description: 'Detect copies', arg: '-C' },
        { kind: 'argument', key: '-U0', description: 'Context 0', arg: '-U0' },
        { kind: 'argument', key: '-U5', description: 'Context 5', arg: '-U5' },
      ],
    },
    {
      columns: 1,
      title: 'Refresh',
      bindings: [
        { kind: 'command', key: 'g', description: 'set local arguments (refresh)', command: 'diff-refresh-buffer' },
        { kind: 'command', key: 's', description: 'set default arguments', command: 'diff-set-default' },
        { kind: 'command', key: 'w', description: 'save default arguments', command: 'diff-save-default' },
        { kind: 'command', key: 't', description: 'toggle hunk refinement', command: 'toggle-refine-hunk' },
        { kind: 'command', key: 'T', description: 'toggle hunk fontification', command: 'toggle-fontify-hunk' },
        { kind: 'command', key: 'r', description: 'switch range type', command: 'switch-range-type' },
        { kind: 'command', key: 'f', description: 'flip revisions', command: 'flip-revs' },
        { kind: 'command', key: 'F', description: 'toggle file filter', command: 'toggle-file-filter' },
      ],
    },
  ]);

  // ---- f: fetch — magit-fetch (split default) ----
  // [lisp]: -u --unshallow is a level-7 suffix; surfaced per the M3 ruling.
  menus['fetch'] = m('fetch', 'Fetch from remote(s)', [
    {
      columns: 2,
      bindings: [
        { kind: 'argument', key: '-p', description: 'Prune stale remote-tracking branches', arg: '--prune' },
        { kind: 'argument', key: '-t', description: 'Fetch all tags', arg: '--tags' },
        { kind: 'argument', key: '-u', description: 'Fetch full history', arg: '--unshallow' },
        { kind: 'argument', key: '-F', description: 'Force', arg: '--force' },
        { kind: 'command', key: 'p', description: 'from pushremote', command: 'fetch-pushremote' },
        { kind: 'command', key: 'u', description: 'from upstream', command: 'fetch-upstream', when: () => ifRemote },
        { kind: 'command', key: 'e', description: 'elsewhere', command: 'fetch-other' },
        { kind: 'command', key: 'a', description: 'all remotes', command: 'fetch-all' },
        { kind: 'command', key: 'o', description: 'another branch', command: 'fetch-branch' },
        { kind: 'command', key: 'r', description: 'explicit refspec', command: 'fetch-refspec' },
        { kind: 'submenu', key: 'm', description: 'submodules', menu: 'fetch-modules' },
      ],
    },
    {
      columns: 1,
      title: 'Configure',
      bindings: [
        { kind: 'submenu', key: 'C', description: 'variables...', menu: 'branch-config-vars' },
      ],
    },
  ]);

  menus['fetch-modules'] = m('fetch-modules', 'Fetch submodules', [
    {
      columns: 1,
      // [lisp] :value (--verbose --jobs=4) seeds once on first open
      bindings: [
        { kind: 'argument', key: '-v', description: 'verbose', arg: '--verbose', on: true },
        { kind: 'option', key: '-j', description: 'number of jobs', arg: '--jobs=', value: '4' },
        { kind: 'command', key: 'm', description: 'fetch modules', command: 'fetch-modules-run' },
      ],
    },
  ]);

  // ---- F: pull — magit-pull / merged magit-pull-or-fetch ----
  const PULL_INCOMPATIBLE: Array<[string, string]> = [['--ff-only', '--rebase=*']];
  const pullArgs = (merged: boolean): Menu['groups'][number] => ({
    title: merged ? 'Pull arguments' : 'Arguments',
    columns: 2,
    // [MAP:transient] independent pools: fetch suffixes never see these
    pool: merged ? 'pull' : undefined,
    bindings: [
      { kind: 'argument', key: '-f', description: 'Fast-forward only', arg: '--ff-only' },
      { kind: 'option', key: '-r', description: 'Rebase local commits', arg: '--rebase=' },
      { kind: 'argument', key: '-A', description: 'Autostash', arg: '--autostash' },
      { kind: 'argument', key: '-F', description: 'Force', arg: '--force' },
    ],
  });
  const fetchSuffixes = (extra?: { when?: () => boolean }): Menu['groups'][number]['bindings'] => [
    { kind: 'command', key: 'f', description: 'remotes', command: 'fetch-all-no-prune', argPool: 'fetch', when: extra?.when },
    { kind: 'command', key: 'F', description: 'remotes and prune', command: 'fetch-all-prune', argPool: 'fetch', when: extra?.when },
  ];
  const fetchGroup2 = (extra?: { when?: () => boolean }): Menu['groups'][number]['bindings'] => [
    { kind: 'command', key: 'o', description: 'another branch', command: 'fetch-branch', argPool: 'fetch', when: extra?.when },
    { kind: 'command', key: 's', description: 'explicit refspec', command: 'fetch-refspec', argPool: 'fetch', when: extra?.when },
    { kind: 'submenu', key: 'm', description: 'submodules', menu: 'fetch-modules', when: extra?.when },
  ];
  menus['pull'] = env.pullOrFetch
    ? m('pull', 'Pull into ' + (env.currentBranch ?? '') + ' and fetch', [
        pullArgs(true),
        {
          title: `Pull into ${env.currentBranch ?? '<branch>'} from`,
          columns: 2,
          when: () => ifBranch,
          bindings: [
            { kind: 'command', key: 'p', description: 'from push-remote', command: 'pull-pushremote' },
            { kind: 'command', key: 'u', description: 'from upstream', command: 'pull-upstream' },
            { kind: 'command', key: 'e', description: 'elsewhere', command: 'pull-other' },
          ],
        },
        {
          title: 'Fetch from',
          columns: 2,
          when: () => env.pullOrFetch,
          bindings: fetchSuffixes(),
        },
        {
          title: 'Fetch',
          columns: 2,
          when: () => env.pullOrFetch,
          bindings: fetchGroup2(),
        },
        {
          title: 'Configure',
          columns: 2,
          when: () => ifBranch,
          bindings: [
            { kind: 'command', key: 'r', description: `branch.${env.currentBranch ?? ''}.rebase`, command: 'branch-toggle-rebase' },
            { kind: 'submenu', key: 'C', description: 'variables', menu: 'branch-config-vars' },
          ],
        },
      ], { incompatible: PULL_INCOMPATIBLE })
    : m('pull', 'Pull into ' + (env.currentBranch ?? '') + ' from', [
        pullArgs(false),
        {
          title: `Pull into ${env.currentBranch ?? '<branch>'} from`,
          columns: 2,
          when: () => ifBranch,
          bindings: [
            { kind: 'command', key: 'p', description: 'from push-remote', command: 'pull-pushremote' },
            { kind: 'command', key: 'u', description: 'from upstream', command: 'pull-upstream' },
            { kind: 'command', key: 'e', description: 'elsewhere', command: 'pull-other' },
          ],
        },
        {
          title: 'Configure',
          columns: 2,
          when: () => ifBranch,
          bindings: [
            { kind: 'command', key: 'r', description: `branch.${env.currentBranch ?? ''}.rebase`, command: 'branch-toggle-rebase' },
            { kind: 'submenu', key: 'C', description: 'variables', menu: 'branch-config-vars' },
          ],
        },
      ], { incompatible: PULL_INCOMPATIBLE });

  // ---- P: push — magit-push ----
  menus['push'] = m('push', 'Push', [
    {
      columns: 2,
      when: () => ifBranch,
      bindings: [
        { kind: 'argument', key: '-f', description: 'Force with lease', arg: '--force-with-lease' },
        { kind: 'argument', key: '-n', description: 'Dry run', arg: '--dry-run' },
        { kind: 'argument', key: '-h', description: 'No verify', arg: '--no-verify' },
        { kind: 'argument', key: '-u', description: 'Set upstream', arg: '--set-upstream', level: 5 },
        { kind: 'argument', key: '-t', description: 'Follow tags', arg: '--follow-tags' },
        { kind: 'command', key: 'p', description: 'to pushremote', command: 'push-pushremote' },
        { kind: 'command', key: 'u', description: 'to upstream', command: 'push-upstream' },
        { kind: 'command', key: 'e', description: 'elsewhere', command: 'push-other' },
        { kind: 'command', key: 'o', description: 'another branch', command: 'push-other-branch' },
        { kind: 'command', key: 'r', description: 'explicit refspecs', command: 'push-refspecs' },
        { kind: 'command', key: 'm', description: 'matching branches', command: 'push-matching' },
        { kind: 'command', key: 'T', description: 'a tag', command: 'push-tag' },
        { kind: 'command', key: 't', description: 'all tags', command: 'push-tags' },
      ],
    },
    {
      columns: 1,
      when: () => !ifBranch,
      bindings: [
        { kind: 'command', key: 'e', description: 'elsewhere', command: 'push-other' },
        { kind: 'command', key: 'o', description: 'another branch', command: 'push-other-branch' },
        { kind: 'command', key: 'T', description: 'a tag', command: 'push-tag' },
        { kind: 'command', key: 't', description: 'all tags', command: 'push-tags' },
      ],
    },
  ]);

  // ---- l: log — magit-log ----
  menus['log'] = m('log', 'Logging', [
    {
      columns: 2,
      bindings: [
        { kind: 'argument', key: '-g', description: 'Graph', arg: '--graph' },
        { kind: 'argument', key: '-M', description: 'Merges only', arg: '--merges' },
        { kind: 'argument', key: '-N', description: 'No merges', arg: '--no-merges' },
        { kind: 'command', key: 'l', description: 'current branch', command: 'log-current' },
        { kind: 'command', key: 'h', description: 'HEAD', command: 'log-head', level: 0 },
        { kind: 'command', key: 'u', description: 'related (HEAD, upstream, push)', command: 'log-related' },
        { kind: 'command', key: 'L', description: 'local branches', command: 'log-branches' },
        { kind: 'command', key: 'b', description: 'all branches', command: 'log-all-branches' },
        { kind: 'command', key: 'a', description: 'all references', command: 'log-all' },
        { kind: 'command', key: 'r', description: 'reflog', command: 'reflog', level: 0 },
        { kind: 'command', key: 'H', description: 'reflog HEAD', command: 'reflog-head' },
        { kind: 'command', key: 's', description: 'shortlog', command: 'shortlog' },
        { kind: 'command', key: 'o', description: 'other revs', command: 'log-other' },
        { kind: 'command', key: 'B', description: 'matching branches', command: 'log-matching-branches' },
        { kind: 'command', key: 'T', description: 'matching tags', command: 'log-matching-tags' },
        { kind: 'command', key: 'm', description: 'merged', command: 'log-merged' },
      ],
    },
    {
      // Wiplog group, shown only while wip mode is on ([lisp] :if-non-nil
      // magit-wip-mode; [MAP:wip]). G (branch + wip refs --graph variant)
      // is a port-added binding for M-x magit-wip-graph.
      columns: 2,
      title: 'Wiplog',
      when: () => env.wipMode,
      bindings: [
        { kind: 'command', key: 'i', description: 'index', command: 'log-index-wip' },
        { kind: 'command', key: 'w', description: 'worktree', command: 'log-worktree-wip' },
        { kind: 'command', key: 'G', description: 'graph branch + wip refs', command: 'wip-graph' },
      ],
    },
  ], { incompatible: [['--merges', '--no-merges']] });

  menus['log-refresh'] = m('log-refresh', 'Change log arguments', [
    {
      columns: 1,
      bindings: [
        { kind: 'argument', key: '-n50', description: 'Limit 50', arg: '-n50' },
        { kind: 'argument', key: '-n100', description: 'Limit 100', arg: '-n100' },
        { kind: 'argument', key: '-n500', description: 'Limit 500', arg: '-n500' },
        { kind: 'argument', key: '-g', description: 'graph', arg: '--graph' },
        { kind: 'argument', key: '-p', description: '+patch', arg: '-p' },
      ],
    },
    {
      columns: 1,
      title: 'Refresh',
      bindings: [
        { kind: 'command', key: 'g', description: 'set local arguments (refresh)', command: 'log-refresh-buffer' },
        { kind: 'command', key: 's', description: 'set default arguments', command: 'log-set-default' },
        { kind: 'command', key: 'w', description: 'save default arguments', command: 'log-save-default' },
        { kind: 'command', key: 'L', description: 'toggle margin', command: 'toggle-margin' },
        { kind: 'command', key: 'l', description: 'cycle margin style', command: 'cycle-margin-style' },
        { kind: 'command', key: 'd', description: 'toggle margin details', command: 'toggle-margin-details' },
      ],
    },
  ], { incompatible: [['--merges', '--no-merges']] });

  // ---- m: merge — magit-merge ----
  const mergeIdle = () => !env.mergeInProgress;
  const mergeActive = () => env.mergeInProgress;
  menus['merge'] = m('merge', 'Merging', [
    {
      columns: 2,
      bindings: [
        { kind: 'argument', key: '-f', description: 'Fast-forward only', arg: '--ff-only' },
        { kind: 'argument', key: '-n', description: 'No fast-forward', arg: '--no-ff' },
        { kind: 'option', key: '-s', description: 'Strategy', arg: '--strategy=' },
        { kind: 'option', key: '-X', description: 'Strategy options', arg: '--strategy-option=' },
        { kind: 'argument', key: '-m', description: 'Squash commits on merge', arg: '--squash' },
      ],
    },
    {
      title: undefined,
      columns: 2,
      when: mergeIdle,
      bindings: [
        { kind: 'command', key: 'm', description: 'Merge', command: 'merge-plain' },
        { kind: 'command', key: 'e', description: 'Merge and edit message', command: 'merge-editmsg' },
        { kind: 'command', key: 'n', description: "Merge but don't commit", command: 'merge-nocommit' },
        { kind: 'command', key: 'a', description: 'Absorb merged branch', command: 'merge-absorb' },
        { kind: 'command', key: 'd', description: 'Dissolve current branch', command: 'merge-dissolve' },
        { kind: 'command', key: 'p', description: 'Preview merge', command: 'merge-preview' },
        { kind: 'command', key: 's', description: 'Squash merge', command: 'merge-squash' },
      ],
    },
    {
      title: 'In progress',
      columns: 2,
      when: mergeActive,
      bindings: [
        { kind: 'command', key: 'm', description: 'Commit merge', command: 'commit-create' },
        { kind: 'command', key: 'a', description: 'Abort merge', command: 'merge-abort' },
      ],
    },
  ], { incompatible: [['--ff-only', '--no-ff']] });

  // ---- M: remote — magit-remote ----
  // Variables group shows when a scope remote exists (direct-configure
  // default t); the six infixes edit remote.<remote>.* configs inline.
  const remoteVarBindings: Menu['groups'][number]['bindings'] = [
    { kind: 'command', key: 'u', description: 'set-url (url)', command: 'remote-var', args: ['url'] },
    { kind: 'command', key: 'U', description: 'fetch refspecs', command: 'remote-var', args: ['fetch'] },
    { kind: 'command', key: 's', description: 'pushurl', command: 'remote-var', args: ['pushurl'] },
    { kind: 'command', key: 'S', description: 'push refspec', command: 'remote-var', args: ['push'] },
    { kind: 'command', key: 'O', description: 'tagOpt', command: 'remote-var-tagopt' },
    { kind: 'command', key: 'h', description: 'followRemoteHEAD', command: 'remote-var-head' },
  ];
  menus['remote'] = m('remote', 'Remotes', [
    {
      columns: 1,
      title: 'Variables',
      when: () => env.currentRemote !== undefined,
      bindings: remoteVarBindings,
    },
    {
      columns: 1,
      title: 'Arguments for add',
      bindings: [
        { kind: 'argument', key: '-f', description: 'Fetch after add', arg: '-f', on: true },
      ],
    },
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 'a', description: 'Add', command: 'remote-add' },
        { kind: 'command', key: 'r', description: 'Rename', command: 'remote-rename' },
        { kind: 'command', key: 'k', description: 'Remove', command: 'remote-remove' },
        { kind: 'command', key: 'C', description: 'Configure...', command: 'remote-configure' },
        { kind: 'command', key: 'p', description: 'Prune stale branches', command: 'remote-prune' },
        { kind: 'command', key: 'P', description: 'Prune stale refspecs', command: 'remote-prune-refspecs' },
        { kind: 'command', key: 'z', description: 'Unshallow remote', command: 'remote-unshallow' },
        { kind: 'submenu', key: 'd', description: 'default branch', menu: 'remote-default' },
      ],
    },
  ]);

  // M C configure scope: the command layer prompts for the remote and
  // stores it before opening this popup.
  menus['remote-config-vars'] = m('remote-config-vars', 'Configure remote', [
    {
      columns: 1,
      when: () => true,
      bindings: remoteVarBindings,
    },
  ]);

  menus['remote-default'] = m('remote-default', 'Default branch', [
    {
      columns: 1,
      when: () => env.currentRemote !== undefined,
      bindings: [
        { kind: 'command', key: 'u', description: 'Update default branch', command: 'branch-update-default' },
      ],
    },
  ]);

  menus['branch-config-vars'] = m('branch-config-vars', 'Configure branch variables', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 'd', description: 'description', command: 'branch-edit-description' },
        { kind: 'command', key: 'u', description: 'upstream', command: 'branch-set-upstream' },
        { kind: 'command', key: 'U', description: 'unset upstream', command: 'branch-unset-upstream' },
        { kind: 'command', key: 'r', description: 'rebase', command: 'branch-toggle-rebase' },
        { kind: 'command', key: 'p', description: 'pushRemote', command: 'branch-set-pushremote' },
      ],
    },
  ]);

  // ---- z: stash — magit-stash ----
  menus['stash'] = m('stash', 'Stashing', [
    {
      columns: 2,
      bindings: [
        { kind: 'argument', key: '-u', description: 'Also save untracked', arg: '--include-untracked' },
        { kind: 'argument', key: '-a', description: 'Also save untracked and ignored files', arg: '--all' },
        { kind: 'command', key: 'z', description: 'both', command: 'stash-both' },
        { kind: 'command', key: 'i', description: 'index', command: 'stash-index' },
        { kind: 'command', key: 'w', description: 'worktree', command: 'stash-worktree' },
        { kind: 'command', key: 'x', description: 'keeping index', command: 'stash-keep-index' },
        { kind: 'command', key: 'P', description: 'push', command: 'stash-push', level: 5 },
        { kind: 'command', key: 'Z', description: 'snapshot both', command: 'snapshot-both' },
        { kind: 'command', key: 'I', description: 'snapshot index', command: 'snapshot-index' },
        { kind: 'command', key: 'W', description: 'snapshot worktree', command: 'snapshot-worktree' },
        // z r = magit-wip-commit ([lisp] magit-stash.el); the stash-snapshot
        // that lived here before M5 was removed (issue 16 addendum #3).
        { kind: 'command', key: 'r', description: 'wip commit', command: 'wip-commit' },
        // Port-added binding for M-x magit-wip-mode (no upstream key).
        { kind: 'command', key: 'm', description: 'Toggle wip mode', command: 'toggle-wip-mode' },
        { kind: 'command', key: 'a', description: 'Apply', command: 'stash-apply' },
        { kind: 'command', key: 'p', description: 'Pop', command: 'stash-pop' },
        { kind: 'command', key: 'k', description: 'Drop', command: 'stash-drop' },
        { kind: 'command', key: 'l', description: 'List', command: 'stash-list' },
        { kind: 'command', key: 'v', description: 'Show', command: 'stash-show' },
        { kind: 'command', key: 'b', description: 'Branch', command: 'stash-branch' },
        { kind: 'command', key: 'B', description: 'Branch here', command: 'stash-branch-here' },
        { kind: 'command', key: 'f', description: 'Format patch', command: 'stash-format-patch' },
      ],
    },
  ]);

  // ---- r: rebase — magit-rebase ----
  // [lisp]: default value --autostash; -u --update-refs in the arg pool.
  // The in-progress group precedes the idle one so continue/skip/edit/abort
  // win over same-key idle bindings (subset `s` vs skip `s`, elsewhere `e`
  // vs edit-todo `e`) — predicate gating keeps both reachable.
  const rebaseActive = () => env.rebaseInProgress;
  menus['rebase'] = m('rebase', 'Rebasing onto', [
    {
      title: 'In progress',
      columns: 2,
      when: rebaseActive,
      bindings: [
        { kind: 'command', key: 'r', description: 'Continue', command: 'rebase-continue' },
        { kind: 'command', key: 's', description: 'Skip', command: 'rebase-skip' },
        { kind: 'command', key: 'e', description: 'Edit', command: 'rebase-edit-todo' },
        { kind: 'command', key: 'a', description: 'Abort', command: 'rebase-abort' },
      ],
    },
    {
      columns: 2,
      when: () => !rebaseActive(),
      bindings: [
        { kind: 'argument', key: '-A', description: 'Autostash', arg: '--autostash', on: true },
        { kind: 'argument', key: '-k', description: 'Keep empty commits', arg: '--keep-empty' },
        { kind: 'argument', key: '-u', description: 'Update working branch refs', arg: '--update-refs' },
        { kind: 'argument', key: '-i', description: 'Interactive', arg: '--interactive' },
        { kind: 'argument', key: '-f', description: 'Force rebase', arg: '--force-rebase' },
        { kind: 'option', key: '-r', description: 'Rebase merges', arg: '--rebase-merges=' },
        { kind: 'option', key: '-s', description: 'Strategy', arg: '--strategy=' },
        { kind: 'option', key: '-X', description: 'Strategy options', arg: '--strategy-option=' },
        { kind: 'option', key: '-x', description: 'Exec shell commands', arg: '--exec=' },
        { kind: 'argument', key: '-d', description: 'Use committer date as author date', arg: '--committer-date-is-author-date' },
        { kind: 'argument', key: '-t', description: 'Keep original author date', arg: '--ignore-date' },
        { kind: 'argument', key: '-h', description: 'No verify (bypass hooks)', arg: '--no-verify' },
        { kind: 'option', key: '-S', description: 'Sign using gpg', arg: '--gpg-sign=' },
        { kind: 'command', key: 'p', description: 'pushremote', command: 'rebase-pushremote' },
        { kind: 'command', key: 'u', description: 'upstream', command: 'rebase-upstream' },
        { kind: 'command', key: 'e', description: 'elsewhere', command: 'rebase-other' },
        { kind: 'command', key: 's', description: 'a subset', command: 'rebase-subset' },
        { kind: 'command', key: 'i', description: 'interactively', command: 'rebase-interactive' },
        { kind: 'command', key: 'f', description: 'to autosquash', command: 'rebase-autosquash' },
        { kind: 'command', key: 'm', description: 'to edit a commit', command: 'rebase-edit-commit' },
        { kind: 'command', key: 'w', description: 'to reword a commit', command: 'rebase-reword' },
        { kind: 'command', key: 'k', description: 'to remove a commit', command: 'rebase-remove' },
      ],
    },
  ]);

  // ---- t: tag — magit-tag ----
  menus['tag'] = m('tag', 'Tags', [
    {
      columns: 1,
      title: 'Arguments',
      bindings: [
        { kind: 'argument', key: '-f', description: 'Force', arg: '--force' },
        { kind: 'argument', key: '-e', description: 'Edit message', arg: '--edit' },
        { kind: 'argument', key: '-a', description: 'Annotate', arg: '--annotate' },
        { kind: 'argument', key: '-s', description: 'Sign', arg: '--sign' },
        { kind: 'option', key: '-u', description: 'Sign as', arg: '--local-user=' },
      ],
    },
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 't', description: 'Create tag', command: 'tag-create' },
        { kind: 'command', key: 'r', description: 'Create release tag', command: 'tag-release' },
        { kind: 'command', key: 'k', description: 'Delete tag', command: 'tag-delete' },
        { kind: 'command', key: 'p', description: 'Prune tags missing on remote', command: 'tag-prune' },
      ],
    },
  ]);

  // ---- T: notes — magit-notes (groups swap while a notes merge runs) ----
  const notesMerging = () => env.notesMerging;
  menus['notes'] = m('notes', 'Notes', [
    {
      columns: 1,
      title: 'Configure local settings',
      bindings: [
        { kind: 'command', key: 'c', description: 'core.notesRef', command: 'notes-var-local-ref' },
        { kind: 'command', key: 'd', description: 'notes.displayRef', command: 'notes-var-local-display' },
      ],
    },
    {
      columns: 1,
      title: 'Configure global settings',
      bindings: [
        { kind: 'command', key: 'C', description: 'core.notesRef', command: 'notes-var-global-ref' },
        { kind: 'command', key: 'D', description: 'notes.displayRef', command: 'notes-var-global-display' },
      ],
    },
    {
      columns: 1,
      title: 'Arguments for prune',
      when: () => !notesMerging(),
      bindings: [
        { kind: 'argument', key: '-n', description: 'Dry run', arg: '--dry-run' },
      ],
    },
    {
      columns: 1,
      title: 'Arguments for edit and remove',
      when: () => !notesMerging(),
      bindings: [
        { kind: 'option', key: '-r', description: 'Manipulate ref', arg: '--ref=' },
      ],
    },
    {
      columns: 1,
      title: 'Arguments for merge',
      when: () => !notesMerging(),
      bindings: [
        { kind: 'option', key: '-s', description: 'Merge strategy', arg: '--strategy=' },
      ],
    },
    {
      columns: 1,
      title: 'Actions',
      when: () => !notesMerging(),
      bindings: [
        { kind: 'command', key: 'T', description: 'Edit', command: 'notes-edit' },
        { kind: 'command', key: 'r', description: 'Remove', command: 'notes-remove' },
        { kind: 'command', key: 'm', description: 'Merge', command: 'notes-merge' },
        { kind: 'command', key: 'p', description: 'Prune', command: 'notes-prune' },
      ],
    },
    {
      columns: 1,
      title: 'Actions',
      when: notesMerging,
      bindings: [
        { kind: 'command', key: 'c', description: 'Commit merge', command: 'notes-merge-commit' },
        { kind: 'command', key: 'a', description: 'Abort merge', command: 'notes-merge-abort' },
      ],
    },
  ]);

  // ---- V: revert — magit-revert (default value --edit [lisp]) ----
  const seqActive = () => env.sequencerInProgress || env.amInProgress;
  menus['revert'] = m('revert', 'Reverting', [
    {
      columns: 1,
      when: () => !seqActive(),
      bindings: [
        { kind: 'argument', key: '-e', description: 'Edit commit messages', arg: '--edit', on: true },
        { kind: 'argument', key: '-E', description: "Don't edit commit messages", arg: '--no-edit' },
        { kind: 'option', key: '-m', description: 'Mainline parent number', arg: '--mainline=' },
        { kind: 'option', key: '-s', description: 'Strategy', arg: '--strategy=' },
        { kind: 'command', key: 'V', description: 'Revert commit(s) and commit', command: 'revert-commit' },
        { kind: 'command', key: 'v', description: "Revert changes but don't commit", command: 'revert-nocommit' },
      ],
    },
    {
      title: 'In progress',
      columns: 1,
      when: seqActive,
      bindings: [
        { kind: 'command', key: 'r', description: 'Continue', command: 'sequencer-continue' },
        { kind: 'command', key: 's', description: 'Skip', command: 'sequencer-skip' },
        { kind: 'command', key: 'a', description: 'Abort', command: 'sequencer-abort' },
      ],
    },
  ]);

  // ---- A: cherry-pick — magit-cherry-pick (default value --ff [lisp]) ----
  menus['cherry-pick'] = m('cherry-pick', 'Cherry applying', [
    {
      columns: 1,
      when: () => !seqActive(),
      bindings: [
        { kind: 'argument', key: '-x', description: 'Reference commit in message', arg: '-x' },
        { kind: 'argument', key: '-F', description: 'Fast-forward', arg: '--ff', on: true },
        { kind: 'option', key: '-m', description: 'Mainline parent number', arg: '--mainline=' },
        { kind: 'option', key: '-s', description: 'Strategy', arg: '--strategy=' },
        { kind: 'command', key: 'A', description: 'Pick (copy commits)', command: 'cherry-copy' },
        { kind: 'command', key: 'a', description: 'Apply changes', command: 'cherry-apply' },
        { kind: 'command', key: 'h', description: 'Harvest commits', command: 'cherry-harvest' },
        { kind: 'command', key: 'm', description: 'Squash (don\u2019t commit)', command: 'merge-squash', args: ['--squash'] },
        { kind: 'command', key: 'd', description: 'Donate commits', command: 'cherry-donate' },
        { kind: 'command', key: 'n', description: 'Spinout commits', command: 'cherry-spinout' },
        { kind: 'command', key: 's', description: 'Spinoff commits', command: 'cherry-spinoff' },
      ],
    },
    {
      title: 'In progress',
      columns: 1,
      when: seqActive,
      bindings: [
        { kind: 'command', key: 'A', description: 'Continue sequence', command: 'sequencer-continue' },
        { kind: 'command', key: 's', description: 'Skip commit', command: 'sequencer-skip' },
        { kind: 'command', key: 'a', description: 'Abort sequence', command: 'sequencer-abort' },
      ],
    },
  ], { incompatible: [['--ff', '-x']] });

  // ---- E: ediff — magit-ediff ([MAP:ediff] split by function) ----
  // Show variants collapse into the internal diff viewer; resolve/stage
  // variants go to terminal tooling ($EDITOR / native rebuild / mergetool).
  menus['ediff'] = m('ediff', 'Ediffing', [
    {
      title: 'Show',
      columns: 2,
      bindings: [
        { kind: 'command', key: 'u', description: 'current diff (unstaged)', command: 'ediff-show-unstaged' },
        { kind: 'command', key: 'i', description: 'current diff (staged)', command: 'ediff-show-staged' },
        { kind: 'command', key: 'w', description: 'worktree vs HEAD', command: 'ediff-show-worktree' },
        { kind: 'command', key: 'c', description: 'commit at point', command: 'ediff-show-commit' },
        { kind: 'command', key: 'r', description: 'range', command: 'ediff-show-range' },
      ],
    },
    {
      title: 'Resolve',
      columns: 2,
      bindings: [
        { kind: 'command', key: 'm', description: 'resolve unmerged file in $EDITOR', command: 'ediff-resolve-file' },
        { kind: 'command', key: 'M', description: 'rebuild conflict from sides+base (.orig backup)', command: 'ediff-rebuild-file' },
        { kind: 'command', key: 't', description: 'run git mergetool', command: 'ediff-mergetool' },
        { kind: 'command', key: 's', description: 'plain stage/unstage at point', command: 'ediff-stage-at-point' },
      ],
    },
  ]);

  // ---- X: reset — magit-reset ----
  menus['reset'] = m('reset', 'Resetting HEAD and index', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 'm', description: 'mixed    (HEAD and index)', command: 'reset-mixed', args: ['--mixed'] },
        { kind: 'command', key: 's', description: 'soft     (HEAD only)', command: 'reset-soft', args: ['--soft'] },
        { kind: 'command', key: 'h', description: 'hard     (HEAD, index and worktree)', command: 'reset-hard', args: ['--hard'] },
        { kind: 'command', key: 'k', description: 'keep     (HEAD and index, keeping uncommitted)', command: 'reset-keep', args: ['--keep'] },
        { kind: 'command', key: 'i', description: 'index    (only)', command: 'reset-index-to' },
        { kind: 'command', key: 'w', description: 'worktree (only)', command: 'reset-worktree' },
        { kind: 'command', key: 'f', description: 'file     (checkout file)', command: 'checkout-file' },
        { kind: 'command', key: 'b', description: 'branch   (reset branch head)', command: 'branch-reset' },
      ],
    },
  ]);

  // ---- y: show refs — magit-show-refs ----
  menus['show-refs'] = m('show-refs', 'Show refs', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 'y', description: 'Show refs, comparing them with HEAD', command: 'refs-head' },
        { kind: 'command', key: 'c', description: 'Show refs, comparing them with current branch', command: 'refs-current' },
        { kind: 'command', key: 'o', description: 'Show refs, comparing them with other branch', command: 'refs-other' },
        { kind: 'command', key: 'r', description: 'Show refs, changing commit count display', command: 'refs-count' },
      ],
    },
  ]);

  // ---- Z: worktree — magit-worktree ----
  menus['worktree'] = m('worktree', 'Worktrees', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 'b', description: 'Checkout worktree', command: 'worktree-checkout' },
        { kind: 'command', key: 'c', description: 'Create branch and worktree', command: 'worktree-branch' },
        { kind: 'command', key: 'm', description: 'Move worktree', command: 'worktree-move' },
        { kind: 'command', key: 'k', description: 'Delete worktree', command: 'worktree-delete' },
        { kind: 'command', key: 'g', description: 'Visit worktree (status)', command: 'worktree-status' },
      ],
    },
  ]);

  // ---- i: ignore — magit-gitignore ----
  menus['ignore'] = m('ignore', 'Ignoring things', [
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 't', description: 'Shared at top level (.gitignore in cwd subdir)', command: 'gitignore-topdir' },
        { kind: 'command', key: 's', description: 'In sub directory (.gitignore in cwd subdir)', command: 'gitignore-subdir' },
        { kind: 'command', key: 'p', description: 'Privately for repo (.git/info/exclude)', command: 'gitignore-gitdir' },
        { kind: 'command', key: 'g', description: 'Globally (~/.config/git/ignore)', command: 'gitignore-system' },
      ],
    },
  ]);

  // ---- w/W: am/patch ----
  // [lisp magit-sequence.el]: --3way ships pre-enabled (:value).
  menus['am'] = m('am', 'Apply patches', [
    {
      columns: 2,
      when: () => !env.amInProgress,
      bindings: [
        { kind: 'argument', key: '-3', description: 'Fall back on 3way merge', arg: '--3way', on: true },
        { kind: 'argument', key: '-R', description: 'Reject only failed hunks', arg: '--reject' },
        { kind: 'option', key: '-p', description: 'Remove leading slashes from paths', arg: '-p' },
        { kind: 'argument', key: '-c', description: 'Remove text before scissors line', arg: '--scissors' },
        { kind: 'argument', key: '-k', description: 'Inhibit removal of email cruft', arg: '--keep' },
        { kind: 'argument', key: '-b', description: 'Limit removal of email cruft', arg: '--keep-non-patch' },
        { kind: 'argument', key: '-d', description: 'Use author date as committer date', arg: '--committer-date-is-author-date' },
        { kind: 'argument', key: '-t', description: 'Use current time as author date', arg: '--ignore-date' },
        { kind: 'option', key: '-S', description: 'Sign using gpg', arg: '--gpg-sign=' },
        { kind: 'argument', key: '-s', description: 'Add Signed-off-by line', arg: '--signoff' },
        { kind: 'command', key: 'm', description: 'maildir', command: 'am-apply-maildir' },
        { kind: 'command', key: 'w', description: 'patches', command: 'am-apply-patches' },
        { kind: 'submenu', key: 'a', description: 'plain patch', menu: 'patch-apply' },
      ],
    },
    {
      title: 'In progress',
      columns: 1,
      when: () => env.amInProgress,
      bindings: [
        { kind: 'command', key: 'w', description: 'Continue', command: 'am-continue' },
        { kind: 'command', key: 's', description: 'Skip', command: 'am-skip' },
        { kind: 'command', key: 'a', description: 'Abort', command: 'am-abort' },
      ],
    },
  ]);

  // ---- W: patch — magit-patch (actions) + dual-mode sub-transients ----
  menus['patch'] = m('patch', 'Create and apply patches', [
    {
      columns: 1,
      bindings: [
        { kind: 'submenu', key: 'c', description: 'Create patches', menu: 'patch-create' },
        { kind: 'submenu', key: 'w', description: 'Apply patches', menu: 'am' },
        { kind: 'submenu', key: 'a', description: 'Apply plain patch', menu: 'patch-apply' },
        { kind: 'command', key: 's', description: 'Save diff as patch', command: 'patch-save' },
        { kind: 'command', key: 'r', description: 'Request pull', command: 'request-pull' },
      ],
    },
  ]);

  // [lisp] mail args are level 6, several patch/diff args level 5–7;
  // surfaced at the default level per the M3 execution ruling.
  menus['patch-create'] = m('patch-create', 'Create patches', [
    {
      title: 'Mail arguments',
      columns: 1,
      bindings: [
        { kind: 'option', key: '-I', description: 'In reply to', arg: '--in-reply-to=' },
        { kind: 'option', key: '-e', description: 'Thread style (deep|shallow)', arg: '--thread=' },
        { kind: 'option', key: '-f', description: 'From', arg: '--from=' },
        { kind: 'option', key: '-t', description: 'To', arg: '--to=' },
        { kind: 'option', key: '-c', description: 'CC', arg: '--cc=' },
      ],
    },
    {
      title: 'Patch arguments',
      columns: 2,
      bindings: [
        { kind: 'option', key: '-B', description: 'Insert base commit', arg: '--base=' },
        { kind: 'option', key: '-v', description: 'Reroll count', arg: '--reroll-count=' },
        { kind: 'option', key: '-i', description: 'Insert interdiff', arg: '--interdiff=' },
        { kind: 'option', key: '-d', description: 'Insert range-diff', arg: '--range-diff=' },
        { kind: 'option', key: '-p', description: 'Subject Prefix', arg: '--subject-prefix=' },
        { kind: 'argument', key: '-r', description: 'RFC subject prefix', arg: '--rfc' },
        { kind: 'argument', key: '-l', description: 'Add cover letter', arg: '--cover-letter' },
        { kind: 'option', key: '-D', description: 'Use branch description', arg: '--cover-from-description=' },
        { kind: 'option', key: '-n', description: 'Insert commentary from notes', arg: '--notes=' },
        { kind: 'option', key: '-o', description: 'Output directory', arg: '--output-directory=' },
      ],
    },
    {
      title: 'Diff arguments',
      columns: 2,
      bindings: [
        { kind: 'option', key: '-U', description: 'Context lines', arg: '-U' },
        { kind: 'argument', key: '-M', description: 'Detect renames', arg: '-M' },
        { kind: 'argument', key: '-C', description: 'Detect copies', arg: '-C' },
        { kind: 'option', key: '-a', description: 'Diff algorithm', arg: '--diff-algorithm=' },
        { kind: 'argument', key: '-b', description: 'Ignore whitespace changes', arg: '--ignore-space-change' },
        { kind: 'argument', key: '-w', description: 'Ignore all whitespace', arg: '--ignore-all-space' },
      ],
    },
    {
      title: 'Action',
      columns: 1,
      bindings: [
        { kind: 'command', key: 'c', description: 'Create patches', command: 'patch-create-run' },
      ],
    },
  ], { incompatible: [['--subject-prefix=*', '--rfc']] });

  menus['patch-apply'] = m('patch-apply', 'Apply plain patch', [
    {
      columns: 1,
      bindings: [
        { kind: 'argument', key: '-i', description: 'Also apply to index', arg: '--index' },
        { kind: 'argument', key: '-c', description: 'Only apply to index', arg: '--cached' },
        { kind: 'argument', key: '-3', description: 'Fall back on 3way merge', arg: '--3way' },
        { kind: 'command', key: 'a', description: 'Apply patch', command: 'patch-apply-run' },
      ],
    },
  ]);

  // ---- o/O: submodule/subtree ----
  // [lisp] infix set is manual-omitted; adopted as spec per the inventory.
  menus['submodule'] = m('submodule', 'Submodules', [
    {
      columns: 2,
      title: 'Arguments',
      bindings: [
        { kind: 'argument', key: '-f', description: 'Force', arg: '--force' },
        { kind: 'argument', key: '-r', description: 'Recursive', arg: '--recursive' },
        { kind: 'argument', key: '-N', description: 'Do not fetch', arg: '--no-fetch' },
        { kind: 'argument', key: '-C', description: 'Checkout tip', arg: '--checkout' },
        { kind: 'argument', key: '-R', description: 'Rebase onto tip', arg: '--rebase' },
        { kind: 'argument', key: '-M', description: 'Merge tip', arg: '--merge' },
        { kind: 'argument', key: '-U', description: 'Use upstream tip', arg: '--remote' },
      ],
    },
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 'a', description: 'Add', command: 'submodule-add' },
        { kind: 'submenu', key: 'f', description: 'Fetch modules', menu: 'fetch-modules' },
        { kind: 'command', key: 'l', description: 'List modules', command: 'list-submodules' },
        { kind: 'command', key: 'r', description: 'Register modules', command: 'submodule-register' },
        { kind: 'command', key: 'p', description: 'Populate modules', command: 'submodule-populate' },
        { kind: 'command', key: 'u', description: 'Update modules', command: 'submodule-update' },
        { kind: 'command', key: 's', description: 'Synchronize module URLs', command: 'submodule-sync' },
        { kind: 'command', key: 'd', description: 'Depopulate module', command: 'submodule-depopulate' },
        { kind: 'command', key: 'k', description: 'Remove module', command: 'submodule-remove' },
      ],
    },
  ]);

  menus['subtree'] = m('subtree', 'Subtrees', [
    {
      columns: 2,
      bindings: [
        { kind: 'submenu', key: 'i', description: 'Import', menu: 'subtree-import' },
        { kind: 'submenu', key: 'e', description: 'Export', menu: 'subtree-export' },
      ],
    },
  ]);
  menus['subtree-import'] = m('subtree-import', 'Import subtree', [
    {
      columns: 1,
      title: 'Arguments',
      bindings: [
        { kind: 'option', key: '-P', description: 'Prefix', arg: '--prefix=' },
        { kind: 'option', key: '-m', description: 'Message', arg: '--message=' },
        { kind: 'argument', key: '-s', description: 'Squash', arg: '--squash' },
      ],
    },
    {
      columns: 1,
      title: 'Subtree import actions',
      bindings: [
        { kind: 'command', key: 'a', description: 'Add repository as subtree', command: 'subtree-add' },
        { kind: 'command', key: 'c', description: 'Add single commit as subtree', command: 'subtree-add-commit' },
        { kind: 'command', key: 'm', description: 'Merge repository as subtree', command: 'subtree-merge' },
        { kind: 'command', key: 'f', description: 'Pull repository as subtree', command: 'subtree-pull' },
      ],
    },
  ]);
  menus['subtree-export'] = m('subtree-export', 'Export subtree', [
    {
      columns: 1,
      title: 'Arguments',
      bindings: [
        { kind: 'option', key: '-P', description: 'Prefix', arg: '--prefix=' },
        { kind: 'option', key: '-a', description: 'Annotate', arg: '--annotate=' },
        { kind: 'option', key: '-b', description: 'Branch', arg: '--branch=' },
        { kind: 'option', key: '-o', description: 'Onto', arg: '--onto=' },
        { kind: 'argument', key: '-i', description: 'Ignore joins', arg: '--ignore-joins' },
        { kind: 'argument', key: '-j', description: 'Rejoin', arg: '--rejoin' },
      ],
    },
    {
      columns: 1,
      title: 'Subtree export actions',
      bindings: [
        { kind: 'command', key: 'p', description: 'Push subtree to remote', command: 'subtree-push' },
        { kind: 'command', key: 's', description: 'Extract subtree as its own project branch', command: 'subtree-split' },
      ],
    },
  ]);

  // ---- > : sparse checkout — magit-sparse-checkout (cone mandatory) ----
  // Bound as a direct mode-map key like lisp; suffix visibility gates on the
  // enabled state ([MAP:transient] predicate surface).
  const sparseOn = () => env.sparseEnabled;
  menus['sparse'] = m('sparse', 'Sparse checkout', [
    {
      columns: 1,
      title: 'Arguments for enabling',
      when: () => !sparseOn(),
      bindings: [
        { kind: 'argument', key: '-i', description: 'Use sparse index', arg: '--sparse-index' },
      ],
    },
    {
      columns: 1,
      title: 'Actions',
      bindings: [
        { kind: 'command', key: 'e', description: 'Enable sparse checkout', command: 'sparse-enable', when: () => !sparseOn() },
        { kind: 'command', key: 'd', description: 'Disable sparse checkout', command: 'sparse-disable', when: sparseOn },
        { kind: 'command', key: 'r', description: 'Reapply rules', command: 'sparse-reapply', when: sparseOn },
        { kind: 'command', key: 's', description: 'Set directories', command: 'sparse-set' },
        { kind: 'command', key: 'a', description: 'Add directories', command: 'sparse-add' },
      ],
    },
  ]);

  // ---- R: bundle — magit-bundle (M-x only upstream; dispatch binding is a
  // recorded port addition). c is dual-mode like W c. ----
  menus['bundle'] = m('bundle', 'Bundle', [
    {
      columns: 1,
      bindings: [
        { kind: 'submenu', key: 'c', description: 'create', menu: 'bundle-create' },
        { kind: 'command', key: 'v', description: 'verify', command: 'bundle-verify' },
        { kind: 'command', key: 'l', description: 'list-heads', command: 'bundle-list-heads' },
      ],
    },
  ]);
  menus['bundle-create'] = m('bundle-create', 'Create bundle', [
    {
      columns: 1,
      title: 'Arguments',
      bindings: [
        { kind: 'argument', key: '-a', description: 'Include all refs', arg: '--all' },
        { kind: 'option', key: '-b', description: 'Include branches', arg: '--branches=' },
        { kind: 'option', key: '-t', description: 'Include tags', arg: '--tags=' },
        { kind: 'option', key: '-r', description: 'Include remotes', arg: '--remotes=' },
        { kind: 'option', key: '-g', description: 'Include refs', arg: '--glob=' },
        { kind: 'option', key: '-e', description: 'Exclude refs', arg: '--exclude=' },
        { kind: 'option', key: '-n', description: 'Limit number of commits', arg: '-n' },
        { kind: 'option', key: '=s', description: 'Limit to commits since', arg: '--since=' },
        { kind: 'option', key: '=u', description: 'Limit to commits until', arg: '--until=' },
      ],
    },
    {
      columns: 1,
      title: 'Actions',
      bindings: [
        { kind: 'command', key: 'c', description: 'create regular bundle', command: 'bundle-create-run' },
        { kind: 'command', key: 't', description: 'create tracked bundle', command: 'bundle-create-tracked' },
        { kind: 'command', key: 'u', description: 'update tracked bundle', command: 'bundle-update-tracked' },
      ],
    },
  ]);

  // ---- ! : run — magit-run ----
  menus['run'] = m('run', 'Running commands', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: '!', description: 'git subcommand in repository root', command: 'git-command-topdir' },
        { kind: 'command', key: 'p', description: 'git subcommand in working directory', command: 'git-command-cwd' },
        { kind: 'command', key: 's', description: 'shell command in repository root', command: 'shell-command-topdir' },
        { kind: 'command', key: 'S', description: 'shell command in working directory', command: 'shell-command-cwd' },
        { kind: 'command', key: 'k', description: 'gitk', command: 'spawn-gitk' },
        { kind: 'command', key: 'a', description: 'git gui', command: 'spawn-git-gui' },
        { kind: 'command', key: 'b', description: 'gitk --all', command: 'spawn-gitk-all' },
        { kind: 'command', key: 'g', description: 'git gui blame', command: 'spawn-git-gui-blame' },
        { kind: 'command', key: 'm', description: 'git mergetool', command: 'spawn-mergetool' },
        { kind: 'command', key: 'V', description: 'version info', command: 'version' },
        { kind: 'command', key: 'd', description: 'Toggle Git debug (stderr of failed value runs)', command: 'toggle-git-debug' },
        { kind: 'command', key: 'v', description: 'Toggle verbose refresh', command: 'toggle-verbose-refresh' },
      ],
    },
  ]);

  return menus;
}
