/** Writes the verification server's secrets: test values only, made here. */
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const keyPair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).trim();
const lines = [
  'SESSION_SECRET=verification-only-secret-0123456789abcdef',
  'ANTHROPIC_API_KEY=fake-owner-key-for-verification',
  `ANTHROPIC_BASE_URL=http://localhost:${process.env.STUB_PORT ?? 5319}`,
  'APPLE_TEAM_ID=TESTTEAM01',
  'APPLE_KEY_ID=TESTKEY001',
  `APPLE_MUSIC_PRIVATE_KEY="${pem.replace(/\n/g, '\\n')}"`,
];
writeFileSync(join(import.meta.dirname, 'verification.env'), `${lines.join('\n')}\n`);
writeFileSync(
  join(import.meta.dirname, 'test-public-key.json'),
  JSON.stringify(keyPair.publicKey.export({ format: 'jwk' })),
);
console.log('wrote verification.env and test-public-key.json');
