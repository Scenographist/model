// Independent test-only signing oracle. Keys are throwaway and never part of a reviewed authority.
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

switch (process.argv[2]) {
  case 'generate': {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    process.stdout.write(JSON.stringify({
      privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
      publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    }));
    break;
  }
  case 'sign': {
    const { key, message } = JSON.parse(readFileSync(0, 'utf8'));
    const privateKey = createPrivateKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'pkcs8' });
    process.stdout.write(sign(null, Buffer.from(message, 'base64'), privateKey).toString('base64'));
    break;
  }
  case 'wrong-key': {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    process.stdout.write(publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
    break;
  }
  default:
    process.exitCode = 1;
}
