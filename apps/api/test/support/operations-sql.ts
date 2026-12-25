import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The statements that DEPLOYMENT_AND_OPERATIONS.md §5 gives for a dump that was restored into another server: they clear the
 * transaction numbers of the orders (0063). The tests run the text of the document, so the two cannot differ.
 */
export function clearTransactionNumbers(): string {
  const doc = readFileSync(path.join(__dirname, '../../../../docs/DEPLOYMENT_AND_OPERATIONS.md'), 'utf8').replaceAll('\r\n', '\n');
  const blocks = [...doc.matchAll(/^ *```sql\n([\s\S]*?)^ *```$/gm)].map((m) => m[1]!).filter((sql) => sql.includes('content_tx'));
  if (blocks.length !== 1) throw new Error(`DEPLOYMENT_AND_OPERATIONS.md: one SQL block about content_tx is expected, found ${blocks.length}`);
  return blocks[0]!;
}
