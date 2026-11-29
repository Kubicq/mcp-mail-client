import { useEffect, useMemo, useState } from 'react';
import { api, type AccountView, type Address, type FolderView } from './api.js';
import type { RuleAction, RuleInput } from '../core/playbook.js';
import { fmtDate, folderLabels } from './util.js';
import { FolderSelect } from './FolderSelect.js';

type Guard = <T>(p: Promise<T>, okText?: string) => Promise<T | undefined>;

export type QuickScope = 'address' | 'domain';
export type QuickAction = 'move' | 'archive' | 'trash' | 'read' | 'flag';
/** "once" = act on the existing messages now; "rule" = create a rule for future mail. */
export type QuickMode = 'once' | 'rule';

export interface QuickRuleRequest {
  from: Address;
  accountId: string;
  scope: QuickScope;
  action: QuickAction;
  mode?: QuickMode;
}

/** Free-mail domains: a domain-wide action there would hit everyone who uses that provider. */
const PUBLIC_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'seznam.cz', 'email.cz', 'post.cz', 'centrum.cz', 'atlas.cz', 'volny.cz', 'tiscali.cz',
  'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'icloud.com', 'me.com', 'gmx.com', 'gmx.net', 'proton.me', 'protonmail.com',
]);

/** Czech plural of "zpráva" in the accusative: 1 zprávu, 2–4 zprávy, 5+ zpráv. */
export const zprav = (n: number) => (n === 1 ? 'zprávu' : n >= 2 && n <= 4 ? 'zprávy' : 'zpráv');

export const domainOf = (address: string) => `@${address.split('@')[1]?.toLowerCase() ?? ''}`;
export const isPublicDomain = (address: string) => PUBLIC_DOMAINS.has(domainOf(address).slice(1));

const ACTION_TEXT: Record<QuickMode, Record<QuickAction, string>> = {
  once: { move: 'přesunout do složky', archive: 'archivovat', trash: 'smazat (do koše)', read: 'označit jako přečtené', flag: 'označit hvězdičkou' },
  rule: { move: 'přesouvat do složky', archive: 'archivovat', trash: 'mazat (do koše)', read: 'označovat jako přečtené', flag: 'označovat hvězdičkou' },
};

/**
 * Everything from one sender or domain, in two clicks: either act on the messages that are already
 * there ("Provést teď", audited and undoable), or create a rule for future mail (editable under
 * Pokyny a pravidla). Both show what they would hit before anything happens.
 */
export function QuickRuleDialog(p: { request: QuickRuleRequest; accounts: AccountView[]; folders: Record<string, FolderView[]>; guard: Guard; onClose: () => void }) {
  const [mode, setMode] = useState<QuickMode>(p.request.mode ?? 'rule');
  const [scope, setScope] = useState<QuickScope>(p.request.scope);
  const [action, setAction] = useState<QuickAction>(p.request.action);
  const [allAccounts, setAllAccounts] = useState(false);
  const [where, setWhere] = useState<'inbox' | 'all'>('inbox');
  const [applyNow, setApplyNow] = useState(true);
  const [busy, setBusy] = useState(false);

  const address = p.request.from.address.toLowerCase();
  const value = scope === 'address' ? address : domainOf(address);
  const accountName = p.accounts.find((a) => a.id === p.request.accountId)?.name ?? '';
  const allFolders = p.folders[p.request.accountId];
  const accFolders = useMemo(() => (allFolders ?? []).filter((f) => f.specialUse !== 'drafts' && f.specialUse !== 'sent'), [allFolders]);
  // Memoized: a fresh Map on every render would change `rule` and re-run the preview forever.
  const labels = useMemo(() => folderLabels(allFolders ?? []), [allFolders]);
  const [folder, setFolder] = useState(() => accFolders.find((f) => f.specialUse === 'archive')?.path ?? accFolders[0]?.path ?? 'archive');
  const accountId = allAccounts ? null : p.request.accountId;

  const actions: RuleAction[] = useMemo(
    () =>
      action === 'move'
        ? [{ type: 'move', folder }]
        : action === 'archive'
          ? [{ type: 'move', folder: 'archive' }]
          : action === 'trash'
            ? [{ type: 'move', folder: 'trash' }]
            : action === 'read'
              ? [{ type: 'mark_read' }]
              : [{ type: 'flag' }],
    [action, folder],
  );

  const rule: RuleInput = useMemo(() => {
    const target = action === 'move' ? ` ${labels.get(folder) ?? folder}` : '';
    return {
      name: `${scope === 'address' ? 'Od' : 'Z domény'} ${value} → ${ACTION_TEXT.rule[action]}${target}`,
      accountId,
      match: 'all',
      conditions: [{ field: 'from', op: scope === 'address' ? 'equals' : 'ends_with', value }],
      actions,
      stop: action === 'move' || action === 'archive' || action === 'trash',
      enabled: true,
    };
  }, [scope, action, folder, value, accountId, actions, labels]);

  // Preview: in "rule" mode what the rule matches in the inbox; in "once" mode what will be changed now.
  const [preview, setPreview] = useState<{ count: number; ids: number[]; sample: { id: number; date: string; subject: string; folder?: string }[] } | null>(null);
  useEffect(() => {
    let alive = true;
    setPreview(null);
    const load =
      mode === 'rule'
        ? api.testRule({ match: rule.match, conditions: rule.conditions, accountId }).then((r) => ({ count: r.matched, ids: r.sample.map((s) => s.id), sample: r.sample }))
        : api.findFromSender({ value, scope, accountId, where });
    void load.then((r) => alive && setPreview(r));
    return () => {
      alive = false;
    };
    // The preview depends only on who and where, not on the chosen action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, value, scope, accountId, where]);

  const runOnce = async () => {
    if (!preview?.ids.length) return;
    const n = preview.ids.length;
    const what = `${n} ${zprav(n)}`;
    setBusy(true);
    let r: unknown;
    if (action === 'read') r = await p.guard(api.setFlags(preview.ids, { seen: true }), `Označeno jako přečtené: ${what}`);
    else if (action === 'flag') r = await p.guard(api.setFlags(preview.ids, { flagged: true }), `Označeno hvězdičkou: ${what}`);
    else {
      const dest = action === 'move' ? folder : action;
      const label = action === 'trash' ? 'Smazáno (v koši)' : action === 'archive' ? 'Archivováno' : `Přesunuto do ${labels.get(folder) ?? folder}`;
      r = await p.guard(api.move(preview.ids, dest), `${label}: ${what}`);
    }
    setBusy(false);
    if (r) p.onClose();
  };

  const createRule = async () => {
    setBusy(true);
    const created = await p.guard(api.createRule(rule), 'Pravidlo vytvořeno');
    if (created && applyNow && preview?.count) {
      const res = await p.guard(api.runRuleOnInbox(created.id));
      if (res) await p.guard(Promise.resolve(res), `Pravidlo vytvořeno a použito na ${res.matched} ${zprav(res.matched)}`);
    }
    setBusy(false);
    if (created) p.onClose();
  };

  const publicDomain = scope === 'domain' && isPublicDomain(address);

  return (
    <div className="compose-backdrop" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="dialog" role="dialog" aria-label="Hromadná akce podle odesílatele" onKeyDown={(e) => e.key === 'Escape' && p.onClose()}>
        <header className="card-head">
          <div className="chips mode-tabs">
            <button className={`chip ${mode === 'once' ? 'on' : ''}`} onClick={() => setMode('once')}>
              Jednorázově
            </button>
            <button className={`chip ${mode === 'rule' ? 'on' : ''}`} onClick={() => setMode('rule')}>
              Vytvořit pravidlo
            </button>
          </div>
          <button className="icon" onClick={p.onClose} aria-label="Zavřít">
            ×
          </button>
        </header>
        <p className="hint">
          {mode === 'once' ? 'Jednorázově na zprávy, které už máš. Nic se neukládá, akci jde vrátit tlačítkem Zpět.' : 'Pravidlo poběží automaticky na každou novou zprávu.'}
        </p>

        <div className="q-row">
          <span className="q-label">Vše</span>
          <div className="chips">
            <button className={`chip ${scope === 'address' ? 'on' : ''}`} onClick={() => setScope('address')}>
              od {address}
            </button>
            <button className={`chip ${scope === 'domain' ? 'on' : ''}`} onClick={() => setScope('domain')}>
              z domény {domainOf(address)}
            </button>
          </div>
        </div>
        {publicDomain && <p className="warn small">Pozor: {domainOf(address)} je veřejná doména, akce by zasáhla poštu od všech jejích uživatelů.</p>}

        {mode === 'once' && (
          <div className="q-row">
            <span className="q-label">kde</span>
            <div className="chips">
              <button className={`chip ${where === 'inbox' ? 'on' : ''}`} onClick={() => setWhere('inbox')}>
                v Doručených
              </button>
              <button className={`chip ${where === 'all' ? 'on' : ''}`} onClick={() => setWhere('all')} title="Kromě Odeslaných, Konceptů a Koše">
                ve všech složkách
              </button>
            </div>
          </div>
        )}

        <div className="q-row">
          <span className="q-label">{mode === 'once' ? 'chci' : 'bude'}</span>
          <select value={action} onChange={(e) => setAction(e.target.value as QuickAction)}>
            {Object.entries(ACTION_TEXT[mode]).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          {action === 'move' && (
            <FolderSelect
              accountId={p.request.accountId}
              folders={allFolders ?? []}
              options={accFolders.map((f) => ({ value: f.path, label: labels.get(f.path) ?? f.path }))}
              value={folder}
              onChange={setFolder}
              guard={p.guard}
            />
          )}
        </div>

        <div className="checks">
          {p.accounts.length > 1 && (
            <label className="check">
              <input type="checkbox" checked={allAccounts} onChange={(e) => setAllAccounts(e.target.checked)} /> Ve všech účtech (jinak jen {accountName})
            </label>
          )}
          {mode === 'rule' && (
            <label className="check">
              <input type="checkbox" checked={applyNow} onChange={(e) => setApplyNow(e.target.checked)} /> Použít i na to, co už je v Doručených
            </label>
          )}
        </div>

        <div className="dryrun">
          {!preview ? (
            <span className="muted">Hledám…</span>
          ) : (
            <>
              <strong>
                {mode === 'once' ? `Týká se ${preview.count} ${zprav(preview.count)}` : `V Doručených teď sedí na ${preview.count} ${zprav(preview.count)}`}
              </strong>
              {preview.sample.slice(0, 5).map((m) => (
                <div key={m.id} className="small muted ellipsis">
                  {fmtDate(m.date)} · {m.subject}
                  {mode === 'once' && where === 'all' && m.folder ? ` · ${labels.get(m.folder) ?? m.folder}` : ''}
                </div>
              ))}
            </>
          )}
        </div>

        <div className="actions">
          {mode === 'once' ? (
            <button className={action === 'trash' ? 'danger' : 'primary'} disabled={busy || !preview?.count} onClick={runOnce}>
              {busy ? 'Provádím…' : `Provést (${preview?.count ?? 0})`}
            </button>
          ) : (
            <button className="primary" disabled={busy} onClick={createRule}>
              {busy ? 'Ukládám…' : 'Vytvořit pravidlo'}
            </button>
          )}
          <button onClick={p.onClose}>Zrušit</button>
        </div>
      </div>
    </div>
  );
}
