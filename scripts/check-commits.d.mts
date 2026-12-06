/** What is wrong with one commit message (an empty array when it is fine). */
export function checkMessage(
  message: string,
  options?: { empty?: boolean; whitespaceOnly?: boolean; bot?: boolean },
): string[];

/** One commit that breaks a rule: its short hash and subject, and what is wrong. */
export interface CommitFailure {
  label: string;
  problems: string[];
}

/** Check the commits in base..head (never history before base; merge commits are skipped). */
export function checkRange(base: string, head: string, repo?: string): CommitFailure[];

/** Entry point: argv holds the base and head (and optionally --repo <path>). Returns the exit status. */
export function main(argv: string[]): number;
