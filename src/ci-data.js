const statuses = {
  success: 'Успешно', failed: 'Ошибка', failure: 'Ошибка', timed_out: 'Тайм-аут',
  cancelled: 'Отменён', canceled: 'Отменён', skipped: 'Пропущен', neutral: 'Нейтрально',
  running: 'Выполняется', in_progress: 'Выполняется', queued: 'В очереди', pending: 'В очереди',
  waiting: 'Ожидает', requested: 'Запрошен', manual: 'Вручную', created: 'Создан',
  preparing: 'Подготовка', completed: 'Завершён', action_required: 'Требуется действие',
  waiting_for_resource: 'Ожидает ресурс', scheduled: 'По расписанию', stale: 'Устарел',
};

export function statusLabel(status) { return statuses[status] ?? status ?? 'Статус неизвестен'; }

export const jobPriority = status => ['failed', 'failure', 'timed_out', 'action_required'].includes(status) ? 0 : 1;

export const gitlabArtifact = job => job.artifacts_file?.filename
  ? { id: job.id, name: job.artifacts_file.filename, size: job.artifacts_file.size }
  : null;

export const checkResult = (level, title, detail) => ({ level, title, detail });

export function commandReferences(plan, files) {
  let scripts = {};
  try { scripts = JSON.parse(files?.get('package.json') ?? '{}').scripts ?? {}; }
  catch { /* The plan can still be checked without package scripts. */ }
  const commands = [plan.install, ...plan.jobs.filter(job => job.enabled).map(job => job.command)];
  const seen = new Set(commands);
  const names = new Set();
  for (const command of seen) {
    for (const match of command.matchAll(/\b(?:npm|yarn|pnpm)\s+(?:run\s+)?([\w:-]+)/g)) {
      if (typeof scripts[match[1]] === 'string') seen.add(scripts[match[1]]);
    }
    for (const match of command.matchAll(/\$\{\{\s*(secrets|vars)\.([a-z_]\w*)\s*\}\}|(?<!\\)\$(?:\{([A-Z_][A-Z_0-9]*)\b|([A-Z_][A-Z_0-9]*)\b)/gi)) {
      names.add(match[1] ? `${match[1]}.${match[2]}` : match[3] ?? match[4]);
    }
  }
  return [...names].sort();
}

export function localPreflight(plan, project, isActions) {
  const tags = plan.tags.split(',').map(tag => tag.trim()).filter(Boolean);
  const checks = [checkResult('info', 'Требования к раннеру', isActions
    ? `GitHub-hosted Ubuntu (ubuntu-latest), Node.js ${plan.version}. Очередь и квоты видны после запуска.`
    : `Node.js ${plan.version}. Для образа node:${plan.version} нужен раннер с поддержкой контейнеров.${tags.length ? ` Теги: ${tags.join(', ')}.` : ' Задания без тегов требуют раннера, который их принимает.'}`)];
  const files = project.files;
  const hasLock = files?.has('package-lock.json') || files?.has('npm-shrinkwrap.json');
  if (files && /\bnpm\s+ci\b/.test(plan.install) && !hasLock) {
    checks.push(checkResult('warning', 'Файл блокировки npm', 'В корне проекта не найден package-lock.json или npm-shrinkwrap.json. Проверьте рабочую папку команды npm ci.'));
  }
  const references = commandReferences(plan, files);
  if (references.length) checks.push(checkResult('info', 'Ссылки на переменные', `${references.join(', ')}. Это имена из команд плана и связанных скриптов. Наличие значений и доступ на выбранной ветке не проверялись.`));
  return checks;
}
