import { describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findRepoRoot } from '../src/git/runner';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

describe('repository root discovery', () => {
  it('opens the submodule when launched from its gitdir', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tsmagit-root-'));
    const seed = path.join(temp, 'seed');
    const superproject = path.join(temp, 'superproject');
    fs.mkdirSync(seed);
    git(seed, ['init', '-q']);
    git(seed, ['config', 'user.name', 'Tester']);
    git(seed, ['config', 'user.email', 'tester@example.com']);
    fs.writeFileSync(path.join(seed, 'file.txt'), 'seed\n');
    git(seed, ['add', 'file.txt']);
    git(seed, ['commit', '-qm', 'initial']);

    fs.mkdirSync(superproject);
    git(superproject, ['init', '-q']);
    git(superproject, ['config', 'user.name', 'Tester']);
    git(superproject, ['config', 'user.email', 'tester@example.com']);
    git(superproject, [
      '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q',
      seed, 'modules/lib',
    ]);

    const moduleGitdir = path.join(superproject, '.git', 'modules', 'modules', 'lib');
    expect(findRepoRoot(moduleGitdir)).toBe(path.join(superproject, 'modules', 'lib'));
    expect(findRepoRoot(path.join(moduleGitdir, 'objects'))).toBe(path.join(superproject, 'modules', 'lib'));
  });
});
