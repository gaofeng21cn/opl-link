import { z } from 'zod';
import { parseWireJson } from '../vendor/dsh-remote/packages/protocol/src/index.js';
import { qualifyPublic } from '../src/qualification.js';

try {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of process.stdin) { const value = Buffer.from(chunk); size += value.length; if (size > 20 * 1024) throw new Error('Invalid input.'); chunks.push(value); }
  const input = z.object({ gatewayAccessToken: z.string().min(16).max(8192), otherAccountAccessToken: z.string().min(16).max(8192) }).strict().parse(parseWireJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))));
  const receipt = await qualifyPublic(input);
  process.stdout.write(JSON.stringify(receipt) + '\n');
} catch {
  process.stdout.write(JSON.stringify({ schema: 'opl_link_public_qualification.v1', ok: false, code: 'QUALIFICATION_FAILED' }) + '\n');
  process.exitCode = 1;
}
