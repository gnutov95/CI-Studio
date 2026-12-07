import React, { useEffect, useState } from 'react';
import { Activity, ArrowDownToLine, GitBranch, RefreshCw, Terminal } from 'lucide-react';
import { jobPriority, statusLabel } from './ci-data.js';

const dateTime = new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'short' });
const color = status => jobPriority(status) === 0 ? 'failed' : status === 'success' ? 'success' : '';

function Status({ value }) {
  return <span className={`run-status ${color(value)}`}>{statusLabel(value)}</span>;
}

function useRunData(load, dependencies) {
  const [result, setResult] = useState({ loading: true });
  useEffect(() => {
    let current = true;
    setResult({ loading: true });
    Promise.resolve().then(load).then(
      data => { if (current) setResult({ data }); },
      error => { if (current) setResult({ error: error.message }); },
    );
    return () => { current = false; };
  }, dependencies);
  return result;
}

function visibleLog(text) {
  const clean = text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '');
  return clean.length > 300000 ? `[Показан конец журнала]\n\n${clean.slice(-300000)}` : clean;
}

function sizeLabel(size) {
  if (typeof size !== 'number') return '';
  return size >= 1048576 ? `${(size / 1048576).toFixed(1)} МБ` : `${Math.ceil(size / 1024)} КБ`;
}

function JobLog({ client, job, revision }) {
  const log = useRunData(() => client.jobLog(job.id), [client, job.id, revision]);
  return <div className="monitor-block">
    <h3><Terminal size={16}/> Лог задания · {job.name}</h3>
    <pre className="run-log" aria-label="Лог задания" tabIndex={0}>{log.loading ? 'Загрузка журнала…' : log.error ?? (log.data ? visibleLog(log.data) : 'Журнал пока пуст.')}</pre>
  </div>;
}

function RunDetail({ client, run, revision }) {
  const [chosenJob, setChosenJob] = useState(null);
  const [download, setDownload] = useState({});
  const result = useRunData(() => client.runDetails(run.id), [client, run.id, revision]);
  const jobs = [...(result.data?.jobs ?? [])].sort((a, b) => jobPriority(a.status) - jobPriority(b.status));
  const job = jobs.find(item => item.id === chosenJob) ?? jobs[0];

  async function saveArtifact(item) {
    setDownload({ id: item.id });
    try {
      const saved = await client.download(item.id);
      setDownload(saved ? { text: `Скачан архив «${item.name}».` } : {});
    } catch (error) {
      setDownload({ error: error.message });
    }
  }

  return <section className="card monitor-detail">
    <div className="monitor-heading">
      <div><h2>{run.name}</h2><p className="muted">{run.ref || 'Ветка неизвестна'}</p></div><Status value={run.status}/>
    </div>
    {result.loading && <p className="monitor-message muted">Загрузка заданий…</p>}
    {result.error && <p role="alert" className="monitor-message error-text">{result.error}</p>}
    {result.data && <>
      <div className="monitor-block">
        <h3>Задания</h3>
        {jobs.length === 0 && <p className="muted">У этого запуска пока нет заданий.</p>}
        {jobs.map(item => <button key={item.id} className={`monitor-row ${job?.id === item.id ? 'chosen' : ''}`} aria-pressed={job?.id === item.id} onClick={() => setChosenJob(item.id)}>
          <span><strong>{item.name}</strong>{item.runner && <small>{item.runner}</small>}</span><Status value={item.status}/>
        </button>)}
      </div>
      {job && <JobLog key={job.id} client={client} job={job} revision={revision}/>}
      <div className="monitor-block">
        <h3>Артефакты</h3>
        {result.data.artifactsError
          ? <p className="error-text" role="alert">{result.data.artifactsError}</p>
          : result.data.artifacts.length === 0 && <p className="muted">У этого запуска пока нет артефактов.</p>}
        {result.data.artifacts.map(item => <div key={item.id} className="monitor-artifact">
          <span><strong>{item.name}</strong><small>{[item.job, sizeLabel(item.size), item.expired && 'Срок хранения истёк'].filter(Boolean).join(' · ')}</small></span>
          <button className="button small" onClick={() => saveArtifact(item)} disabled={item.expired || download.id != null} aria-label={`Скачать ${item.name}`}>
            <ArrowDownToLine size={15}/>{download.id === item.id ? 'Скачиваем…' : 'Скачать'}
          </button>
        </div>)}
        {(download.text || download.error) && <p role="status" className={download.error ? 'error-text' : 'muted'}>{download.error || download.text}</p>}
      </div>
    </>}
  </section>;
}

export default function RunMonitor({ client, provider, initialRef, onConnect }) {
  const [input, setInput] = useState(initialRef);
  const [ref, setRef] = useState(initialRef);
  const [revision, setRevision] = useState(0);
  const [choice, setChoice] = useState(null);
  const results = useRunData(() => client ? client.runs(ref) : [], [client, ref, revision]);
  const runs = results.data ?? [];
  const run = runs.find(item => item.id === choice) ?? runs[0];
  return <div className="workspace">
    <div className="page-head">
      <div><div className="eyebrow"><span/> {provider || 'МОНИТОРИНГ CI'}</div><h1>Запуски CI</h1><p>Задания, журналы и артефакты проекта.</p></div>
      {client && <button className="button" disabled={results.loading} onClick={() => setRevision(value => value + 1)}><RefreshCw size={16}/> Обновить</button>}
    </div>
    {!client ? <section className="card monitor-empty">
      <Activity size={23}/><h2>Подключите репозиторий</h2>
      <p className="muted">История запусков доступна для проектов GitLab и GitHub.</p>
      <div className="page-actions"><button className="button" onClick={() => onConnect('git')}>Подключить GitLab</button><button className="button" onClick={() => onConnect('github')}>Подключить GitHub</button></div>
    </section> : <div className="monitor-columns">
      <section className="card monitor-runs">
        <div className="monitor-heading"><div><h2>Последние запуски</h2></div></div>
        <form className="monitor-filter" onSubmit={event => {
          event.preventDefault();
          setRef(input.trim());
          setChoice(null);
          setRevision(value => value + 1);
        }}>
          <input aria-label="Фильтр по ветке" value={input} placeholder="Все ветки" onChange={event => setInput(event.target.value)}/>
          <button className="button small">Применить</button>
        </form>
        {results.loading && <p className="monitor-message muted">Загрузка запусков…</p>}
        {results.error && <p role="alert" className="monitor-message error-text">{results.error}</p>}
        {!results.loading && !results.error && runs.length === 0 && <p className="monitor-message muted">Запусков пока нет. Если PR или MR только открыт, обновите список через несколько секунд.</p>}
        <div className="monitor-list">
          {runs.map(item => <button key={item.id} className={`monitor-row ${item.id === run?.id ? 'chosen' : ''}`} aria-pressed={item.id === run?.id} onClick={() => setChoice(item.id)}>
            <span><strong>{item.name}</strong><small><GitBranch size={13}/> {item.ref || '—'}{item.date && ` · ${dateTime.format(new Date(item.date))}`}</small></span><Status value={item.status}/>
          </button>)}
        </div>
      </section>
      {run && <RunDetail key={run.id} client={client} run={run} revision={revision}/>}
    </div>}
  </div>;
}
