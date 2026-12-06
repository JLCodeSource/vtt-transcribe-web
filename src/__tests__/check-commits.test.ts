// @vitest-environment node
// scripts/check-commits.mjs: the commit rules for a pull request's own commits (beads vtt-z6b, vtt-commit-lint-no-empty).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkMessage, checkRange, main } from '../../scripts/check-commits.mjs';

const FOOTER = '\n\nBead: vtt-x22';

describe('checkMessage', () => {
  it.each([
    'feat: add the thing',
    'fix(queue): stop the double start',
    'test: a failing test',
    'refactor: split the long function',
    'docs: explain the rule',
    'chore: tidy',
    'ci: run the check',
    'deps: bump vite',
    'build: pin the base image',
    'perf: cache the lookup',
    'style: format',
    'revert: undo the change',
    'feat!: drop the old endpoint',
  ])('passes a conventional subject with a bead footer: %s', (subject) => {
    expect(checkMessage(subject + FOOTER)).toEqual([]);
  });

  it.each([
    'Add the thing',
    'feature: add the thing',
    'feat add the thing',
    'feat:add the thing',
    'Feat: add',
    'feat: ',
  ])('rejects a subject without a conventional type: %j', (subject) => {
    expect(checkMessage(subject + FOOTER).some((p) => p.includes('type'))).toBe(true);
  });

  it('rejects a subject over 72 characters', () => {
    expect(checkMessage('feat: ' + 'x'.repeat(66) + FOOTER)).toEqual([]);
    const problems = checkMessage('feat: ' + 'x'.repeat(67) + FOOTER);
    expect(problems.some((p) => p.includes('73') && p.includes('72'))).toBe(true);
  });

  it.each([
    'feat: WIP',
    'wip: thing',
    'fix: fix stuff',
    'chore: misc',
    'chore: Update',
    'fix: updates.',
    'docs: address review',
  ])('rejects a vague subject: %s', (subject) => {
    expect(checkMessage(subject + FOOTER).some((p) => p.includes('vague'))).toBe(true);
  });

  it('accepts a subject that merely starts with a vague word', () => {
    expect(checkMessage('fix: update the retention sweeper to skip locked rows' + FOOTER)).toEqual([]);
  });

  it.each(['feat', 'fix', 'test', 'refactor'])('needs a bead footer on %s', (kind) => {
    expect(checkMessage(`${kind}: do it`).some((p) => p.includes('Bead:'))).toBe(true);
  });

  it.each(['docs', 'chore', 'ci', 'deps', 'build', 'perf', 'style', 'revert'])('needs no bead footer on %s', (kind) => {
    expect(checkMessage(`${kind}: do it`)).toEqual([]);
  });

  it('accepts a footer naming several beads after a body', () => {
    const message = 'fix: two things\n\nWhy.\n\nBead: vtt-a1, vtt-b-2\nCo-Authored-By: Someone <noreply@example.com>';
    expect(checkMessage(message)).toEqual([]);
  });

  it.each(['Bead:', 'Bead: ', 'Bead: not a bead', 'bead vtt-x22', 'Bead: vtt-x22 and more'])(
    'rejects a malformed bead footer: %j',
    (footer) => {
      expect(checkMessage(`fix: it\n\n${footer}`)).not.toEqual([]);
    },
  );

  it('allows merge commits', () => {
    expect(checkMessage('Merge pull request #1 from owner/beads/vtt-x22\n\nfeat: title')).toEqual([]);
    expect(checkMessage('Merge origin/main into beads/vtt-x22', { empty: true })).toEqual([]);
  });

  it('allows git revert subjects', () => {
    expect(checkMessage('Revert "feat: add the thing"\n\nThis reverts commit abc.')).toEqual([]);
  });

  it('exempts a bot commit from the subject and bead rules', () => {
    expect(checkMessage('Bump actions/checkout from 4 to 7', { bot: true })).toEqual([]);
    expect(checkMessage('feat: no footer', { bot: true })).toEqual([]);
  });

  it('rejects an empty commit, even from a bot', () => {
    expect(checkMessage('docs: nothing here', { empty: true }).some((p) => p.includes('empty commit'))).toBe(true);
    expect(checkMessage('chore(deps): bump', { empty: true, bot: true })).not.toEqual([]);
  });

  it('rejects an empty refactor and names it', () => {
    const problems = checkMessage('refactor: tidy' + FOOTER, { empty: true });
    expect(problems.some((p) => p.includes('empty refactor'))).toBe(true);
  });

  it('rejects a whitespace-only refactor', () => {
    const problems = checkMessage('refactor(queue): tidy' + FOOTER, { whitespaceOnly: true });
    expect(problems.some((p) => p.includes('whitespace'))).toBe(true);
  });

  it('accepts a whitespace-only change for other types', () => {
    expect(checkMessage('style: reindent' + FOOTER, { whitespaceOnly: true })).toEqual([]);
    expect(checkMessage('docs: reflow' + FOOTER, { whitespaceOnly: true })).toEqual([]);
  });
});

// The range check, against real git repositories built in a temporary directory.

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

// The node image of scripts/check.sh has no git; CI and the runner do.
describe.skipIf(!hasGit)('checkRange', () => {
  let repo: string;

  function gitAs(author: string, ...args: string[]): string {
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: author,
      GIT_COMMITTER_NAME: author,
      GIT_AUTHOR_EMAIL: 'author@example.invalid',
      GIT_COMMITTER_EMAIL: 'author@example.invalid',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
    };
    return execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  }

  const git = (...args: string[]) => gitAs('Test Author', ...args);

  function commit(message: string, file?: { name?: string; text: string }, author = 'Test Author'): string {
    if (file) {
      writeFileSync(join(repo, file.name ?? 'f.txt'), file.text);
      git('add', file.name ?? 'f.txt');
    }
    gitAs(author, 'commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  }

  const problems = (base = 'main', head = 'HEAD') =>
    Object.fromEntries(checkRange(base, head, repo).map((f) => [f.label, f.problems]));

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'check-commits-'));
    git('init', '-q', '-b', 'main');
    commit('not conventional at all', { text: 'one\n' });
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('passes good commits in the range', () => {
    git('switch', '-q', '-c', 'work');
    commit('test: pin it' + FOOTER, { text: 'two\n' });
    commit('feat: do it' + FOOTER, { text: 'three\n' });
    expect(problems()).toEqual({});
  });

  it('checks only the commits after the base', () => {
    git('switch', '-q', '-c', 'work');
    commit('Add the thing', { text: 'two\n' });
    commit('feat: do it' + FOOTER, { text: 'three\n' });
    expect(Object.keys(problems('main'))).toHaveLength(1);
    expect(problems('HEAD~1')).toEqual({});
  });

  it('reports a bad commit with its hash and subject', () => {
    git('switch', '-q', '-c', 'work');
    const sha = commit('Add the thing', { text: 'two\n' });
    const [[label, found]] = Object.entries(problems());
    expect(label.startsWith(sha.slice(0, 7))).toBe(true);
    expect(label).toContain('Add the thing');
    expect(found.some((p) => p.includes('type'))).toBe(true);
  });

  it('reports an empty commit', () => {
    git('switch', '-q', '-c', 'work');
    commit('docs: say nothing');
    const [[, found]] = Object.entries(problems());
    expect(found.some((p) => p.includes('empty commit'))).toBe(true);
  });

  it('reports an empty refactor', () => {
    git('switch', '-q', '-c', 'work');
    commit('refactor: nothing to see' + FOOTER);
    const [[, found]] = Object.entries(problems());
    expect(found.some((p) => p.includes('empty refactor'))).toBe(true);
  });

  it.each(['one  \n', '  one\n', 'one\n\n'])('reports a whitespace-only refactor: %j', (text) => {
    git('switch', '-q', '-c', 'work');
    commit('refactor: reindent' + FOOTER, { text });
    const [[, found]] = Object.entries(problems());
    expect(found.some((p) => p.includes('whitespace'))).toBe(true);
  });

  it('allows a merge of main into the branch', () => {
    git('switch', '-q', '-c', 'work');
    commit('feat: on the branch' + FOOTER, { name: 'g.txt', text: 'g\n' });
    git('switch', '-q', 'main');
    commit('chore: main moves', { name: 'h.txt', text: 'h\n' });
    git('switch', '-q', 'work');
    git('merge', '-q', '--no-ff', '-m', 'Merge origin/main into beads/vtt-x22', 'main');
    expect(problems('main~1')).toEqual({});
  });

  it('exempts a dependabot commit from the bead and subject rules', () => {
    git('switch', '-q', '-c', 'work');
    commit('Bump vite from 5 to 6', { text: 'two\n' }, 'dependabot[bot]');
    expect(problems()).toEqual({});
  });

  describe('main', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    afterEach(() => errors.mockClear());

    it('returns 0 on a clean range and 1 with the problems on stderr', () => {
      git('switch', '-q', '-c', 'work');
      commit('feat: do it' + FOOTER, { text: 'two\n' });
      expect(main(['main', 'HEAD', '--repo', repo])).toBe(0);
      commit('oops', { text: 'three\n' });
      expect(main(['main', 'HEAD', '--repo', repo])).toBe(1);
      expect(errors.mock.calls.flat().join('\n')).toContain('oops');
    });
  });
});

describe('main', () => {
  it('needs a base and a head', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(main(['main'])).toBe(2);
    expect(errors.mock.calls.flat().join('\n')).toContain('usage');
    errors.mockRestore();
  });
});
