/* Nieuwsmonitor Ísey Skyr Nederland — dashboard.
   Leest alleen de JSON-bestanden in data/ (geschreven door de dagelijkse GitHub Actions-taak).
   Geen server, geen database. */
(function () {
  "use strict";

  const REPO = "maikbusman/nieuwsmonitor";
  const ACTIONS_URL = `https://github.com/${REPO}/actions/workflows/nieuwsscan.yml`;
  const TZ = "Europe/Amsterdam";
  // Geplande scanmomenten in UTC. Moet gelijk zijn aan de cron-regels in .github/workflows/nieuwsscan.yml.
  const SCAN_TIJDEN_UTC = [[8, 5], [8, 40], [9, 5], [9, 40], [10, 5], [10, 40]];
  const GESLAAGD = ["ok", "gedeeltelijk"];
  const BEHEER_TIP = "Opent de GitHub-pagina van de dagelijkse scan in een nieuw tabblad. Klik daar op 'Run workflow'. Alleen voor de beheerder: je hebt een GitHub-account met toegang tot de repo nodig.";

  const TABS = [
    { id: "isey", naam: "Ísey Skyr", logo: "assets/logos/isey.png", sub: "— Zuivel & FMCG", tagline: "Originele IJslandse eiwitrijke skyr",
      criteria: "Score 2 bij nieuws over Ísey zelf, skyr, kwark en high-protein zuivel, directe concurrenten (o.a. huismerk-skyr, Arla, Danone, FrieslandCampina) en het zuivelschap of -assortiment in Nederlandse en Belgische supermarkten." },
    { id: "spraga", naam: "Spraga", logo: "assets/logos/spraga.png", sub: "— Functionele dranken", tagline: "Kombucha en gefermenteerde functionele drank",
      criteria: "Score 2 alleen bij nieuws over Spraga, kombucha, gefermenteerde of functionele dranken, of schap- en assortimentsnieuws over die categorie. Algemeen frisdrank-, Coca-Cola- of drankenmarktnieuws krijgt maximaal score 1." },
    { id: "lohilo", naam: "LOHILO", logo: "assets/logos/lohilo.png", sub: "— IJs", tagline: "Eiwitrijk light-ijs",
      criteria: "Score 2 bij nieuws over LOHILO, (eiwit)ijs, het ijsschap en ijsmerken of concurrenten zoals Halo Top, Ben & Jerry's, Magnum en Ola." },
    { id: "algemeen", naam: "Algemeen / supermarkt", logo: null, sub: "— Retail & FMCG", tagline: "Supermarkten, retail en FMCG-trends",
      criteria: "Score 2 alleen als het nieuws direct invloed heeft op zuivel, gezonde voeding, prijzen en promoties, beschikbaarheid in het schap of assortimentsbeslissingen van supermarkten. Podcasts, weekoverzichten, opinies en algemene bedrijfsnieuwtjes krijgen maximaal score 1." },
  ];
  const TAB = Object.fromEntries(TABS.map(t => [t.id, t]));

  // Inschatting: titels achter een betaalmuur bij bronnen die via Google Nieuws binnenkomen.
  const BETAALBRONNEN = [
    "de gelderlander", "ad", "ad.nl", "algemeen dagblad", "de telegraaf", "telegraaf", "nrc", "de volkskrant", "volkskrant", "trouw",
    "het parool", "parool", "fd", "het financieele dagblad", "financieele dagblad", "de standaard", "de tijd", "het nieuwsblad",
    "gazet van antwerpen", "het belang van limburg", "hln", "de limburger", "dagblad van het noorden", "leeuwarder courant",
    "tubantia", "bn destem", "pzc", "eindhovens dagblad", "brabants dagblad", "noordhollands dagblad", "haarlems dagblad",
    "leidsch dagblad", "de stentor", "boerderij", "nieuwe oogst", "distrifood", "foodpersonality", "boerenbusiness",
  ];

  const SCOREFILTERS = [
    { waarde: 0, label: "Alle scores" },
    { waarde: 8.5, label: "8.5 of hoger — Hoge impact" },
    { waarde: 7.0, label: "7.0 of hoger — Goed" },
    { waarde: 5.0, label: "5.0 of hoger — Matig" },
  ];

  // ---------------- Hulpfuncties ----------------
  const dagSleutelFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
  const tijdFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const datumKortFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: TZ, day: "numeric", month: "short" });
  const datumLangFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
  const datumVolFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
  const maandFmt = new Intl.DateTimeFormat("nl-NL", { timeZone: "UTC", month: "long", year: "numeric" });

  const dagSleutel = d => dagSleutelFmt.format(d);              // "2026-12-04" in Nederlandse tijd
  const vandaag = () => dagSleutel(new Date());
  const naarUTC = k => new Date(k + "T12:00:00Z");
  const plusDagen = (k, n) => { const d = naarUTC(k); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const weekStart = k => { const d = naarUTC(k); const wd = (d.getUTCDay() + 6) % 7; return plusDagen(k, -wd); };
  const maandStart = k => k.slice(0, 8) + "01";
  const maandEinde = k => { const d = naarUTC(maandStart(k)); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); };
  const hoofdletter = s => s.charAt(0).toUpperCase() + s.slice(1);
  const dagNaam = k => hoofdletter(datumLangFmt.format(naarUTC(k)));
  const volDatum = k => datumVolFmt.format(naarUTC(k));
  const datumTijd = iso => { const d = new Date(iso); return `${datumKortFmt.format(d)} ${d.getFullYear()}, ${tijdFmt.format(d)}`; };
  const datumKort = iso => { const d = new Date(iso); return `${datumKortFmt.format(d)} ${d.getFullYear()}`; };
  // Google Nieuws-zoekopdrachten geven bij veel bronnen alleen een datum: de tijd staat dan op precies
  // een heel uur (bijv. 08:00 UTC). Die tijd is niet echt, dus dan tonen we alleen de datum.
  const viaGoogle = a => /^https:\/\/news\.google\.com\//.test(a.link || "");
  const tijdOnbekend = a => /^google-/.test(a.via || "") && /T\d\d:00:00/.test(a.gepubliceerd || "");
  const publicatie = a => a.gepubliceerd ? (tijdOnbekend(a) ? datumKort(a.gepubliceerd) : datumTijd(a.gepubliceerd)) : `gevonden ${datumTijd(a.eerst_gezien)}`;

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const veiligeLink = url => /^https?:\/\//i.test(url || "") ? url : "#";
  const fmtScore = n => Number(n).toFixed(1);

  function toast(tekst) {
    const t = document.getElementById("toast");
    t.textContent = tekst;
    t.classList.add("zicht");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove("zicht"), 2200);
  }

  function toegang(a) {
    if (a.toegang === "gratis") return "gratis";
    if (a.toegang === "abonnement") return "abonnement";
    return BETAALBRONNEN.includes(String(a.bron || "").toLowerCase().trim()) ? "abonnement" : "gratis";
  }

  // ---------------- Toestand ----------------
  const lees = (opslag, sleutel) => { try { return JSON.parse(opslag.getItem(sleutel) || "null"); } catch { return null; } };
  const opgeslagen = lees(localStorage, "nieuwsmonitor") || {};
  // Periodes:
  // - "vast": de vaste periode die je zelf kiest (Vandaag, Gisteren, Eergisteren, Deze week, Deze maand).
  //   Die blijft staan bij het wisselen van tabblad.
  // - Een losse datum (Kies datum, de pijltjes of "Naar het laatste nieuws") geldt alleen in het tabblad
  //   waar je hem koos ("losseTab"). Wissel je van tabblad, dan geldt weer de vaste periode.
  // - Heeft het nieuwe tabblad in de vaste periode geen artikelen, dan kiest het dashboard de kortste
  //   periode met artikelen en toont het een kleine melding ("periodeMelding").
  // Alles wordt alleen binnen dit bezoek onthouden (sessionStorage).
  const VASTE_PERIODES = [
    { sleutel: "vandaag", label: "Vandaag", periode: () => ({ soort: "dag", dag: vandaag() }) },
    { sleutel: "gisteren", label: "Gisteren", periode: () => ({ soort: "dag", dag: plusDagen(vandaag(), -1) }) },
    { sleutel: "eergisteren", label: "Eergisteren", periode: () => ({ soort: "dag", dag: plusDagen(vandaag(), -2) }) },
    { sleutel: "week", label: "Deze week", periode: () => ({ soort: "week" }) },
    { sleutel: "maand", label: "Deze maand", periode: () => ({ soort: "maand" }) },
  ];
  const VAST = Object.fromEntries(VASTE_PERIODES.map(v => [v.sleutel, v]));
  const sessie = lees(sessionStorage, "nieuwsmonitor-sessie");
  const staat = {
    tab: TAB[opgeslagen.tab] ? opgeslagen.tab : "isey",
    vast: sessie && VAST[sessie.vast] ? sessie.vast : "vandaag",
    losse: sessie && sessie.losse && sessie.losse.dag && sessie.losse.dag <= vandaag() ? sessie.losse : null,  // {tab, dag}
    periodeMelding: null,
    periode: null,   // de periode die nu getoond wordt (wordt bepaald door kiesPeriode)
    zoek: "",
    bron: "alle",
    minScore: 0,
    criteriaOpen: false,
    uitgeklapt: new Set(),
  };
  staat.periode = VAST[staat.vast].periode();

  function bewaar() {
    try {
      localStorage.setItem("nieuwsmonitor", JSON.stringify({ tab: staat.tab }));
      sessionStorage.setItem("nieuwsmonitor-sessie", JSON.stringify({ vast: staat.vast, losse: staat.losse }));
    } catch { /* privémodus */ }
  }

  let DATA = { artikelen: {}, logboek: [], status: null };
  let VERHALEN = [];

  // ---------------- Gegevens laden ----------------
  async function laadJson(pad, standaard) {
    try {
      const r = await fetch(`${pad}?v=${Date.now()}`, { cache: "no-store" });
      if (!r.ok) return standaard;
      return await r.json();
    } catch { return standaard; }
  }

  async function laad() {
    const [artikelen, logboek, status] = await Promise.all([
      laadJson("data/artikelen.json", {}),
      laadJson("data/logboek.json", []),
      laadJson("data/status.json", null),
    ]);
    DATA = { artikelen, logboek, status };
    VERHALEN = bouwVerhalen(artikelen);
  }

  // Artikelen over hetzelfde nieuws vormen één verhaal (één kaart). Beste bron bovenaan.
  function bouwVerhalen(artikelen) {
    const groepen = new Map();
    for (const a of Object.values(artikelen)) {
      const o = a.beoordeling;
      if (!o) continue;
      const sleutel = o.verhaal || a.id;
      if (!groepen.has(sleutel)) groepen.set(sleutel, []);
      groepen.get(sleutel).push(a);
    }
    const uit = [];
    for (const [id, leden] of groepen) {
      leden.sort((x, y) =>
        (y.beoordeling.score - x.beoordeling.score) ||
        (y.beoordeling.impact - x.beoordeling.impact) ||
        ((toegang(x) === "gratis" ? 0 : 1) - (toegang(y) === "gratis" ? 0 : 1)) ||
        String(x.gepubliceerd || "").localeCompare(String(y.gepubliceerd || "")));
      const hoofd = leden[0];
      if (hoofd.beoordeling.score !== 2) continue;           // alleen duidelijk relevant (score 2)
      const tabs = new Set();
      for (const l of leden) if (l.beoordeling.score === 2) (l.beoordeling.tabs || []).forEach(t => tabs.add(t));
      if (!tabs.size) continue;
      const tijdVan = l => l.gepubliceerd || l.eerst_gezien;
      const tijd = tijdVan(hoofd);                                   // tijd van de getoonde bron
      const eerste = leden.map(tijdVan).sort()[0];                   // eerste melding van dit nieuws
      const eersteDag = dagSleutel(new Date(eerste));
      const relevant = leden.filter(l => l.beoordeling.score === 2);
      uit.push({
        id, hoofd, anderen: leden.slice(1), tabs: [...tabs],
        // hoogste impactscore van de groep (alleen bronnen met score 2)
        impact: Math.max(...relevant.map(l => Number(l.beoordeling.impact) || 0)),
        aantalBronnen: leden.length,
        tijd, eerste, dag: eersteDag,                                // verhaal staat op de dag van de eerste melding
        eersteBronnen: [...new Set(leden.filter(l => dagSleutel(new Date(tijdVan(l))) === eersteDag).map(l => l.bron))],
        bronnen: [...new Set(leden.map(l => l.bron))],
        trefwoorden: [...new Set(leden.flatMap(l => Object.values(l.tabs || {}).flat()))],
      });
    }
    return uit.sort((a, b) => b.impact - a.impact || b.tijd.localeCompare(a.tijd));
  }

  // ---------------- Perioden ----------------
  // Bepaalt welke periode in het huidige tabblad getoond wordt (zie uitleg bij "staat").
  // terugvallen = true: bij een tabwissel of het openen van het dashboard mag een lege vaste periode
  // vervangen worden door de kortste periode met artikelen.
  function kiesPeriode(terugvallen) {
    staat.periodeMelding = null;
    if (staat.losse && staat.losse.tab === staat.tab) { staat.periode = { soort: "dag", dag: staat.losse.dag }; return; }
    staat.losse = null;
    const gekozen = VAST[staat.vast];
    staat.periode = gekozen.periode();
    if (!terugvallen || telIn(staat.tab, staat.periode) > 0) return;
    const alternatief = VASTE_PERIODES.find(v => telIn(staat.tab, v.periode()) > 0);
    if (!alternatief) return;   // nergens artikelen: lege melding met knop naar het laatste nieuws
    staat.periode = alternatief.periode();
    staat.periodeMelding = `Geen artikelen in "${gekozen.label}" voor ${TAB[staat.tab].naam}. Je ziet nu "${alternatief.label}", de kortste periode met artikelen.`;
  }

  function bereik(p) {
    const v = vandaag();
    switch (p.soort) {
      case "dag": return [p.dag, p.dag];
      case "week": return [weekStart(v), v];
      case "maand": return [maandStart(v), v];
      case "vorigeweek": { const s = plusDagen(weekStart(v), -7); return [s, plusDagen(s, 6)]; }
      case "vorigemaand": { const e = plusDagen(maandStart(v), -1); return [maandStart(e), e]; }
      default: return [v, v];
    }
  }
  function periodeNaam(p) {
    const v = vandaag();
    if (p.soort === "dag") {
      if (p.dag === v) return "Vandaag";
      if (p.dag === plusDagen(v, -1)) return "Gisteren";
      if (p.dag === plusDagen(v, -2)) return "Eergisteren";
      return volDatum(p.dag);
    }
    return { week: "Deze week", maand: "Deze maand", vorigeweek: "Vorige week", vorigemaand: "Vorige maand" }[p.soort] || "";
  }
  function periodeOmschrijving(p) {
    const [s, e] = bereik(p);
    return s === e ? `${periodeNaam(p)} (${volDatum(s)})` : `${periodeNaam(p)} (${volDatum(s)} t/m ${volDatum(e)})`;
  }

  const inBereik = (v, [s, e]) => v.dag >= s && v.dag <= e;
  const vanTab = (tab) => VERHALEN.filter(v => tab === "alle" || v.tabs.includes(tab));
  const telIn = (tab, p) => vanTab(tab).filter(v => inBereik(v, bereik(p))).length;

  function gefilterd() {
    const q = staat.zoek.trim().toLowerCase();
    return vanTab(staat.tab).filter(v => {
      if (!inBereik(v, bereik(staat.periode))) return false;
      if (staat.bron !== "alle" && !v.bronnen.includes(staat.bron)) return false;
      if (v.impact < staat.minScore) return false;
      if (q) {
        const hooi = [v.hoofd.titel, v.hoofd.beoordeling.samenvatting, v.hoofd.beoordeling.uitleg,
          ...v.anderen.map(a => a.titel), ...v.trefwoorden, ...v.bronnen].join(" ").toLowerCase();
        if (!hooi.includes(q)) return false;
      }
      return true;
    });
  }

  // ---------------- Kop en melding ----------------
  // Laatste geslaagde scan (ok of gedeeltelijk): uit status.json, anders uit het logboek.
  function laatsteGeslaagd() {
    const s = DATA.status || {};
    if (s.laatste_geslaagde_run) return s.laatste_geslaagde_run;
    const r = (DATA.logboek || []).find(x => GESLAAGD.includes(x.status));
    return r ? r.tijdstip : null;
  }

  // Eerstvolgende geplande scan in de toekomst. Is vandaag al geslaagd gescand, dan het eerste moment van morgen.
  // Geeft {eerste, laatste}: het eerste komende moment en het laatste moment van die dag.
  function volgendeScan() {
    const nu = new Date();
    const geslaagd = laatsteGeslaagd();
    const klaarVandaag = geslaagd && dagSleutel(new Date(geslaagd)) === vandaag();
    const momenten = [];
    for (let extra = 0; extra < 3; extra++) {
      for (const [u, m] of SCAN_TIJDEN_UTC) {
        const t = new Date(Date.UTC(nu.getUTCFullYear(), nu.getUTCMonth(), nu.getUTCDate() + extra, u, m));
        if (t > nu && !(klaarVandaag && dagSleutel(t) === vandaag())) momenten.push(t);
      }
    }
    if (!momenten.length) return null;
    const eerste = momenten[0];
    const zelfdeDag = momenten.filter(t => dagSleutel(t) === dagSleutel(eerste));
    return { eerste, laatste: zelfdeDag[zelfdeDag.length - 1] };
  }

  function tekenKop() {
    const s = DATA.status;
    const el = document.getElementById("scaninfo");
    const beheerLink = `<a href="${ACTIONS_URL}" target="_blank" rel="noopener" title="${esc(BEHEER_TIP)}">Scan starten (beheerder)</a>`;
    const vs = volgendeScan();
    const volgendeTekst = !vs ? "onbekend" :
      `${dagSleutel(vs.eerste) === vandaag() ? "vandaag" : datumKortFmt.format(vs.eerste) + " " + vs.eerste.getFullYear()}, ` +
      (vs.eerste.getTime() === vs.laatste.getTime() ? tijdFmt.format(vs.eerste) : `tussen ${tijdFmt.format(vs.eerste)} en ${tijdFmt.format(vs.laatste)}`);
    if (!s) { el.innerHTML = `Nog geen scan uitgevoerd<br>Volgende scan: ${esc(volgendeTekst)} · ${beheerLink}`; return; }

    const geslaagd = laatsteGeslaagd();
    const urenGeslaagd = geslaagd ? (Date.now() - new Date(geslaagd).getTime()) / 36e5 : Infinity;
    // Stip: rood als de laatste geslaagde scan ouder is dan 24 uur, oranje als de laatste scan (deels) mislukte, anders groen.
    const kleur = urenGeslaagd > 24 ? "fout" : s.laatste_status !== "ok" ? "half" : "";
    const stipTitel = urenGeslaagd > 24 ? "Laatste geslaagde scan is ouder dan 24 uur"
      : s.laatste_status !== "ok" ? "Laatste scan was niet helemaal geslaagd" : "Laatste scan geslaagd";
    el.innerHTML = `<span class="punt ${kleur}" title="${esc(stipTitel)}"></span>Laatst gecontroleerd: <strong>${esc(datumTijd(s.laatste_run))}</strong><br>
      Volgende scan: ${esc(volgendeTekst)} · ${beheerLink}`;

    const m = document.getElementById("melding");
    let tekst = null, detail = "";
    if (urenGeslaagd > 24) {
      tekst = "Laatste scan mislukt, nieuws kan achterlopen";
      detail = geslaagd ? `De laatste geslaagde scan is ${Math.floor(urenGeslaagd)} uur oud (${datumTijd(geslaagd)}).` : "Er is nog geen geslaagde scan.";
    }
    else if (s.laatste_status === "mislukt") { tekst = "Laatste scan mislukt, nieuws kan achterlopen"; detail = s.laatste_melding || ""; }
    else if (s.laatste_status === "gedeeltelijk") { tekst = "Laatste scan gedeeltelijk mislukt, nieuws kan achterlopen"; detail = s.laatste_melding || ""; }
    if (tekst) {
      m.innerHTML = `${esc(tekst)}<small>${esc(detail)} <a href="#/logboek">Bekijk het logboek</a></small>`;
      m.hidden = false;
    } else m.hidden = true;
  }

  function tekenMenu(route) {
    document.querySelectorAll(".menu a").forEach(a => a.classList.toggle("actief", a.dataset.route === route));
    document.getElementById("menu").classList.remove("open");
    document.getElementById("menuKnop").setAttribute("aria-expanded", "false");
  }

  // ---------------- Kaart ----------------
  function kaartHTML(v, toonMerken = true) {
    const a = v.hoofd, o = a.beoordeling;
    const tg = toegang(a);
    const sc = v.impact >= 8.5 ? "hoog" : v.impact >= 7 ? "goed" : "";
    const merken = v.tabs.filter(t => toonMerken === true || t !== toonMerken).map(t => `<span class="chip chip-merk">${esc(TAB[t].naam)}</span>`).join("");
    const andereDag = v.dag !== dagSleutel(new Date(v.tijd));
    const ook = v.anderen.length
      ? `<div class="ook">${andereDag ? `Eerst gemeld op ${esc(dagNaam(v.dag).toLowerCase())} door ${esc(v.eersteBronnen.join(" en "))}. ` : ""}Ook gemeld door: ${v.anderen.map(x => `<a href="${esc(veiligeLink(x.link))}" target="_blank" rel="noopener">${esc(x.bron)}</a> (${esc(publicatie(x))}, ${fmtScore(x.beoordeling.impact)})`).join(", ")}</div>` : "";
    return `<article class="kaart">
      <div class="kaart-top">
        <strong style="color:var(--tekst)">${esc(a.bron)}</strong>
        <span title="${tijdOnbekend(a) ? "Google Nieuws geeft voor deze bron alleen de datum" : "Publicatietijd volgens de bron"}">${esc(publicatie(a))}</span>
        ${merken}
        <span class="chip ${tg === "gratis" ? "chip-gratis" : "chip-abo"}" title="${a.toegang === "onbekend" ? "Inschatting op basis van de bron" : ""}">${tg === "gratis" ? "Gratis te lezen" : "Abonnement"}</span>
        ${a.gesponsord ? `<span class="chip chip-sponsor" title="${esc("Betaalde content (advertorial). Herkend aan: " + (a.gesponsord_reden || "onbekend"))}">Gesponsord</span>` : ""}
        <span class="score ${sc}" title="${v.aantalBronnen > 1 ? `Impactscore (1-10): de hoogste van de ${v.aantalBronnen} samengevoegde bronnen` : "Impactscore (1-10)"}">${fmtScore(v.impact)}</span>
      </div>
      <h3>${esc(a.titel)}</h3>
      ${o.samenvatting ? `<p class="samenvatting">${esc(o.samenvatting)}</p>` : ""}
      ${o.uitleg ? `<p class="waarom"><b>Waarom relevant:</b> ${esc(o.uitleg)}</p>` : ""}
      ${ook}
      <div class="kaart-acties">
        <button class="knop knop-klein" data-kopieer="${esc(v.id)}">Kopieer tekst</button>
        <a class="knop knop-klein knop-primair" href="${esc(veiligeLink(a.link))}" target="_blank" rel="noopener"${viaGoogle(a) ? ` title="Deze link loopt via Google Nieuws. Kies op het cookiescherm van Google 'Alles afwijzen' of 'Alles accepteren'; daarna opent het artikel."` : ""}>Lees artikel ↗</a>
        ${viaGoogle(a) ? `<span class="hint-google">Via Google Nieuws: mogelijk eerst een cookievraag van Google</span>` : ""}
      </div>
    </article>`;
  }

  function kopieerTekst(v) {
    const a = v.hoofd, o = a.beoordeling;
    return [
      a.titel,
      `${a.bron} · ${publicatie(a)} · impact ${fmtScore(v.impact)} · ${toegang(a) === "gratis" ? "Gratis te lezen" : "Abonnement"}${a.gesponsord ? " · Gesponsord" : ""}`,
      o.samenvatting,
      o.uitleg ? `Waarom relevant: ${o.uitleg}` : "",
      a.link,
      v.anderen.length ? `Ook gemeld door: ${v.anderen.map(x => x.bron).join(", ")}` : "",
    ].filter(Boolean).join("\n");
  }

  async function kopieer(tekst) {
    try { await navigator.clipboard.writeText(tekst); }
    catch {
      const t = document.createElement("textarea");
      t.value = tekst; document.body.appendChild(t); t.select();
      try { document.execCommand("copy"); } finally { t.remove(); }
    }
    toast("Tekst gekopieerd");
  }

  // ---------------- Pagina: Vandaag (hoofddashboard) ----------------
  function weekTellerHTML(tab) {
    const v = vandaag();
    const ws = weekStart(v);
    const deze = vanTab(tab).filter(x => x.dag >= ws && x.dag <= v).length;
    const vorig = vanTab(tab).filter(x => x.dag >= plusDagen(ws, -7) && x.dag <= plusDagen(ws, -1)).length;
    const d = deze - vorig;
    const cls = d > 0 ? "plus" : d < 0 ? "min" : "gelijk";
    const tekst = d > 0 ? `+${d}` : d < 0 ? `${d}` : "±0";
    return `Deze week: <strong>${deze} ${deze === 1 ? "artikel" : "artikelen"}</strong><span class="verschil ${cls}">${tekst} t.o.v. vorige week</span>`;
  }

  function periodeKnoppen() {
    const v = vandaag();
    const p = staat.periode;
    const isLos = !!(staat.losse && staat.losse.tab === staat.tab);
    const knop = vp => {
      const per = vp.periode();
      const actief = !isLos && JSON.stringify(per) === JSON.stringify(p);
      return `<button class="pknop ${actief ? "actief" : ""}" data-vast="${vp.sleutel}">${vp.label} <span class="n">(${telIn(staat.tab, per)})</span></button>`;
    };
    const kiesDag = p.soort === "dag" ? p.dag : v;
    return `<div class="periode">
      <span class="periode-label">Periode:</span>
      ${VASTE_PERIODES.map(knop).join("")}
      <span class="datumkiezer ${isLos ? "actief" : ""}">
        <button class="pijl" data-dagstap="-1" aria-label="Vorige dag" title="Vorige dag">‹</button>
        <label class="periode-label" for="kiesDatum">Kies datum</label>
        <input type="date" id="kiesDatum" class="datumveld" value="${kiesDag}" max="${v}">
        <button class="pijl" data-dagstap="1" aria-label="Volgende dag" title="Volgende dag" ${kiesDag >= v ? "disabled" : ""}>›</button>
      </span>
    </div>
    ${staat.periodeMelding ? `<p class="periode-melding" role="status">${esc(staat.periodeMelding)}</p>` : ""}
    ${isLos ? `<p class="periode-melding" role="status">Je bekijkt één losse datum: ${esc(dagNaam(p.dag))}. Die geldt alleen in dit tabblad.</p>` : ""}`;
  }

  function filtersHTML() {
    const bronnen = [...new Set(vanTab(staat.tab).flatMap(v => v.bronnen))].sort((a, b) => a.localeCompare(b, "nl"));
    if (staat.bron !== "alle" && !bronnen.includes(staat.bron)) staat.bron = "alle";
    return `<div class="filters">
      <input class="zoek" id="zoek" type="search" placeholder="Zoek in titels, samenvattingen of trefwoorden…" value="${esc(staat.zoek)}" aria-label="Zoeken">
      <select id="bronFilter" aria-label="Filter op bron">
        <option value="alle">Alle bronnen</option>
        ${bronnen.map(b => `<option value="${esc(b)}" ${b === staat.bron ? "selected" : ""}>${esc(b)}</option>`).join("")}
      </select>
      <select id="scoreFilter" aria-label="Filter op score">
        ${SCOREFILTERS.map(s => `<option value="${s.waarde}" ${s.waarde === staat.minScore ? "selected" : ""}>${s.label}</option>`).join("")}
      </select>
      <button class="knop knop-primair" id="exportKnop">⤓ Exporteer briefing</button>
    </div>`;
  }

  function lijstHTML() {
    // Knop naar de laatste dag met nieuws (in plaats van een lege periode)
    function laatsteKnop(totaal, filterActief) {
      if (filterActief || !totaal) return "";
      const laatste = vanTab(staat.tab).map(v => v.dag).sort().pop();
      if (staat.periode.soort === "dag" && staat.periode.dag === laatste) return "";
      return `<div style="margin-top:12px"><button class="knop" data-losse="${esc(laatste)}">Naar het laatste nieuws (${esc(dagNaam(laatste))})</button></div>`;
    }
    const lijst = gefilterd();
    if (!lijst.length) {
      const totaal = vanTab(staat.tab).length;
      const filterActief = staat.zoek || staat.bron !== "alle" || staat.minScore > 0;
      return `<div class="blok leeg"><strong>Geen nieuws voor deze periode</strong>
        ${filterActief ? "Er zijn geen artikelen die aan je zoekopdracht of filters voldoen." : `Er zijn geen duidelijk relevante artikelen binnengekomen in deze periode voor ${esc(TAB[staat.tab].naam)}.`}
        In totaal zijn er ${totaal} relevante ${totaal === 1 ? "artikel" : "artikelen"} beschikbaar in het archief.
        ${laatsteKnop(totaal, filterActief)}</div>`;
    }
    const perDag = new Map();
    for (const v of lijst) { if (!perDag.has(v.dag)) perDag.set(v.dag, []); perDag.get(v.dag).push(v); }
    const dagen = [...perDag.keys()].sort().reverse();
    return dagen.map(d => {
      const items = perDag.get(d).sort((a, b) => b.impact - a.impact);
      const open = staat.uitgeklapt.has(d);
      const zichtbaar = open ? items : items.slice(0, 3);
      const rest = items.length - 3;
      return `<section class="dag">
        <div class="dag-kop"><h2>${esc(dagNaam(d))}</h2><span>${items.length} ${items.length === 1 ? "artikel" : "artikelen"}</span></div>
        <div class="kaarten">${zichtbaar.map(v => kaartHTML(v, staat.tab)).join("")}</div>
        ${rest > 0 ? `<div class="meer"><button class="knop knop-klein" data-uitklap="${d}">${open ? "Toon minder" : `Toon overige artikelen van deze dag (${rest})`}</button></div>` : ""}
      </section>`;
    }).join("");
  }

  function tabsHTML() {
    return `<div class="tabs" role="tablist">${TABS.map(t => `
      <button class="tab ${t.id === staat.tab ? "actief" : ""}" role="tab" aria-selected="${t.id === staat.tab}" data-tab="${t.id}" title="${esc(t.naam)}">
        ${t.logo ? `<img src="${t.logo}" alt="${esc(t.naam)}">` : `<span class="tab-tekst">${esc(t.naam)}<small>Retail & FMCG</small></span>`}
      </button>`).join("")}</div>
      <p class="weekteller">${weekTellerHTML(staat.tab)}</p>`;
  }

  function paginaVandaag() {
    const t = TAB[staat.tab];
    return `${tabsHTML()}
      <section class="blok">
        <div class="merkkop">
          ${t.logo ? `<img src="${t.logo}" alt="">` : ""}
          <div><h1>${esc(t.naam)} <span class="sub">${esc(t.sub)}</span></h1><div class="sub">${esc(t.tagline)}</div></div>
          <button class="criteria-knop" id="criteriaKnop" aria-expanded="${staat.criteriaOpen}">${staat.criteriaOpen ? "Verberg criteria ▴" : "Toon criteria ▾"}</button>
        </div>
        ${staat.criteriaOpen ? `<div class="criteria">${esc(t.criteria)} Alleen artikelen met score 2 (duidelijk relevant) staan op het dashboard; de score rechtsboven op een kaart is de impact (1-10).</div>` : ""}
        ${periodeKnoppen()}
        ${filtersHTML()}
      </section>
      <div id="lijst">${lijstHTML()}</div>`;
  }

  // ---------------- Pagina: Week- en Maandoverzicht ----------------
  function paginaOverzicht(soort) {
    const p = { soort };
    const vorige = { soort: soort === "week" ? "vorigeweek" : "vorigemaand" };
    const [s, e] = bereik(p);
    const inPer = VERHALEN.filter(v => inBereik(v, [s, e]));
    const inVorig = VERHALEN.filter(v => inBereik(v, bereik(vorige)));
    const titel = soort === "week" ? "Weekoverzicht" : "Maandoverzicht";
    const sub = soort === "week" ? `${volDatum(s)} t/m ${volDatum(e)}` : hoofdletter(maandFmt.format(naarUTC(s)));
    const verschil = (n, m) => { const d = n - m; return `<span class="verschil ${d > 0 ? "plus" : d < 0 ? "min" : "gelijk"}">${d > 0 ? "+" + d : d < 0 ? d : "±0"} t.o.v. vorige ${soort === "week" ? "week" : "maand"}</span>`; };
    const totaal = `<div class="totalen">
      <div class="totaal"><div class="getal">${inPer.length}</div><div class="naam">Totaal relevant</div>${verschil(inPer.length, inVorig.length)}</div>
      ${TABS.map(t => { const n = inPer.filter(v => v.tabs.includes(t.id)).length; const m = inVorig.filter(v => v.tabs.includes(t.id)).length;
        return `<div class="totaal"><div class="getal">${n}</div><div class="naam">${esc(t.naam)}</div>${verschil(n, m)}</div>`; }).join("")}
    </div>`;
    const top = [...inPer].sort((a, b) => b.impact - a.impact).slice(0, 3);
    const topHTML = top.length
      ? `<div class="top3">${top.map((v, i) => `<div class="rang"><div class="nr">${i + 1}</div>${kaartHTML(v)}</div>`).join("")}</div>`
      : `<div class="blok leeg"><strong>Nog geen relevante artikelen</strong>Er zijn in deze periode nog geen artikelen met score 2.</div>`;
    const perMerk = `<div class="merkenrij">${TABS.map(t => {
      const lijst = inPer.filter(v => v.tabs.includes(t.id)).sort((a, b) => b.impact - a.impact).slice(0, 3);
      return `<div class="mini"><h3>${t.logo ? `<img src="${t.logo}" alt="">` : ""}${esc(t.naam)}</h3>
        ${lijst.length ? `<ol>${lijst.map(v => `<li><a href="${esc(veiligeLink(v.hoofd.link))}" target="_blank" rel="noopener">${esc(v.hoofd.titel)}</a>
          <small>${esc(v.hoofd.bron)} · ${esc(datumKortFmt.format(new Date(v.tijd)))} · impact ${fmtScore(v.impact)}</small></li>`).join("")}</ol>`
          : `<p class="geen">Geen relevante artikelen in deze periode.</p>`}</div>`;
    }).join("")}</div>`;
    return `<div class="titelregel">
        <h1>${titel}</h1><span class="sub">${esc(sub)}</span>
        <div class="rechts">
          <button class="knop" data-export='${esc(JSON.stringify({ periode: vorige, merken: "alle" }))}'>Briefing vorige ${soort === "week" ? "week" : "maand"}</button>
          <button class="knop knop-primair" data-export='${esc(JSON.stringify({ periode: p, merken: "alle" }))}'>⤓ Download briefing</button>
        </div>
      </div>
      ${totaal}
      <h2 class="sectie-titel">Top 3 meest impactvolle artikelen</h2>
      ${topHTML}
      <h2 class="sectie-titel">Top 3 per merk</h2>
      ${perMerk}`;
  }

  // ---------------- Pagina: Logboek ----------------
  function paginaLogboek() {
    const runs = DATA.logboek || [];
    if (!runs.length) return `<div class="titelregel"><h1>Logboek</h1></div><div class="blok leeg"><strong>Nog geen runs</strong>Zodra de dagelijkse scan heeft gedraaid, verschijnt hier elke run.</div>`;
    const statusTekst = { ok: "Geslaagd", gedeeltelijk: "Gedeeltelijk", mislukt: "Mislukt" };
    return `<div class="titelregel"><h1>Logboek</h1><span class="sub">${runs.length} ${runs.length === 1 ? "run" : "runs"} · alleen runs die echt hebben plaatsgevonden</span>
        <div class="rechts"><a class="knop" href="${ACTIONS_URL}" target="_blank" rel="noopener" title="${esc(BEHEER_TIP)}">Scan starten (beheerder) ↗</a></div></div>
      <div class="runs">${runs.map(r => {
        const fouten = [...(r.bron_fouten || []).map(f => `${f.bron}: ${f.fout}`), ...(r.ai_fout ? [`AI-beoordeling: ${r.ai_fout.melding}`] : [])];
        const cijfer = (n, l) => `<div class="cijfer"><b>${n ?? "–"}</b><span>${l}</span></div>`;
        return `<article class="run">
          <div class="run-kop">
            <strong>${esc(datumTijd(r.tijdstip))}</strong>
            <span class="status ${esc(r.status)}">${esc(statusTekst[r.status] || r.status)}</span>
            ${r.reden ? `<span class="status reden ${r.reden === "limiet bereikt" ? "limiet" : ""}" title="Reden van de status">${esc(r.reden)}</span>` : ""}
            <span class="sub" style="color:var(--tekst-zacht);font-size:13px">${esc(r.gestart_door)}${r.opnieuw_beoordeeld ? " · alles opnieuw beoordeeld" : ""}</span>
            ${r.run_url ? `<a href="${esc(veiligeLink(r.run_url))}" target="_blank" rel="noopener" style="margin-left:auto;font-size:13px">Bekijk op GitHub ↗</a>` : ""}
          </div>
          <div class="run-cijfers">
            ${cijfer(r.bekeken, "artikelen bekeken")}
            ${cijfer(r.door_trefwoordfilter, "door trefwoordfilter")}
            ${cijfer(r.nieuw, "nieuw")}
            ${cijfer(r.beoordeeld, "beoordeeld door AI")}
            ${cijfer(r.geselecteerd, "geselecteerd (score 2)")}
            ${cijfer(r.ai_aanvragen, "AI-aanvragen")}
            ${cijfer(r.wachtrij_over, "in wachtrij")}
            ${r.gesponsord_herkend !== undefined ? cijfer(r.gesponsord_herkend, "gesponsord herkend") : ""}
          </div>
          ${fouten.length ? `<ul class="run-fouten">${fouten.map(f => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}
          <details><summary>Resultaat per bron</summary>
            <div class="tabel-wrap"><table class="brontabel"><thead><tr><th>Bron</th><th>Status</th><th>In feed</th><th>Recent</th><th>Door filter</th><th>Fout</th></tr></thead>
            <tbody>${(r.bronnen || []).map(b => `<tr><td>${esc(b.naam)}</td><td>${esc(b.status)}</td><td>${b.in_feed}</td><td>${b.recent}</td><td>${b.na_filter}</td><td class="fout">${esc(b.fout || "")}</td></tr>`).join("")}</tbody></table></div>
          </details>
        </article>`;
      }).join("")}</div>`;
  }

  // ---------------- Export (Word / PDF) ----------------
  let exportStaat = { periode: null };
  function exportPeriodes() {
    const v = vandaag();
    const lijst = [
      { soort: "dag", dag: v }, { soort: "dag", dag: plusDagen(v, -1) }, { soort: "dag", dag: plusDagen(v, -2) },
      { soort: "week" }, { soort: "maand" }, { soort: "vorigeweek" }, { soort: "vorigemaand" },
    ];
    const huidig = staat.periode;
    if (huidig.soort === "dag" && !lijst.some(p => p.soort === "dag" && p.dag === huidig.dag)) lijst.splice(3, 0, huidig);
    return lijst;
  }
  // Welke merken zijn aangevinkt in het exportvenster (in de vaste volgorde van de tabs).
  const gekozenMerken = () => [...document.querySelectorAll('input[name="expMerk"]:checked')].map(i => i.value);
  function exportSelectie() {
    const merken = gekozenMerken();
    return VERHALEN.filter(v => v.tabs.some(t => merken.includes(t)) && inBereik(v, bereik(exportStaat.periode))).sort((a, b) => b.impact - a.impact);
  }
  function openExport(opties = {}) {
    exportStaat.periode = opties.periode || staat.periode;
    const sel = document.getElementById("expPeriode");
    const periodes = exportPeriodes();
    if (!periodes.some(p => JSON.stringify(p) === JSON.stringify(exportStaat.periode))) periodes.unshift(exportStaat.periode);
    sel.innerHTML = periodes.map((p, i) => `<option value="${i}" ${JSON.stringify(p) === JSON.stringify(exportStaat.periode) ? "selected" : ""}>${esc(periodeOmschrijving(p))}</option>`).join("");
    sel.onchange = () => { exportStaat.periode = periodes[Number(sel.value)]; werkTellerBij(); };
    const aan = opties.merken === "alle" ? TABS.map(t => t.id) : [staat.tab];
    document.getElementById("expMerken").innerHTML = TABS.map(t =>
      `<label class="keuze"><input type="checkbox" name="expMerk" value="${t.id}" ${aan.includes(t.id) ? "checked" : ""}> ${esc(t.naam)}</label>`).join("");
    document.getElementById("exportVenster").hidden = false;
    werkTellerBij();
    sel.focus();
  }
  function werkTellerBij() {
    const n = exportSelectie().length;
    document.getElementById("expTeller").textContent = !gekozenMerken().length ? "Vink minstens één merk aan."
      : n ? `${n} ${n === 1 ? "artikel" : "artikelen"} in deze briefing` : "Geen relevante artikelen in deze periode. Het document meldt dat dan per merk.";
    const alles = gekozenMerken().length === TABS.length;
    document.getElementById("expAlleMerken").textContent = alles ? "Alles uitvinken" : "Alle merken aanvinken";
    document.getElementById("expDownload").disabled = !gekozenMerken().length;
  }
  function sluitExport() { document.getElementById("exportVenster").hidden = true; }

  // Samenvatting bovenaan de briefing. Gebruikt alleen tekst uit de artikelen die in de briefing staan:
  // de top 3 op impact (titel + bron) en de eerste zin van hun eigen "Waarom relevant"-uitleg.
  // 0 artikelen: korte melding. 1 artikel: geen blok (het artikel staat er direct onder).
  function eersteZin(tekst) {
    const t = String(tekst || "").replace(/\s+/g, " ").trim();
    if (!t) return "";
    const m = t.match(/^.+?[.!?](?=\s+["'‘“(]?[A-ZÀ-Ý]|$)/);
    const zin = (m ? m[0] : t).trim();
    return /[.!?]$/.test(zin) ? zin : zin + ".";
  }
  function maakSamenvatting(verhalen) {
    if (verhalen.length === 0) return { leeg: true };
    if (verhalen.length === 1) return null;
    const top = verhalen.slice(0, 3);          // verhalen zijn al gesorteerd op impact, hoogste eerst
    const zinnen = [];
    for (const v of top) {
      const z = eersteZin((v.hoofd.beoordeling || {}).uitleg);
      if (z && !zinnen.includes(z)) zinnen.push(z);
    }
    return {
      top: top.map(v => ({ titel: v.hoofd.titel, bron: v.hoofd.bron, impact: fmtScore(v.impact) })),
      zinnen: zinnen.slice(0, 3),
    };
  }

  function briefingModel(verhalen, merken) {
    const tabsInScope = TABS.filter(t => merken.includes(t.id));
    const secties = tabsInScope.map(t => ({
      id: t.id, naam: t.naam, sub: t.sub, logo: t.logo,
      items: verhalen.filter(v => v.tabs.includes(t.id)).map(v => {
        const a = v.hoofd, o = a.beoordeling || {};
        return {
          titel: a.titel, bron: a.bron, datum: publicatie(a), impact: fmtScore(v.impact),
          toegang: toegang(a) === "gratis" ? "Gratis te lezen" : "Abonnement", gesponsord: !!a.gesponsord,
          samenvatting: o.samenvatting || "", uitleg: o.uitleg || "",
          ook: v.anderen.length ? v.anderen.map(x => x.bron).join(", ") : "", link: veiligeLink(a.link) === "#" ? "" : a.link,
        };
      }),
    }));
    const logos = tabsInScope.filter(t => t.logo).map(t => ({ src: t.logo }));
    return {
      samenvatting: maakSamenvatting(verhalen),
      titel: "Nieuwsbriefing", merkNaam: tabsInScope.length === TABS.length ? "Alle merken" : tabsInScope.map(t => t.naam).join(" & "),
      periode: periodeOmschrijving(exportStaat.periode), gemaakt: datumTijd(new Date().toISOString()), aantal: verhalen.length,
      toelichting: "Bron: Nieuwsmonitor Ísey Skyr Nederland. Alleen artikelen die als duidelijk relevant (score 2) zijn beoordeeld, per merk gesorteerd op impact (1-10). Beoordeling door Claude; scores zijn een hulpmiddel, geen oordeel van de redactie.",
      logos, secties,
    };
  }

  async function download() {
    const verhalen = exportSelectie();
    if (!gekozenMerken().length) return;
    const knop = document.getElementById("expDownload");
    const merken = gekozenMerken();
    const formaat = document.querySelector('input[name="expFormaat"]:checked').value;
    const [s, e] = bereik(exportStaat.periode);
    const naam = `briefing-${merken.length === TABS.length ? "alle-merken" : merken.join("-")}-${s}${e !== s ? "-tm-" + e : ""}`;
    knop.disabled = true; knop.textContent = "Bezig…";
    try {
      const model = briefingModel(verhalen, merken);
      const blob = formaat === "word" ? await window.Briefing.maakDocx(model) : await window.Briefing.maakPdf(model);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = naam + (formaat === "word" ? ".docx" : ".pdf");
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast(formaat === "word" ? "Word-bestand gedownload" : "PDF gedownload");
      sluitExport();
    } catch (fout) {
      console.error(fout);
      toast("Maken van de briefing is mislukt: " + (fout && fout.message ? fout.message : fout));
    } finally {
      knop.disabled = false; knop.textContent = "Downloaden";
    }
  }

  // ---------------- Router en tekenen ----------------
  function route() {
    const r = (location.hash.replace(/^#\/?/, "") || "vandaag").split("?")[0];
    return ["vandaag", "week", "maand", "logboek"].includes(r) ? r : "vandaag";
  }
  function teken() {
    const r = route();
    tekenMenu(r);
    tekenKop();
    const app = document.getElementById("app");
    app.innerHTML = r === "week" ? paginaOverzicht("week") : r === "maand" ? paginaOverzicht("maand") : r === "logboek" ? paginaLogboek() : paginaVandaag();
  }
  function tekenLijst() {
    const l = document.getElementById("lijst");
    if (l) l.innerHTML = lijstHTML(); else teken();
  }

  function kiesLosseDatum(dag) {
    const vast = VASTE_PERIODES.find(v => { const p = v.periode(); return p.soort === "dag" && p.dag === dag; });
    if (vast) { staat.vast = vast.sleutel; staat.losse = null; }
    else staat.losse = { tab: staat.tab, dag };
    staat.uitgeklapt.clear(); kiesPeriode(false); bewaar();
    if (route() !== "vandaag") location.hash = "#/vandaag"; else teken();
  }

  // ---------------- Gebeurtenissen ----------------
  document.addEventListener("click", e => {
    const el = e.target.closest("[data-tab],[data-vast],[data-losse],[data-dagstap],[data-uitklap],[data-kopieer],[data-export],#exportKnop,#criteriaKnop,[data-sluit],#expDownload,#expAlleMerken,#menuKnop");
    if (!el) { if (e.target.id === "exportVenster") sluitExport(); return; }
    if (el.id === "menuKnop") {
      const m = document.getElementById("menu"); const open = !m.classList.contains("open");
      m.classList.toggle("open", open); el.setAttribute("aria-expanded", String(open)); return;
    }
    if (el.dataset.tab) {
      if (el.dataset.tab !== staat.tab) { staat.tab = el.dataset.tab; staat.uitgeklapt.clear(); kiesPeriode(true); bewaar(); }
      teken(); return;
    }
    if (el.dataset.vast) {
      staat.vast = el.dataset.vast; staat.losse = null; staat.uitgeklapt.clear(); kiesPeriode(false); bewaar();
      if (route() !== "vandaag") location.hash = "#/vandaag"; else teken();
      return;
    }
    if (el.dataset.losse) { kiesLosseDatum(el.dataset.losse); return; }
    if (el.dataset.dagstap) {
      const basis = staat.periode.soort === "dag" ? staat.periode.dag : vandaag();
      const nieuw = plusDagen(basis, Number(el.dataset.dagstap));
      if (nieuw > vandaag()) return;
      kiesLosseDatum(nieuw); return;
    }
    if (el.dataset.uitklap) {
      const d = el.dataset.uitklap; staat.uitgeklapt.has(d) ? staat.uitgeklapt.delete(d) : staat.uitgeklapt.add(d); tekenLijst(); return;
    }
    if (el.dataset.kopieer) { const v = VERHALEN.find(x => x.id === el.dataset.kopieer); if (v) kopieer(kopieerTekst(v)); return; }
    if (el.dataset.export) { openExport(JSON.parse(el.dataset.export)); return; }
    if (el.id === "exportKnop") { openExport(); return; }
    if (el.id === "criteriaKnop") { staat.criteriaOpen = !staat.criteriaOpen; teken(); return; }
    if (el.hasAttribute("data-sluit")) { sluitExport(); return; }
    if (el.id === "expDownload") { download(); return; }
    if (el.id === "expAlleMerken") {
      const vakjes = [...document.querySelectorAll('input[name="expMerk"]')];
      const allesAan = vakjes.every(i => i.checked);
      vakjes.forEach(i => { i.checked = !allesAan; });
      werkTellerBij();
      return;
    }
  });

  document.addEventListener("input", e => {
    if (e.target.id === "zoek") { staat.zoek = e.target.value; staat.uitgeklapt.clear(); tekenLijst(); }
  });
  document.addEventListener("change", e => {
    if (e.target.id === "bronFilter") { staat.bron = e.target.value; tekenLijst(); }
    else if (e.target.id === "scoreFilter") { staat.minScore = Number(e.target.value); tekenLijst(); }
    else if (e.target.id === "kiesDatum" && e.target.value) {
      kiesLosseDatum(e.target.value > vandaag() ? vandaag() : e.target.value);
    }
    else if (e.target.name === "expMerk" || e.target.name === "expFormaat") werkTellerBij();
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape") sluitExport(); });
  window.addEventListener("hashchange", () => { teken(); window.scrollTo(0, 0); });

  // Starten
  laad().then(() => {
    // Nieuw bezoek: open op Vandaag, of op Deze maand als er vandaag niets is voor dit merk.
    if (!sessie && telIn(staat.tab, VAST.vandaag.periode()) === 0) staat.vast = "maand";
    kiesPeriode(true);
    teken();
  }).catch(err => {
    document.getElementById("app").innerHTML = `<div class="blok leeg"><strong>De gegevens konden niet worden geladen</strong>${esc(err.message)}</div>`;
  });
  // Elk kwartier stil verversen, zodat een open tabblad nieuwe scans laat zien.
  const ververs = () => laad().then(() => { tekenKop(); if (route() !== "vandaag" || !document.activeElement || document.activeElement.id !== "zoek") teken(); });
  setInterval(ververs, 15 * 60 * 1000);
  // Ook direct verversen als je terugkomt naar een tabblad dat lang open stond (bijv. na slaapstand),
  // zodat je nooit oude scangegevens ziet. Hooguit één keer per minuut.
  let laatsteVerversing = Date.now();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - laatsteVerversing > 60 * 1000) { laatsteVerversing = Date.now(); ververs(); }
  });
})();
