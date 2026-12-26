import { once } from 'events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { expect, it, vi } from 'vitest';
import { startServer } from '../src/server';

it('refuses an invalid or unavailable autonomy policy and serves the next request', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'nbcli-http-policy-'));
  const config = path.join(root, '.mbf', 'mbf-governance.yaml');
  mkdirSync(path.dirname(config));
  vi.stubEnv('NSB_HTTP_TOKEN', 'fixture');
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(root);
  const server = startServer(0);
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Loopback API did not listen');
    const verify = () =>
      globalThis.fetch(`http://127.0.0.1:${address.port}/verify-autonomy`, {
        method: 'POST',
        headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
        body: JSON.stringify({ score: 0.9 }),
      });

    writeFileSync(config, '!private-sentinel [');
    const malformed = await verify();
    expect(malformed.status).toBe(503);
    expect(await malformed.json()).toEqual({ error: 'invalid_policy' });
    rmSync(config);
    mkdirSync(config);
    const unavailable = await verify();
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: 'unavailable_policy' });
    rmSync(config, { recursive: true });
    const recovered = await verify();
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toMatchObject({ allow: true });
  } finally {
    server.close();
    cwd.mockRestore();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
