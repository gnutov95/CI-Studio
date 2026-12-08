import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { diffLines } from 'diff';
import {
  Activity, AlertCircle, ArrowDownToLine, ArrowRight, Box, Braces, Check, ChevronDown, ChevronRight, CircleCheck,
  Code2, Copy, FlaskConical, FolderOpen, GitBranch, GitFork, Github, GitMerge, GitPullRequest,
  Info, Layers3, PanelRight, Plus, Send, Settings2, Sparkles, Terminal, X,
} from 'lucide-react';
import { actionsPath, demoPackage, detectPlan, generateActions, generatePipeline } from './pipeline.js';
import { askAI, github, gitlab } from './services.js';
import { localPreflight } from './ci-data.js';
import RunMonitor from './run-monitor.jsx';
import './style.css';

const demoFiles = new Map([['package.json', JSON.stringify(demoPackage)], ['package-lock.json', '{}']]);
const initialGit = { host: 'https://gitlab.com', project: '', ref: '', token: '', allowHttp: false };
const initialGithub = { repository: '', ref: '', token: '' };
const initialAi = { url: 'https://api.openai.com/v1', model: '', key: '' };
const jobIcons = { lint: Code2, test: FlaskConical, build: Box };

function Field({ label, ...props }) {
  return <label className="field">{label}<input {...props} /></label>;
}

function Modal({ title, children, onClose }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="modal-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Закрыть"><X size={18}/></button></div>
    {children}
  </dialog>;
}

function Preflight({ checks, loading }) {
  const icons = { ok: CircleCheck, warning: AlertCircle, error: AlertCircle, info: Info };
  return <section className="preflight" aria-label="Результаты проверки окружения" aria-busy={loading}>
    <h3>Проверка окружения</h3>
    <ul>{checks.map(({ level, title, detail }) => {
      const Icon = icons[level];
      return <li key={title} className={level}><Icon size={15}/><div><strong>{title}</strong><span>{detail}</span></div></li>;
    })}</ul>
    {loading && <p className="muted">Проверяем настройки проекта через API…</p>}
  </section>;
}

function App() {
  const [view, setView] = useState('plan');
  const [runRef, setRunRef] = useState('');
  const [checklist, setChecklist] = useState([]);
  const [checking, setChecking] = useState(false);
  const preflightVersion = useRef(0);
  const [project, setProject] = useState({ name: 'studio-web', ref: 'main', demo: true });
  const [plan, setPlan] = useState(() => detectPlan(demoPackage, demoFiles));
  const [target, setTarget] = useState('gitlab');
  const [githubSettings, setGithubSettings] = useState(initialGithub);
  const [activeGithub, setActiveGithub] = useState(null);
  const [githubDraft, setGithubDraft] = useState(null);
  const [defaultBranch, setDefaultBranch] = useState('main');
  const [tab, setTab] = useState('yaml');
  const [expanded, setExpanded] = useState(null);
  const [modal, setModal] = useState('');
  const [git, setGit] = useState(initialGit);
  const httpGitlab = /^http:\/\//i.test(git.host.trim());
  const [activeGit, setActiveGit] = useState(null);
  const [ai, setAi] = useState(initialAi);
  const [activeAi, setActiveAi] = useState(null);
  const [assistant, setAssistant] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [messages, setMessages] = useState([]);
  const [busy, setBusy] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const [pending, setPending] = useState(null);
  const [merge, setMerge] = useState(null);
  const inputs = useRef();
  const checks = useRef(0);

  const isActions = target === 'github';
  const gitlabClient = useMemo(() => activeGit ? gitlab(activeGit) : null, [activeGit]);
  const githubClient = useMemo(() => activeGithub ? github(activeGithub) : null, [activeGithub]);
  const monitorClient = githubClient || gitlabClient;
  const targetClient = isActions ? githubClient : gitlabClient;
  const filePath = isActions ? project.path || actionsPath : '.gitlab-ci.yml';
  const filename = filePath.split('/').at(-1);
  const old = isActions ? '' : project.files?.get('.gitlab-ci.yml') ?? '';
  const providerName = isActions ? 'GitHub Actions' : 'GitLab CI';
  const canPublish = isActions ? Boolean(activeGithub?.token.trim()) : Boolean(activeGit);
  let yaml = '', error = '';
  try { yaml = isActions ? generateActions(plan, defaultBranch) : generatePipeline(plan, old); }
  catch (failure) { error = failure.message; }
  const enabled = plan.jobs.filter(job => job.enabled).length;

  function clearNotice() { checks.current++; setNotice(null); }
  function updatePlan(patch) { clearNotice(); setPlan(value => ({ ...value, ...patch })); }
  function editJob(id, patch) { updatePlan({ jobs: plan.jobs.map(job => job.id === id ? { ...job, ...patch } : job) }); }

  function load(files, metadata = {}) {
    const raw = files.get('package.json');
    if (!raw) throw new Error('В выбранном проекте не найден package.json.');
    const manifest = JSON.parse(raw);
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('Ожидается объект в package.json.');
    setProject({ name: manifest.name || 'node-project', ref: 'локально', ...metadata, files });
    setPlan(detectPlan(manifest, files));
    setDefaultBranch(metadata.defaultBranch || 'main');
    setTarget(metadata.provider === 'github' ? 'github' : 'gitlab');
    setActiveGit(null);
    setActiveGithub(null);
    setGithubDraft(null);
    setRunRef('');
    setTab(files.has('.gitlab-ci.yml') ? 'diff' : 'yaml');
    setExpanded(null);
    setPending(null);
    setMerge(null);
    clearNotice();
  }

  async function importFiles(event) {
    const selected = [...event.target.files];
    event.target.value = '';
    if (!selected.length) return;
    try {
      const pairs = await Promise.all(selected.map(async file => [file.name, await file.text()]));
      load(new Map(pairs));
      setModal('');
    } catch (failure) { setNotice({ error: true, text: failure.message }); }
  }

  async function openDirectory() {
    setBusy('open-directory');
    clearNotice();
    try {
      const entries = await window.ciDesktop.openProject();
      if (entries) {
        load(new Map(entries));
        setModal('');
      }
    } catch (failure) { setNotice({ error: true, text: failure.message }); }
    finally { setBusy(''); }
  }

  async function connect(event, provider) {
    event.preventDefault();
    setBusy('connect');
    clearNotice();
    try {
      const isGithub = provider === 'github';
      const repo = await (isGithub ? github(githubSettings) : gitlab(git)).load();
      load(repo.files, { ...repo, provider });
      if (isGithub) setActiveGithub({ ...githubSettings });
      else setActiveGit({ ...git, project: String(repo.id) });
      setModal('');
    } catch (failure) { setNotice({ error: true, text: failure.message }); }
    finally { setBusy(''); }
  }

  function changeTarget(event) {
    setTarget(event.target.value);
    setTab('yaml');
    setMerge(null);
    clearNotice();
  }

  async function verify() {
    const id = ++checks.current;
    setBusy('verify');
    setNotice(null);
    try {
      if (error) throw new Error(error);
      if (!isActions && activeGit) {
        const validation = await gitlab(activeGit).lint(yaml, project.ref);
        if (!validation.valid) throw new Error(validation.errors?.join(' · ') || 'GitLab отклонил конфигурацию.');
        if (id === checks.current) setNotice({ text: ['GitLab CI Lint: конфигурация валидна.', ...validation.warnings ?? []].join(' ') });
      } else {
        if (id === checks.current) setNotice({ text: isActions
          ? 'Локальная проверка пройдена. GitHub проверит workflow при запуске.'
          : 'Локальная проверка пройдена. GitLab CI Lint доступен для подключённого проекта.' });
      }
    } catch (failure) { if (id === checks.current) setNotice({ error: true, text: failure.message }); }
    finally { setBusy(''); }
  }

  async function publish(event) {
    event.preventDefault();
    if (checking || checklist.some(item => item.level === 'error')) return;
    setBusy('publish');
    setNotice(null);
    try {
      let result, expectedOrigin;
      if (isActions) {
        const draft = githubDraft ?? { branch: `ci-studio/${crypto.randomUUID().slice(0, 12)}`, content: yaml };
        setGithubDraft(draft);
        result = await github(activeGithub).publish(project, draft);
        setGithubDraft(null);
        expectedOrigin = 'https://github.com';
      } else {
        if (!pending) {
          const validation = await gitlab(activeGit).lint(yaml, project.ref);
          if (!validation.valid) throw new Error(validation.errors?.join(' · ') || 'GitLab отклонил конфигурацию.');
        }
        result = await gitlab(activeGit).publish(yaml, project, pending?.branch, branch => setPending({ branch, content: yaml }));
        setPending(null);
        expectedOrigin = new URL(activeGit.host).origin;
      }
      setRunRef((isActions ? result.head?.ref : result.source_branch) ?? '');
      const url = new URL(isActions ? result.html_url : result.web_url);
      if (url.origin === expectedOrigin && (url.protocol === 'https:' || (!isActions && activeGit.allowHttp && url.protocol === 'http:' && !url.username && !url.password))) {
        setMerge(url.href);
      }
      setModal('');
      setNotice({ text: isActions ? 'Pull request создан.' : 'Merge request создан.' });
    } catch (failure) { setNotice({ error: true, text: failure.message }); }
    finally { setBusy(''); }
  }

  async function openMerge(event) {
    if (!merge?.startsWith('http:')) return;
    event.preventDefault();
    try { await window.ciDesktop.openHttpGitlab(merge, activeGit.host); }
    catch (error) { setNotice({ error: true, text: error.message }); }
  }

  async function download() {
    if (window.ciDesktop) {
      try {
        if (await window.ciDesktop.save(yaml, filename)) setNotice({ text: 'YAML сохранён.' });
      } catch (failure) { setNotice({ error: true, text: failure.message }); }
      return;
    }
    const url = URL.createObjectURL(new Blob([yaml], { type: 'text/yaml' }));
    const anchor = Object.assign(document.createElement('a'), { href: url, download: filename });
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(yaml);
      setNotice({ text: 'YAML скопирован.' });
    } catch (failure) { setNotice({ error: true, text: failure.message }); }
  }

  async function send(event) {
    event.preventDefault();
    if (!prompt.trim() || !activeAi || aiBusy) return;
    const question = prompt.trim();
    setMessages(history => [...history, { question }]);
    setPrompt('');
    setAiBusy(true);
    try {
      const conversation = messages
        .filter(message => !message.error)
        .slice(-12)
        .map(message => message.question
          ? { role: 'user', content: message.question }
          : { role: 'assistant', content: message.reply });
      const reply = await askAI(activeAi, [...conversation, { role: 'user', content: question }]);
      setMessages(history => [...history, { reply }]);
    } catch (failure) { setMessages(history => [...history, { reply: failure.message, error: true }]); }
    finally { setAiBusy(false); }
  }

  async function checkEnvironment() {
    const version = ++preflightVersion.current;
    const local = localPreflight(plan, project, isActions);
    if (!targetClient) {
      setChecklist([...local, { level: 'info', title: 'Проверка через API', detail: 'Подключите репозиторий выбранной платформы, чтобы проверить целевую ветку и настройки CI.' }]);
      setChecking(false);
      return;
    }
    setChecklist(local);
    setChecking(true);
    try {
      const remote = await targetClient.environment(plan, project);
      if (version === preflightVersion.current) setChecklist([...local, ...remote]);
    } finally { if (version === preflightVersion.current) setChecking(false); }
  }

  function openModal(value) {
    if (busy) return;
    setNotice(null);
    setModal(value);
    if (value === 'publish' || value === 'preflight') void checkEnvironment();
  }

  function closeModal() {
    if (busy) return;
    preflightVersion.current++;
    setChecking(false);
    setModal('');
    setNotice(null);
  }

  const lines = tab === 'diff'
    ? diffLines(old, yaml).flatMap(part => part.value.replace(/\n$/, '').split('\n').map(line => ({
        line, kind: part.added ? 'added' : part.removed ? 'removed' : '',
      })))
    : yaml.trimEnd().split('\n').map(line => ({ line, kind: '' }));

  return <div className="shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-icon"><GitMerge size={21}/></div><div>CI Studio<span>GitLab · GitHub</span></div></div>
      <div className="side-label">РАБОЧАЯ ОБЛАСТЬ</div>
      <button className={`nav ${view === 'plan' ? 'selected' : ''}`} onClick={() => setView('plan')}><Layers3 size={17}/> Конструктор CI</button>
      <button className={`nav ${view === 'runs' ? 'selected' : ''}`} onClick={() => setView('runs')}><Activity size={17}/> Запуски CI</button>
      <button className="nav" onClick={() => openModal('git')}><GitFork size={17}/> Подключение GitLab</button>
      <button className="nav" onClick={() => openModal('github')}><Github size={17}/> Подключение GitHub</button>
      <button className="nav" onClick={() => { setAssistant(value => !value); }}><Sparkles size={17}/> ИИ-помощник</button>
      <div className="side-label projects-label">ПРОЕКТ</div>
      <div className="project-side"><div className="project-dot"><Box size={15}/></div><div><strong>{project.name}</strong><span>{project.demo ? 'Демо-проект' : project.provider === 'github' ? 'GitHub' : project.provider === 'gitlab' ? 'GitLab' : project.ref}</span></div></div>
      <button className="nav import-side" onClick={() => openModal('import')}><Plus size={16}/> Открыть проект</button>
      <div className="sidebar-bottom"><button className="nav" onClick={() => openModal('ai')}><Settings2 size={17}/> Настройки ИИ</button><span><i/> Рабочая область CI</span></div>
    </aside>

    <main>
      <header className="top"><div className="crumb">Проекты <ChevronRight size={14}/> <strong>{project.name}</strong></div>
        <div className="top-actions"><span className="branch"><GitBranch size={14}/> {project.ref}</span><button className={`icon-btn top-icon ${assistant ? 'active' : ''}`} aria-label="ИИ-помощник" onClick={() => setAssistant(!assistant)}><PanelRight size={18}/></button></div>
      </header>

      {view === 'runs' ? <RunMonitor key={`${project.provider}:${project.name}:${project.sha}:${runRef}`}
        client={monitorClient} provider={activeGithub ? 'GitHub Actions' : activeGit ? 'GitLab CI' : ''} initialRef={runRef} onConnect={openModal}/> : <div className="workspace">
        <div className="page-head">
          <div><div className="eyebrow"><span/> КОНСТРУКТОР CI</div><h1>План пайплайна</h1><p>Настройте задания и получите YAML для {providerName}.</p></div>
          <div className="page-actions">
            <button className="button" onClick={() => openModal('import')}><FolderOpen size={16}/> Импорт</button>
            <button className="button" disabled={Boolean(busy)} onClick={() => openModal('preflight')}><Activity size={16}/> Проверка окружения</button>
            <button className="button primary" disabled={Boolean(busy) || Boolean(error)} onClick={verify}><CircleCheck size={17}/>{busy === 'verify' ? 'Проверяем…' : 'Проверить YAML'}</button>
          </div>
        </div>

        {!modal && notice && <div role="status" className={`notice ${notice.error ? 'error' : ''}`}>{notice.text}{merge && <a href={merge} target="_blank" rel="noreferrer" onClick={openMerge}>{isActions ? 'Открыть PR' : 'Открыть MR'} <ArrowRight size={14}/></a>}{merge && <button className="button small notice-action" onClick={() => setView('runs')}>К запускам</button>}</div>}
        <div className="columns">
          <div className="plan-column" id="plan">
            <section className="card setup">
              <div className="section-head"><div className="tile"><Terminal size={19}/></div><div><h2>Окружение</h2><p>Образ, зависимости и условия запуска</p></div></div>
              <div className="fields">
                <label className="field">Платформа CI<select value={target} onChange={changeTarget}>
                  <option value="gitlab">GitLab CI</option><option value="github">GitHub Actions</option>
                </select></label>
                <label className="field">Версия Node.js<select value={plan.version} onChange={event => updatePlan({ version: event.target.value })}>
                  {[...new Set(['20', '22', '24', plan.version])].map(version => <option key={version} value={version}>Node.js {version}</option>)}
                </select></label>
                <label className="field">Запускать для<select value={plan.trigger} onChange={event => updatePlan({ trigger: event.target.value })}>
                  <option value="both">{isActions ? 'Pull request' : 'Merge request'} и основная ветка</option>
                  <option value="mr">Только {isActions ? 'pull request' : 'merge request'}</option>
                </select></label>
                <Field label="Установка зависимостей" value={plan.install} onChange={event => updatePlan({ install: event.target.value })}/>
                {isActions
                  ? <Field label="Основная ветка" value={defaultBranch} disabled={plan.trigger !== 'both'} onChange={event => { clearNotice(); setDefaultBranch(event.target.value); }}/>
                  : <Field label="Теги раннера" value={plan.tags} placeholder="Например, docker, linux" onChange={event => updatePlan({ tags: event.target.value })}/>}
              </div>
            </section>

            <section className="card jobs">
              <div className="section-head"><div className="tile"><Layers3 size={19}/></div><div><h2>Задания</h2><p>Команды проекта и дополнительные шаги</p></div><span className="count">{enabled} из {plan.jobs.length}</span></div>
              <div className="job-list">
                {plan.jobs.length === 0 && <p className="muted">В package.json нет команд lint, test или build.</p>}
                {plan.jobs.map(job => {
                  const Icon = jobIcons[job.id] ?? Terminal;
                  return <div key={job.id} className={`job ${expanded === job.id ? 'expanded' : ''}`}>
                    <div className="job-line"><div className={`job-icon ${job.id}`}><Icon size={17}/></div>
                      <button className="job-detail" onClick={() => setExpanded(expanded === job.id ? null : job.id)} aria-expanded={expanded === job.id}><span><strong>{job.title}</strong><code>{job.command}</code></span><ChevronDown size={15}/></button>
                      <button type="button" className={`switch ${job.enabled ? 'on' : ''}`} role="switch" aria-label={job.title} aria-checked={job.enabled} onClick={() => editJob(job.id, { enabled: !job.enabled })}><span/></button>
                    </div>
                    {expanded === job.id && <div className="job-fields">
                      <Field label="Команда" value={job.command} onChange={event => editJob(job.id, { command: event.target.value })}/>
                      {job.id === 'build' && <Field label="Путь к артефактам" value={plan.artifacts} placeholder="Например, dist/" onChange={event => updatePlan({ artifacts: event.target.value })}/>}
                    </div>}
                  </div>;
                })}
              </div>
              <button className="add-job" onClick={() => {
                const id = `custom_${plan.jobs.filter(job => job.id.startsWith('custom_')).length + 1}`;
                updatePlan({ jobs: [...plan.jobs, { id, title: 'Своя команда', enabled: false, command: '' }] });
                setExpanded(id);
              }}><Plus size={15}/> Добавить задание</button>
            </section>

            <div className="assistant-teaser"><div className="tile"><Sparkles size={18}/></div><div><strong>ИИ-помощник</strong><p>Обсудите правила запуска или разберите ошибку сборки.</p></div><button className="icon-btn" aria-label="Открыть ИИ-помощника" onClick={() => setAssistant(true)}><ArrowRight size={17}/></button></div>
          </div>

          <section className="card preview">
            <div className="preview-head"><div className="tile"><Braces size={19}/></div><div><h2>{filename}</h2><p>{isActions ? filePath : "Предпросмотр конфигурации"}</p></div><button className="icon-btn copy" onClick={copy} disabled={!yaml} aria-label="Копировать YAML" title="Копировать YAML"><Copy size={16}/></button></div>
            <div className="tabs"><button className={tab === 'yaml' ? 'current' : ''} onClick={() => setTab('yaml')}>YAML</button><button className={tab === 'diff' ? 'current' : ''} onClick={() => setTab('diff')}><GitPullRequest size={14}/> Изменения</button><span><i/> {enabled} задан.</span></div>
            <div className="editor" aria-label={tab === 'yaml' ? 'YAML' : 'Изменения YAML'} tabIndex={0}>
              {error ? <div className="editor-error">{error}</div> : lines.map(({ line, kind }, index) => {
                const match = /^(\s*(?:-\s+)?)([\w.-]+)(:)(.*)$/.exec(line);
                return <div className={`code-line ${kind}`} key={index}><span className="line-number">{tab === 'diff' && kind ? kind === 'added' ? '+' : '−' : index + 1}</span><code>{match ? <>{match[1]}<b>{match[2]}</b>{match[3]}<em>{match[4]}</em></> : line}{'\n'}</code></div>;
              })}
            </div>
            <div className="preview-foot"><span><span className="file-mark">Y</span> YAML</span>
              {canPublish && <button className="button small" onClick={() => openModal('publish')} disabled={!yaml || Boolean(busy)}><GitPullRequest size={15}/> {isActions ? 'Создать PR' : 'Создать MR'}</button>}
              <button className="button small" onClick={download} disabled={!yaml}><ArrowDownToLine size={16}/> Скачать</button>
            </div>
          </section>
        </div>
      </div>}
    </main>

    {assistant && <aside className="assistant-panel">
      <div className="preview-head"><div className="tile"><Sparkles size={19}/></div><div><h2>ИИ-помощник</h2><p>{activeAi ? activeAi.model : 'Свой провайдер'}</p></div><button className="icon-btn copy" aria-label="Закрыть помощника" onClick={() => setAssistant(false)}><X size={18}/></button></div>
      <div className="chat">{!messages.length && <div className="chat-intro"><p>Задайте вопрос о GitLab CI или GitHub Actions. Провайдер получает ваше сообщение и недавние реплики этого чата.</p>{!activeAi && <button className="button" onClick={() => openModal('ai')}><Settings2 size={16}/> Подключить провайдер</button>}</div>}
        {messages.map((message, index) => <div key={index} className={`message ${message.question ? 'user-message' : ''} ${message.error ? 'error' : ''}`}>{message.question ?? message.reply}</div>)}
        {aiBusy && <p className="muted">Провайдер готовит ответ…</p>}
      </div>
      <form className="chat-form" onSubmit={send}><textarea aria-label="Вопрос для ИИ" placeholder="Например, как запускать сборку по тегу?" value={prompt} onChange={event => setPrompt(event.target.value)} /><button className="button primary" disabled={!activeAi || !prompt.trim() || aiBusy} aria-label="Отправить"><Send size={17}/></button></form>
    </aside>}

    <input type="file" multiple hidden ref={inputs} onChange={importFiles} accept=".json,.yaml,.yml,.lock,.nvmrc" />
    {modal && <Modal title={{ import: 'Открыть проект', git: 'Подключение GitLab', github: 'Подключение GitHub', preflight: 'Окружение CI', ai: 'Провайдер ИИ', publish: isActions ? 'Создать pull request' : 'Создать merge request' }[modal]} onClose={closeModal}>
      {notice && <div role="status" className={`notice ${notice.error ? 'error' : ''}`}>{notice.text}</div>}
      {modal === 'import' && <><p className="modal-copy">{window.ciDesktop
          ? 'Выберите папку с package.json. Мастер найдёт lockfile и существующий .gitlab-ci.yml.'
          : 'Выберите package.json, файл блокировки зависимостей и существующий .gitlab-ci.yml, если он есть.'}</p><div className="modal-actions"><button className="button" disabled={Boolean(busy)} onClick={() => setModal('github')}><Github size={16}/> GitHub</button><button className="button" disabled={Boolean(busy)} onClick={() => setModal('git')}><GitFork size={16}/> GitLab</button><button className="button primary" disabled={Boolean(busy)} onClick={() => window.ciDesktop ? openDirectory() : inputs.current.click()}><FolderOpen size={16}/> {window.ciDesktop ? 'Выбрать папку' : 'Выбрать файлы'}</button></div></>}
      {modal === 'git' && <form onSubmit={event => connect(event, 'gitlab')}>
        {[[ 'host', 'Адрес GitLab', 'https://gitlab.com' ], [ 'project', 'Путь или ID проекта', 'group/project' ], [ 'ref', 'Ветка', 'Ветка по умолчанию' ], [ 'token', 'Токен доступа', 'Для приватного проекта или записи' ]].map(([key, label, placeholder]) =>
          <Field key={key} label={label} placeholder={placeholder} value={git[key]} required={['host', 'project'].includes(key)} type={key === 'token' ? 'password' : 'text'} autoComplete="off" onChange={event => setGit({ ...git, [key]: event.target.value, allowHttp: key === 'host' ? false : git.allowHttp })}/>)}
        {httpGitlab && (window.ciDesktop
          ? <div className="http-consent">
              <label><input type="checkbox" checked={git.allowHttp} onChange={event => setGit({ ...git, allowHttp: event.target.checked })}/> Разрешить подключение по HTTP</label>
              <p>По HTTP токен передаётся без шифрования. Используйте этот режим в доверенной сети или через корпоративный VPN.</p>
            </div>
          : <p className="error-text">Подключение по HTTP доступно в десктопном приложении.</p>)}
        <p className="modal-copy">Токен используется в текущем сеансе. Для создания MR нужен доступ API на запись.</p>
        <div className="modal-actions"><button className="button primary" disabled={Boolean(busy)}>{busy ? 'Загружаем…' : 'Загрузить проект'}</button></div>
      </form>}
      {modal === 'github' && <form onSubmit={event => connect(event, 'github')}>
        <Field label="Репозиторий GitHub" placeholder="owner/repo или ссылка" value={githubSettings.repository} required onChange={event => setGithubSettings({ ...githubSettings, repository: event.target.value })}/>
        <Field label="Ветка" placeholder="Ветка по умолчанию" value={githubSettings.ref} onChange={event => setGithubSettings({ ...githubSettings, ref: event.target.value })}/>
        <Field label="Токен GitHub" type="password" autoComplete="off" placeholder="Для приватного репозитория или записи" value={githubSettings.token} onChange={event => setGithubSettings({ ...githubSettings, token: event.target.value })}/>
        <p className="modal-copy">Токен хранится до закрытия страницы. Для создания PR с workflow нужны права на запись Contents, Workflows и Pull requests.</p>
        <div className="modal-actions"><button className="button primary" disabled={Boolean(busy)}>{busy ? 'Загружаем…' : 'Загрузить проект'}</button></div>
      </form>}
      {modal === 'ai' && <form onSubmit={event => { event.preventDefault(); if (aiBusy) return; setActiveAi({ ...ai }); setMessages([]); setAssistant(true); setModal(''); }}>
        <p className="modal-copy">Укажите базовый адрес OpenAI-совместимого API. Ключ хранится только до закрытия страницы.</p>
        {[[ 'url', 'Базовый адрес API', 'https://api.openai.com/v1' ], [ 'model', 'Модель', 'Имя модели у провайдера' ], [ 'key', 'Ключ API', 'Если нужен провайдеру' ]].map(([key, label, placeholder]) =>
          <Field key={key} label={label} placeholder={placeholder} value={ai[key]} required={key !== 'key'} type={key === 'key' ? 'password' : 'text'} autoComplete="off" onChange={event => setAi({ ...ai, [key]: event.target.value })}/>)}
        <div className="modal-actions"><button className="button primary" disabled={aiBusy}><Check size={16}/> Сохранить</button></div>
      </form>}
      {modal === 'preflight' && <Preflight checks={checklist} loading={checking}/>}
      {modal === 'publish' && <form onSubmit={publish}>
        <p className="modal-copy">{isActions
          ? `GitHub добавит ${filePath} в отдельную ветку и откроет PR в ${project.ref}.`
          : pending ? `Ветка ${pending.branch} уже создана. Повторите создание MR для сохранённых изменений.` : `GitLab проверит YAML, создаст отдельную ветку с коммитом и откроет MR в ${project.ref}.`}</p>
        {(isActions ? githubDraft && githubDraft.content !== yaml : pending && pending.content !== yaml) && <div className="notice error">План изменился после первой попытки. Публикация продолжится с предыдущей версией YAML.</div>}
        <Preflight checks={checklist} loading={checking}/>
        <div className="modal-actions"><button className="button primary" disabled={Boolean(busy) || checking || checklist.some(item => item.level === 'error')}><GitPullRequest size={16}/>{busy ? 'Публикуем…' : isActions ? 'Создать PR' : 'Создать MR'}</button></div>
      </form>}
    </Modal>}
  </div>;
}
createRoot(document.getElementById('root')).render(<App/>);
