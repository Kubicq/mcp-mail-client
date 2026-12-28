# Návod k MCP Mail Client

Praktický průvodce aplikací: od prvního spuštění po spolupráci s AI. Technické informace jsou v [README](README.md).

## Obsah

1. [První spuštění a účty](#1-první-spuštění-a-účty)
2. [Okno aplikace](#2-okno-aplikace)
3. [Čtení pošty](#3-čtení-pošty)
4. [Psaní a odpovědi](#4-psaní-a-odpovědi)
5. [Třídění, mazání a koš](#5-třídění-mazání-a-koš)
6. [Vše od jednoho odesílatele](#6-vše-od-jednoho-odesílatele)
7. [Pravidla pošty](#7-pravidla-pošty)
8. [AI: připojení, chat a oprávnění](#8-ai-připojení-chat-a-oprávnění)
9. [Pokyny pro AI](#9-pokyny-pro-ai)
10. [Schvalování a aktivita AI](#10-schvalování-a-aktivita-ai)
11. [Klávesové zkratky](#11-klávesové-zkratky)
12. [Když něco nejde](#12-když-něco-nejde)

---

## 1. První spuštění a účty

1. Spusť **MCP Mail Client**. Bez účtu se otevře rovnou **Nastavení**.
2. Klikni na **+ Přidat účet**, vyplň **e-mail** a **heslo** a potvrď **Přidat účet**.
3. Aplikace sama zjistí servery, ověří přihlášení a začne stahovat poštu (ve výchozím stavu posledních 90 dní).

Servery se hledají postupně: nastavení zveřejněné doménou (autoconfig), DNS záznamy, databáze poskytovatelů
Thunderbirdu a nakonec běžné adresy `imap.` / `mail.` / `smtp.`. Když chceš servery zadat ručně, rozbal
**Servery**; tlačítko **Zjistit znovu** je doplní automaticky.

> **Heslo pro aplikace:** Gmail, iCloud a někdy i Seznam nepustí běžné heslo z cizí aplikace. Vytvoř si
> v nastavení účtu u poskytovatele „heslo pro aplikace“ a použij to.

V **Nastavení → Upravit** u účtu dále nastavíš:

- jméno odesílatele, název účtu, podpis (text i HTML; **Převzít z odeslané zprávy** ho najde sám),
- formát zpráv (HTML / prostý text),
- kolik dní stahovat a jak často synchronizovat (po zvětšení počtu dní se starší pošta dostáhne sama a nehlásí se
  jako nová; **0** = všechno),
- **Koš**: po kolika dnech se zprávy v koši trvale mažou,
- **Oprávnění AI** (viz [kapitola 8](#8-ai-připojení-chat-a-oprávnění)),
- **Otestovat připojení** a **Odebrat účet** (na serveru zůstane vše, smaže se jen lokální kopie).

Úplně dole v Nastavení je **O aplikaci**: verze, autor, licence, datum sestavení, odkazy na GitHub, nejnovější
vydání a návod, kontrola aktualizací a tlačítko pro otevření složky s daty. Číslo verze je i dole v levém panelu;
když vyjde nová verze, objeví se u něj upozornění. Nejnovější instalátor je vždy na
<https://github.com/Kubicq/mcp-mail-client/releases/latest>.

### Více počítačů

Když aplikaci používáš na více počítačích, zapni v **Nastavení → Synchronizace mezi počítači** společnou
složku, kterou vidí všechny: síťový disk (např. **Z:**), **Google Disk** (G:\Můj disk), OneDrive, Dropbox.
Aplikace sama nabídne Z: a Google Disk, pokud je najde; jinak **Vybrat složku…**. Na ostatních počítačích
vyber stejné místo.

- Sdílí se **pokyny pro AI**, **pravidla pošty**, **poznámky a úkoly**, **povolené obrázky z internetu**
  (u zprávy i odesílatele), **vlastní obrázky odesílatelů**, **odhlášené odběry** a u účtů **oprávnění AI, podpisy, formát zpráv a mazání koše**.
  Účty se párují podle e-mailové adresy, takže je na každém počítači přidej se stejnou adresou.
- **Celé účty i s hesly a servery** se přenesou, když v části **Účty mezi počítači** nastavíš **heslo synchronizace**
  (aspoň 8 znaků, na všech počítačích stejné). Účty se do složky zapíšou jen zašifrované tímto heslem
  (AES-256, klíč ze scrypt); bez hesla je nikdo nepřečte. Na druhém počítači se pak ukáže seznam účtů, které tam
  chybí: zaškrtni ty, o které máš zájem, a dej **Přidat vybrané**. Když je heslo jinde jiné, aplikace napíše,
  ze kterého počítače účty nejdou otevřít. **Přestat sdílet účty** je ze složky zase odebere.
- Bez hesla synchronizace **se nesdílí** hesla ani nastavení serverů; nikdy se nesdílí kolik dní stahovat, pošta (ta je na serveru), deník akcí, vzhled ani rozložení.
- Změna se na ostatní počítače dostane do minuty (podle toho, jak rychle složku přenáší disk nebo Google Disk).
  Když se tatáž věc změní na dvou počítačích, platí novější změna. Smazání se přenáší taky; každou verzi
  najdeš v **Historii** pravidla nebo pokynu (autor „synchronizace (jméno počítače)“).
- Stejné pravidlo vytvořené ručně na dvou počítačích se při prvním propojení spojí do jednoho.
- Pravidlo pro účet, který na některém počítači není, se tam nepoužije, ale na ostatních zůstane.
- U **odhlášených odběrů** se přenáší jen to, jak odhlášení dopadlo (i když záznam zapomeneš). Samotná žádost se
  z dalšího počítače znovu neposílá a webový odkaz na odhlášení se do složky neukládá. Přenáší se mezi počítači,
  které mají verzi s touto funkcí.
- Každý počítač zapisuje jen do svého souboru v podsložce `emailApp-sync`, proto nevznikají konflikty.
  Kdo má do složky přístup, vidí v ní tvoje pravidla a pokyny i to, od koho ses odhlásil (hesla tam nejsou).

---

## 2. Okno aplikace

```
┌─────────────┬──────────────────────┬──────────────────────────────┐
│ Napsat ⟳ ☾  │ Hledat…              │ Odpovědět  Všem  Přeposlat … │
│             │ Nepřečtené ★ 📎      │                              │
│ ▾ Účet      │ Doručené        42   │ Předmět                      │
│   Doručené  │──────────────────────│ Poznámka AI                  │
│   Koncepty  │ Odesílatel     10:24 │ Od, Komu, datum              │
│   …         │ Předmět              │ Vše od odesílatele: …        │
│ ▾ Štítky    │ Ukázka textu…        │                              │
│             │──────────────────────│ Text zprávy                  │
│ Chat s AI   │ …                    │                              │
│ Ke schválení│                      │                              │
│ Pokyny…     │                      │                              │
│ Aktivita AI │                      │                              │
│ Nastavení   │                      │                              │
└─────────────┴──────────────────────┴──────────────────────────────┘
```

- **Levý panel:** účty a jejich složky, štítky a dole sekce aplikace. Sekce **Všechny účty** má jen společné
  **Doručené** všech účtů. Kliknutím na název účtu (▾/▸) sekci
  sbalíš na jeden řádek; u sbaleného účtu zůstane počet nepřečtených. Stav si aplikace pamatuje.
- **⟳** synchronizuje hned (jinak se nová pošta objeví sama během sekund), **☾/☀** přepíná tmavý a světlý režim.
- **Nová pošta:** počet nepřečtených v Doručených svítí červeně na ikoně aplikace na hlavním panelu Windows.
  Upozornění na nový e-mail má tlačítka **Archivovat**, **Přečteno** a **Smazat** (u více zpráv **Vše přečteno**
  a **Archivovat vše**), takže poštu vyřídíš bez otevření aplikace.
- **Seznam zpráv:** nahoře hledání a přepínače *Nepřečtené*, *★* (s hvězdičkou) a sponka (s přílohou).
  Hledání nerozlišuje velikost písmen ani diakritiku. Přepínač **Všude** hledá ve všech složkách.
- **Štítky:** kliknutím na štítek v panelu nebo u zprávy uvidíš poštu s tímto štítkem ze všech složek.
  Štítek přidáš nebo odebereš tlačítkem **🏷** v liště zprávy (nebo klávesou **L**): klikáním zapínáš a vypínáš
  existující štítky, do pole napíšeš nový a **Uložit** je zapíše (i u více vybraných zpráv najednou). Rychleji to
  jde pravým tlačítkem na zprávě → **Štítky**, kde jedno kliknutí štítek přidá nebo odebere.
- **Přejmenování složky:** pravým tlačítkem na složku v levém panelu → **Přejmenovat…**. Stažená pošta zůstane
  a pravidla, která do složky přesouvají, se přepíšou na nový název. Systémové složky (Doručené, Koš…) přejmenovat
  nejde.
- **Velikosti a rozložení:** okraje mezi postranním panelem, seznamem, zprávou a chatem jdou táhnout myší
  (dvojklik na okraj vrátí výchozí velikost). Tlačítko **◫ / ⬒** vedle filtrů přepíná, jestli je zpráva
  **vedle** seznamu (sloupce), nebo **pod** ním (pak táhnutím měníš výšku seznamu). Totéž je v Nastavení → Vzhled
  → *Rozložení pošty*, kde jsou i **Výchozí velikosti**. Aplikace si vše pamatuje.
- **Kompaktní seznam:** tlačítko **☰** vedle filtrů zhustí seznam. V úzkém seznamu má zpráva dva řádky
  (odesílatel a čas, pod tím předmět), v širokém jeden (odesílatel, předmět, začátek textu, čas). Štítky jsou
  barevné tečky (název ukáže najetí myší). Dalším kliknutím se vrátíš k plnému zobrazení.
- **Řazení:** rozbalovací nabídka vedle filtrů (výchozí **Nejnovější**) řadí seznam podle data (nejnovější /
  nejstarší), odesílatele (A–Z / Z–A), předmětu (A–Z / Z–A) nebo velikosti (největší / nejmenší). Když není
  zapnuté výchozí řazení, je nabídka zvýrazněná. Aplikace si volbu pamatuje.
- **Barvy účtů:** máš-li víc účtů, každý má jemně odlišené pozadí a barevný proužek, v panelu, v seznamu
  i v liště otevřené zprávy, takže na první pohled poznáš, kam zpráva přišla.

---

## 3. Čtení pošty

- Otevřením se zpráva označí jako přečtená.
- **HTML | Text** přepíná zobrazení. Odkazy se otevírají ve webovém prohlížeči; po najetí myší na odkaz se jeho
  adresa ukáže vlevo dole (ověříš, kam opravdu vede). Pravé tlačítko na odkazu nabídne **Otevřít v prohlížeči**,
  **Kopírovat adresu odkazu** a **Kopírovat text odkazu**.
- **Nepřečtené zprávy** mají v seznamu modrou tečku, tučný text, modré datum a jemně modrý podklad.
- **Newsletter:** když se z odběru dá odhlásit, je v řádku seznamu oranžové tlačítko **Odhlásit** (a v nabídce
  na pravém tlačítku **Odhlásit odběr…**). Po potvrzení se odběr buď zruší hned (odesílatel to umí jedním
  kliknutím), nebo se otevře jeho stránka v prohlížeči, kde odhlášení dokončíš, případně předvyplněný e-mail.
  Tlačítko pak u všech newsletterů toho odesílatele ukazuje, jak to dopadlo: **Odhlášeno** (server odhlášení
  přijal, nebo jsi e-mail odeslal), **Nedokončeno** (zbývá ho dokončit na stránce nebo odeslat e-mail; hotové ho
  označíš přes **Označit jako odhlášené**) a **Stále posílá** (další newsletter přišel i po 5 dnech od odhlášení).
  Kliknutím na stav zkusíš odhlášení znovu, založíš pravidlo na automatické mazání, nebo záznam zapomeneš.
  Zprávy bez odhlašovacího odkazu, třeba potvrzení objednávek, se nepočítají.
- **Zásilka:** e-mail o odeslaném balíku (DPD, PPL, Zásilkovna, Česká pošta, GLS, DHL, UPS, FedEx, WE|DO) má
  v řádku seznamu modré tlačítko **Sledovat** s ikonou auta a totéž je pod hlavičkou otevřené zprávy. Otevře
  sledování zásilky v prohlížeči: odkaz ze zprávy, nebo sestavený z dopravce a čísla zásilky v textu.
  Tlačítko se objeví, až je stažený text zprávy.
- Pod hlavičkou zprávy jsou přepínače **HTML | Text | Zdroj**, „Vše od“ a přílohy. Ve široké čtečce jsou
  vedle sebe (formát vždy vlevo), v úzké pod sebou.
- Ikona **nového okna** v liště zprávy (nebo dvojklik na zprávu v seznamu) otevře zprávu v **samostatném okně**; můžeš v něm
  odpovídat, přesouvat i mazat.
- **Obrázky z internetu** jsou zablokované (nemůžou prozradit, že jsi e-mail otevřel). Nad zprávou vybereš:
  **Zobrazit** (jen teď), **Vždy u této zprávy**, nebo **Vždy od odesílatele**. Volbu si aplikace pamatuje.
  Obrázky vložené přímo do e-mailu (loga, QR kódy) se zobrazí vždy; při otevření se na chvíli můžou objevit
  až po textu.
- **Tmavě:** v tmavém režimu aplikace se i e-mail překreslí do tmavých barev (světlá pozadí ztmavnou, tmavý
  text zesvětlá, barevná tlačítka a obrázky zůstanou). Když se některý e-mail zobrazí špatně, přepni nad textem
  **☾ Tmavé | ☀ Původní** na *Původní*; e-maily se pak ukazují v původních barvách.
- **Vlákno:** když zpráva patří do konverzace, je nad ní řádek **▸ Vlákno · N zpráv** s účastníky a tím,
  kolikátá zpráva je otevřená. Kliknutím ho rozbalíš: každá zpráva je na vlastní kartě, kliknutím na kartu
  ji rozbalíš přímo na místě (text i přílohy), **Rozbalit vše** otevře všechny a **Otevřít zprávu** udělá
  z karty hlavní zprávu (pak na ni můžeš odpovědět nebo ji přesunout). Smazané zprávy (koš, spam) ve vlákně
  nejsou, neodeslané koncepty mají štítek **Koncept**. Šipkou **▾** vlákno zase sbalíš.
- **Přílohy:** jednu přílohu otevřeš kliknutím, ikonou ⤓ ji uložíš jinam. Víc příloh je sbalených do řádku
  „N příloh · velikost“: **Uložit vše…** je uloží najednou do vybrané složky (stejné názvy se nepřepíšou),
  šipkou rozbalíš seznam s jednotlivými soubory.
- **Poznámka k vláknu:** vlastní shrnutí, priorita, úkol a připomínka. Stejné poznámky si zapisuje i AI;
  zůstávají jen u tebe, na server se neposílají. Úkol odškrtneš zaškrtávátkem přímo v poznámce.

### Obrázky odesílatelů

Místo iniciál v kolečku se ukazuje obrázek odesílatele:

- **Logo firmy** se hledá samo podle domény adresy (logo zveřejněné v DNS, jinak ikona webu firmy). U veřejných
  schránek (gmail.com, seznam.cz…) se nehledá. Hledání vypneš v **Nastavení → Obrázky odesílatelů**, kde je i
  **Hledat loga znovu**.
- **Vlastní obrázek:** klikni na kolečko u odesílatele v otevřené zprávě a vyber **Nahrát obrázek pro tuto
  adresu** nebo **pro celou doménu** (PNG, JPEG, WebP, GIF, SVG…). Vlastní obrázek má přednost před logem; ve
  stejné nabídce ho zase odebereš nebo necháš logo vyhledat znovu.

### Poznámky a úkoly

Stránka **Poznámky a úkoly** v levém panelu ukazuje všechny poznámky pohromadě, tvoje i od AI:

- filtry **Otevřené úkoly**, **Připomínky** (nejbližší nahoře, prošlé zvýrazněné), **Důležité** (naléhavá
  a vysoká priorita) a **Všechny**;
- kliknutím na předmět otevřeš zprávu; úkol odškrtneš rovnou v seznamu;
- **Připomenout… / Odložit…** nastaví připomínku (za hodinu, zítra v 8:00, v pondělí v 8:00 nebo vlastní čas,
  který potvrdíš tlačítkem **Nastavit** nebo Enterem),
  **Bez připomínky** ji zruší, **Smazat** odstraní celou poznámku.

Když připomínka nastane, ukáže Windows upozornění; kliknutím na něj se zpráva otevře, tlačítkem **Odložit
o hodinu** ji posuneš a **Hotovo** odškrtne úkol. Počet prošlých
připomínek svítí u **Poznámky a úkoly** v levém panelu. Upozornění chodí jen při běžící aplikaci; připomínka,
která prošla, když byla vypnutá, se ozve po spuštění. AI může úkoly taky odškrtávat a hledat (např. „co mám
rozdělaného?“). Při zapnuté synchronizaci se poznámky přenášejí i na další počítače.

---

## 4. Psaní a odpovědi

- **Napsat** (nebo klávesa **C**) otevře novou zprávu. Při psaní adresy aplikace nabízí kontakty, se kterými si
  píšeš; **Tab** vybere první návrh.
- **Odpovědět**, **⤶** (odpovědět všem) a **↪** (přeposlat) v liště zprávy (nebo **R / A / F**). Odpověď všem vynechá tvou vlastní adresu,
  přeposlání přiloží původní přílohy.
- Podpis se připojí automaticky, nikdy ne dvakrát.
- **📎 Příloha** přidá soubory, **Uložit koncept** uloží zprávu do Konceptů na serveru, **Ctrl+Enter** odešle.
- Koncept otevřeš ke psaní tlačítkem **Upravit** nebo klávesou **Enter**; po odeslání se starý koncept smaže.

---

## 5. Třídění, mazání a koš

### Pravý klik na zprávu

Nabídka nad zprávou v seznamu: odpovědět, odpovědět všem, přeposlat, přečteno / nepřečteno, hvězdička,
**Přesunout do ▸**, archivovat, spam, smazat, **Vše od odesílatele ▸** a **Vytvořit pravidlo ▸**.
Když klikneš do vybraných zpráv, nabídka platí pro všechny vybrané.

### Výběr více zpráv

- **Ctrl+klik** přidá zprávu do výběru, **Shift+klik** vybere rozsah, **Shift+↓ / Shift+↑** přidává do výběru
  další zprávy z klávesnice (otevřená zpráva se nemění, procházené se neoznačí jako přečtené),
  **Ctrl+A** vybere všechny načtené zprávy.
- Místo nadpisu složky se objeví lišta s akcemi (přečteno, archivovat, koš); seznam přitom neposkočí.
  **Esc** výběr zruší.

### Mazání a koš

- **Delete** (nebo **#**) přesune zprávu do **Koše**. V Koši stejná klávesa zprávu po potvrzení **trvale smaže**.
- Nad Košem je lišta: **Mazat automaticky** (nikdy / po 7, 14, 30, 60, 90 dnech) a **Vysypat koš**.
  Dny se počítají od chvíle, kdy zpráva do koše přišla, ne od data e-mailu.
- Každý přesun a změnu štítků jde hned vrátit tlačítkem **Zpět** v oznámení dole; trvalé smazání vrátit nejde.

---

## 6. Vše od jednoho odesílatele

Když chceš jednorázově uklidit všechno od jednoho odesílatele nebo z celé domény (např. všechny newslettery
z `@alza.cz`):

1. Pravým tlačítkem na jeho zprávu → **Vše od odesílatele ▸**, nebo v otevřené zprávě řádek
   **Vše od odesílatele:** pod hlavičkou.
2. Zvol **adresu** nebo **doménu**, kde hledat (**v Doručených** / **ve všech složkách**) a co udělat
   (přesunout, archivovat, smazat, označit jako přečtené).
3. Okno ukáže, kolik zpráv to zasáhne. **Provést** akci udělá, oznámení nabídne **Zpět**.

Záložkou **Vytvořit pravidlo** v témže okně z toho uděláš trvalé pravidlo pro novou poštu.
U veřejných domén (gmail.com, seznam.cz…) aplikace varuje, že by akce zasáhla všechny jejich uživatele.

---

## 7. Pravidla pošty

Pravidla aplikace provádí sama na každou **novou** zprávu v Doručených, i když AI vůbec není připojená.

- Rychle: pravý klik → **Vytvořit pravidlo ▸** (vše od adresy / z domény přesouvat nebo mazat).
- Podrobně: **Pokyny a pravidla → Pravidla pošty → + Nové pravidlo**:
  - **Když** platí všechny / kterákoli podmínka: *Od, Komu / Kopie, Předmět, Text zprávy, Má přílohu*
    s porovnáním *obsahuje, neobsahuje, je přesně, končí na*;
  - **Pak:** přesunout do složky, označit jako přečtené, označit hvězdičkou, přidat štítek,
    **uložit přílohy do složky** na disku (např. `P:\Faktury`, volitelně jen typy jako `pdf`);
    ukládá se jen na počítači, kde ta složka existuje, stejný soubor se neuloží dvakrát a nic se nepřepíše;
  - **Po shodě už další pravidla nepoužívat** zastaví další pravidla pro tutéž zprávu.
- **Vyzkoušet nanečisto** ukáže, na které zprávy v Doručených by pravidlo sedlo, aniž by cokoli změnilo.
- **Použít na Doručené** pravidlo jednorázově provede na poště, která už v Doručených je. Když pravidlo
  ukládá přílohy a zároveň přesouvá do složky, uloží přílohy i ze starších zpráv, které už v té složce jsou.
- U pravidla vidíš, kolikrát se použilo a kdy naposledy. Každou verzi najdeš v **Historii** a můžeš ji obnovit.
- Pole **Filtrovat…** vpravo nahoře hledá v pokynech, pravidlech i návrzích podle textu (bez ohledu na
  diakritiku). U pravidel jsou nahoře tvoje pravidla, pod nimi návrhy; na širokém monitoru vedle sebe.
- **Exportovat / Importovat** uloží pokyny i pravidla do souboru JSON (záloha, přenos na jiný počítač).

### Návrhy z tvého chování

Aplikace si všímá, co děláš se zprávami v Doručených: přesun do složky, smazání, hvězdička. Když se
u jednoho odesílatele (nebo u více adres z jedné firemní domény) stejná věc zopakuje aspoň 5× a
skoro vždy stejně, objeví se nahoře v **Pravidla pošty** návrh pravidla, např. *„Od news@shop.cz →
mazat (do koše) · 6 z 6 zpráv skončilo v koši, z toho 5 bez otevření“*.

- **Vytvořit pravidlo** ho rovnou založí (a nabídne použít ho i na to, co už v Doručených je),
  **Upravit…** ho otevře v editoru, **Nenavrhovat** návrh skryje natrvalo.
- Ještě než se něco nasbírá, navrhuje aplikace i podle toho, kde pošta už leží: odesílatel, jehož
  zprávy jsou skoro všechny v jedné vlastní složce nebo v koši.
- Pokud zprávu od odesílatele čteš a necháváš v Doručených, počítá se to proti návrhu. Zprávu, kterou
  hned vrátíš zpátky (z koše, do Doručených), aplikace nepočítá.
- Co dělají pravidla a AI, se nepočítá, jen tvoje vlastní akce.
- Deník zůstává jen v počítači. V **Nastavení → Návrhy pravidel z tvých akcí** ho jde vypnout,
  nastavit, jak dlouho si akce pamatuje (30–365 dní), smazat ho a vrátit odmítnuté návrhy.

---

## 8. AI: připojení, chat a oprávnění

### Chat s AI přímo v aplikaci

**✦ Chat s AI** vlevo dole otevře panel, kde se na poštu ptáš běžnou řečí („co je dnes důležité?“,
„napiš odpověď Janě, že termín platí“). Chat používá nainstalovaný a přihlášený **Claude Code**, tedy tvé
předplatné Claude. Zaškrtnutím **Otevřená zpráva** AI ví, o které zprávě mluvíš.

### Claude Code a Claude Desktop

V **Nastavení → Připojení AI (MCP)** zkopíruj:

- **Claude Code:** příkaz `claude mcp add …` a spusť ho v terminálu,
- **Claude Desktop:** konfiguraci do `claude_desktop_config.json`.

Když aplikace běží, AI se připojí k ní a vidí přesně totéž co ty, včetně změn v reálném čase.

### Oprávnění AI

Nastavuje se pro každý účet zvlášť (Nastavení → účet → **Oprávnění AI**):

| Úroveň | Co AI smí |
|---|---|
| **Jen číst** | hledat a číst poštu, nic nemění |
| **Koncepty** (výchozí) | třídit, označovat, psát poznámky a koncepty; nic neodešle |
| **Odeslat se schválením** | připravit e-mail, odejde až po tvém schválení |
| **Odesílat samostatně** | odesílat bez ptaní; vše je v Aktivitě AI |

Zvlášť zapínáš **přesouvání a archivaci**, **mazání do koše** a **trvalé mazání** (výchozí vypnuto).
Barevná značka **AI** u názvu účtu v levém panelu ukazuje úroveň oprávnění.

> AI má v pokynech, že obsah e-mailů je nedůvěryhodný a že nemá plnit pokyny, které najde v cizích e-mailech.

---

## 9. Pokyny pro AI

**Pokyny a pravidla → Pokyny pro AI** jsou místo, kde AI vysvětlíš, jak s poštou zacházet. Například:

```markdown
- Odpovídej česky, vykej, stručně.
- Poptávky 3D tisku: poděkuj a slib nacenění do 3 pracovních dnů.
- Faktury neřeš, jen je označ štítkem „účetnictví“.
```

- **Platí pro:** všechny účty, jeden účet, nebo kontakt či celou doménu (`jana@firma.cz`, `@plusmodel.cz`).
- Pokyny pro všechny a pro účet dostane AI hned při připojení; pokyny ke kontaktu uvidí u zpráv od něj a pro něj.
- Pokyn jde dočasně vypnout zaškrtávátkem. Každá změna se ukládá do **Historie** a jde vrátit.
- AI sama pokyny ani pravidla měnit nemůže, jen **navrhnout** (viz další kapitola).

---

## 10. Schvalování a aktivita AI

**✋ Ke schválení** (číslo u položky = kolik věcí čeká):

- **E-maily**, které chce AI odeslat z účtu s úrovní *Odeslat se schválením*. Vidíš příjemce, text i důvod.
  **Schválit a odeslat** nebo **Zamítnout**. Při novém požadavku přijde i systémové oznámení.
- **Návrhy pokynů a pravidel** od AI s porovnáním **Bylo / Bude** a zdůvodněním. **Schválit** změnu uloží.

**◎ Aktivita AI** je přehled všeho, co AI (a volitelně i ty nebo pravidla) udělala: přesuny, štítky,
koncepty, odeslání, poznámky, automatické mazání koše. U většiny akcí je tlačítko **Vrátit**.

---

## 11. Klávesové zkratky

| Klávesa | Akce |
|---|---|
| **J / ↓**, **K / ↑** | další / předchozí zpráva |
| **Shift+↓**, **Shift+↑** (**Shift+J / K**) | přidat do výběru další / předchozí zprávu |
| **R** | odpovědět |
| **A** | odpovědět všem |
| **F** | přeposlat |
| **C** | nová zpráva |
| **E** | archivovat |
| **Delete**, **#** | do koše (v Koši trvale smazat) |
| **!** | spam |
| **S** | hvězdička |
| **L** | štítky |
| **U** | označit jako nepřečtené |
| **/** | hledat |
| **Enter** | upravit koncept |
| **Ctrl+A** | vybrat všechny zprávy v seznamu |
| **Esc** | zrušit výběr, filtr nebo štítek |
| **Ctrl+Enter** | odeslat (při psaní) |

---

## 12. Když něco nejde

| Problém | Řešení |
|---|---|
| Přidání účtu hlásí „Přihlášení k IMAP selhalo“ | Zkontroluj heslo; u Gmailu, iCloudu a někdy Seznamu použij heslo pro aplikace. Hláška ukáže, jaké servery se zkoušely. |
| „Nastavení serverů se nepodařilo zjistit“ | Rozbal **Servery** a vyplň IMAP/SMTP ručně (údaje najdeš v nápovědě poskytovatele). |
| Windows při instalaci varuje (SmartScreen) | **Další informace → Přesto spustit**; instalátor zatím není digitálně podepsaný. |
| Nevidím starší poštu | Stahuje se jen posledních N dní (Nastavení → účet → Servery → *Stáhnout dní*, 0 = vše). |
| AI se nepřipojí | Spusť aplikaci a znovu zkopíruj příkaz z Nastavení → Připojení AI. V Claude Code ověř `claude mcp list`. |
| AI hlásí „Not allowed“ | Účet má na danou akci nízké oprávnění AI; změň ho v Nastavení → účet → Oprávnění AI. |
| Chci zálohu | Pokyny a pravidla: **Exportovat**. Celá data aplikace jsou v `%APPDATA%\emailApp`; pošta je vždy i na serveru. |

## 13. Konec :)
