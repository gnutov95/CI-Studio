import { isMap, parseDocument, stringify } from 'yaml';

export const demoPackage = {
  name: 'studio-web', engines: { node: '>=22' },
  scripts: { lint: 'eslint .', test: 'vitest run', build: 'vite build' },
  devDependencies: { vite: '^7.0.0' },
};

export function detectPlan(manifest, files) {
  const fields = manifest.scripts ?? {};
  const declaredManager = /^(npm|pnpm|yarn)@/.exec(manifest.packageManager ?? '')?.[1];
  const manager = declaredManager ?? (files.has('pnpm-lock.yaml') ? 'pnpm' : files.has('yarn.lock') ? 'yarn' : 'npm');
  const install = {
    npm: files.has('package-lock.json') || files.has('npm-shrinkwrap.json') ? 'npm ci' : 'npm install',
    pnpm: files.has('pnpm-lock.yaml') ? 'pnpm install --frozen-lockfile' : 'pnpm install',
    yarn: files.has('yarn.lock') ? 'yarn install --immutable' : 'yarn install',
  }[manager];
  const yarnClassic = /^yarn@1\./.test(manifest.packageManager ?? '') || /^# yarn lockfile v1/m.test(files.get('yarn.lock') ?? '');
  const version = String(files.get('.nvmrc') ?? manifest.engines?.node ?? '').match(/(?:^|[^\d])(\d{2})(?=\D|$)/)?.[1] ?? '22';
  const buildDir = manifest.devDependencies?.next || manifest.dependencies?.next ? '' : 'dist/';
  return {
    version, manager, tags: '', artifacts: buildDir, trigger: 'both',
    install: yarnClassic ? install.replace('--immutable', '--frozen-lockfile') : install,
    jobs: [['lint', 'Линтинг'], ['test', 'Тесты'], ['build', 'Сборка']]
      .filter(([id]) => typeof fields[id] === 'string')
      .map(([id, title]) => ({ id, title, enabled: true, command: `${manager} run ${id}` })),
  };
}

function enabledJobs(plan) {
  if (!/^\d{2}$/.test(plan.version)) throw new Error('Укажите основную версию Node.js, например 22.');
  if (!plan.install.trim()) throw new Error('Укажите команду установки зависимостей.');
  const enabled = plan.jobs.filter(job => job.enabled);
  if (!enabled.length) throw new Error('Включите хотя бы одно задание.');
  for (const job of enabled) {
    if (!job.command.trim()) throw new Error(`Укажите команду для задания «${job.title}».`);
  }
  return enabled;
}

export function generatePipeline(plan, existing = '') {
  const old = existing.trim() ? parseDocument(existing, { uniqueKeys: true }) : null;
  if (old?.errors.length) throw new Error(old.errors[0].message);
  if (old && !isMap(old.contents) && old.contents !== null) throw new Error('В начале CI-файла ожидается YAML-словарь.');
  if (old?.directives.docEnd) throw new Error('Уберите завершающий маркер "..." из CI-файла перед добавлением заданий.');
  const enabled = enabledJobs(plan);
  const stages = [...new Set(enabled.map(job => job.id === 'build' ? 'build' : 'test'))];
  const base = old ? {} : { stages };
  const existingStages = old?.get('stages', true)?.items?.map(item => item.value);
  const preset = [
    { if: '$CI_PIPELINE_SOURCE == "merge_request_event"' },
    ...(plan.trigger === 'both' ? [{ if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH' }] : []),
  ];
  for (const job of enabled) {
    const usualStage = job.id === 'build' ? 'build' : 'test';
    const stage = old && !(existingStages ?? ['build', 'test', 'deploy']).includes(usualStage) ? '.post' : usualStage;
    let key = old ? `ci_studio_${job.id}` : job.id;
    for (let suffix = 2; old?.has(key) || Object.hasOwn(base, key); suffix++) key = `ci_studio_${job.id}_${suffix}`;
    const tags = plan.tags.split(',').map(tag => tag.trim()).filter(Boolean);
    base[key] = {
      stage, image: `node:${plan.version}`,
      ...(old ? { inherit: { default: false } } : {}),
      ...(tags.length ? { tags } : {}),
      before_script: [...(plan.manager === 'npm' ? [] : ['npm install --global corepack', 'corepack enable']), plan.install],
      script: [job.command],
      rules: preset,
      ...(job.id === 'build' && plan.artifacts.trim() ? {
        artifacts: { paths: [plan.artifacts.trim()], expire_in: '1 week' },
      } : {}),
    };
  }
  const yaml = stringify(base, { lineWidth: 0, aliasDuplicateObjects: false });
  return old ? `${existing}${existing.endsWith("\n") ? "\n" : "\n\n"}${yaml}` : yaml;
}

export const actionsPath = '.github/workflows/ci-studio.yml';

export function generateActions(plan, defaultBranch = 'main') {
  const enabled = enabledJobs(plan);
  const branch = defaultBranch.trim();
  if (plan.trigger === 'both' && (!branch || /[~^:?*\[\]\s\\]/.test(branch))) {
    throw new Error('Укажите имя основной ветки без шаблонов.');
  }
  const jobs = Object.fromEntries(enabled.map(job => [job.id, {
    name: job.title,
    'runs-on': 'ubuntu-latest',
    ...(job.id === 'build' && enabled.some(candidate => candidate.id !== 'build')
      ? { needs: enabled.filter(candidate => candidate.id !== 'build').map(candidate => candidate.id) }
      : {}),
    steps: [
      { uses: 'actions/checkout@v4', with: { 'persist-credentials': false } },
      { uses: 'actions/setup-node@v4', with: { 'node-version': plan.version } },
      ...(plan.manager === 'npm' ? [] : [{ name: 'Enable Corepack', run: 'npm install --global corepack\ncorepack enable' }]),
      { name: 'Install dependencies', run: plan.install },
      { name: job.title, run: job.command },
      ...(job.id === 'build' && plan.artifacts.trim() ? [{
        uses: 'actions/upload-artifact@v4',
        with: { name: 'build', path: plan.artifacts.trim(), 'if-no-files-found': 'error', 'retention-days': 7 },
      }] : []),
    ],
  }]));
  return stringify({
    name: 'CI Studio',
    on: { pull_request: {}, ...(plan.trigger === 'both' ? { push: { branches: [branch.replace(/[+!]/g, '\\$&')] } } : {}) },
    permissions: { contents: 'read' },
    jobs,
  }, { lineWidth: 0 }).replace(/^on:/m, "'on':");
}
