import { useCallback, useEffect, useState } from 'react';
import { api, onChange } from './api.js';
import { PRIORITY_LABEL, fmtDate } from './util.js';

type Guard = <T>(p: Promise<T>, okText?: string) => Promise<T | undefined>;
type Filter = 'all' | 'todo' | 'reminders' | 'important';
type Overview = Awaited<ReturnType<typeof api.notes>>;
type Note = Overview['notes'][number];

const FILTERS: [Filter, string][] = [
  ['todo', 'Otevřené úkoly'],
  ['reminders', 'Připomínky'],
  ['important', 'Důležité'],
  ['all', 'Všechny'],
];

/** Tomorrow at 8:00, in an hour, next Monday 8:00 (local time). */
function snoozeTimes(): [string, string][] {
  const d = new Date();
  const hour = new Date(d.getTime() + 3600_000);
  const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 8, 0);
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() + (((8 - d.getDay()) % 7) || 7), 8, 0);
  return [
    ['Za hodinu', hour.toISOString()],
    ['Zítra 8:00', tomorrow.toISOString()],
    ['V pondělí 8:00', monday.toISOString()],
  ];
}

/** ISO time → value of an <input type="datetime-local"> in local time. */
const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

/**
 * Own date and time: picked in peace (date and time separately, the picker may be opened several
 * times) and saved only with "Nastavit" or Enter.
 */
function CustomTime({ initial, onSet }: { initial: string | null; onSet: (iso: string) => void }) {
  const [value, setValue] = useState(() => toLocalInput(initial ?? snoozeTimes()[1]![1]));
  const at = value ? new Date(value) : null;
  const ok = !!at && !Number.isNaN(at.getTime());
  const set = () => ok && onSet(at!.toISOString());
  return (
    <span className="custom-time">
      <input type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && set()} />
      <button className="primary" disabled={!ok} onClick={set}>
        Nastavit
      </button>
    </span>
  );
}

/** Number of reminders that are due, for the sidebar badge (kept fresh on note changes). */
export function useDueNotes(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const load = () => void api.notes('reminders').then((o) => setN(o.notes.filter((x) => x.due && !(x.todo && x.todoDoneAt)).length));
    load();
    const t = setInterval(load, 60_000);
    const off = onChange((c) => c.kind === 'annotation.updated' && load());
    return () => {
      clearInterval(t);
      off();
    };
  }, []);
  return n;
}

/**
 * "Poznámky a úkoly": every note the user or the AI wrote, with its message. Todos can be ticked
 * off, reminders moved or cleared, notes deleted; a click on the subject opens the message.
 */
export function Notes({ guard, onOpen }: { guard: Guard; onOpen: (messageId: number) => void }) {
  const [filter, setFilter] = useState<Filter>('todo');
  const [data, setData] = useState<Overview | null>(null);
  const [snooze, setSnooze] = useState<string | null>(null);
  const load = useCallback(() => void api.notes(filter).then(setData), [filter]);
  useEffect(() => {
    load();
    return onChange((c) => c.kind === 'annotation.updated' && load());
  }, [load]);

  const id = (n: Note) => ({ accountId: n.accountId, scope: n.scope, key: n.key });
  const update = async (n: Note, patch: Parameters<typeof api.updateNote>[1], ok: string) => {
    setSnooze(null);
    if ((await guard(api.updateNote(id(n), patch), ok)) !== undefined) load();
  };

  const c = data?.counts;
  return (
    <section className="page">
      <h1>Poznámky a úkoly</h1>
      <p className="muted">
        Poznámky k vláknům, které píšeš ty nebo AI (shrnutí, priorita, úkol, připomínka). Jsou jen v aplikaci, na server ani odesílateli nic nejde. Když připomínka
        nastane, ozve se upozornění Windows.
      </p>
      <div className="chips tabs">
        {FILTERS.map(([f, label]) => {
          const n = c ? (f === 'all' ? c.all : f === 'todo' ? c.todo : f === 'reminders' ? c.reminders : c.important) : 0;
          return (
            <button key={f} className={`chip ${filter === f ? 'on' : ''}`} onClick={() => setFilter(f)}>
              {label}
              {n > 0 && <span className="pill">{n}</span>}
              {f === 'reminders' && !!c?.due && <span className="pill due">{c.due} teď</span>}
            </button>
          );
        })}
      </div>
      {data && !data.notes.length && (
        <div className="card muted">
          {filter === 'todo'
            ? 'Žádné otevřené úkoly.'
            : filter === 'reminders'
              ? 'Žádné připomínky.'
              : filter === 'important'
                ? 'Nic s vysokou prioritou.'
                : 'Zatím žádné poznámky. Přidáš je u otevřené zprávy tlačítkem „+ Poznámka k vláknu“, nebo je píše AI.'}
        </div>
      )}
      {data?.notes.map((n) => {
        const done = !!n.todoDoneAt;
        const ai = n.updatedBy && n.updatedBy !== 'desktop' && !n.updatedBy.startsWith('synchronizace');
        return (
          <div key={`${n.accountId}|${n.scope}|${n.key}`} className={`card note-row prio-${n.priority ?? 'none'} ${n.due ? 'due' : ''}`}>
            <div className="card-head">
              <div className="note-main">
                <div className="note-title">
                  {n.messageId ? (
                    <button className="link subject" onClick={() => onOpen(n.messageId!)} title="Otevřít zprávu">
                      {n.subject || '(bez předmětu)'}
                    </button>
                  ) : (
                    <span className="muted" title="Zpráva není v tomto počítači stažená">
                      {n.summary ? 'Zpráva není stažená' : '(zpráva není stažená)'}
                    </span>
                  )}
                  {n.priority && <span className={`pill prio prio-${n.priority}`}>{PRIORITY_LABEL[n.priority]}</span>}
                  {n.remindAt && <span className={`pill ${n.due ? 'due' : ''}`}>⏰ {fmtDate(n.remindAt, true)}</span>}
                </div>
                <div className="muted small">
                  {n.from ? `${n.from.name || n.from.address} · ` : ''}
                  {n.date ? `${fmtDate(n.date)} · ` : ''}
                  {n.accountName} · {ai ? `poznámka AI (${n.updatedBy})` : n.updatedBy.startsWith('synchronizace') ? n.updatedBy : 'tvoje poznámka'}
                </div>
                {n.summary && <p>{n.summary}</p>}
                {n.todo && (
                  <label className={`check todo-check ${done ? 'done' : ''}`}>
                    <input type="checkbox" checked={done} onChange={(e) => void update(n, { todoDoneAt: e.target.checked ? new Date().toISOString() : null }, e.target.checked ? 'Úkol hotový' : 'Úkol znovu otevřen')} />
                    {n.todo}
                  </label>
                )}
                {n.notes && <p className="muted">{n.notes}</p>}
              </div>
              <div className="actions wrap">
                {n.remindAt && (
                  <>
                    <button onClick={() => setSnooze(snooze === n.key ? null : n.key)}>{n.due ? 'Odložit…' : 'Posunout…'}</button>
                    <button className="link" onClick={() => void update(n, { remindAt: null }, 'Připomínka zrušena')}>
                      Bez připomínky
                    </button>
                  </>
                )}
                {!n.remindAt && <button onClick={() => setSnooze(snooze === n.key ? null : n.key)}>Připomenout…</button>}
                <button
                  className="link danger-link"
                  onClick={() =>
                    confirm('Smazat celou poznámku?') &&
                    void update(n, { summary: null, priority: null, category: null, todo: null, notes: null, labels: [], remindAt: null }, 'Poznámka smazána')
                  }
                >
                  Smazat
                </button>
              </div>
            </div>
            {snooze === n.key && (
              <div className="snooze">
                {snoozeTimes().map(([label, at]) => (
                  <button key={label} className="chip" onClick={() => void update(n, { remindAt: at }, `Připomenu ${fmtDate(at, true)}`)}>
                    {label}
                  </button>
                ))}
                <CustomTime initial={n.remindAt} onSet={(at) => void update(n, { remindAt: at }, `Připomenu ${fmtDate(at, true)}`)} />
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
