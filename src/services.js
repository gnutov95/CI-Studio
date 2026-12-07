import { actionsPath } from './pipeline.js';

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

async function request(url, options = {}) {
  const result = window.ciDesktop
    ? await window.ciDesktop.request(url, options)
    : await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(45000) })
        .then(async response => ({ status: response.status, text: await response.text() }));
  let value;
  try { value = JSON.parse(result.text); }
  catch { throw new Error(`Сервис вернул ответ другого формата (HTTP ${result.status}).`); }
  if (result.status >= 400) {
    const message = value?.error?.message ?? value?.message ?? value?.error;
    const failure = new Error(`HTTP ${result.status}${message ? `: ${typeof message === 'string' ? message : JSON.stringify(message)}` : ''}`);
    failure.status = result.status;
    throw failure;
  }
  return value;
}

function serviceUrl(value, allowLocal = false) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(allowLocal && local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) {
    throw new Error('Введите базовый адрес HTTPS. Для локального ИИ доступен HTTP через localhost.');
  }
  return url.href.replace(/\/$/, '');
}

export function gitlab(settings) {
  const host = serviceUrl(settings.host);
  const base = `${host}/api/v4/projects/${encodeURIComponent(settings.project.trim())}`;
  function call(path = '', data) {
    return request(base + path, {
      method: data ? 'POST' : 'GET',
      headers: { ...(settings.token ? { 'PRIVATE-TOKEN': settings.token } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}) },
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
  function call(path = '', method = 'GET', data) {
    return request(base + path, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        ...(settings.token?.trim() ? { Authorization: `Bearer ${settings.token.trim()}` } : {}),
        ...(data ? { 'Content-Type': 'application/json' } : {}),
      },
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
  const base = serviceUrl(settings.url, true);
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
