const { readFile } = require('node:fs/promises');
const { join } = require('node:path');

const sourceFiles = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', '.nvmrc', '.gitlab-ci.yml'];

async function readProjectDirectory(directory) {
  const entries = await Promise.all(sourceFiles.map(async name => {
    try {
      return [name, await readFile(join(directory, name), 'utf8')];
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (name === 'package.json') throw new Error('В выбранной папке не найден package.json.');
      return null;
    }
  }));
  return entries.filter(Boolean);
}

module.exports = { readProjectDirectory };
