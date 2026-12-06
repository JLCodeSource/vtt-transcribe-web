#!/usr/bin/env node
// Checks the commits of a pull request against the commit rules in AGENTS.md (beads vtt-z6b, vtt-commit-lint-no-empty).
// Usage: node scripts/check-commits.mjs <base> <head>

export const TYPES = [
  'feat',
  'fix',
  'test',
  'refactor',
  'docs',
  'chore',
  'ci',
  'deps',
  'build',
  'perf',
  'style',
  'revert',
];
const BEAD_TYPES = ['feat', 'fix', 'test', 'refactor'];
const MAX_SUBJECT = 72;
const VAGUE = new Set([
  'wip',
  'misc',
  'miscellaneous',
  'update',
  'updates',
  'stuff',
  'fix stuff',
  'fixes',
  'changes',
  'address review',
  'address review comments',
]);

const SUBJECT = new RegExp(`^(${TYPES.join('|')})(?:\\([^()\\s]+\\))?!?: (\\S.*)$`);
const BEAD_ID = '[a-z][a-z0-9]*-[A-Za-z0-9._-]+';
const FOOTER = new RegExp(`^Bead: ${BEAD_ID}(?:, ${BEAD_ID})*$`, 'm');

/**
 * What is wrong with one commit message (an empty array when it is fine).
 * empty: the commit changes no file. whitespaceOnly: it changes only whitespace. bot: a dependency bot wrote it.
 * @param {string} message
 * @param {{ empty?: boolean, whitespaceOnly?: boolean, bot?: boolean }} [options]
 * @returns {string[]}
 */
export function checkMessage(message, { empty = false, whitespaceOnly = false, bot = false } = {}) {
  const subject = (message.split('\n')[0] ?? '').trimEnd();
  if (subject.startsWith('Merge ') || subject.startsWith('Revert "')) return [];
  const problems = [];
  const match = SUBJECT.exec(subject);
  if (!bot) {
    if (!match) problems.push(`subject must be '<type>[(scope)]: <what>' with type one of ${TYPES.join(', ')}`);
    const what = (match ? match[2] : subject).toLowerCase().replace(/[. ]+$/, '');
    if (VAGUE.has(what) || /^wip\b/.test(what)) {
      problems.push('subject is vague (WIP, fix stuff, misc, update): say what changed');
    }
    if (/^wip\b/i.test(subject) && !match) {
      problems.push('subject is vague (WIP, fix stuff, misc, update): say what changed');
    }
    if (subject.length > MAX_SUBJECT) problems.push(`subject is ${subject.length} characters; at most ${MAX_SUBJECT}`);
    if (match && BEAD_TYPES.includes(match[1]) && !FOOTER.test(message)) {
      problems.push("a feat, fix, test or refactor commit needs a 'Bead: <bead id>' footer line");
    }
  }
  const isRefactor = match !== null && match[1] === 'refactor';
  if (empty) {
    const what = isRefactor ? 'an empty refactor: commit' : 'an empty commit';
    problems.push(`${what} (no file changes): a refactor fixes something real, never --allow-empty`);
  } else if (whitespaceOnly && isRefactor) {
    problems.push('a refactor: commit that only changes whitespace: fix something real');
  }
  return problems;
}
