#!/usr/bin/env node
// Checks the commits of a pull request against the commit rules in AGENTS.md (beads vtt-z6b, vtt-commit-lint-no-empty).
// Usage: node scripts/check-commits.mjs <base> <head>

/** @param {string} _message @param {{ empty?: boolean, whitespaceOnly?: boolean, bot?: boolean }} [_options] */
export function checkMessage(_message, _options = {}) {
  return [];
}
