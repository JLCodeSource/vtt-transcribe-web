// @vitest-environment node
// scripts/check-commits.mjs: the commit rules for a pull request's own commits (beads vtt-z6b, vtt-commit-lint-no-empty).
import { describe, expect, it } from 'vitest';
import { checkMessage } from '../../scripts/check-commits.mjs';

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
