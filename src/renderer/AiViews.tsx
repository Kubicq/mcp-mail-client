import { useCallback, useEffect, useState } from 'react';
import { api, onChange } from './api.js';
import { fmtDate, joinAddresses } from './util.js';
import type { Approval, AuditEntry } from '../core/ai-store.js';
import type { Address } from '../core/types.js';

type Guard = <T>(p: Promise<T>, okText?: string) => Promise<T | undefined>;

const STATUS: Record<string, string> = { pending: 'Čeká', approved: 'Schváleno', sent: 'Odesláno', rejected: 'Zamítnuto', failed: 'Selhalo', cancelled: 'Zrušeno AI' };

function useLive<T>(load: () => Promise<T>, initial: T): [T, () => void] {
  const [v, setV] = useState<T>(initial);
  const reload = useCallback(() => void load().then(setV), [load]);
  useEffect(() => {
    reload();
    return onChange(() => reload());
  }, [reload]);
  return [v, reload];
}

export function Approvals({ guard, onChanged }: { guard: Guard; onChanged: () => void }) {
  const [items, reload] = useLive<Approval[]>(useCallback(() => api.approvals(), []), []);
  const decide = async (id: number, ok: boolean) => {
    const r = await guard(api.decideApproval(id, ok));
    if (r) {
      reload();
      onChanged();
    }
  };
  const pending = items.filter((a) => a.status === 'pending');
  const done = items.filter((a) => a.status !== 'pending');
  const card = (a: Approval) => {
    const pl = a.payload as { to?: (string | Address)[]; cc?: (string | Address)[]; subject?: string; text?: string; attachments?: { filename: string }[] };
    return (
      <div key={a.id} className={`card approval ${a.status}`}>
        <div className="card-head">
          <div>
            <strong>{pl.subject || '(bez předmětu)'}</strong>
            <div className="muted small">
              {a.client} · {fmtDate(a.createdAt, true)} · <span className={`status ${a.status}`}>{STATUS[a.status]}</span>
            </div>
          </div>
          {a.status === 'pending' && (
            <div className="actions">
              <button className="primary" onClick={() => decide(a.id, true)}>
                Schválit a odeslat
              </button>
              <button className="danger" onClick={() => decide(a.id, false)}>
                Zamítnout
              </button>
            </div>
          )}
        </div>
        {a.reason && <p className="reason">AI: „{a.reason}“</p>}
        <div className="small">
          <div>Komu: {joinAddresses(pl.to)}</div>
          {!!pl.cc?.length && <div>Kopie: {joinAddresses(pl.cc)}</div>}
          {!!pl.attachments?.length && <div>Přílohy: {pl.attachments.map((x) => x.filename).join(', ')}</div>}
        </div>
        <pre className="mail-preview">{pl.text}</pre>
        {a.status === 'failed' && <p className="error small">{JSON.stringify(a.result)}</p>}
      </div>
    );
  };
  return (
    <section className="page">
      <h1>Ke schválení</h1>
      <p className="muted">E-maily, které chce AI odeslat z účtů s oprávněním „Odeslat se schválením“.</p>
      {!pending.length && <div className="card muted">Nic nečeká na schválení.</div>}
      {pending.map(card)}
      {done.length > 0 && <h2>Historie</h2>}
      {done.slice(0, 30).map(card)}
    </section>
  );
}

const ACTION: Record<string, string> = {
  set_flags: 'Změna příznaků',
  move: 'Přesun',
  delete_permanently: 'Trvalé smazání',
  save_draft: 'Koncept',
  send: 'Odeslání',
  send_requested: 'Žádost o odeslání',
  send_approved: 'Schválené odeslání',
  annotate: 'Poznámka',
  create_folder: 'Nová složka',
  rename_folder: 'Přejmenování složky',
  delete_folder: 'Smazání složky',
  undo: 'Vrácení akce',
};

function describe(e: AuditEntry): string {
  const a = e.args as Record<string, unknown>;
  if (e.action.startsWith('denied:')) return `Zamítnuto oprávněním: ${(e.result as { reason?: string })?.reason ?? e.action}`;
  if (e.action === 'move') return `${(a['ids'] as unknown[])?.length ?? 0} zpráv → ${a['destination']}`;
  if (e.action === 'set_flags') return `${(a['ids'] as unknown[])?.length ?? 0} zpráv: ${JSON.stringify(a['change'])}`;
  if (e.action === 'send' || e.action === 'save_draft' || e.action === 'send_requested') return `${a['subject'] ?? ''} → ${joinAddresses(a['to'] as Address[])}`;
  if (e.action === 'annotate') return JSON.stringify(a['patch']);
  if (e.action === 'undo') return `akce #${a['auditId']}`;
  return JSON.stringify(a).slice(0, 160);
}

export function Activity({ guard }: { guard: Guard }) {
  const [onlyAi, setOnlyAi] = useState(true);
  const [items, reload] = useLive<AuditEntry[]>(useCallback(() => api.audit({ actor: onlyAi ? 'ai' : undefined }), [onlyAi]), []);
  return (
    <section className="page">
      <h1>Aktivita AI</h1>
      <div className="chips">
        <button className={`chip ${onlyAi ? 'on' : ''}`} onClick={() => setOnlyAi(true)}>
          Jen AI
        </button>
        <button className={`chip ${!onlyAi ? 'on' : ''}`} onClick={() => setOnlyAi(false)}>
          Vše
        </button>
      </div>
      <div className="card table">
        {!items.length && <p className="muted">Zatím žádná aktivita.</p>}
        {items.map((e) => (
          <div key={e.id} className={`audit-row st-${e.status}`}>
            <span className="muted small">{fmtDate(e.ts, true)}</span>
            <span className="small">{e.actor === 'ai' ? e.client || 'AI' : 'vy'}</span>
            <span>
              <strong>{ACTION[e.action] ?? e.action}</strong> <span className="muted">{describe(e)}</span>
            </span>
            <span>
              {e.undoable ? (
                <button
                  className="link"
                  onClick={async () => {
                    if (await guard(api.undo(e.id), 'Vráceno zpět')) reload();
                  }}
                >
                  Vrátit
                </button>
              ) : e.undoneAt ? (
                <span className="muted small">vráceno</span>
              ) : null}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
