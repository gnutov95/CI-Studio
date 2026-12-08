import { actionsPath } from './pipeline.js';
import { checkResult, gitlabArtifact } from './ci-data.js';

const nodeProjectFiles = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', '.nvmrc'];

function decodeFile(content) {
  return new TextDecoder().decode(Uint8Array.from(atob(content), character => character.charCodeAt(0)));
}

async function readFiles(names, readFile) {
  const results = await Promise.all(names.map(async name => {
    try {
      return [name, decodeFile((await readFile(name)).content)];
    } catch (error) {
      if (error.status !== 404 || name === 'package.json') throw error;
      return null;
    }
  }));
  return new Map(results.filter(Boolean));
}

async function request(url, options = {}, format = 'json') {
  const { followArchive, ...init } = options;
  const result = window.ciDesktop
    ? await window.ciDesktop.request(url, options)
    : await fetch(url, { ...init, redirect: followArchive ? 'follow' : 'error', signal: AbortSignal.timeout(45000) })
        .then(async response => ({ status: response.status, text: await response.text() }));
  if (result.status >= 400) {
    let message;
    try {
      const value = JSON.parse(result.text);
      message = value?.error?.message ?? value?.message ?? value?.error;
    } catch { /* Proxy responses may be HTML or plain text. */ }
    const failure = new Error(`HTTP ${result.status}${message ? `: ${typeof message === 'string' ? message : JSON.stringify(message)}` : ''}`);
    failure.status = result.status;
    throw failure;
  }
  if (format === 'text') return result.text;
  try { return JSON.parse(result.text); }
  catch { throw new Error(`Сервис вернул ответ другого формата (HTTP ${result.status}).`); }
}

async function downloadArtifact(url, headers, id) {
  const filename = `ci-artifact-${id}.zip`;
  if (window.ciDesktop) return window.ciDesktop.downloadArtifact(url, headers, filename);
  const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(45000) });
  if (!response.ok) throw new Error(`Артефакт недоступен (HTTP ${response.status}).`);
  const objectUrl = URL.createObjectURL(await response.blob());
  Object.assign(document.createElement('a'), { href: objectUrl, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  return true;
}

async function pages(load, select = result => result) {
  const results = [];
  for (let page = 1; page <= 10; page++) {
    const rows = select(await load(page));
    results.push(...rows);
    if (rows.length < 100) break;
  }
  return results;
}

async function knownOrUnknown(name, load) {
  try { return await load(); }
  catch (error) { return checkResult('warning', name, `Не удалось подтвердить через API: ${error.message}`); }
}

function runRow(run, name, ref) {
  return { id: run.id, name, ref, status: run.conclusion ?? run.status, date: run.created_at };
}

function jobRow(job, runner) {
  return { id: job.id, name: job.name, status: job.conclusion ?? job.status, runner };
}

function serviceUrl(value, allowHttp, message) {
  let url;
  try { url = new URL(value.trim()); }
  catch { throw new Error(message); }
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && allowHttp(url))) || url.username || url.password || url.search || url.hash) {
    throw new Error(message);
  }
  return url.href.replace(/\/$/, '');
}

export function gitlab(settings) {
  const desktop = Boolean(window.ciDesktop);
  const host = serviceUrl(settings.host, () => desktop && settings.allowHttp === true, desktop
    ? 'Укажите адрес HTTPS или разрешите подключение по HTTP в настройках GitLab.'
    : 'В браузере нужен адрес HTTPS. Подключение к GitLab по HTTP доступно в десктопном приложении.');
  const base = `${host}/api/v4/projects/${encodeURIComponent(settings.project.trim())}`;
  const headers = settings.token ? { 'PRIVATE-TOKEN': settings.token } : {};
  function call(path = '', data) {
    return request(base + path, {
      method: data ? 'POST' : 'GET',
      headers: { ...headers, ...(data ? { 'Content-Type': 'application/json' } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
  }
  return {
    async load() {
      const project = await call();
      const ref = settings.ref.trim() || project.default_branch;
      if (!ref) throw new Error('У проекта отсутствует ветка по умолчанию.');
      if (project.ci_config_path && project.ci_config_path !== '.gitlab-ci.yml') {
        throw new Error(`В проекте используется другой путь CI-файла: ${project.ci_config_path}`);
      }
      const branch = await call(`/repository/branches/${encodeURIComponent(ref)}`);
      const sha = branch.commit.id;
      const files = await readFiles([...nodeProjectFiles, '.gitlab-ci.yml'],
        name => call(`/repository/files/${encodeURIComponent(name)}?ref=${encodeURIComponent(sha)}`));
      return { ref, sha, files, name: project.path, id: project.id, defaultBranch: project.default_branch };
    },
    lint: (content, ref) => call('/ci/lint', { content, ref, dry_run: true, include_jobs: true }),
    async runs(ref) {
      const query = new URLSearchParams({ per_page: '30', ...(ref ? { ref } : {}) });
      const runs = await call(`/pipelines?${query}`);
      return runs.map(run => runRow(run, run.name || `Пайплайн #${run.iid ?? run.id}`, run.ref));
    },
    async runDetails(id) {
      const rows = await pages(page => call(`/pipelines/${id}/jobs?per_page=100&page=${page}`));
      return {
        jobs: rows.map(job => jobRow(job, job.runner?.description)),
        artifacts: rows.flatMap(job => {
          const artifact = gitlabArtifact(job);
          return artifact ? [{ ...artifact, job: job.name }] : [];
        }),
      };
    },
    jobLog: id => request(`${base}/jobs/${id}/trace`, { headers, followArchive: Boolean(window.ciDesktop) }, 'text'),
    download: id => downloadArtifact(`${base}/jobs/${id}/artifacts`, headers, id),
    async environment(plan, repo) {
      const freshness = knownOrUnknown('Целевая ветка', async () => {
        const branch = await call(`/repository/branches/${encodeURIComponent(repo.ref)}`);
        return branch.commit.id === repo.sha
          ? checkResult('ok', 'Целевая ветка', `${repo.ref} соответствует загруженному коммиту.`)
          : checkResult('error', 'Целевая ветка изменилась', 'Загрузите проект заново, чтобы опубликовать изменения поверх актуального коммита.');
      });
      const runners = knownOrUnknown('Раннеры GitLab', async () => {
        const list = await call('/runners?status=online&per_page=100');
        const candidates = list.filter(runner => runner.online !== false && runner.paused !== true);
        if (!candidates.length) return checkResult('warning', 'Раннеры GitLab', 'API не показал подключённых онлайн-раннеров. Задания могут ждать в очереди.');
        const wanted = plan.tags.split(',').map(tag => tag.trim()).filter(Boolean);
        const details = await Promise.allSettled(candidates.slice(0, 10).map(runner =>
          runner.tag_list && typeof runner.run_untagged === 'boolean' ? runner : call(`/runners/${runner.id}`)));
        const matching = details.some(result => {
          if (result.status !== 'fulfilled') return false;
          const runner = result.value;
          if (runner.paused || runner.online === false) return false;
          return wanted.length ? wanted.every(tag => runner.tag_list?.includes(tag)) : runner.run_untagged === true;
        });
        return matching
          ? checkResult('ok', 'Раннеры GitLab', 'Найден онлайн-раннер с подходящими тегами или разрешением на запуск без тегов. Доступ для ветки и поддержка образа зависят от конфигурации раннера.')
          : checkResult('warning', 'Раннеры GitLab', `Онлайн-раннеров видно: ${candidates.length}. Совпадение тегов или приём заданий без тегов подтвердить не удалось.`);
      });
      return Promise.all([freshness, runners]);
    },
    async publish(content, repo, branch, onCommit) {
      const current = await call(`/repository/branches/${encodeURIComponent(repo.ref)}`);
      if (current.commit.id !== repo.sha) throw new Error('Ветка изменилась. Загрузите проект заново перед публикацией.');
      if (!branch) {
        branch = `ci-studio/${crypto.randomUUID().slice(0, 12)}`;
        await call('/repository/commits', {
          branch, start_sha: repo.sha, commit_message: 'Configure GitLab CI',
          actions: [{ action: repo.files.has('.gitlab-ci.yml') ? 'update' : 'create', file_path: '.gitlab-ci.yml', content }],
        });
        onCommit(branch);
      }
      return call('/merge_requests', { source_branch: branch, target_branch: repo.ref, title: 'Configure GitLab CI', remove_source_branch: true });
    },
  };
}

export function github(settings) {
  const name = settings.repository?.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '').replace(/\.git$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(name ?? '') || name.split('/').some(segment => segment === '.' || segment === '..')) {
    throw new Error('Укажите репозиторий в формате owner/repo или ссылку на github.com.');
  }
  const base = `https://api.github.com/repos/${name}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    ...(settings.token?.trim() ? { Authorization: `Bearer ${settings.token.trim()}` } : {}),
  };
  function call(path = '', method = 'GET', data) {
    return request(base + path, {
      method,
      headers: { ...headers, ...(data ? { 'Content-Type': 'application/json' } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
  }
  const branchInfo = ref => call(`/branches/${encodeURIComponent(ref)}`);
  const contentAt = (file, ref) => call(`/contents/${file}?ref=${encodeURIComponent(ref)}`);
  async function optionalRead(path) {
    try { return await path(); }
    catch (error) { if (error.status !== 404) throw error; return null; }
  }

  return {
    async load() {
      const repository = await call();
      const ref = settings.ref.trim() || repository.default_branch;
      if (!ref) throw new Error('У репозитория отсутствует ветка по умолчанию.');
      const branch = await branchInfo(ref);
      const sha = branch.commit.sha;
      const [files, workflows] = await Promise.all([
        readFiles(nodeProjectFiles, file => contentAt(file, sha)),
        optionalRead(() => contentAt('.github/workflows', sha)),
      ]);
      if (workflows && !Array.isArray(workflows)) throw new Error('Путь .github/workflows занят файлом.');
      const paths = new Set((workflows ?? []).map(file => file.path.toLowerCase()));
      let path = actionsPath;
      for (let suffix = 2; paths.has(path.toLowerCase()); suffix++) path = actionsPath.replace('.yml', `-${suffix}.yml`);
      return { name: repository.name, defaultBranch: repository.default_branch, ref, sha, files, path };
    },
    async runs(ref) {
      const query = new URLSearchParams({ per_page: '30', ...(ref ? { branch: ref } : {}) });
      const result = await call(`/actions/runs?${query}`);
      return result.workflow_runs.map(run => runRow(run, run.display_title || run.name || `Запуск #${run.run_number}`, run.head_branch));
    },
    async runDetails(id) {
      const [jobs, archives] = await Promise.all([
        pages(page => call(`/actions/runs/${id}/jobs?per_page=100&page=${page}`), result => result.jobs),
        pages(page => call(`/actions/runs/${id}/artifacts?per_page=100&page=${page}`), result => result.artifacts)
          .then(items => ({ items }), error => ({ items: [], error: error.message })),
      ]);
      return {
        jobs: jobs.map(job => jobRow(job, job.runner_name)),
        artifacts: archives.items.map(item => ({ id: item.id, name: item.name, size: item.size_in_bytes, expired: item.expired })),
        artifactsError: archives.error,
      };
    },
    jobLog: id => request(`${base}/actions/jobs/${id}/logs`, { headers, followArchive: true }, 'text'),
    download: id => downloadArtifact(`${base}/actions/artifacts/${id}/zip`, headers, id),
    async environment(_plan, repo) {
      const freshness = knownOrUnknown('Целевая ветка', async () => {
        const branch = await branchInfo(repo.ref);
        return branch.commit.sha === repo.sha
          ? checkResult('ok', 'Целевая ветка', `${repo.ref} соответствует загруженному коммиту.`)
          : checkResult('error', 'Целевая ветка изменилась', 'Загрузите проект заново перед публикацией.');
      });
      const access = knownOrUnknown('Права на репозиторий', async () => {
        const info = await call();
        if (info.archived || info.disabled) return checkResult('error', 'Репозиторий недоступен для записи', 'Репозиторий архивирован или отключён.');
        if (info.permissions?.push === false) return checkResult('error', 'Запись в репозиторий', 'GitHub сообщает, что текущий пользователь не может отправлять изменения.');
        return checkResult('info', 'Права токена', 'Для публикации требуются Contents, Workflows и Pull requests на запись. Доступ конкретного токена подтверждается при записи.');
      });
      const policy = knownOrUnknown('Политика GitHub Actions', async () => {
        const current = await call('/actions/permissions');
        if (current.enabled === false) return checkResult('warning', 'GitHub Actions выключен', 'Файл можно опубликовать, но Actions не запустит сборку, пока не включён в настройках.');
        if (current.enabled && current.allowed_actions === 'all') return checkResult('ok', 'Политика GitHub Actions', 'Actions включён, политика репозитория разрешает используемые actions.');
        return checkResult('warning', 'Политика GitHub Actions', 'Проверьте разрешения используемых actions и требования к закреплению их версий.');
      });
      return Promise.all([freshness, access, policy]);
    },
    async publish(repo, draft) {
      const branch = await optionalRead(() => branchInfo(draft.branch));
      if (!branch) {
        const baseBranch = await branchInfo(repo.ref);
        if (baseBranch.commit.sha !== repo.sha) throw new Error('Ветка изменилась. Загрузите проект заново перед публикацией.');
        await call('/git/refs', 'POST', { ref: `refs/heads/${draft.branch}`, sha: repo.sha });
      }
      const existing = await optionalRead(() => contentAt(repo.path, draft.branch));
      if (existing) {
        if (decodeFile(existing.content) !== draft.content) throw new Error('В рабочей ветке уже есть другой файл workflow.');
      } else {
        const bytes = new TextEncoder().encode(draft.content);
        const content = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
        await call(`/contents/${repo.path}`, 'PUT', {
          message: 'Add CI Studio workflow', branch: draft.branch, content,
        });
      }
      const params = new URLSearchParams({ state: 'open', head: `${name.split('/')[0]}:${draft.branch}`, base: repo.ref });
      const open = await call(`/pulls?${params}`);
      return open[0] ?? call('/pulls', 'POST', {
        title: 'Add CI Studio workflow', head: draft.branch, base: repo.ref,
        body: `Добавляет workflow \`${repo.path}\`.`,
      });
    },
  };
}

export async function askAI(settings, conversation) {
  const base = serviceUrl(settings.url,
    url => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname),
    'Введите базовый адрес HTTPS. Для локального ИИ доступен HTTP через localhost.');
  const result = await request(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(settings.key ? { Authorization: `Bearer ${settings.key}` } : {}) },
    body: JSON.stringify({ model: settings.model.trim(), messages: [
      { role: 'system', content: 'Ты помощник по GitLab CI и GitHub Actions. Отвечай на русском. Обозначай предположения и не утверждай, что выполнил действия в репозитории.' },
      ...conversation,
    ] }),
  });
  const reply = result.choices?.[0]?.message?.content;
  if (typeof reply !== 'string' || !reply.trim()) throw new Error('В ответе провайдера отсутствует текст.');
  return reply;
}
