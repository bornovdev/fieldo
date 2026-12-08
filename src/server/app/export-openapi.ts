import fs from 'node:fs/promises';
import path from 'node:path';
import { buildApp } from './app.js';

async function main() {
  const app = await buildApp();
  await app.ready();
  const spec = app.swagger();
  const outPath = path.resolve(process.cwd(), 'openapi.json');
  const tmpPath = path.resolve(process.cwd(), `.openapi.json.tmp-${process.pid}-${Date.now()}`);
  try {
    await fs.writeFile(tmpPath, JSON.stringify(spec, null, 2), 'utf8');
    await fs.rename(tmpPath, outPath);
    console.log(`Exported OpenAPI spec to ${outPath}`);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
