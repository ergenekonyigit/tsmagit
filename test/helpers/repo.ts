// Shared fixture helpers for git-layer tests (pure node).
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

export interface TestRepo {
  root: string;
  git(args: string[], opts?: { input?: string; allowFail?: boolean }): { stdout: string; code: number };
  write(file: string, content: string): void;
  append(file: string, content: string): void;
}

export function makeTestRepo(name = 'repo'): TestRepo {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tsmagit-${name}-`));
  const git = (args: string[], opts?: { input?: string; allowFail?: boolean }): { stdout: string; code: number } => {
    try {
      const stdout = execFileSync('git', args, { cwd: root, input: opts?.input ?? '', encoding: 'utf8' });
      return { stdout, code: 0 };
    } catch (e) {
      if (opts?.allowFail) {
        const err = e as { status?: number; stdout?: string };
        return { stdout: err.stdout ?? '', code: err.status ?? 1 };
      }
      throw e;
    }
  };
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test User']);
  git(['config', 'commit.gpgsign', 'false']);
  return {
    root,
    git,
    write: (file, content) => {
      const p = path.join(root, file);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    },
    append: (file, content) => fs.appendFileSync(path.join(root, file), content),
  };
}
