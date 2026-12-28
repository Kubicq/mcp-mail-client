# MCP Mail Client

Desktopový e-mailový klient pro Windows, který používáš ty i tvoje AI. Aplikace je zároveň **MCP server**,
takže Claude (Claude Code, Claude Desktop nebo vestavěný chat) pracuje se stejnou poštou jako ty. AI má jasně
daná oprávnění pro každý účet, odeslání může čekat na tvé schválení a každý její krok je v auditu a jde vrátit.

- více IMAP/SMTP účtů, účet přidáš jen e-mailem a heslem
- okamžitá nová pošta (IMAP IDLE), rychlé hledání bez ohledu na diakritiku
- pokyny pro AI a pravidla pošty spravované v aplikaci; AI je čte, měnit je smí jen návrhem
- hesla šifruje Windows, HTML e-maily běží v sandboxu, vzdálené obrázky jsou blokované

**Uživatelský návod:** [NAVOD.md](NAVOD.md)

**Verze:** 0.6.18 · jádro, MCP server, desktopová aplikace, pokyny a pravidla, návrhy pravidel z chování, synchronizace mezi počítači, poznámky a úkoly, obrázky odesílatelů a tmavé e-maily hotové; instalátor z GitHub Releases.

---

## Co aplikace umí

### Pošta

| | |
|---|---|
| **Účty** | Libovolný počet IMAP/SMTP účtů (Seznam, Centrum, Gmail, Outlook, iCloud, vlastní doména…). Servery se zjistí samy z e-mailu (autoconfig, DNS SRV, databáze Thunderbirdu, MX, zkouška běžných adres). |
| **Schránky** | Postranní panel s účty, složkami a štítky; sekce jdou sbalit. U více účtů společné Doručené, Koncepty, Odeslané a Archiv. |
| **Seznam** | Hledání v předmětu, adresách, textu i názvech příloh (`zlutoucky` najde „žluťoučký“), filtry nepřečtené / hvězdička / přílohy, výběr více zpráv (Ctrl/Shift+klik, Ctrl+A). |
| **Čtení** | HTML nebo text, vlákno, přílohy (otevřít / uložit), blokované vzdálené obrázky, poznámka AI k vláknu. |
| **Psaní** | Nová zpráva, odpověď, odpověď všem, přeposlání s přílohami, našeptávání kontaktů, HTML i textový podpis, koncepty na serveru, které jde dál upravovat. |
| **Organizace** | Nabídka na pravý klik, přesuny, archiv, spam, štítky s barvami, „Vše od odesílatele“ jednorázově pro adresu nebo doménu. |
| **Koš** | Delete přesouvá do koše, v koši maže trvale; automatické vyprazdňování po 7–90 dnech, „Vysypat koš“. |
| **Pravidla** | Podmínky (od, komu, předmět, text, příloha) → přesun, přečteno, hvězdička, štítek. Běží samy na novou poštu, i bez AI. Aplikace navrhuje pravidla podle toho, co se zprávami opakovaně děláš (deník akcí jen lokálně). |
| **Poznámky a úkoly** | Poznámky k vláknům (shrnutí, priorita, úkol, připomínka) od tebe i AI; přehled s filtry, odškrtávání úkolů, upozornění Windows při připomínce. |
| **Více počítačů** | Pokyny, pravidla, poznámky a oprávnění AI se sdílejí přes společnou složku (NAS, Google Disk); každý počítač zapisuje svůj soubor, platí novější změna. |
| **Vzhled** | Světlý / tmavý / podle systému; rozložení ve sloupcích nebo pod sebou, šířky a výšky panelů nastavitelné tažením; klávesové zkratky jako v Gmailu. |

### AI (přes MCP)

| | |
|---|---|
| **Připojení** | Claude Code, Claude Desktop nebo jiný MCP klient (stdio i HTTP s tokenem); vestavěný **Chat s AI** běží přes tvůj přihlášený Claude Code. |
| **Nástroje** | 36 nástrojů: čtení, hledání, vlákna, text z příloh (i PDF), třídění, hromadné akce s náhledem nanečisto, koncepty, odesílání, kontakty, „čeká na odpověď“, poznámky a připomínky, změny v reálném čase. |
| **Oprávnění** | Pro každý účet: jen čtení → koncepty → odeslání se schválením → odesílání samostatně; přesuny, koš a trvalé mazání zvlášť. |
| **Kontrola** | Fronta **Ke schválení** (e-maily i návrhy pravidel), **Aktivita AI** s tlačítkem Vrátit, toasty se „Zpět“. |
| **Pokyny** | Tvé pokyny (tón, VIP kontakty, postupy) dostane každý MCP klient při připojení; pokyny ke kontaktu u jeho zpráv. |

### Bezpečnost a soukromí

- Pošta i data zůstávají u tebe: lokální databáze v `%APPDATA%\emailApp`, žádný cloud aplikace.
- Hesla šifruje Windows (DPAPI přes Electron `safeStorage`).
- HTML e-maily: sandboxovaný iframe bez skriptů, vlastní CSP, vzdálený obsah až na povolení, odkazy v prohlížeči.
- MCP přes HTTP jen na `127.0.0.1`, s tokenem a kontrolou `Origin`.
- AI dostává v instrukcích, že obsah e-mailů je nedůvěryhodný; pravidla a pokyny může jen navrhnout,
  akce pravidel jsou pevný seznam (žádné přeposílání ani trvalé mazání pravidlem).

---

## Instalace (Windows)

**Nejnovější verze vždy na stejném odkazu:**

- stránka vydání: <https://github.com/Kubicq/mcp-mail-client/releases/latest>
- přímé stažení instalátoru: <https://github.com/Kubicq/mcp-mail-client/releases/latest/download/MCP-Mail-Client-Setup.exe>
  (od verze 0.3.1; u starších vydání má soubor v názvu číslo verze)

1. Stáhni instalátor (odkaz výše, nebo `MCP-Mail-Client-Setup-<verze>.exe` na stránce **Releases**) a spusť ho.
2. Instalátor není digitálně podepsaný, takže Windows SmartScreen může ukázat „Systém Windows ochránil váš počítač“.
   Klikni na **Další informace → Přesto spustit**.
3. Po spuštění přidej účet v Nastavení: stačí e-mail a heslo, servery se zjistí samy.

Jak aplikaci používat (pošta, pravidla, AI, klávesové zkratky, řešení potíží) popisuje
**[uživatelský návod](NAVOD.md)**.

Verzi, autora, odkazy a kontrolu aktualizací najdeš v aplikaci v **Nastavení → O aplikaci** (verze je i dole
v levém panelu a když vyjde nová, objeví se u ní upozornění).

Node.js ani nic dalšího instalovat nemusíš. Data (účty, cache pošty, šifrovaná hesla, pokyny, pravidla) leží
v `%APPDATA%\emailApp` (původní pracovní název aplikace), odinstalace je nesmaže.

**AI (Claude):** v aplikaci otevři Nastavení → *Připojení AI (MCP)* a zkopíruj příkaz pro Claude Code nebo konfiguraci
pro Claude Desktop. Příkaz míří na nainstalovaný `MCP Mail Client.exe`, ten běží jako Node (`ELECTRON_RUN_AS_NODE=1`).

### Oprávnění AI

| Úroveň | AI smí |
|---|---|
| Jen číst (`read`) | hledat a číst, nic nemění |
| Koncepty (`draft`, výchozí) | navíc příznaky, štítky, poznámky, koncepty, přesuny a koš (lze vypnout) |
| Odeslat se schválením (`send_with_approval`) | navíc odeslat, zpráva čeká ve **Ke schválení** |
| Odesílat samostatně (`send`) | odesílat bez ptaní, vše je v Aktivitě AI |

Trvalé mazání je samostatná volba, ve výchozím stavu vypnutá.

---

## Vývoj (ze zdrojového kódu)

Potřebuješ Node.js 22.13 nebo novější (kvůli vestavěnému `node:sqlite`).

```powershell
npm install
```

```powershell
npm run desktop
```

`npm run desktop` sestaví vše a spustí aplikaci. Vývoj s hot reloadem UI a testy:

```powershell
npm run dev
```

```powershell
npm test
```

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

### Struktura

```
src/
  core/                 e-mailové jádro (sdílí ho CLI, MCP i UI)
    core.ts             EmailCore – jediné veřejné API: účty, sync, čtení, akce, odesílání, pravidla, koš
    store.ts            SQLite repozitář: účty, složky, zprávy, přílohy, FTS, change feed
    db/                 wrapper nad node:sqlite + migrace schématu (v1–v4)
    imap/session.ts     IMAP spojení jednoho účtu: sync, IDLE push, akce na serveru, speciální složky
    smtp/compose.ts     sestavení MIME zprávy (HTML + text, podpis), odeslání přes SMTP
    mime/parse.ts       parsování obálek, struktury, těl; detekce speciálních složek
    secrets.ts          úložiště hesel (šifrovaný soubor; Electron dodá safeStorage)
    agent.ts            akce za AI i uživatele: kontrola oprávnění, audit, undo, schvalování
    ai-store.ts         audit log, fronta odeslání, poznámky AI, kontakty, stav vláken
    playbook.ts         pokyny pro AI, pravidla pošty, návrhy od AI, historie verzí
    habits.ts           deník akcí uživatele a návrhy pravidel z opakovaného chování
    sync.ts             synchronizace pokynů, pravidel, odhlášených odběrů a nastavení AI mezi počítači přes složku
    extract.ts          text z příloh (PDF, HTML, text, EML), odstranění citací
    discover.ts         automatické zjištění IMAP/SMTP serverů z e-mailové adresy
  mcp/
    server.ts           MCP nástroje a prompty (36 nástrojů, 3 prompty), pokyny v instrukcích
    transport.ts        HTTP endpoint s tokenem, stdio vstup (relay na běžící instanci)
  desktop/              Electron hlavní proces: jádro, IPC API, safeStorage, MCP endpoint, chat, notifikace
  renderer/             React UI (Vite): schránky, čtečka, psaní, pravý klik, pravidla, schvalování, aktivita AI
  cli/index.ts          příkazová řádka nad EmailCore
  test/                 testy jádra, MCP, pravidel a discovery proti in-memory IMAP (hoodiecrow) a SMTP serveru
```

### Klíčová rozhodnutí

- **SQLite přes vestavěný `node:sqlite`** (bez nativní kompilace), FTS5 s `remove_diacritics`. Ovladač je schovaný
  v `db/database.ts`, takže výměna za better-sqlite3 je lokální.
- **Platí stav na IMAP serveru, lokální databáze je jen jeho kopie (cache).** Aplikace si poštu ukládá k sobě kvůli
  rychlému hledání a procházení, poslední slovo má ale vždy server:
  - Každá akce (přesun, štítek, přečteno, smazání) jde nejdřív na server. Cache se upraví až podle toho, co server
    skutečně uložil. Když server změnu odmítne nebo tiše zahodí, aplikace vrátí chybu a cache se nezmění.
  - Změny udělané jinde (webmail, telefon, jiný klient) se při synchronizaci převezmou ze serveru.
  - Lokální databázi jde kdykoli smazat, aplikace si poštu stáhne znovu. Ztratí se jen to, co na serveru není:
    poznámky a připomínky AI, audit, fronta schvalování, pokyny a pravidla (ty jde předem exportovat).
- **Change feed** (`changes`, `core.changesSince(cursor)`) a událost `change`: AI i UI zjistí, co se změnilo,
  bez opakovaného stahování (`wait_for_changes` je long-poll napojený na IMAP push).
- Sync: první synchronizace stáhne posledních `initialSyncDays` (výchozí 90) dní, dál inkrementálně podle UID;
  příznaky přes CONDSTORE; těla do 2 MB hned, větší až při otevření. Přesun se serverem s UIDPLUS zachová tělo.
- Každá speciální role (Archiv, Spam…) má jednu složku: přednost má označení SPECIAL-USE ze serveru.
- Vlákna podle `References` / `In-Reply-To`, včetně dodatečného připojení rodiče.
- Bcc se nikdy neposílá v hlavičkách po drátě, jen v kopii uložené do Odeslaných.
- Pravidla běží jen na novou poštu v Doručených (ne na první import účtu); koš se počítá od přesunu do koše
  (`messages.folder_since`), ne od data zprávy.

### CLI

```powershell
node dist/cli/index.js account add --email ja@seznam.cz
```

```powershell
node dist/cli/index.js sync
```

```powershell
node dist/cli/index.js search --folder inbox --unread
```

Data leží v `%APPDATA%\emailApp` (změna přes `EMAILAPP_DATA_DIR`). Heslo se zadává interaktivně,
přes `--password-stdin` nebo proměnnou `EMAILAPP_PASSWORD`. Bez `--imap-host` se servery zjistí automaticky.
Další příkazy: `watch`, `folders`, `show`, `thread`, `send`, `draft`, `flag`, `move`, `trash`, `approvals`, `audit`,
`account policy`, `serve`, `mcp`, `mcp-config` (`node dist/cli/index.js --help`).

## MCP (pro AI)

Hotové konfigurace pro Claude Code a Claude Desktop vypíše aplikace (Nastavení → Připojení AI) nebo:

```powershell
node dist/cli/index.js mcp-config
```

- **stdio** (`emailapp mcp`): když běží desktopová aplikace nebo `emailapp serve`, jen přeposílá zprávy
  na ni (IMAP spojení má jediný vlastník). Jinak spustí jádro i synchronizaci ve vlastním procesu.
- **HTTP** (`emailapp serve`): `http://127.0.0.1:47110/mcp`, vyžaduje `Authorization: Bearer <token>`
  (token v `%APPDATA%\emailApp\mcp-token`), odmítá cizí `Origin`.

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

**Pokyny a pravidla:** globální a účtové pokyny jsou v instrukcích serveru při připojení, pokyny ke kontaktu
v `get_message` / `get_thread` (pole `guidelines`). `propose_guideline` / `propose_rule` jen založí návrh,
který uživatel schválí v aplikaci (porovnání bylo / bude); každá uložená verze je v historii a jde obnovit,
vše jde exportovat a importovat jako JSON.

## Licence

Copyright (c) 2026 Jakub Loudát. Program je svobodný software pod licencí
[GNU GPL verze 3](LICENSE) nebo (podle vaší volby) jakékoli pozdější verze. Smíte ho používat, upravovat a šířit;
kdo šíří upravenou verzi, musí ji zveřejnit pod stejnou licencí i se zdrojovým kódem. Program je poskytován
bez jakékoli záruky.
