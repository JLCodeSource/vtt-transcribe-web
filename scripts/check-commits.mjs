#!/usr/bin/env node
// Checks the commits of a pull request against the commit rules in AGENTS.md (beads vtt-z6b, vtt-commit-lint-no-empty).
// Usage: node scripts/check-commits.mjs <base> <head>

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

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

/** Run git in repo and return the finished process; the caller reads the exit status. */
function git(repo, args) {
  return spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
}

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

/**
 * [hash, author name, message] of each commit base..head adds, oldest first, merge commits left out.
 * @returns {[string, string, string][]}
 */
function listCommits(base, head, repo) {
  const log = git(repo, ['log', '--no-merges', '--reverse', '-z', '--format=%H%x1f%an%x1f%B', `${base}..${head}`]);
  if (log.status !== 0) throw new Error(log.stderr.trim() || `git log ${base}..${head} failed`);
  return log.stdout
    .split('\0')
    .filter((entry) => entry.trim() !== '')
    .map((entry) => {
      const [sha, author, ...message] = entry.split('\x1f');
      return /** @type {[string, string, string]} */ ([sha, author, message.join('\x1f')]);
    });
}

/** Whether commit sha changes no file, and whether it changes only whitespace and blank lines. */
function diffKind(repo, sha) {
  const files = git(repo, ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', sha]).stdout.trim();
  if (files === '') return { empty: true, whitespaceOnly: false };
  const same = git(repo, ['diff-tree', '--root', '-r', '-w', '--ignore-blank-lines', '--quiet', sha]).status === 0;
  return { empty: false, whitespaceOnly: same };
}

/**
 * Check the commits in base..head; returns each commit with problems. Only the commits the range adds are looked at,
 * never history before base, and merge commits are not listed.
 * @param {string} base
 * @param {string} head
 * @param {string} [repo]
 * @returns {{ label: string, problems: string[] }[]}
 */
export function checkRange(base, head, repo = '.') {
  const failures = [];
  for (const [sha, author, message] of listCommits(base, head, repo)) {
    const { empty, whitespaceOnly } = diffKind(repo, sha);
    const problems = checkMessage(message, { empty, whitespaceOnly, bot: author === 'dependabot[bot]' });
    if (problems.length > 0)
      failures.push({ label: `${sha.trim().slice(0, 7)} ${message.trim().split('\n')[0]}`, problems });
  }
  return failures;
}

/**
 * Entry point: argv holds the base and head, and optionally --repo <path>. Returns the exit status: 1 when a commit
 * breaks a rule, 2 for a usage error or an unreadable range.
 * @param {string[]} argv
 */
export function main(argv) {
  const repoAt = argv.indexOf('--repo');
  const repo = repoAt === -1 ? '.' : (argv[repoAt + 1] ?? '.');
  const [base, head] = argv.filter((_, i) => repoAt === -1 || (i !== repoAt && i !== repoAt + 1));
  if (!base || !head) {
    console.error('usage: check-commits.mjs <base> <head> [--repo <path>]');
    return 2;
  }
  let failures;
  try {
    failures = checkRange(base, head, repo);
  } catch (error) {
    console.error(`commit check could not read the range: ${error instanceof Error ? error.message : error}`);
    return 2;
  }
  for (const { label, problems } of failures) {
    console.error(`commit ${label}`);
    for (const problem of problems) console.error(`  - ${problem}`);
  }
  return failures.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = main(process.argv.slice(2));
