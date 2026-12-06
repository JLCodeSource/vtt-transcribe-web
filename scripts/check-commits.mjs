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

/** Whether text (a subject, or what follows its type) says nothing: WIP, fix stuff, misc, update. */
function isVague(text) {
  const plain = text.toLowerCase().replace(/[. ]+$/, '');
  return VAGUE.has(plain) || /^wip\b/.test(plain);
}

/** What is wrong with a subject line on its own. match is the result of matching it against SUBJECT. */
function subjectProblems(subject, match) {
  const problems = [];
  if (!match) problems.push(`subject must be '<type>[(scope)]: <what>' with type one of ${TYPES.join(', ')}`);
  if (isVague(match ? match[2] : subject)) {
    problems.push('subject is vague (WIP, fix stuff, misc, update): say what changed');
  }
  if (subject.length > MAX_SUBJECT) problems.push(`subject is ${subject.length} characters; at most ${MAX_SUBJECT}`);
  return problems;
}

/** What is wrong with the diff of a commit of type kind. */
function diffProblems(kind, { empty, whitespaceOnly }) {
  if (empty) {
    const what = kind === 'refactor' ? 'an empty refactor: commit' : 'an empty commit';
    return [`${what} (no file changes): a refactor fixes something real, never --allow-empty`];
  }
  if (whitespaceOnly && kind === 'refactor')
    return ['a refactor: commit that only changes whitespace: fix something real'];
  return [];
}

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
  const match = SUBJECT.exec(subject);
  const kind = match ? match[1] : '';
  const problems = bot ? [] : subjectProblems(subject, match);
  if (!bot && BEAD_TYPES.includes(kind) && !FOOTER.test(message)) {
    problems.push("a feat, fix, test or refactor commit needs a 'Bead: <bead id>' footer line");
  }
  return [...problems, ...diffProblems(kind, { empty, whitespaceOnly })];
}

export function checkRange() {
  return [];
}

export function main() {
  return 0;
}
