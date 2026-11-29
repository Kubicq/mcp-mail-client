/** Turn attachment bytes into text an AI can read. Returns null for formats we cannot extract. */
export async function extractText(contentType: string, filename: string, content: Buffer): Promise<string | null> {
  const type = contentType.toLowerCase();
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (type === 'application/pdf' || ext === 'pdf') {
    const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
    const doc = await getDocumentProxy(new Uint8Array(content));
    const { text } = await pdfText(doc, { mergePages: true });
    return (Array.isArray(text) ? text.join('\n') : text).trim();
  }
  if (type === 'text/html' || ext === 'html' || ext === 'htm') return htmlToText(content.toString('utf8'));
  if (type.startsWith('text/') || ['txt', 'csv', 'md', 'json', 'xml', 'ics', 'vcf', 'log', 'yaml', 'yml'].includes(ext)) {
    return content.toString('utf8');
  }
  if (type === 'message/rfc822' || ext === 'eml') {
    const { simpleParser } = await import('mailparser');
    const p = await simpleParser(content);
    return `From: ${p.from?.text ?? ''}\nSubject: ${p.subject ?? ''}\nDate: ${p.date?.toISOString() ?? ''}\n\n${p.text ?? ''}`;
  }
  return null;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h[1-6]|li|table)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Remove quoted history from a reply so the AI reads only what is new: "> " lines and everything after
 * a typical "On ... wrote:" / "Dne ... napsal(a):" / Outlook "-----Original Message-----" header.
 */
export function stripQuoted(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  const header =
    /^(On .+ wrote:|Dne .+ napsal\(a\):|.+ napsal\(a\):$|.+ napsal:$|-{2,}\s*(Original Message|Původní zpráva|Puvodni zprava)\s*-{2,}|_{10,}|From: .+|Od: .+)$/i;
  for (const l of lines) {
    if (header.test(l.trim()) && out.some((x) => x.trim())) break;
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
