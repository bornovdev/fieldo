import fs from 'node:fs/promises';
import path from 'node:path';
import { buildApp } from './app.js';

async function main() {
  const app = await buildApp();
  await app.ready();
  const spec = app.swagger();
  const outPath = path.resolve(process.cwd(), 'openapi.json');
  await fs.writeFile(outPath, JSON.stringify(spec, null, 2), 'utf8');
  console.log(`Exported OpenAPI spec to ${outPath}`);
  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
