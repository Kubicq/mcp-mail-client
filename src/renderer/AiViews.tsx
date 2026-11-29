import { useCallback, useEffect, useState } from 'react';
import { api, onChange } from './api.js';
import { fmtDate, joinAddresses } from './util.js';
import type { Approval, AuditEntry } from '../core/ai-store.js';
import type { Address } from '../core/types.js';
import type { Guideline, Proposal, Rule } from '../core/playbook.js';
import type { AccountView } from './api.js';
import { ruleText, scopeText } from './Playbook.js';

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

const PSTATUS: Record<string, string> = { pending: 'Čeká', approved: 'Schváleno', rejected: 'Zamítnuto', cancelled: 'Zrušeno AI', failed: 'Selhalo' };
const PROPOSAL_TITLE: Record<string, string> = {
  'guideline:create': 'nový pokyn',
  'guideline:update': 'úprava pokynu',
  'guideline:delete': 'smazání pokynu',
  'rule:create': 'nové pravidlo',
  'rule:update': 'úprava pravidla',
  'rule:delete': 'smazání pravidla',
};

/** Human-readable view of a guideline/rule (or a partial change of one). */
function entityView(kind: 'guideline' | 'rule', e: Record<string, unknown>, accounts: AccountView[]) {
  if (kind === 'guideline') {
    const g = e as Partial<Guideline>;
    return (
      <div className="small">
        {g.title !== undefined && <div><strong>{g.title}</strong></div>}
        {g.scope !== undefined && <div className="muted">{scopeText({ scope: g.scope, scopeValue: g.scopeValue ?? null }, accounts)}</div>}
        {g.enabled !== undefined && <div className="muted">{g.enabled ? 'zapnutý' : 'vypnutý'}</div>}
        {g.body !== undefined && <pre className="pb-body">{g.body}</pre>}
      </div>
    );
  }
  const r = e as Partial<Rule>;
  const t = r.conditions && r.actions ? ruleText({ match: r.match ?? 'all', conditions: r.conditions, actions: r.actions, accountId: r.accountId ?? null, stop: !!r.stop }, accounts) : null;
  return (
    <div className="small">
      {r.name !== undefined && <div><strong>{r.name}</strong></div>}
      {t && <div>{t.when}</div>}
      {t && <div>{t.then}</div>}
      {!t && r.conditions && <div>{r.conditions.length} podmínek</div>}
      {!t && r.actions && <div>{r.actions.length} akcí</div>}
      {r.enabled !== undefined && <div className="muted">{r.enabled ? 'zapnuté' : 'vypnuté'}</div>}
    </div>
  );
}

function ProposalCard({ p, accounts, onDecide }: { p: Proposal; accounts: AccountView[]; onDecide: (id: number, ok: boolean) => void }) {
  const before = p.before ?? {};
  const after = p.op === 'update' ? { ...before, ...p.payload } : p.payload;
  return (
    <div className={`card approval ${p.status}`}>
      <div className="card-head">
        <div>
          <strong>
            AI navrhuje: {PROPOSAL_TITLE[`${p.kind}:${p.op}`]}
            {p.targetId ? ` #${p.targetId}` : ''}
          </strong>
          <div className="muted small">
            {p.client} · {fmtDate(p.createdAt, true)} · <span className={`status ${p.status}`}>{PSTATUS[p.status]}</span>
          </div>
        </div>
        {p.status === 'pending' && (
          <div className="actions">
            <button className="primary" onClick={() => onDecide(p.id, true)}>
              Schválit
            </button>
            <button className="danger" onClick={() => onDecide(p.id, false)}>
              Zamítnout
            </button>
          </div>
        )}
      </div>
      {p.reason && <p className="reason">AI: „{p.reason}“</p>}
      {p.op === 'create' && entityView(p.kind, after, accounts)}
      {p.op === 'delete' && (
        <div className="diff">
          <div className="diff-col before">{entityView(p.kind, before, accounts)}</div>
        </div>
      )}
      {p.op === 'update' && (
        <div className="diff">
          <div className="diff-col before">
            <div className="muted small">Bylo</div>
            {entityView(p.kind, before, accounts)}
          </div>
          <div className="diff-col after">
            <div className="muted small">Bude</div>
            {entityView(p.kind, after, accounts)}
          </div>
        </div>
      )}
      {p.status === 'failed' && <p className="error small">{JSON.stringify(p.result)}</p>}
    </div>
  );
}

export function Approvals({ guard, onChanged, accounts }: { guard: Guard; onChanged: () => void; accounts: AccountView[] }) {
  const [items, reload] = useLive<Approval[]>(useCallback(() => api.approvals(), []), []);
  const [proposals, reloadProposals] = useLive<Proposal[]>(useCallback(() => api.proposals(), []), []);
  const decideProposal = async (id: number, ok: boolean) => {
    const r = await guard(api.decideProposal(id, ok), ok ? 'Změna použita' : 'Návrh zamítnut');
    if (r) {
      reloadProposals();
      onChanged();
    }
  };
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
      <p className="muted">E-maily, které chce AI odeslat z účtů s oprávněním „Odeslat se schválením“, a změny pokynů a pravidel, které AI navrhuje.</p>
      {!pending.length && !proposals.some((p) => p.status === 'pending') && <div className="card muted">Nic nečeká na schválení.</div>}
      {pending.map(card)}
      {proposals
        .filter((p) => p.status === 'pending')
        .map((p) => (
          <ProposalCard key={`p${p.id}`} p={p} accounts={accounts} onDecide={decideProposal} />
        ))}
      {(done.length > 0 || proposals.some((p) => p.status !== 'pending')) && <h2>Historie</h2>}
      {done.slice(0, 30).map(card)}
      {proposals
        .filter((p) => p.status !== 'pending')
        .slice(0, 30)
        .map((p) => (
          <ProposalCard key={`p${p.id}`} p={p} accounts={accounts} onDecide={decideProposal} />
        ))}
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
