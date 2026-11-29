// Dev loop: Vite dev server for the renderer (hot reload) + Electron pointing at it.
import { createServer } from 'vite';
import { spawn, execSync } from 'node:child_process';
import { createRequire } from 'node:module';

execSync('npx tsc -p .', { stdio: 'inherit' });
const server = await createServer({ configFile: 'vite.config.ts' });
await server.listen();
const url = server.resolvedUrls.local[0];
const electron = createRequire(import.meta.url)('electron');
const child = spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, EMAILAPP_DEV_URL: url } });
child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
