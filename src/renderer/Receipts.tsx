import type { MessageSummary } from './api.js';
import { fmtDate } from './util.js';

type Receipt = NonNullable<MessageSummary['receipts']>[number];

const LABEL: Record<Receipt['kind'], string> = {
  read: 'Přečteno',
  deleted: 'Smazáno nepřečtené',
  delivered: 'Doručeno',
  delayed: 'Doručení se zdržuje',
  failed: 'Nedoručeno',
};
const ICON: Record<Receipt['kind'], string> = { read: '✓✓', deleted: '✗', delivered: '✓', delayed: '…', failed: '!' };
const ORDER: Receipt['kind'][] = ['failed', 'read', 'deleted', 'delivered', 'delayed'];

/**
 * Pills for the receipts that came back for a sent message: one per kind, the newer news winning
 * (read over delivered, delivered over delayed). The tooltip says who and when.
 */
export function Receipts({ receipts, long }: { receipts: MessageSummary['receipts']; long?: boolean }) {
  if (!receipts?.length) return null;
  const kinds = new Set(receipts.map((r) => r.kind));
  if (kinds.has('read') || kinds.has('deleted')) kinds.delete('delivered');
  if (kinds.has('read') || kinds.has('deleted') || kinds.has('delivered')) kinds.delete('delayed');
  return (
    <>
      {ORDER.filter((k) => kinds.has(k)).map((k) => {
        const list = receipts.filter((r) => r.kind === k);
        const title = list.map((r) => `${LABEL[k]}${r.by ? ` – ${r.by}` : ''}, ${fmtDate(r.date, true)}`).join('\n');
        return (
          <span key={k} className={`pill receipt-pill ${k}`} title={title}>
            {ICON[k]} {LABEL[k]}
            {list.length > 1 ? ` ${list.length}×` : ''}
            {long && list.length === 1 ? ` ${fmtDate(list[0]!.date)}` : ''}
          </span>
        );
      })}
    </>
  );
}
