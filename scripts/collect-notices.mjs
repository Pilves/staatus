import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
const sections = [];
const notice = /(?:^|\.)(?:licen[cs]e|notice|copyright|copying)(?:[.-]|$)/i;
const sorted = entries => entries.sort((a, b) => a.name.localeCompare(b.name));
for (const [directory, metadata] of Object.entries(lock.packages).sort(([a], [b]) => a.localeCompare(b))) {
  if (!directory) continue;
  let files;
  try { files = sorted(await readdir(directory, { withFileTypes: true })); }
  catch (error) {
    if (error.code === 'ENOENT') continue; // Optional packages for other operating systems.
    throw error;
  }
  const pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
  const texts = [];
  for (const file of files) {
    if (file.isFile() && notice.test(file.name)) texts.push(await readFile(join(directory, file.name), 'utf8'));
  }
  if (pkg.name?.startsWith('@img/sharp-libvips-')) {
    // These native packages carry their library-by-library notices and source links in their README.
    texts.push(await readFile(join(directory, 'README.md'), 'utf8'));
  }
  sections.push([directory + '@' + metadata.version, 'License: ' + (pkg.license?.type || pkg.license || metadata.license || 'see upstream package'), ...texts].join('\n'));
}

// Next ships additional compiled packages, including scoped names and webpack license files.
async function compiledNotices(directory) {
  for (const entry of sorted(await readdir(directory, { withFileTypes: true }))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await compiledNotices(path);
    else if (entry.isFile() && notice.test(entry.name)) sections.push(path + '\n' + await readFile(path, 'utf8'));
  }
}
await compiledNotices('node_modules/next/dist/compiled');
await mkdir('public/licenses', { recursive: true });
await writeFile('public/licenses/npm-dependencies.txt', sections.join('\n\n--------\n\n'));
