import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { watchCsp } from './csp-watch';

// The real on-device pipeline (Whisper tiny from Hugging Face, ONNX Runtime wasm, workers/blob URLs) under the
// shipped CSP: it must transcribe and the browser must report no CSP violation.
test.setTimeout(600000);

test('real on-device Whisper runs with the CSP on, with no violations', async ({ page }) => {
  const csp = await watchCsp(page);
  await page.goto('/');
  expect(await page.locator('meta[http-equiv="Content-Security-Policy"]').count()).toBe(1);
  await page.getByLabel('Model size').selectOption('tiny');
  await page.getByTestId('file-input').setInputFiles(join(process.cwd(), 'e2e/fixtures/hello_conversation.mp3'));
  await page.getByRole('button', { name: 'Transcribe' }).click();
  await expect(page.locator('ol')).toContainText(/hello world/i, { timeout: 580000 });
  expect(await csp.all()).toEqual([]);
});
