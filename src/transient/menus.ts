// Complete transient menu map, 1:1 port of magit's dispatch + submenus
// (extracted from magit lisp/*.el transient-define-prefix forms).
import { Menu } from './engine';

const m = (name: string, title: string, groups: Menu['groups']): Menu => ({ name, title, groups });

export function buildDispatch(): Record<string, Menu> {
  const menus: Record<string, Menu> = {};

  // ---- top-level dispatch (? key) — mirrors magit-dispatch ----
  menus['dispatch'] = m('dispatch', 'Transient and dwim commands', [
    {
      columns: 2,
      bindings: [
        { kind: 'submenu', key: 'A', description: 'Apply (cherry-pick)', menu: 'cherry-pick' },
        { kind: 'submenu', key: 'b', description: 'Branching', menu: 'branch' },
        { kind: 'submenu', key: 'B', description: 'Bisecting', menu: 'bisect' },
        { kind: 'submenu', key: 'c', description: 'Committing', menu: 'commit' },
        { kind: 'command', key: 'C', description: 'Clone', command: 'clone' },
        { kind: 'submenu', key: 'd', description: 'Diffing', menu: 'diff' },
        { kind: 'submenu', key: 'D', description: 'Diff (change)', menu: 'diff-refresh' },
        { kind: 'submenu', key: 'f', description: 'Fetching', menu: 'fetch' },
        { kind: 'submenu', key: 'F', description: 'Pulling', menu: 'pull' },
        { kind: 'command', key: 'g', description: 'Refresh current buffer', command: 'refresh' },
        { kind: 'submenu', key: 'i', description: 'Ignore', menu: 'ignore' },
        { kind: 'command', key: 'I', description: 'Init', command: 'init' },
        { kind: 'submenu', key: 'l', description: 'Logging', menu: 'log' },
        { kind: 'submenu', key: 'L', description: 'Log (change)', menu: 'log-refresh' },
        { kind: 'submenu', key: 'm', description: 'Merging', menu: 'merge' },
        { kind: 'submenu', key: 'M', description: 'Remoting', menu: 'remote' },
        { kind: 'submenu', key: 'o', description: 'Submodules', menu: 'submodule' },
        { kind: 'submenu', key: 'O', description: 'Subtrees', menu: 'subtree' },
        { kind: 'submenu', key: 'P', description: 'Pushing', menu: 'push' },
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

  // ---- b: branch — magit-branch ----
  menus['branch'] = m('branch', 'Head branches', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 'b', description: 'Checkout branch/revision', command: 'branch-checkout' },
        { kind: 'command', key: 'c', description: 'Create new branch and checkout', command: 'branch-create-checkout' },
        { kind: 'command', key: 'n', description: 'Create new branch', command: 'branch-create' },
        { kind: 'command', key: 's', description: 'Create new spin-off branch', command: 'branch-spinoff' },
        { kind: 'command', key: 'S', description: 'Create new spin-out branch', command: 'branch-spinout' },
        { kind: 'command', key: 'm', description: 'Rename branch', command: 'branch-rename' },
        { kind: 'command', key: 'x', description: 'Reset branch to revision', command: 'branch-reset' },
        { kind: 'command', key: 'k', description: 'Delete branch', command: 'branch-delete' },
        { kind: 'submenu', key: 'C', description: 'Configure', menu: 'branch-config' },
        { kind: 'command', key: 'u', description: 'Set upstream', command: 'branch-set-upstream' },
        { kind: 'command', key: 'U', description: 'Unset upstream', command: 'branch-unset-upstream' },
      ],
    },
  ]);

  menus['branch-config'] = m('branch-config', 'Configure branch', [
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

  // ---- B: bisect — magit-bisect ----
  menus['bisect'] = m('bisect', 'Bisecting', [
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 'b', description: 'Bad', command: 'bisect-bad' },
        { kind: 'command', key: 'g', description: 'Good', command: 'bisect-good' },
        { kind: 'command', key: 'k', description: 'Skip', command: 'bisect-skip' },
        { kind: 'command', key: 'm', description: 'Mark', command: 'bisect-mark' },
        { kind: 'command', key: 'r', description: 'Reset', command: 'bisect-reset' },
        { kind: 'command', key: 'B', description: 'Run script', command: 'bisect-run' },
        { kind: 'command', key: 's', description: 'Start script', command: 'bisect-run-start' },
        { kind: 'command', key: 'S', description: 'Start', command: 'bisect-start' },
        { kind: 'command', key: 'l', description: 'Log', command: 'bisect-log' },
        { kind: 'command', key: 'w', description: 'Apply log', command: 'bisect-replay' },
      ],
    },
  ]);

  // ---- c: commit — magit-commit ----
  menus['commit'] = m('commit', 'Committing', [
    {
      columns: 2,
      bindings: [
        { kind: 'argument', key: '-a', description: 'Stage all modified and deleted', arg: '--all' },
        { kind: 'argument', key: '-e', description: 'Allow empty', arg: '--allow-empty' },
        { kind: 'argument', key: '-r', description: 'No verify (bypass hooks)', arg: '--no-verify' },
        { kind: 'argument', key: '--reset-author', description: 'Reset author', arg: '--reset-author' },
        { kind: 'command', key: 'c', description: 'Commit', command: 'commit-create' },
        { kind: 'command', key: 'a', description: 'Amend', command: 'commit-amend', args: ['--amend'] },
        { kind: 'command', key: 'e', description: 'Extend', command: 'commit-extend', args: ['--no-edit', '--amend'] },
        { kind: 'command', key: 'w', description: 'Reword', command: 'commit-reword', args: ['--only', '--amend'] },
        { kind: 'command', key: 'f', description: 'Fixup', command: 'commit-fixup' },
        { kind: 'command', key: 'F', description: 'Instant fixup', command: 'commit-instant-fixup' },
        { kind: 'command', key: 's', description: 'Squash', command: 'commit-squash' },
        { kind: 'command', key: 'S', description: 'Instant squash', command: 'commit-instant-squash' },
        { kind: 'command', key: 'A', description: 'Fixup with message edit (augment)', command: 'commit-augment' },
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
      columns: 1,
      bindings: [
        { kind: 'argument', key: '-w', description: 'Ignore whitespace', arg: '-w' },
        { kind: 'argument', key: '-b', description: 'Ignore whitespace changes', arg: '-b' },
        { kind: 'argument', key: '-M', description: 'Detect renames', arg: '-M' },
        { kind: 'argument', key: '-C', description: 'Detect copies', arg: '-C' },
        { kind: 'argument', key: '-U0', description: 'Context 0', arg: '-U0' },
        { kind: 'argument', key: '-U5', description: 'Context 5', arg: '-U5' },
        { kind: 'command', key: 'g', description: 'Refresh buffer', command: 'refresh' },
        { kind: 'command', key: 's', description: 'Set and exit', command: 'refresh' },
        { kind: 'command', key: 't', description: 'Toggle hunk refinement', command: 'toggle-refine-hunk' },
        { kind: 'command', key: 'F', description: 'Toggle file filter', command: 'toggle-file-filter' },
        { kind: 'command', key: 'r', description: 'Switch range type', command: 'switch-range-type' },
        { kind: 'command', key: 'f', description: 'Flip revisions', command: 'flip-revs' },
      ],
    },
  ]);

  // ---- f: fetch — magit-fetch ----
  menus['fetch'] = m('fetch', 'Fetch from remote(s)', [
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 'p', description: 'from pushremote', command: 'fetch-pushremote' },
        { kind: 'command', key: 'u', description: 'from upstream', command: 'fetch-upstream' },
        { kind: 'command', key: 'e', description: 'elsewhere', command: 'fetch-other' },
        { kind: 'command', key: 'a', description: 'all remotes', command: 'fetch-all' },
        { kind: 'command', key: 'o', description: 'another branch', command: 'fetch-branch' },
        { kind: 'command', key: 'r', description: 'explicit refspec', command: 'fetch-refspec' },
        { kind: 'command', key: 'm', description: 'submodules', command: 'fetch-modules' },
      ],
    },
  ]);

  // ---- F: pull — magit-pull ----
  menus['pull'] = m('pull', 'Pull into', [
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 'p', description: 'from pushremote', command: 'pull-pushremote' },
        { kind: 'command', key: 'u', description: 'from upstream', command: 'pull-upstream' },
        { kind: 'command', key: 'e', description: 'elsewhere', command: 'pull-other' },
        { kind: 'command', key: 'f', description: 'fetch remotes', command: 'fetch-all-no-prune' },
        { kind: 'command', key: 'F', description: 'fetch remotes and prune', command: 'fetch-all-prune' },
        { kind: 'command', key: 'o', description: 'another branch', command: 'fetch-branch' },
        { kind: 'command', key: 's', description: 'explicit refspec', command: 'fetch-refspec' },
        { kind: 'command', key: 'm', description: 'submodules', command: 'fetch-modules' },
      ],
    },
  ]);

  // ---- P: push — magit-push ----
  menus['push'] = m('push', 'Push', [
    {
      columns: 2,
      bindings: [
        { kind: 'argument', key: '-f', description: 'Force', arg: '--force-with-lease' },
        { kind: 'argument', key: '-d', description: 'Dry run', arg: '--dry-run' },
        { kind: 'argument', key: '-u', description: 'Set upstream', arg: '--set-upstream' },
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
  ]);

  // ---- l: log — magit-log ----
  menus['log'] = m('log', 'Logging', [
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 'l', description: 'current branch', command: 'log-current' },
        { kind: 'command', key: 'h', description: 'HEAD', command: 'log-head' },
        { kind: 'command', key: 'L', description: 'local branches', command: 'log-branches' },
        { kind: 'command', key: 'b', description: 'all branches', command: 'log-all-branches' },
        { kind: 'command', key: 'a', description: 'all references', command: 'log-all' },
        { kind: 'command', key: 'R', description: 'reflog', command: 'reflog' },
        { kind: 'command', key: 'H', description: 'reflog HEAD', command: 'reflog-head' },
        { kind: 'command', key: 's', description: 'shortlog', command: 'shortlog' },
        { kind: 'command', key: 'o', description: 'other', command: 'log-other' },
        { kind: 'command', key: 'm', description: 'merged', command: 'log-merged' },
        { kind: 'command', key: 'i', description: 'index wip', command: 'log-index-wip' },
        { kind: 'command', key: 'w', description: 'worktree wip', command: 'log-worktree-wip' },
      ],
    },
  ]);

  menus['log-refresh'] = m('log-refresh', 'Change log arguments', [
    {
      columns: 1,
      bindings: [
        { kind: 'argument', key: '-n50', description: 'Limit 50', arg: '-n50' },
        { kind: 'argument', key: '-n100', description: 'Limit 100', arg: '-n100' },
        { kind: 'argument', key: '-n500', description: 'Limit 500', arg: '-n500' },
        { kind: 'argument', key: '-g', description: 'graph', arg: '--graph' },
        { kind: 'argument', key: '-p', description: '+patch', arg: '-p' },
        { kind: 'command', key: 'g', description: 'Refresh buffer', command: 'refresh' },
      ],
    },
  ]);

  // ---- m: merge — magit-merge ----
  menus['merge'] = m('merge', 'Merging', [
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 'm', description: 'Merge', command: 'merge-plain' },
        { kind: 'command', key: 'e', description: 'Merge and edit message', command: 'merge-editmsg' },
        { kind: 'command', key: 'n', description: "Merge but don't commit", command: 'merge-nocommit', args: ['--no-commit'] },
        { kind: 'command', key: 's', description: 'Squash merge', command: 'merge-squash', args: ['--squash'] },
        { kind: 'command', key: 'a', description: 'Absorb (fast-forward)', command: 'merge-absorb', args: ['--ff-only'] },
        { kind: 'command', key: 'p', description: 'Preview merge', command: 'merge-preview' },
        { kind: 'command', key: 'd', description: 'Dissolve (ff only)', command: 'merge-dissolve', args: ['--ff-only'] },
        { kind: 'command', key: 'm2', description: 'Commit merge', command: 'commit-create' },
        { kind: 'command', key: 'a2', description: 'Abort merge', command: 'merge-abort' },
      ],
    },
  ]);

  // ---- M: remote — magit-remote ----
  menus['remote'] = m('remote', 'Remotes', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 'a', description: 'Add', command: 'remote-add' },
        { kind: 'command', key: 'r', description: 'Rename', command: 'remote-rename' },
        { kind: 'command', key: 'k', description: 'Remove', command: 'remote-remove' },
        { kind: 'command', key: 'u', description: 'Set url', command: 'remote-set-url' },
        { kind: 'command', key: 'C', description: 'Configure', command: 'remote-configure' },
        { kind: 'command', key: 'p', description: 'Prune stale branches', command: 'remote-prune' },
      ],
    },
  ]);

  // ---- z: stash — magit-stash ----
  menus['stash'] = m('stash', 'Stashing', [
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 'z', description: 'both', command: 'stash-both' },
        { kind: 'command', key: 'i', description: 'index', command: 'stash-index', args: ['--keep-index'] },
        { kind: 'command', key: 'w', description: 'worktree', command: 'stash-worktree' },
        { kind: 'command', key: 'x', description: 'keeping index', command: 'stash-keep-index' },
        { kind: 'command', key: 'P', description: 'push', command: 'stash-push' },
        { kind: 'command', key: 'Z', description: 'snapshot both', command: 'snapshot-both' },
        { kind: 'command', key: 'I', description: 'snapshot index', command: 'snapshot-index' },
        { kind: 'command', key: 'W', description: 'snapshot worktree', command: 'snapshot-worktree' },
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
  menus['rebase'] = m('rebase', 'Rebasing onto', [
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 'p', description: 'pushremote', command: 'rebase-pushremote' },
        { kind: 'command', key: 'u', description: 'upstream', command: 'rebase-upstream' },
        { kind: 'command', key: 'e', description: 'elsewhere', command: 'rebase-other' },
        { kind: 'command', key: 'i', description: 'interactively', command: 'rebase-interactive' },
        { kind: 'command', key: 's', description: 'a subset', command: 'rebase-subset' },
        { kind: 'command', key: 'f', description: 'to autosquash', command: 'rebase-autosquash' },
        { kind: 'command', key: 'w', description: 'to reword a commit', command: 'rebase-reword' },
        { kind: 'command', key: 'k', description: 'to remove a commit', command: 'rebase-remove' },
        { kind: 'command', key: 'r', description: 'Continue', command: 'rebase-continue' },
        { kind: 'command', key: 's', description: 'Skip', command: 'rebase-skip' },
        { kind: 'command', key: 'e', description: 'Edit', command: 'rebase-edit-todo' },
        { kind: 'command', key: 'a', description: 'Abort', command: 'rebase-abort' },
      ],
    },
  ]);

  // ---- t: tag — magit-tag ----
  menus['tag'] = m('tag', 'Tags', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 't', description: 'Create tag', command: 'tag-create' },
        { kind: 'command', key: 'r', description: 'Create release tag', command: 'tag-release' },
        { kind: 'command', key: 'k', description: 'Delete tag', command: 'tag-delete' },
        { kind: 'command', key: 'p', description: 'Prune tags missing on remote', command: 'tag-prune' },
      ],
    },
  ]);

  // ---- T: notes — magit-notes ----
  menus['notes'] = m('notes', 'Notes', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 'T', description: 'Edit note (on commit at point)', command: 'notes-edit' },
        { kind: 'command', key: 'r', description: 'Remove note', command: 'notes-remove' },
        { kind: 'command', key: 'p', description: 'Prune notes', command: 'notes-prune' },
      ],
    },
  ]);

  // ---- V: revert — magit-revert ----
  menus['revert'] = m('revert', 'Reverting', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 'V', description: 'Revert commit(s) and commit', command: 'revert-commit' },
        { kind: 'command', key: 'v', description: "Revert changes but don't commit", command: 'revert-nocommit', args: ['--no-commit'] },
        { kind: 'command', key: 'r', description: 'Continue', command: 'sequencer-continue' },
        { kind: 'command', key: 's', description: 'Skip', command: 'sequencer-skip' },
        { kind: 'command', key: 'a', description: 'Abort', command: 'sequencer-abort' },
      ],
    },
  ]);

  // ---- A: cherry-pick — magit-cherry-pick ----
  menus['cherry-pick'] = m('cherry-pick', 'Cherry applying', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 'A', description: 'Pick (copy commits)', command: 'cherry-copy' },
        { kind: 'command', key: 'a', description: 'Apply changes', command: 'cherry-apply' },
        { kind: 'command', key: 'h', description: 'Harvest commits', command: 'cherry-harvest' },
        { kind: 'command', key: 'm', description: 'Squash (don\u2019t commit)', command: 'merge-squash', args: ['--squash'] },
        { kind: 'command', key: 'd', description: 'Donate commits', command: 'cherry-donate' },
        { kind: 'command', key: 'n', description: 'Spinout commits', command: 'cherry-spinout' },
        { kind: 'command', key: 's', description: 'Spinoff commits', command: 'cherry-spinoff' },
        { kind: 'command', key: 'r', description: 'Continue sequence', command: 'sequencer-continue' },
        { kind: 'command', key: 's2', description: 'Skip commit', command: 'sequencer-skip' },
        { kind: 'command', key: 'a', description: 'Abort sequence', command: 'sequencer-abort' },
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
        { kind: 'command', key: 't', description: 'Shared at top level (.git/info/exclude)', command: 'gitignore-topdir' },
        { kind: 'command', key: 's', description: 'In sub directory (.gitignore in cwd subdir)', command: 'gitignore-subdir' },
        { kind: 'command', key: 'p', description: 'Privately for repo (.git/info/exclude)', command: 'gitignore-gitdir' },
        { kind: 'command', key: 'g', description: 'Globally (~/.config/git/ignore)', command: 'gitignore-system' },
      ],
    },
  ]);

  // ---- w/W: am/patch ----
  menus['am'] = m('am', 'Apply patches', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 'w', description: 'Apply patches (mbox)', command: 'am-apply-patches' },
        { kind: 'command', key: 'm', description: 'Apply maildir', command: 'am-apply-maildir' },
        { kind: 'command', key: 'a', description: 'Apply plain patch', command: 'patch-apply' },
        { kind: 'command', key: 'r', description: 'Continue', command: 'am-continue' },
        { kind: 'command', key: 's', description: 'Skip', command: 'am-skip' },
        { kind: 'command', key: 'a', description: 'Abort', command: 'am-abort' },
      ],
    },
  ]);

  menus['patch'] = m('patch', 'Create and apply patches', [
    {
      columns: 1,
      bindings: [
        { kind: 'command', key: 'c', description: 'Create patches', command: 'patch-create' },
        { kind: 'command', key: 's', description: 'Save diff as patch', command: 'patch-save' },
        { kind: 'command', key: 'a', description: 'Apply plain patch', command: 'patch-apply' },
        { kind: 'command', key: 'r', description: 'Request pull', command: 'request-pull' },
      ],
    },
  ]);

  // ---- o/O: submodule/subtree ----
  menus['submodule'] = m('submodule', 'Submodules', [
    {
      columns: 2,
      bindings: [
        { kind: 'command', key: 'a', description: 'Add', command: 'submodule-add' },
        { kind: 'command', key: 'f', description: 'Fetch modules', command: 'fetch-modules' },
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
      bindings: [
        { kind: 'command', key: 'p', description: 'Push subtree to remote', command: 'subtree-push' },
        { kind: 'command', key: 's', description: 'Extract subtree as its own project branch', command: 'subtree-split' },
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
      ],
    },
  ]);

  return menus;
}
