# MCP Mail Client

Desktopový e-mailový klient pro vás i vaši AI: aplikace je zároveň MCP server, takže Claude (Code i Desktop)
pracuje se stejnou poštou jako vy, s oprávněními, schvalováním odesílání a auditem. Více IMAP/SMTP účtů,
lokální cache s fulltextem, push nové pošty přes IMAP IDLE.

**Stav:** fáze 1 (jádro + CLI), 2 (MCP server) a 3 (desktopová aplikace v Electronu) hotové, instalátor pro Windows
z GitHub Releases. Pravidla (zbytek fáze 4) přijdou.

## Instalace (Windows)

1. Na stránce **Releases** tohoto repozitáře stáhni nejnovější `MCP-Mail-Client-Setup-<verze>.exe` a spusť ho.
2. Instalátor není digitálně podepsaný, takže Windows SmartScreen může ukázat „Systém Windows ochránil váš počítač“.
   Klikni na **Další informace → Přesto spustit**.
3. Po spuštění přidej účet v Nastavení: stačí e-mail a heslo, servery se zjistí samy.

Node.js ani nic dalšího instalovat nemusíš. Data (účty, cache pošty, šifrovaná hesla) leží v `%APPDATA%\emailApp`
(původní pracovní název aplikace), odinstalace je nesmaže.

**AI (Claude):** v aplikaci otevři Nastavení → *Připojení AI (MCP)* a zkopíruj příkaz pro Claude Code nebo konfiguraci
pro Claude Desktop. Příkaz už míří na nainstalovaný `MCP Mail Client.exe`, ten běží jako Node (`ELECTRON_RUN_AS_NODE=1`).
Oprávnění AI (jen čtení / koncepty / odesílání se schválením) se nastavují pro každý účet zvlášť.

### Vydání nové verze (pro správce repozitáře)

Stačí pushnout tag `v<verze>`. GitHub Actions spustí testy, sestaví instalátor (verzi vezme z tagu) a přiloží ho
k nové Release:

```powershell
git tag v0.2.0
```

```powershell
git push origin v0.2.0
```

Lokálně se instalátor sestaví do `release/` příkazem `npm run dist:win`. Aplikace se balí bez asar archivu, aby
nainstalovaný exe mohl spouštět i `dist/cli` (MCP přes stdio): ESM loader v Node neumí importovat z asar.

## Struktura

```
src/
  core/                 e-mailové jádro (sdílí ho CLI, MCP i UI)
    core.ts             EmailCore – jediné veřejné API: účty, sync, čtení, akce, odesílání
    store.ts            SQLite repozitář: účty, složky, zprávy, přílohy, FTS, change feed
    db/                 wrapper nad node:sqlite + migrace schématu
    imap/session.ts     IMAP spojení jednoho účtu: sync, IDLE push, akce na serveru
    smtp/compose.ts     sestavení MIME zprávy, odeslání přes SMTP
    mime/parse.ts       parsování obálek, struktury, těl; detekce speciálních složek
    secrets.ts          úložiště hesel (šifrovaný soubor; Electron dodá safeStorage)
    agent.ts            akce za AI: kontrola oprávnění, audit, undo, fronta schválení
    ai-store.ts         audit log, schvalování, poznámky AI, kontakty, stav vláken
    extract.ts          text z příloh (PDF, HTML, text, EML), odstranění citací
    discover.ts         automatické zjištění IMAP/SMTP serverů z e-mailové adresy
    playbook.ts         pokyny pro AI, pravidla pošty, návrhy od AI, historie verzí
  mcp/
    server.ts           MCP nástroje a prompty (29 nástrojů, 3 prompty)
    transport.ts        HTTP endpoint s tokenem, stdio vstup (relay na běžící instanci)
  desktop/              Electron hlavní proces: jádro, IPC API, safeStorage, MCP endpoint, notifikace
  renderer/             React UI (Vite): schránky, čtečka, psaní, nastavení, schvalování, aktivita AI
  cli/index.ts          příkazová řádka nad EmailCore
  test/                 e2e testy jádra a MCP proti in-memory IMAP (hoodiecrow) a SMTP serveru
```

## Klíčová rozhodnutí

- **SQLite přes vestavěný `node:sqlite`** (bez nativní kompilace), FTS5 s `remove_diacritics`, takže hledání
  `zlutoucky` najde `žluťoučký`. Ovladač je schovaný v `db/database.ts`, takže výměna za better-sqlite3 je lokální.
- **Platí stav na IMAP serveru, lokální databáze je jen jeho kopie (cache).** Aplikace si poštu ukládá k sobě kvůli
  rychlému hledání a procházení, poslední slovo má ale vždy server:
  - Každá akce (přesun, štítek, přečteno, smazání) jde nejdřív na server. Cache se upraví až podle toho, co server
    skutečně uložil. Když server změnu odmítne nebo tiše zahodí, aplikace vrátí chybu a cache se nezmění.
  - Změny udělané jinde (webmail, telefon, jiný klient) se při synchronizaci převezmou ze serveru.
  - Lokální databázi jde kdykoli smazat, aplikace si poštu stáhne znovu. Ztratí se jen to, co na serveru není:
    poznámky a připomínky AI (`annotate`), audit log a fronta schvalování.
- **Change feed** (`changes` tabulka, `core.changesSince(cursor)`) a událost `change` umožňují AI
  i UI zjistit, co se změnilo, bez opakovaného stahování.
- Sync: první synchronizace stáhne posledních `initialSyncDays` (výchozí 90) dní, dál inkrementálně podle UID;
  příznaky přes CONDSTORE, pokud ho server umí; těla do 2 MB hned, větší až při otevření.
- Přesun zprávy se serverem s UIDPLUS zachová lokální záznam i stažené tělo.
- Vlákna podle `References` / `In-Reply-To`, včetně dodatečného připojení rodiče.
- Bcc se nikdy neposílá v hlavičkách po drátě, jen v kopii uložené do Odeslaných.
- Oprávnění AI jsou uložená u účtu (`aiPolicy`, výchozí `draft`) – vynucovat je bude MCP vrstva.

## Vývoj (ze zdrojového kódu)

Potřebuješ Node.js 22.13 nebo novější (kvůli vestavěnému `node:sqlite`).

```powershell
npm install
npm run desktop
```

`npm run desktop` sestaví vše a spustí aplikaci. Pro vývoj s hot reloadem UI:

```powershell
npm run dev
```

Testy:

```powershell
npm test
```

### Desktopová aplikace

- Účet přidáš v Nastavení jen e-mailem a heslem: servery se zjistí automaticky (autoconfig domény,
  `/.well-known/autoconfig`, DNS SRV podle RFC 6186, databáze Thunderbirdu i přes MX záznam, nakonec zkouška
  `imap.`/`mail.`/`smtp.`). Když server nepřijme celý e-mail jako uživatele, zkusí se část před zavináčem.
- Tmavý/světlý režim přepneš ikonou ☾/☀ vedle tlačítka Napsat (v Nastavení i „podle systému“).
- Hesla šifruje Windows (DPAPI přes Electron `safeStorage`); hesla zadaná dřív přes CLI se převedou automaticky.
- HTML e-maily běží v sandboxovaném iframe bez skriptů, vzdálené obrázky jsou blokované, dokud je nepovolíš;
  odkazy se otevírají v prohlížeči.
- Aplikace je zároveň MCP server: `emailapp mcp` (stdio) se k ní připojí, takže AI i ty pracujete nad stejnými daty.
- **Chat s AI** (✦ vlevo dole) otevře panel vpravo, kde se na poštu ptáte přímo v aplikaci. Chat spouští
  nainstalovaný a přihlášený **Claude Code** (`claude -p`), takže běží na vašem předplatném Claude, ne na API klíči.
  Claude Code dostane jen nástroje MCP serveru této aplikace (žádný shell, soubory ani web), takže platí stejná
  oprávnění AI, schvalování odesílání a audit jako u jiných MCP klientů. Zaškrtnutím „Otevřená zpráva“ AI ví, o které
  zprávě mluvíte. Další nástroje (Codex CLI, Gemini CLI) se dají doplnit jako další poskytovatel v
  `src/desktop/chat.ts`, až se ověří jejich neinteraktivní výstup a schvalování MCP nástrojů.
- Štítky (IMAP klíčová slova) mají barvu podle názvu, takže stejný štítek je všude stejně barevný. V postranním
  panelu je sekce *Štítky*: kliknutím zobrazíš poštu s daným štítkem ze všech složek, totéž kliknutím na štítek
  u zprávy. Štítky s mezerami a diakritikou se na server ukládají kódované (`=xx`), systémové štítky jako
  `NonJunk` se nezobrazují.
- Klávesy: j/k pohyb, r odpovědět, a všem, f přeposlat, e archiv, # koš, ! spam, s hvězdička, u nepřečtené,
  c nová zpráva, / hledat, Esc zrušit filtr (štítek, hledání, přepínače), Ctrl+Enter odeslat. Ctrl/Shift+klik vybere více zpráv.

### CLI

```powershell
node dist/cli/index.js account add --email ja@seznam.cz --imap-host imap.seznam.cz --smtp-host smtp.seznam.cz
node dist/cli/index.js sync
node dist/cli/index.js search --folder inbox --unread
node dist/cli/index.js watch
```

Data leží v `%APPDATA%\emailApp` (změna přes `EMAILAPP_DATA_DIR`). Heslo se zadává interaktivně,
přes `--password-stdin` nebo proměnnou `EMAILAPP_PASSWORD`.

## MCP (pro AI)

Připojení do Claude Code nebo Claude Desktop: příkaz vypíše hotové konfigurace včetně cest a tokenu.

```powershell
node dist/cli/index.js mcp-config
```

- **stdio** (`emailapp mcp`): když běží desktopová aplikace nebo `emailapp serve`, jen přeposílá zprávy
  na ni (IMAP spojení má jediný vlastník). Jinak spustí jádro i synchronizaci ve vlastním procesu.
- **HTTP** (`emailapp serve`): `http://127.0.0.1:47110/mcp`, vyžaduje `Authorization: Bearer <token>`
  (token v `%APPDATA%\emailApp\mcp-token`), odmítá cizí `Origin`.

Nástroje:

| Oblast | Nástroje |
|---|---|
| Přehled | `list_accounts`, `list_folders`, `inbox_overview` |
| Čtení | `search_messages`, `get_message`, `get_thread`, `get_attachment`, `find_threads`, `search_contacts` |
| Organizace | `update_flags`, `move_messages`, `bulk_action` (dry run), `delete_permanently`, `create/rename/delete_folder` |
| Psaní | `preview_reply`, `create_draft`, `send_message`, `list_approvals`, `get_approval`, `cancel_approval` |
| Paměť AI | `annotate`, `list_annotations` |
| Změny | `get_changes`, `wait_for_changes` (long-poll), `sync_now` |
| Audit | `get_audit_log`, `undo` |
| Pokyny a pravidla | `get_guidelines`, `list_rules`, `test_rule` (nanečisto), `propose_guideline`, `propose_rule`, `list_proposals`, `cancel_proposal` |

Prompty: `triage_inbox`, `summarize_unread`, `draft_reply`.

### Pokyny a pravidla

Aplikace je jediné místo, kde se drží, jak má AI s poštou zacházet (stránka **Pokyny a pravidla**):

- **Pokyny pro AI**: text v Markdownu (tón, VIP kontakty, jak řešit poptávky…), platí všude, pro jeden účet
  nebo pro kontakt / `@doménu`. Globální a účtové pokyny dostane každý MCP klient rovnou v instrukcích
  při připojení, pokyny ke kontaktu jsou v `get_message` / `get_thread` u zpráv od něj a pro něj.
- **Pravidla pošty**: podmínky (od, komu, předmět, text, příloha; bez ohledu na velikost písmen a diakritiku)
  → akce (přesun, přečteno, hvězdička, štítek). Aplikace je spouští sama na každou novou zprávu
  v Doručených, i bez AI; na první import účtu ne. U pravidla je počet použití, zkouška nanečisto
  a „Použít na Doručené“.
- **AI nic nemění přímo**: `propose_guideline` / `propose_rule` jen založí návrh, který se objeví
  ve **Ke schválení** s porovnáním bylo / bude. Akce pravidel jsou pevný seznam, takže přeposílání
  ani trvalé mazání pravidlem udělat nejde.
- Každá uložená verze je v historii a jde obnovit; vše jde exportovat a importovat jako JSON.

Oprávnění AI pro každý účet (výchozí `draft`):

```powershell
node dist/cli/index.js account policy <accountId> --level send_with_approval --trash on --delete off
```

| Úroveň | AI smí |
|---|---|
| `read` | jen číst |
| `draft` | navíc příznaky, štítky, poznámky, koncepty, přesuny (`--move`) a koš (`--trash`) |
| `send_with_approval` | navíc odeslat, ale zpráva čeká ve frontě, dokud ji neschválíš |
| `send` | odesílat rovnou |

Trvalé mazání je zvlášť (`--delete`, výchozí vypnuto). Schvalování a audit:

```powershell
node dist/cli/index.js approvals
```

```powershell
node dist/cli/index.js approvals approve 1
```

```powershell
node dist/cli/index.js audit
```

## Licence

Copyright (c) 2026 Jakub Loudát. Program je svobodný software pod licencí
[GNU GPL verze 3](LICENSE) nebo (podle vaší volby) jakékoli pozdější verze. Smíte ho používat, upravovat a šířit;
kdo šíří upravenou verzi, musí ji zveřejnit pod stejnou licencí i se zdrojovým kódem. Program je poskytován
bez jakékoli záruky.
