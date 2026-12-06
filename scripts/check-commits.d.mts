/** What is wrong with one commit message (an empty array when it is fine). */
export function checkMessage(
  message: string,
  options?: { empty?: boolean; whitespaceOnly?: boolean; bot?: boolean },
): string[];
