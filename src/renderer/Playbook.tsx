import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, onChange, type AccountView, type FolderView } from './api.js';
import type { Guideline, GuidelineInput, GuidelineScope, HistoryEntry, Rule, RuleAction, RuleCondition, RuleInput } from '../core/playbook.js';
import type { HabitSuggestion } from '../core/habits.js';
import { FOLDER_LABEL, fmtDate, folderLabels } from './util.js';
import { FolderSelect } from './FolderSelect.js';

type Guard = <T>(p: Promise<T>, okText?: string) => Promise<T | undefined>;

// ------------------------------------------------------------------ labels

export const FIELD_LABEL: Record<RuleCondition['field'], string> = {
  from: 'Od',
  to: 'Komu / Kopie',
  subject: 'Předmět',
  body: 'Text zprávy',
  has_attachment: 'Má přílohu',
};
export const OP_LABEL: Record<RuleCondition['op'], string> = {
  contains: 'obsahuje',
  not_contains: 'neobsahuje',
  equals: 'je přesně',
  ends_with: 'končí na',
  is: 'je',
};
const ACTION_LABEL: Record<RuleAction['type'], string> = {
  move: 'Přesunout do',
  mark_read: 'Označit jako přečtené',
  flag: 'Označit hvězdičkou',
  tag: 'Přidat štítek',
  save_attachments: 'Uložit přílohy do složky',
};

const folderLabel = (f: string) => FOLDER_LABEL[f] ?? f;

/** Lower case without diacritics, so "zluty" finds "Žlutý". */
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** Does the text contain every word of the filter (in any order)? */
const matches = (filter: string, ...texts: (string | null | undefined)[]) => {
  const words = fold(filter).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold(texts.filter(Boolean).join(' '));
  return words.every((w) => hay.includes(w));
};

export function scopeText(g: Pick<Guideline, 'scope' | 'scopeValue'>, accounts: AccountView[]): string {
  if (g.scope === 'global') return 'Všude';
  if (g.scope === 'account') return `Účet ${accounts.find((a) => a.id === g.scopeValue)?.name ?? g.scopeValue}`;
  return `Kontakt ${g.scopeValue}`;
}

export function ruleText(r: Pick<Rule, 'match' | 'conditions' | 'actions' | 'accountId' | 'stop'>, accounts: AccountView[]) {
  const cond = r.conditions
    .map((c) => (c.field === 'has_attachment' ? `${c.value === 'yes' ? 'má' : 'nemá'} přílohu` : `${FIELD_LABEL[c.field]} ${OP_LABEL[c.op]} „${c.value}“`))
    .join(r.match === 'any' ? ' nebo ' : ' a ');
  const act = r.actions
    .map((a) =>
      a.type === 'move'
        ? `přesunout do ${folderLabel(a.folder)}`
        : a.type === 'tag'
          ? `štítek ${a.tag}`
          : a.type === 'save_attachments'
            ? `uložit ${a.ext?.trim() ? `přílohy ${a.ext.trim()}` : 'přílohy'} do ${a.folder}`
            : ACTION_LABEL[a.type].toLowerCase(),
    )
    .join(', ');
  const acc = r.accountId ? ` (jen ${accounts.find((a) => a.id === r.accountId)?.name ?? r.accountId})` : '';
  return { when: `Když ${cond}${acc}`, then: `→ ${act}${r.stop ? ', dál nepokračovat' : ''}` };
}

function useLive<T>(load: () => Promise<T>, initial: T): [T, () => void] {
  const [v, setV] = useState<T>(initial);
  const reload = useCallback(() => void load().then(setV), [load]);
  useEffect(() => {
    reload();
    return onChange((c) => c.kind === 'playbook.updated' && reload());
  }, [reload]);
  return [v, reload];
}

// ------------------------------------------------------------------ history

function History({ kind, id, accounts, guard, onClose }: { kind: 'guideline' | 'rule'; id: number; accounts: AccountView[]; guard: Guard; onClose: () => void }) {
  const [items, setItems] = useState<HistoryEntry[]>([]);
  useEffect(() => {
    void api.playbookHistory(kind, id).then(setItems);
  }, [kind, id]);
  return (
    <div className="history">
      <div className="card-head">
        <strong>Historie verzí</strong>
        <button className="link" onClick={onClose}>
          Zavřít
        </button>
      </div>
      {items.map((h, i) => (
        <div key={h.id} className="history-row">
          <div className="small">
            <strong>v{h.version}</strong> · {fmtDate(h.changedAt, true)} · {h.changedBy || '?'}
            {!h.snapshot && <span className="warn"> · smazáno</span>}
          </div>
          {h.snapshot && kind === 'guideline' && <pre className="mail-preview">{(h.snapshot as Guideline).body}</pre>}
          {h.snapshot && kind === 'rule' && (
            <div className="small muted">
              {(() => {
                const t = ruleText(h.snapshot as Rule, accounts);
                return `${t.when} ${t.then}`;
              })()}
            </div>
          )}
          {h.snapshot && i > 0 && (
            <button className="link" onClick={async () => (await guard(api.restoreVersion(kind, id, h.version), `Obnovena verze ${h.version}`)) && onClose()}>
              Obnovit tuto verzi
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

// --------------------------------------------------------------- guidelines

function GuidelineEditor({ initial, accounts, guard, onDone }: { initial: Guideline | null; accounts: AccountView[]; guard: Guard; onDone: () => void }) {
  const [f, setF] = useState<GuidelineInput>(
    initial ? { title: initial.title, body: initial.body, scope: initial.scope, scopeValue: initial.scopeValue, enabled: initial.enabled } : { title: '', body: '', scope: 'global', scopeValue: null, enabled: true },
  );
  const save = async () => {
    const r = initial ? await guard(api.updateGuideline(initial.id, f), 'Pokyn uložen') : await guard(api.createGuideline(f), 'Pokyn přidán');
    if (r) onDone();
  };
  return (
    <div className="card editing">
      <label className="field">
        <span>Název</span>
        <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Např. Tón odpovědí, Poptávky 3D tisku…" autoFocus />
      </label>
      <div className="grid2">
        <label className="field">
          <span>Platí pro</span>
          <select value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value as GuidelineScope, scopeValue: e.target.value === 'account' ? (accounts[0]?.id ?? '') : '' })}>
            <option value="global">Všechny účty a kontakty</option>
            <option value="account">Jeden účet</option>
            <option value="contact">Kontakt nebo doménu</option>
          </select>
        </label>
        {f.scope === 'account' && (
          <label className="field">
            <span>Účet</span>
            <select value={f.scopeValue ?? ''} onChange={(e) => setF({ ...f, scopeValue: e.target.value })}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.email})
                </option>
              ))}
            </select>
          </label>
        )}
        {f.scope === 'contact' && (
          <label className="field">
            <span>E-mail nebo @doména</span>
            <input value={f.scopeValue ?? ''} onChange={(e) => setF({ ...f, scopeValue: e.target.value })} placeholder="jana@firma.cz nebo @plusmodel.cz" />
          </label>
        )}
      </div>
      <label className="field">
        <span>Pokyn (Markdown)</span>
        <textarea
          rows={10}
          className="mono-area"
          value={f.body}
          onChange={(e) => setF({ ...f, body: e.target.value })}
          placeholder={'- Odpovídej česky, vykej, krátce.\n- Podpis: Jakub Loudát, JL Creative Studio.\n- Poptávky 3D tisku: poděkuj, řekni termín zpracování do 3 pracovních dní.'}
        />
      </label>
      <div className="actions">
        <button className="primary" disabled={!f.title.trim()} onClick={save}>
          {initial ? 'Uložit' : 'Přidat pokyn'}
        </button>
        <button onClick={onDone}>Zrušit</button>
        <label className="check">
          <input type="checkbox" checked={f.enabled ?? true} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Zapnutý
        </label>
      </div>
    </div>
  );
}

function Guidelines({ accounts, guard, filter }: { accounts: AccountView[]; guard: Guard; filter: string }) {
  const [all, reload] = useLive<Guideline[]>(useCallback(() => api.guidelines(), []), []);
  const items = all.filter((g) => matches(filter, g.title, g.body, scopeText(g, accounts)));
  const [editing, setEditing] = useState<Guideline | 'new' | null>(null);
  const [history, setHistory] = useState<number | null>(null);
  return (
    <>
      <div className="card-head">
        <p className="muted small">AI tyto pokyny dostane automaticky při každém připojení. Pokyny ke kontaktu uvidí u zpráv od něj a pro něj.</p>
        {!editing && (
          <button className="primary" onClick={() => setEditing('new')}>
            + Nový pokyn
          </button>
        )}
      </div>
      {editing === 'new' && <GuidelineEditor initial={null} accounts={accounts} guard={guard} onDone={() => (setEditing(null), reload())} />}
      {!all.length && !editing && <div className="card muted">Zatím žádné pokyny. Napiš AI, jak má s poštou zacházet – tón, priority, VIP kontakty…</div>}
      {all.length > 0 && !items.length && <div className="card muted">Filtru „{filter}“ neodpovídá žádný pokyn.</div>}
      {items.map((g) =>
        editing !== 'new' && editing?.id === g.id ? (
          <GuidelineEditor key={g.id} initial={g} accounts={accounts} guard={guard} onDone={() => (setEditing(null), reload())} />
        ) : (
          <div key={g.id} className={`card pb-item ${g.enabled ? '' : 'disabled'}`}>
            <div className="card-head">
              <div>
                <strong>{g.title}</strong> <span className="pill">{scopeText(g, accounts)}</span>
                {!g.enabled && <span className="pill">vypnutý</span>}
                <div className="muted small">
                  v{g.version} · upraveno {fmtDate(g.updatedAt, true)} · {g.updatedBy}
                </div>
              </div>
              <div className="actions">
                <label className="check" title="Zapnout / vypnout">
                  <input type="checkbox" checked={g.enabled} onChange={(e) => void guard(api.updateGuideline(g.id, { enabled: e.target.checked })).then(reload)} />
                </label>
                <button onClick={() => setEditing(g)}>Upravit</button>
                <button onClick={() => setHistory(history === g.id ? null : g.id)}>Historie</button>
                <button
                  className="danger"
                  onClick={async () => confirm(`Smazat pokyn „${g.title}“? (Zůstane v historii.)`) && (await guard(api.deleteGuideline(g.id), 'Pokyn smazán'), reload())}
                >
                  Smazat
                </button>
              </div>
            </div>
            <pre className="pb-body">{g.body || '(prázdné)'}</pre>
            {history === g.id && <History kind="guideline" id={g.id} accounts={accounts} guard={guard} onClose={() => (setHistory(null), reload())} />}
          </div>
        ),
      )}
    </>
  );
}

// -------------------------------------------------------------------- rules

const emptyRule = (): RuleInput => ({ name: '', accountId: null, match: 'all', conditions: [{ field: 'from', op: 'contains', value: '' }], actions: [{ type: 'move', folder: 'archive' }], stop: false, enabled: true });

function DryRun({ result }: { result: Awaited<ReturnType<typeof api.testRule>> | null }) {
  if (!result) return null;
  return (
    <div className="dryrun">
      <strong>
        Zkouška: sedí na {result.matched} z {result.scanned} zpráv v Doručených
      </strong>
      {result.sample.map((m) => (
        <div key={m.id} className="small muted ellipsis">
          {fmtDate(m.date)} · {m.from} · {m.subject}
        </div>
      ))}
    </div>
  );
}

function RuleEditor({
  initial,
  draft,
  accounts,
  folders,
  guard,
  onDone,
}: {
  initial: Rule | null;
  /** Prefilled new rule (e.g. from a suggestion). */
  draft?: RuleInput;
  accounts: AccountView[];
  folders: Record<string, FolderView[]>;
  guard: Guard;
  onDone: (created?: Rule) => void;
}) {
  const [f, setF] = useState<RuleInput>(
    initial
      ? { name: initial.name, accountId: initial.accountId, match: initial.match, conditions: initial.conditions, actions: initial.actions, stop: initial.stop, enabled: initial.enabled }
      : (draft ?? emptyRule()),
  );
  const [dry, setDry] = useState<Awaited<ReturnType<typeof api.testRule>> | null>(null);
  const setCond = (i: number, c: Partial<RuleCondition>) => setF({ ...f, conditions: f.conditions.map((x, j) => (j === i ? { ...x, ...c } : x)) });
  const setAct = (i: number, a: RuleAction) => setF({ ...f, actions: f.actions.map((x, j) => (j === i ? a : x)) });

  // Move targets: special folders work for every account; real paths of the chosen account in addition.
  const paths = f.accountId ? (folders[f.accountId] ?? []).filter((x) => !x.specialUse).map((x) => x.path) : [];
  const targets = ['inbox', 'archive', 'trash', 'junk', ...paths];

  const save = async () => {
    const r = initial ? await guard(api.updateRule(initial.id, f), 'Pravidlo uloženo') : await guard(api.createRule(f), 'Pravidlo přidáno');
    if (r) onDone(initial ? undefined : r);
  };

  return (
    <div className="card editing">
      <div className="grid2">
        <label className="field">
          <span>Název</span>
          <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Např. Newslettery do archivu" autoFocus />
        </label>
        <label className="field">
          <span>Účet</span>
          <select value={f.accountId ?? ''} onChange={(e) => setF({ ...f, accountId: e.target.value || null })}>
            <option value="">Všechny účty</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <h3>
        Když{' '}
        <select className="inline" value={f.match} onChange={(e) => setF({ ...f, match: e.target.value as 'all' | 'any' })}>
          <option value="all">platí všechny podmínky</option>
          <option value="any">platí kterákoli podmínka</option>
        </select>
      </h3>
      {f.conditions.map((c, i) => (
        <div key={i} className="rule-row">
          <select value={c.field} onChange={(e) => setCond(i, e.target.value === 'has_attachment' ? { field: 'has_attachment', op: 'is', value: 'yes' } : { field: e.target.value as RuleCondition['field'], op: c.op === 'is' ? 'contains' : c.op })}>
            {Object.entries(FIELD_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          {c.field === 'has_attachment' ? (
            <select value={c.value} onChange={(e) => setCond(i, { value: e.target.value })}>
              <option value="yes">ano</option>
              <option value="no">ne</option>
            </select>
          ) : (
            <>
              <select value={c.op} onChange={(e) => setCond(i, { op: e.target.value as RuleCondition['op'] })}>
                {(['contains', 'not_contains', 'equals', 'ends_with'] as const).map((k) => (
                  <option key={k} value={k}>
                    {OP_LABEL[k]}
                  </option>
                ))}
              </select>
              <input value={c.value} onChange={(e) => setCond(i, { value: e.target.value })} placeholder={c.field === 'from' ? '@alza.cz' : 'text'} />
            </>
          )}
          <button className="icon" aria-label="Odebrat podmínku" disabled={f.conditions.length < 2} onClick={() => setF({ ...f, conditions: f.conditions.filter((_, j) => j !== i) })}>
            ×
          </button>
        </div>
      ))}
      <button className="link" onClick={() => setF({ ...f, conditions: [...f.conditions, { field: 'subject', op: 'contains', value: '' }] })}>
        + podmínka
      </button>

      <h3>Pak</h3>
      {f.actions.map((a, i) => (
        <div key={i} className="rule-row">
          <select
            value={a.type}
            onChange={(e) => {
              const t = e.target.value as RuleAction['type'];
              setAct(
                i,
                t === 'move'
                  ? { type: 'move', folder: 'archive' }
                  : t === 'tag'
                    ? { type: 'tag', tag: '' }
                    : t === 'save_attachments'
                      ? { type: 'save_attachments', folder: '', ext: 'pdf' }
                      : { type: t },
              );
            }}
          >
            {Object.entries(ACTION_LABEL).map(([k, v]) => (
              <option key={k} value={k} disabled={k === 'move' && a.type !== 'move' && f.actions.some((x) => x.type === 'move')}>
                {v}
              </option>
            ))}
          </select>
          {a.type === 'move' && (
            <FolderSelect
              accountId={f.accountId}
              folders={f.accountId ? (folders[f.accountId] ?? []) : []}
              options={targets.map((t) => ({ value: t, label: folderLabel(t) }))}
              value={a.folder}
              onChange={(v) => setAct(i, { type: 'move', folder: v })}
              guard={guard}
            />
          )}
          {a.type === 'tag' && <input value={a.tag} onChange={(e) => setAct(i, { type: 'tag', tag: e.target.value })} placeholder="štítek" />}
          {a.type === 'save_attachments' && (
            <span className="rule-path">
              <input value={a.folder} onChange={(e) => setAct(i, { ...a, folder: e.target.value })} placeholder="P:\Faktury" title="Složka na disku. Ukládá se jen na počítači, kde tahle složka je." />
              <button
                type="button"
                onClick={async () => {
                  const p = await guard(api.pickRuleFolder());
                  if (p) setAct(i, { ...a, folder: p });
                }}
              >
                Vybrat…
              </button>
            </span>
          )}
          {a.type !== 'move' && a.type !== 'tag' && a.type !== 'save_attachments' && <span />}
          {a.type === 'save_attachments' ? (
            <input value={a.ext ?? ''} onChange={(e) => setAct(i, { ...a, ext: e.target.value })} placeholder="jen typy, např. pdf (prázdné = vše)" title="Jen soubory s touto příponou; víc oddělte čárkou" />
          ) : (
            <span />
          )}
          <button className="icon" aria-label="Odebrat akci" disabled={f.actions.length < 2} onClick={() => setF({ ...f, actions: f.actions.filter((_, j) => j !== i) })}>
            ×
          </button>
        </div>
      ))}
      <button className="link" onClick={() => setF({ ...f, actions: [...f.actions, { type: 'mark_read' }] })}>
        + akce
      </button>

      <div className="checks">
        <label className="check">
          <input type="checkbox" checked={f.stop ?? false} onChange={(e) => setF({ ...f, stop: e.target.checked })} /> Po shodě už další pravidla nepoužívat
        </label>
        <label className="check">
          <input type="checkbox" checked={f.enabled ?? true} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Zapnuté
        </label>
      </div>
      <DryRun result={dry} />
      <div className="actions">
        <button className="primary" disabled={!f.name.trim()} onClick={save}>
          {initial ? 'Uložit' : 'Přidat pravidlo'}
        </button>
        <button onClick={async () => setDry((await guard(api.testRule(f))) ?? null)}>Vyzkoušet nanečisto</button>
        <button onClick={() => onDone()}>Zrušit</button>
      </div>
    </div>
  );
}

function Rules({ accounts, folders, guard, filter }: { accounts: AccountView[]; folders: Record<string, FolderView[]>; guard: Guard; filter: string }) {
  const [all, reload] = useLive<Rule[]>(useCallback(() => api.rules(), []), []);
  const items = all.filter((r) => {
    const t = ruleText(r, accounts);
    return matches(filter, r.name, t.when, t.then);
  });
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [history, setHistory] = useState<number | null>(null);
  const [dry, setDry] = useState<{ id: number; result: Awaited<ReturnType<typeof api.testRule>> } | null>(null);
  return (
    <>
      <div className="card-head">
        <p className="muted small">Pravidla běží v aplikaci automaticky na každou novou zprávu v Doručených, i když AI není připojená. Akce: přesun, přečteno, hvězdička, štítek.</p>
        {!editing && (
          <button className="primary" onClick={() => setEditing('new')}>
            + Nové pravidlo
          </button>
        )}
      </div>
      {/* The user's rules first, the suggestions after them; side by side on a wide screen. */}
      <div className="pb-columns">
      <div className="pb-col">
      <h3>Tvoje pravidla {all.length > 0 && <span className="pill">{filter.trim() ? `${items.length} z ${all.length}` : all.length}</span>}</h3>
      {editing === 'new' && <RuleEditor initial={null} accounts={accounts} folders={folders} guard={guard} onDone={() => (setEditing(null), reload())} />}
      {!all.length && !editing && <div className="card muted">Zatím žádná pravidla.</div>}
      {all.length > 0 && !items.length && <div className="card muted">Filtru „{filter}“ neodpovídá žádné pravidlo.</div>}
      {items.map((r) => {
        if (editing !== 'new' && editing?.id === r.id) return <RuleEditor key={r.id} initial={r} accounts={accounts} folders={folders} guard={guard} onDone={() => (setEditing(null), reload())} />;
        const t = ruleText(r, accounts);
        return (
          <div key={r.id} className={`card pb-item ${r.enabled ? '' : 'disabled'}`}>
            <div className="card-head">
              <div>
                <strong>{r.name}</strong>
                {!r.enabled && <span className="pill">vypnuté</span>}
                <div className="small">{t.when}</div>
                <div className="small">{t.then}</div>
                <div className="muted small">
                  {r.hits ? `Použito ${r.hits}×, naposledy ${fmtDate(r.lastHitAt!, true)}` : 'Zatím nepoužito'} · v{r.version} · {r.updatedBy}
                </div>
              </div>
              <div className="actions wrap">
                <label className="check" title="Zapnout / vypnout">
                  <input type="checkbox" checked={r.enabled} onChange={(e) => void guard(api.updateRule(r.id, { enabled: e.target.checked })).then(reload)} />
                </label>
                <button onClick={() => setEditing(r)}>Upravit</button>
                <button onClick={async () => {
                  const result = await guard(api.testRule(r));
                  if (result) setDry({ id: r.id, result });
                }}>Vyzkoušet</button>
                <button
                  onClick={async () => {
                    const save = r.actions.find((a) => a.type === 'save_attachments');
                    const move = r.actions.find((a) => a.type === 'move');
                    const also = save && move?.type === 'move' ? ` Přílohy uloží i ze zpráv, které už jsou ve složce ${folderLabel(move.folder)} (ty zůstanou, jak jsou).` : '';
                    if (!confirm(`Použít pravidlo „${r.name}“ na zprávy, které už jsou v Doručených?${also}`)) return;
                    const res = await guard(api.runRuleOnInbox(r.id));
                    if (res)
                      alert(
                        `Pravidlo použito na ${res.matched} zpráv v Doručených.` +
                          (save ? ` Uloženo příloh: ${res.saved}${res.savedFrom ? ` (z toho ze ${res.savedFrom} starších zpráv ve složce ${move?.type === 'move' ? folderLabel(move.folder) : ''})` : ''}. Soubory, které už ve složce byly, se znovu neukládají.` : '') +
                          (res.missingFolders.length ? `\n\nSložka ${res.missingFolders.join(', ')} na tomhle počítači není, sem se nic neuložilo. Použijte pravidlo na počítači, kde ta složka je.` : ''),
                      );
                    reload();
                  }}
                >
                  Použít na Doručené
                </button>
                <button onClick={() => setHistory(history === r.id ? null : r.id)}>Historie</button>
                <button className="danger" onClick={async () => confirm(`Smazat pravidlo „${r.name}“? (Zůstane v historii.)`) && (await guard(api.deleteRule(r.id), 'Pravidlo smazáno'), reload())}>
                  Smazat
                </button>
              </div>
            </div>
            {dry?.id === r.id && <DryRun result={dry.result} />}
            {history === r.id && <History kind="rule" id={r.id} accounts={accounts} guard={guard} onClose={() => (setHistory(null), reload())} />}
          </div>
        );
      })}
      </div>
      <Habits accounts={accounts} folders={folders} guard={guard} onCreated={reload} filter={filter} />
      </div>
    </>
  );
}

// ------------------------------------------------------------------ habits

/** "skončilo v koši", "je ve složce Faktury", … (the count before it is always 5 or more) */
function whereText(s: HabitSuggestion, label: (path: string) => string) {
  const verb = s.source === 'actions' ? 'skončilo' : 'je';
  if (s.target === 'flag') return 'dostalo hvězdičku';
  if (s.target === 'trash') return `${verb} v koši`;
  if (s.target === 'archive') return `${verb} v archivu`;
  if (s.target === 'junk') return `${verb} v nevyžádané poště`;
  return `${verb} ve složce ${label(s.target.folder)}`;
}

function thenText(s: HabitSuggestion, label: (path: string) => string) {
  if (s.target === 'flag') return 'označovat hvězdičkou';
  if (s.target === 'trash') return 'mazat (do koše)';
  if (s.target === 'archive') return 'archivovat';
  if (s.target === 'junk') return 'přesouvat do nevyžádané pošty';
  return `přesouvat do složky ${label(s.target.folder)}`;
}

/**
 * Rules suggested from what the user does with inbox mail (and where senders' mail already is).
 * Nothing happens until the user creates the rule; "Nenavrhovat" hides the pattern for good.
 */
function Habits({ accounts, folders, guard, onCreated, filter }: { accounts: AccountView[]; folders: Record<string, FolderView[]>; guard: Guard; onCreated: () => void; filter: string }) {
  const [allItems, reload] = useLive<HabitSuggestion[]>(useCallback(() => api.habitSuggestions(), []), []);
  const [stats, setStats] = useState<Awaited<ReturnType<typeof api.habitStats>> | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => void api.habitStats().then(setStats), [allItems]);
  const labels = useMemo(() => new Map(Object.entries(folders).map(([id, f]) => [id, folderLabels(f)])), [folders]);
  const label = (s: HabitSuggestion) => (path: string) => labels.get(s.accountId)?.get(path) ?? path.split(/[./]/).pop() ?? path;
  const multi = accounts.length > 1;
  const items = allItems.filter((s) => matches(filter, s.value, s.rule.name, thenText(s, label(s)), whereText(s, label(s)), ...s.samples));

  const created = async (rule: Rule) => {
    setEditing(null);
    reload();
    onCreated();
    const t = await guard(api.testRule(rule));
    if (t?.matched && confirm(`Pravidlo „${rule.name}“ odpovídá ${t.matched} ${t.matched === 1 ? 'zprávě' : 'zprávám'}, které už jsou v Doručených. Použít ho na ně hned?`)) {
      const r = await guard(api.runRuleOnInbox(rule.id), 'Pravidlo použito na Doručené');
      if (r) onCreated();
    }
  };

  if (!stats || (!stats.settings.enabled && !allItems.length)) return null;
  const shown = all ? items : items.slice(0, 4);
  return (
    <div className="habits pb-col">
      <h3>Návrhy z tvého chování {allItems.length > 0 && <span className="pill">{filter.trim() ? `${items.length} z ${allItems.length}` : allItems.length}</span>}</h3>
      {allItems.length > 0 && !items.length && <div className="card muted small">Filtru „{filter}“ neodpovídá žádný návrh.</div>}
      {!allItems.length && (
        <div className="card muted small">
          Zatím žádné návrhy. Aplikace si všímá, co děláš se zprávami v Doručených (přesun do složky, smazání, hvězdička). Když se u jednoho odesílatele stejná věc
          zopakuje aspoň 5×, objeví se tu návrh pravidla.{stats.actions ? ` Zatím zaznamenáno akcí: ${stats.actions}.` : ''}
        </div>
      )}
      {shown.map((s) => {
        const l = label(s);
        const acc = multi ? accounts.find((a) => a.id === s.accountId)?.name : null;
        return (
          <div key={s.key} className="card pb-item habit">
            <div className="card-head">
              <div>
                <strong>
                  {s.scope === 'domain' ? `Z domény ${s.value}` : `Od ${s.value}`} → {thenText(s, l)}
                </strong>
                <span className="pill">{s.source === 'actions' ? 'podle tvých akcí' : 'podle obsahu složek'}</span>
                {acc && <span className="pill">{acc}</span>}
                <div className="small">
                  {s.count} z {s.total} zpráv {s.scope === 'domain' ? `(${s.senders} odesílatelů) ` : ''}
                  {whereText(s, l)}
                  {s.source === 'actions' && s.target !== 'flag' && s.unopened > 0 ? `, ${s.unopened === s.count ? 'všechny' : `z toho ${s.unopened}`} bez otevření` : ''}
                  {s.source === 'actions' ? ` · naposledy ${fmtDate(s.lastAt, true)}` : ''}
                </div>
                {s.samples.length > 0 && <div className="muted small ellipsis">Např.: {s.samples.join(' · ')}</div>}
              </div>
              <div className="actions wrap">
                <button
                  className="primary"
                  onClick={async () => {
                    const r = await guard(api.createRule(s.rule), 'Pravidlo přidáno');
                    if (r) await created(r);
                  }}
                >
                  Vytvořit pravidlo
                </button>
                <button onClick={() => setEditing(editing === s.key ? null : s.key)}>Upravit…</button>
                <button className="link" title="Tento návrh už neukazovat" onClick={async () => (await guard(api.dismissHabit(s.key))) !== undefined && reload()}>
                  Nenavrhovat
                </button>
              </div>
            </div>
            {editing === s.key && (
              <RuleEditor initial={null} draft={s.rule} accounts={accounts} folders={folders} guard={guard} onDone={(r) => (r ? void created(r) : setEditing(null))} />
            )}
          </div>
        );
      })}
      {items.length > 4 && (
        <button className="link" onClick={() => setAll(!all)}>
          {all ? 'Zobrazit méně' : `Zobrazit všechny návrhy (${items.length})`}
        </button>
      )}
    </div>
  );
}

// --------------------------------------------------------------------- page

export function Playbook({ accounts, folders, guard }: { accounts: AccountView[]; folders: Record<string, FolderView[]>; guard: Guard }) {
  const [tab, setTab] = useState<'guidelines' | 'rules'>('guidelines');
  const [filter, setFilter] = useState('');
  const [suggested] = useLive<number>(useCallback(() => api.habitSuggestions().then((s) => s.length), []), 0);
  return (
    <section className={`page ${tab === 'rules' ? 'wide' : ''}`}>
      <div className="card-head">
        <h1>Pokyny a pravidla</h1>
        <div className="actions">
          <button onClick={() => guard(api.exportPlaybook(), 'Exportováno')}>Exportovat</button>
          <button
            onClick={async () => {
              const r = await guard(api.importPlaybook());
              if (r) alert(`Importováno: ${r.guidelines} pokynů, ${r.rules} pravidel.`);
            }}
          >
            Importovat
          </button>
        </div>
      </div>
      <p className="muted">AI je přes MCP čte vždy. Měnit je může jen návrhem, který schválíš v sekci Ke schválení.</p>
      <div className="chips tabs">
        <button className={`chip ${tab === 'guidelines' ? 'on' : ''}`} onClick={() => setTab('guidelines')}>
          Pokyny pro AI
        </button>
        <button className={`chip ${tab === 'rules' ? 'on' : ''}`} onClick={() => setTab('rules')}>
          Pravidla pošty{suggested > 0 && <span className="pill" title="Návrhy pravidel z tvého chování">{suggested} {suggested === 1 ? 'návrh' : suggested < 5 ? 'návrhy' : 'návrhů'}</span>}
        </button>
        <input
          type="search"
          className="pb-filter"
          placeholder={tab === 'guidelines' ? 'Filtrovat pokyny…' : 'Filtrovat pravidla a návrhy…'}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setFilter('')}
          aria-label="Filtrovat podle textu"
        />
      </div>
      {tab === 'guidelines' ? <Guidelines accounts={accounts} guard={guard} filter={filter} /> : <Rules accounts={accounts} folders={folders} guard={guard} filter={filter} />}
    </section>
  );
}
