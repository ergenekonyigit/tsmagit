// Global test-isolation baseline (applies to every test file uniformly):
// detach the host's git config and disable interactive credential prompts so
// network-ish invocations stay non-interactive ([MAP:process]).
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_SYSTEM = '/dev/null';
process.env.GIT_TERMINAL_PROMPT = '0';
// Deterministic identity: fixtures no longer see the host's global gitconfig,
// so raw `git commit` calls inside tests need an identity from somewhere.
process.env.GIT_AUTHOR_NAME = 'Test User';
process.env.GIT_AUTHOR_EMAIL = 'test@example.com';
process.env.GIT_COMMITTER_NAME = 'Test User';
process.env.GIT_COMMITTER_EMAIL = 'test@example.com';
