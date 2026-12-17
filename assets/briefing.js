/* Briefing-export: maakt in de browser zelf een echt Word-bestand (.docx) en een echte PDF.
   Geen externe diensten of bibliotheken: alles gebeurt lokaal op je computer.
   Invoer is een "model": { titel, merkNaam, periode, gemaakt, aantal, logos[], secties[] }. */
(function () {
  "use strict";

  const KLEUR = { isey: "1F3A68", spraga: "0F766E", lohilo: "BE185D", algemeen: "2563EB" };
  const GRIJS = "6B7280", DONKER = "111827", LINK = "2563EB";

  // ---------------- Hulpjes ----------------
  const schoon = s => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
  const xml = s => schoon(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const utf8 = s => new TextEncoder().encode(s);
  function domein(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } }

  async function laadAfbeelding(src) {
    const img = new Image();
    img.src = src;
    await img.decode();
    return img;
  }

  // ---------------- ZIP (voor .docx) ----------------
  const CRC_TABEL = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(d) { let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = CRC_TABEL[(c ^ d[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

  function maakZip(bestanden) {
    const delen = [], centraal = [];
    let positie = 0;
    const nu = new Date();
    const tijd = (nu.getHours() << 11) | (nu.getMinutes() << 5) | (nu.getSeconds() >> 1);
    const datum = ((nu.getFullYear() - 1980) << 9) | ((nu.getMonth() + 1) << 5) | nu.getDate();
    for (const [naam, inhoud] of bestanden) {
      const data = typeof inhoud === "string" ? utf8(inhoud) : inhoud;
      const n = utf8(naam), crc = crc32(data);
      const kop = new DataView(new ArrayBuffer(30));
      kop.setUint32(0, 0x04034b50, true); kop.setUint16(4, 20, true); kop.setUint16(6, 0x0800, true); kop.setUint16(8, 0, true);
      kop.setUint16(10, tijd, true); kop.setUint16(12, datum, true); kop.setUint32(14, crc, true);
      kop.setUint32(18, data.length, true); kop.setUint32(22, data.length, true); kop.setUint16(26, n.length, true); kop.setUint16(28, 0, true);
      delen.push(new Uint8Array(kop.buffer), n, data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
      c.setUint16(12, tijd, true); c.setUint16(14, datum, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true);
      c.setUint32(24, data.length, true); c.setUint16(28, n.length, true); c.setUint32(42, positie, true);
      centraal.push(new Uint8Array(c.buffer), n);
      positie += 30 + n.length + data.length;
    }
    const grootte = centraal.reduce((s, d) => s + d.length, 0);
    const eind = new DataView(new ArrayBuffer(22));
    eind.setUint32(0, 0x06054b50, true); eind.setUint16(8, bestanden.length, true); eind.setUint16(10, bestanden.length, true);
    eind.setUint32(12, grootte, true); eind.setUint32(16, positie, true);
    return new Blob([...delen, ...centraal, new Uint8Array(eind.buffer)], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  }

  // ---------------- Word (.docx) ----------------
  async function maakDocx(m) {
    const rels = [], media = [];
    let relNr = 10, tekeningNr = 1;
    const nieuweRel = (type, doel, extern) => { const id = "rId" + (relNr++); rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${xml(doel)}"${extern ? ' TargetMode="External"' : ""}/>`); return id; };

    const logoCache = {};
    async function logoRun(src, hoogteCm, maxBreedteCm = 4) {
      if (!logoCache[src]) {
        const [bytes, img] = await Promise.all([fetch(src).then(r => r.arrayBuffer()).then(b => new Uint8Array(b)), laadAfbeelding(src)]);
        const naam = `logo${media.length + 1}.png`;
        media.push([`word/media/${naam}`, bytes]);
        logoCache[src] = { id: nieuweRel("image", `media/${naam}`), ratio: img.naturalHeight / img.naturalWidth, naam };
      }
      const l = logoCache[src], breedteCm = Math.min(hoogteCm / l.ratio, maxBreedteCm);
      const cx = Math.round(breedteCm * 360000), cy = Math.round(cx * l.ratio), nr = tekeningNr++;
      return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${nr}" name="Logo ${nr}"/>`
        + `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">`
        + `<pic:pic><pic:nvPicPr><pic:cNvPr id="${nr}" name="${l.naam}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${l.id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
        + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    }
    const run = (tekst, o = {}) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>${o.vet ? "<w:b/>" : ""}${o.cursief ? "<w:i/>" : ""}${o.kleur ? `<w:color w:val="${o.kleur}"/>` : ""}${o.grootte ? `<w:sz w:val="${o.grootte * 2}"/>` : ""}${o.achter ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.achter}"/>` : ""}${o.onderstreept ? '<w:u w:val="single"/>' : ""}</w:rPr><w:t xml:space="preserve">${xml(tekst)}</w:t></w:r>`;
    const alinea = (inhoud, o = {}) => `<w:p><w:pPr>${o.stijl ? `<w:pStyle w:val="${o.stijl}"/>` : ""}${o.nieuwePagina ? "<w:pageBreakBefore/>" : ""}${o.bijElkaar ? "<w:keepNext/><w:keepLines/>" : ""}`
      + (o.kaart ? `<w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="${o.kaart}"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="F8F9FB"/><w:ind w:left="200" w:right="120"/>` : "")
      + `<w:spacing w:before="${o.voor || 0}" w:after="${o.na == null ? 60 : o.na}"/>${o.midden ? '<w:jc w:val="center"/>' : ""}</w:pPr>${inhoud}</w:p>`;
    const link = (url, tekst) => `<w:hyperlink r:id="${nieuweRel("hyperlink", url, true)}">${run(tekst, { kleur: LINK, onderstreept: true, grootte: 9.5 })}</w:hyperlink>`;

    const delen = [];
    // Kop: logo's, titel, gegevens
    const kopLogos = [];
    for (const l of m.logos) kopLogos.push(await logoRun(l.src, 1.1), run("      "));
    if (kopLogos.length) delen.push(alinea(kopLogos.join(""), { na: 240 }));
    delen.push(alinea(run(m.titel, { vet: true, grootte: 24, kleur: DONKER }), { stijl: "Title", na: 40 }));
    delen.push(alinea(run(m.merkNaam, { grootte: 14, kleur: "2563EB", vet: true }), { na: 160 }));
    delen.push(alinea(run("Periode: ", { vet: true, grootte: 10 }) + run(m.periode, { grootte: 10 }), { na: 20 }));
    delen.push(alinea(run("Artikelen: ", { vet: true, grootte: 10 }) + run(String(m.aantal), { grootte: 10 }) + run("      Gemaakt op: ", { vet: true, grootte: 10 }) + run(m.gemaakt, { grootte: 10 }), { na: 100 }));
    delen.push(alinea(run(m.toelichting, { kleur: GRIJS, grootte: 9 }), { na: 200 }));
    if (m.secties.length > 1) {
      const rijen = m.secties.map(s => `<w:tr><w:tc><w:tcPr><w:tcW w:w="5200" w:type="dxa"/></w:tcPr>${alinea(run(s.naam, { vet: true, kleur: KLEUR[s.id] || DONKER }), { na: 0 })}</w:tc><w:tc><w:tcPr><w:tcW w:w="2200" w:type="dxa"/></w:tcPr>${alinea(run(`${s.items.length} ${s.items.length === 1 ? "artikel" : "artikelen"}`), { na: 0 })}</w:tc></w:tr>`).join("");
      delen.push(`<w:tbl><w:tblPr><w:tblW w:w="7400" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:color="E5E7EB"/><w:bottom w:val="single" w:sz="4" w:color="E5E7EB"/><w:insideH w:val="single" w:sz="4" w:color="E5E7EB"/></w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="5200"/><w:gridCol w:w="2200"/></w:tblGrid>${rijen}</w:tbl>`);
    }
    // Samenvatting: één kader (tabel met één cel), lichte achtergrond, dunne grijze rand, geen extra kleuren
    if (m.samenvatting) {
      const sv = m.samenvatting, regels = [];
      const r = (inhoud, voor, na) => `<w:p><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${voor}" w:after="${na}"/></w:pPr>${inhoud}</w:p>`;
      regels.push(r(run("Samenvatting", { vet: true, grootte: 12, kleur: DONKER }), 0, 80));
      if (sv.leeg) regels.push(r(run("Geen relevante artikelen in deze periode.", { grootte: 10, kleur: GRIJS }), 0, 0));
      else {
        sv.top.forEach((t, n) => regels.push(r(run(`${n + 1}. `, { grootte: 10 }) + run(opEenRegel(n + 1, t.titel, t.bron, 10, 455), { vet: true, grootte: 10 }) + run(` · ${t.bron}`, { grootte: 10, kleur: GRIJS }), 0, 40)));
        if (sv.zinnen.length) {
          regels.push(r(run("Wat betekent dit voor accountmanagers?", { vet: true, grootte: 9.5 }), 80, 20));
          regels.push(r(run(sv.zinnen.join(" "), { grootte: 9.5, kleur: "374151" }), 0, 0));
        }
      }
      const rand = c => `<w:${c} w:val="single" w:sz="4" w:space="0" w:color="E5E7EB"/>`;
      delen.push(alinea("", { na: 120 }));
      delen.push(`<w:tbl><w:tblPr><w:tblW w:w="9638" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right"].map(rand).join("")}</w:tblBorders>`
        + `<w:tblCellMar><w:top w:w="160" w:type="dxa"/><w:left w:w="200" w:type="dxa"/><w:bottom w:w="160" w:type="dxa"/><w:right w:w="200" w:type="dxa"/></w:tblCellMar></w:tblPr>`
        + `<w:tblGrid><w:gridCol w:w="9638"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w="9638" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="F8F9FB"/></w:tcPr>${regels.join("")}</w:tc></w:tr></w:tbl>`);
    }

    // Secties per merk
    for (let i = 0; i < m.secties.length; i++) {
      const s = m.secties[i], kleur = KLEUR[s.id] || LINK;
      const kop = (s.logo ? await logoRun(s.logo, 0.8, 3) + run("   ") : run(s.naam, { vet: true, grootte: 16, kleur })) + run(`  ${(s.sub || "").replace(/^—\s*/, "")}`, { kleur: GRIJS, grootte: 11 });
      delen.push(`<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="${kleur}"/></w:pBdr><w:spacing w:before="${i === 0 ? 200 : 480}" w:after="80"/></w:pPr>${kop}</w:p>`);
      delen.push(alinea(run(s.items.length ? `${s.items.length} ${s.items.length === 1 ? "artikel" : "artikelen"}, gesorteerd op impact` : "Geen relevante artikelen in deze periode.", { kleur: GRIJS, grootte: 9.5, cursief: !s.items.length }), { na: 200, bijElkaar: !!s.items.length }));
      for (const it of s.items) {
        const k = { kaart: kleur, bijElkaar: true };
        delen.push(alinea(run(it.titel, { vet: true, grootte: 12, kleur: DONKER }), { ...k, voor: 0, na: 40 }));
        const labels = [run(` Impact ${it.impact} `, { vet: true, grootte: 8.5, kleur: "FFFFFF", achter: kleur }), run("  "), run(` ${it.toegang} `, { grootte: 8.5, kleur: it.toegang === "Abonnement" ? "B45309" : "15803D", achter: it.toegang === "Abonnement" ? "FFFBEB" : "F0FDF4" })];
        if (it.gesponsord) labels.push(run("  "), run(" Gesponsord ", { grootte: 8.5, kleur: "5B21B6", achter: "F5F3FF" }));
        labels.push(run(`   ${it.bron} · ${it.datum}`, { kleur: GRIJS, grootte: 9 }));
        delen.push(alinea(labels.join(""), { ...k, na: 80 }));
        if (it.samenvatting) delen.push(alinea(run(it.samenvatting, { grootte: 10.5 }), { ...k, na: 60 }));
        if (it.uitleg) delen.push(alinea(run("Waarom relevant: ", { vet: true, grootte: 9.5 }) + run(it.uitleg, { grootte: 9.5, kleur: "374151" }), { ...k, na: 60 }));
        if (it.ook) delen.push(alinea(run("Ook gemeld door: ", { vet: true, grootte: 9, kleur: GRIJS }) + run(it.ook, { grootte: 9, kleur: GRIJS }), { ...k, na: 60 }));
        delen.push(alinea((it.link ? link(it.link, "Lees artikel") + run(`  (${domein(it.link)})`, { kleur: GRIJS, grootte: 9 }) : ""), { kaart: kleur, na: 0 }));
        delen.push(alinea("", { na: 160 }));
      }
    }

    const voetId = nieuweRel("footer", "footer1.xml");
    const stijlId = nieuweRel("styles", "styles.xml");
    void stijlId;
    const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
    const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${delen.join("")}`
      + `<w:sectPr><w:footerReference w:type="default" r:id="${voetId}"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;
    const voet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${NS}><w:p><w:pPr><w:pBdr><w:top w:val="single" w:sz="4" w:space="4" w:color="E5E7EB"/></w:pBdr><w:tabs><w:tab w:val="right" w:pos="9638"/></w:tabs></w:pPr>`
      + run(`Nieuwsbriefing ${m.merkNaam} · ${m.periode}`, { kleur: GRIJS, grootte: 8 }) + `<w:r><w:rPr><w:color w:val="${GRIJS}"/><w:sz w:val="16"/></w:rPr><w:tab/><w:t xml:space="preserve">Pagina </w:t></w:r>`
      + `<w:fldSimple w:instr="PAGE">${run("1", { kleur: GRIJS, grootte: 8 })}</w:fldSimple>${run(" van ", { kleur: GRIJS, grootte: 8 })}<w:fldSimple w:instr="NUMPAGES">${run("1", { kleur: GRIJS, grootte: 8 })}</w:fldSimple></w:p></w:ftr>`;
    const stijlen = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
      + `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial" w:eastAsia="Arial"/><w:sz w:val="21"/><w:color w:val="${DONKER}"/><w:lang w:val="nl-NL"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="60" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
      + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/></w:rPr></w:style>`
      + `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/></w:style>`
      + `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>`
      + `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="${LINK}"/><w:u w:val="single"/></w:rPr></w:style></w:styles>`;
    const bestanden = [
      ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
      ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`],
      ["docProps/core.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(m.titel + " " + m.merkNaam + " – " + m.periode)}</dc:title><dc:creator>Nieuwsmonitor Ísey Skyr Nederland</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, "Z")}</dcterms:created></cp:coreProperties>`],
      ["word/document.xml", document],
      ["word/styles.xml", stijlen],
      ["word/footer1.xml", voet],
      ["word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`],
      ...media,
    ];
    return maakZip(bestanden);
  }

  // ---------------- PDF ----------------
  // Tekens naar Windows-1252 (standaard voor de ingebouwde PDF-letters).
  const CP1252 = { "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87, "ˆ": 0x88, "‰": 0x89, "Š": 0x8A, "‹": 0x8B, "Œ": 0x8C, "Ž": 0x8E, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "˜": 0x98, "™": 0x99, "š": 0x9A, "›": 0x9B, "œ": 0x9C, "ž": 0x9E, "Ÿ": 0x9F };
  function naarAnsi(s) {
    const uit = [];
    for (const ch of schoon(s).normalize("NFC")) {
      const c = ch.codePointAt(0);
      if (c === 0x0A || c === 0x0D || c === 0x09) uit.push(0x20);
      else if (c < 0x80 || (c >= 0xA0 && c <= 0xFF)) uit.push(c);
      else if (CP1252[ch]) uit.push(CP1252[ch]);
      else if (c === 0x2009 || c === 0x202F || c === 0x200B) uit.push(0x20);
      else uit.push(0x3F);
    }
    return uit;
  }
  function pdfTekst(s) {
    let uit = "";
    for (const b of naarAnsi(s)) {
      if (b === 0x28 || b === 0x29 || b === 0x5C) uit += "\\" + String.fromCharCode(b);
      else if (b < 0x20 || b > 0x7E) uit += "\\" + b.toString(8).padStart(3, "0");
      else uit += String.fromCharCode(b);
    }
    return "(" + uit + ")";
  }

  const meetCanvas = document.createElement("canvas").getContext("2d");
  const LETTER = { normaal: "F1", vet: "F2", cursief: "F3" };
  function breedte(tekst, grootte, stijl) {
    meetCanvas.font = `${stijl === "vet" ? "bold " : stijl === "cursief" ? "italic " : ""}100px Helvetica, Arial, sans-serif`;
    return meetCanvas.measureText(tekst).width * grootte / 100;
  }
  function breekAf(tekst, grootte, stijl, max) {
    const woorden = schoon(tekst).replace(/\s+/g, " ").trim().split(" ");
    const regels = [];
    let regel = "";
    for (const w of woorden) {
      const proef = regel ? regel + " " + w : w;
      if (breedte(proef, grootte, stijl) <= max || !regel) {
        if (!regel && breedte(w, grootte, stijl) > max) {          // heel lang woord (bijv. link): hard afbreken
          let stuk = "";
          for (const ch of w) { if (breedte(stuk + ch, grootte, stijl) > max) { regels.push(stuk); stuk = ""; } stuk += ch; }
          regel = stuk;
        } else regel = proef;
      } else { regels.push(regel); regel = w; }
    }
    if (regel) regels.push(regel);
    return regels;
  }
  // Kort een titel in (met …) zodat "1. titel · bron" op één regel past.
  function opEenRegel(nr, titel, bron, grootte, max) {
    const rest = breedte(`${nr}. `, grootte, "normaal") + breedte(` · ${bron}`, grootte, "normaal");
    let t = schoon(titel);
    if (breedte(t, grootte, "vet") + rest <= max) return t;
    while (t.length > 5 && breedte(t + " …", grootte, "vet") + rest > max) t = t.slice(0, -1);
    const knip = t.lastIndexOf(" ");                      // op een heel woord afbreken
    if (knip > 20) t = t.slice(0, knip);
    return t.replace(/[\s:;,.–-]+$/, "") + " …";
  }
  const rgb = hex => [0, 2, 4].map(i => (parseInt(hex.substr(i, 2), 16) / 255).toFixed(3)).join(" ");

  async function jpegVan(src) {
    const img = await laadAfbeelding(src);
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext("2d");
    g.fillStyle = "#ffffff"; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0);
    const b64 = c.toDataURL("image/jpeg", 0.92).split(",")[1];
    const bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, w: c.width, h: c.height };
  }

  async function maakPdf(m) {
    const B = 595.28, H = 841.89, MARGE = 50, INHOUD = B - 2 * MARGE, ONDER = 60;
    const paginas = [];
    let pagina, y;
    const nieuwePagina = () => { pagina = { ops: [], links: [] }; paginas.push(pagina); y = H - MARGE; };
    nieuwePagina();
    const plaatsNodig = h => { if (y - h < ONDER) nieuwePagina(); };

    const beelden = [], beeldVan = {};
    async function beeld(src) {
      if (!beeldVan[src]) { const j = await jpegVan(src); beeldVan[src] = { naam: "Im" + (beelden.length + 1), ...j }; beelden.push(beeldVan[src]); }
      return beeldVan[src];
    }
    const tekst = (s, x, yy, grootte, stijl = "normaal", kleur = DONKER) =>
      pagina.ops.push(`BT /${LETTER[stijl]} ${grootte} Tf ${rgb(kleur)} rg ${x.toFixed(2)} ${yy.toFixed(2)} Td ${pdfTekst(s)} Tj ET`);
    const vlak = (x, yy, w, h, kleur) => pagina.ops.push(`${rgb(kleur)} rg ${x.toFixed(2)} ${yy.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
    const tekenBeeld = (b, x, yy, w, h) => pagina.ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${yy.toFixed(2)} cm /${b.naam} Do Q`);
    function label(s, x, basis, kleur, achter, vet) {
      const g = 8, w = breedte(s, g, vet ? "vet" : "normaal") + 8;
      vlak(x, basis - 3, w, 12, achter);
      tekst(s, x + 4, basis, g, vet ? "vet" : "normaal", kleur);
      return x + w + 5;
    }

    // Kop
    if (m.logos.length) {
      let x = MARGE; const hoogte = 34;
      for (const l of m.logos) { const b = await beeld(l.src); const w = Math.min(hoogte * b.w / b.h, 150); const h = w * b.h / b.w; tekenBeeld(b, x, y - hoogte + (hoogte - h) / 2, w, h); x += w + 24; }
      y -= hoogte + 26;
    }
    tekst(m.titel, MARGE, y - 20, 24, "vet"); y -= 34;
    tekst(m.merkNaam, MARGE, y - 12, 14, "vet", "2563EB"); y -= 26;
    for (const regel of [[["Periode: ", m.periode]], [["Artikelen: ", String(m.aantal)], ["Gemaakt op: ", m.gemaakt]]]) {
      let x = MARGE;
      for (const [k, v] of regel) {
        tekst(k, x, y - 10, 10, "vet"); x += breedte(k, 10, "vet");
        tekst(v, x, y - 10, 10); x += breedte(v, 10, "normaal") + 22;
      }
      y -= 15;
    }
    y -= 7;
    for (const r of breekAf(m.toelichting, 8.5, "normaal", INHOUD)) { tekst(r, MARGE, y - 9, 8.5, "normaal", GRIJS); y -= 12; }
    y -= 8;
    if (m.secties.length > 1) {
      vlak(MARGE, y, INHOUD, 0.7, "E5E7EB");
      for (const s of m.secties) {
        tekst(s.naam, MARGE + 2, y - 14, 10, "vet", KLEUR[s.id] || DONKER);
        tekst(`${s.items.length} ${s.items.length === 1 ? "artikel" : "artikelen"}`, MARGE + 260, y - 14, 10);
        y -= 20; vlak(MARGE, y, INHOUD, 0.7, "E5E7EB");
      }
    }
    y -= 6;

    // Samenvatting: lichte achtergrond, dunne grijze rand, geen extra kleuren
    if (m.samenvatting) {
      const sv = m.samenvatting, P = 12, BIN = INHOUD - 2 * P, X = MARGE + P;
      const zinRegels = sv.leeg ? [] : breekAf(sv.zinnen.join(" "), 9, "normaal", BIN);
      const hoogte = P + 16 + (sv.leeg ? 13 : sv.top.length * 14 + (zinRegels.length ? 8 + 13 + zinRegels.length * 12 : 0)) + P - 2;
      y -= 12;
      plaatsNodig(hoogte + 10);
      const top = y;
      vlak(MARGE, top - hoogte, INHOUD, hoogte, "F8F9FB");
      for (const [bx, by, bw, bh] of [[MARGE, top - 0.6, INHOUD, 0.6], [MARGE, top - hoogte, INHOUD, 0.6], [MARGE, top - hoogte, 0.6, hoogte], [MARGE + INHOUD - 0.6, top - hoogte, 0.6, hoogte]]) vlak(bx, by, bw, bh, "E5E7EB");
      let yy = top - P;
      tekst("Samenvatting", X, yy - 11, 12, "vet"); yy -= 16;
      if (sv.leeg) { tekst("Geen relevante artikelen in deze periode.", X, yy - 10, 10, "normaal", GRIJS); yy -= 13; }
      else {
        sv.top.forEach((t, n) => {
          const nr = `${n + 1}. `, titel = opEenRegel(n + 1, t.titel, t.bron, 10, BIN);
          tekst(nr, X, yy - 10, 10);
          const tx = X + breedte(nr, 10, "normaal");
          tekst(titel, tx, yy - 10, 10, "vet");
          tekst(` · ${t.bron}`, tx + breedte(titel, 10, "vet"), yy - 10, 10, "normaal", GRIJS);
          yy -= 14;
        });
        if (zinRegels.length) {
          yy -= 8;
          tekst("Wat betekent dit voor accountmanagers?", X, yy - 9, 9.5, "vet"); yy -= 13;
          for (const r of zinRegels) { tekst(r, X, yy - 9, 9, "normaal", "374151"); yy -= 12; }
        }
      }
      y = top - hoogte - 4;
    }

    // Secties
    for (let i = 0; i < m.secties.length; i++) {
      const s = m.secties[i], kleur = KLEUR[s.id] || LINK;
      y -= i === 0 ? 14 : 26;
      plaatsNodig(s.items.length ? 170 : 60);     // kop nooit los onderaan een pagina
      const sub = (s.sub || "").replace(/^—\s*/, "");
      if (s.logo) {
        const b = await beeld(s.logo), h = 26, w = Math.min(h * b.w / b.h, 110), hh = w * b.h / b.w;
        tekenBeeld(b, MARGE, y - h + (h - hh) / 2, w, hh);
        tekst(sub, MARGE + w + 14, y - h / 2 - 4, 11, "normaal", GRIJS);
        y -= h + 6;
      } else {
        tekst(s.naam, MARGE, y - 18, 18, "vet", kleur);
        tekst(sub, MARGE + breedte(s.naam, 18, "vet") + 10, y - 18, 11, "normaal", GRIJS);
        y -= 26;
      }
      vlak(MARGE, y, INHOUD, 1.5, kleur);
      y -= 6;
      tekst(s.items.length ? `${s.items.length} ${s.items.length === 1 ? "artikel" : "artikelen"}, gesorteerd op impact` : "Geen relevante artikelen in deze periode.", MARGE, y - 10, 9, s.items.length ? "normaal" : "cursief", GRIJS);
      y -= 22;

      for (const it of s.items) {
        const BIN = INHOUD - 26, X = MARGE + 16;
        const titel = breekAf(it.titel, 12, "vet", BIN);
        const samen = it.samenvatting ? breekAf(it.samenvatting, 10, "normaal", BIN) : [];
        const waarom = it.uitleg ? breekAf("Waarom relevant: " + it.uitleg, 9, "normaal", BIN) : [];
        const ook = it.ook ? breekAf("Ook gemeld door: " + it.ook, 8.5, "normaal", BIN) : [];
        const hoogte = 12 + titel.length * 15 + 18 + samen.length * 13 + (samen.length ? 4 : 0) + waarom.length * 12 + (waarom.length ? 4 : 0) + ook.length * 11 + (ook.length ? 5 : 0) + 16 + 10;
        plaatsNodig(hoogte + 12);
        const top = y;
        vlak(MARGE, top - hoogte, INHOUD, hoogte, "F8F9FB");
        vlak(MARGE, top - hoogte, 3.5, hoogte, kleur);
        let yy = top - 12;
        for (const r of titel) { tekst(r, X, yy - 10, 12, "vet"); yy -= 15; }
        yy -= 4;
        let lx = label(`Impact ${it.impact}`, X, yy - 8, "FFFFFF", kleur, true);
        lx = label(it.toegang, lx, yy - 8, it.toegang === "Abonnement" ? "B45309" : "15803D", it.toegang === "Abonnement" ? "FFFBEB" : "F0FDF4");
        if (it.gesponsord) lx = label("Gesponsord", lx, yy - 8, "5B21B6", "F5F3FF");
        tekst(`${it.bron} · ${it.datum}`, lx + 2, yy - 8, 8.5, "normaal", GRIJS);
        yy -= 18;
        for (const r of samen) { tekst(r, X, yy - 9, 10); yy -= 13; }
        if (samen.length) yy -= 4;
        waarom.forEach((r, n) => {
          if (n === 0) { tekst("Waarom relevant:", X, yy - 8, 9, "vet"); tekst(r.replace(/^Waarom relevant:\s*/, ""), X + breedte("Waarom relevant: ", 9, "vet"), yy - 8, 9, "normaal", "374151"); }
          else tekst(r, X, yy - 8, 9, "normaal", "374151");
          yy -= 12;
        });
        if (waarom.length) yy -= 4;
        for (const r of ook) { tekst(r, X, yy - 8, 8.5, "normaal", GRIJS); yy -= 11; }
        if (ook.length) yy -= 5;
        if (it.link) {
          const lt = "Lees artikel", lw = breedte(lt, 9.5, "vet");
          tekst(lt, X, yy - 9, 9.5, "vet", LINK);
          vlak(X, yy - 11, lw, 0.6, LINK);
          tekst(`(${domein(it.link)})`, X + lw + 6, yy - 9, 8.5, "normaal", GRIJS);
          pagina.links.push({ rect: [X - 2, yy - 13, X + lw + 2, yy + 1], url: it.link });
        }
        y = top - hoogte - 12;
      }
    }

    // Voettekst met paginanummers
    paginas.forEach((p, i) => {
      p.ops.push(`${rgb("E5E7EB")} rg ${MARGE} 40 ${INHOUD} 0.6 re f`);
      p.ops.push(`BT /F1 8 Tf ${rgb(GRIJS)} rg ${MARGE} 28 Td ${pdfTekst(`Nieuwsbriefing ${m.merkNaam} · ${m.periode}`)} Tj ET`);
      const pt = `Pagina ${i + 1} van ${paginas.length}`;
      p.ops.push(`BT /F1 8 Tf ${rgb(GRIJS)} rg ${(B - MARGE - breedte(pt, 8, "normaal")).toFixed(2)} 28 Td ${pdfTekst(pt)} Tj ET`);
    });

    // Bestand samenstellen
    const objecten = [];              // index = objectnummer - 1
    const voegToe = inhoud => { objecten.push(inhoud); return objecten.length; };
    const latin = s => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 0xFF; return u; };
    const catalogusNr = voegToe(null), paginasNr = voegToe(null);
    const f1 = voegToe("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const f2 = voegToe("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    const f3 = voegToe("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>");
    const beeldNrs = beelden.map(b => voegToe([latin(`<< /Type /XObject /Subtype /Image /Width ${b.w} /Height ${b.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${b.bytes.length} >>\nstream\n`), b.bytes, latin("\nendstream")]));
    const xobj = beelden.map((b, i) => `/${b.naam} ${beeldNrs[i]} 0 R`).join(" ");
    const urlTekst = u => "(" + Array.from(utf8(u)).map(b => b < 0x21 || b > 0x7E || b === 0x28 || b === 0x29 || b === 0x5C ? "\\" + b.toString(8).padStart(3, "0") : String.fromCharCode(b)).join("") + ")";
    const kinderen = [];
    for (const p of paginas) {
      const stroom = p.ops.join("\n");
      const inhoudNr = voegToe(`<< /Length ${stroom.length} >>\nstream\n${stroom}\nendstream`);
      const annots = p.links.map(l => voegToe(`<< /Type /Annot /Subtype /Link /Rect [${l.rect.map(v => v.toFixed(2)).join(" ")}] /Border [0 0 0] /A << /S /URI /URI ${urlTekst(l.url)} >> >>`));
      kinderen.push(voegToe(`<< /Type /Page /Parent ${paginasNr} 0 R /MediaBox [0 0 ${B} ${H}] /Contents ${inhoudNr} 0 R /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R >> /XObject << ${xobj} >> >>${annots.length ? ` /Annots [${annots.map(n => n + " 0 R").join(" ")}]` : ""} >>`));
    }
    objecten[paginasNr - 1] = `<< /Type /Pages /Kids [${kinderen.map(n => n + " 0 R").join(" ")}] /Count ${kinderen.length} >>`;
    objecten[catalogusNr - 1] = `<< /Type /Catalog /Pages ${paginasNr} 0 R >>`;
    const infoNr = voegToe(`<< /Title ${pdfTekst(`${m.titel} ${m.merkNaam} - ${m.periode}`)} /Producer (Nieuwsmonitor) >>`);

    const stukken = [latin("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")];
    let positie = stukken[0].length;
    const posities = [];
    objecten.forEach((o, i) => {
      posities.push(positie);
      const delen = [latin(`${i + 1} 0 obj\n`), ...(Array.isArray(o) ? o : [latin(o)]), latin("\nendobj\n")];
      for (const d of delen) { stukken.push(d); positie += d.length; }
    });
    const xref = `xref\n0 ${objecten.length + 1}\n0000000000 65535 f \n` + posities.map(p => String(p).padStart(10, "0") + " 00000 n \n").join("")
      + `trailer\n<< /Size ${objecten.length + 1} /Root ${catalogusNr} 0 R /Info ${infoNr} 0 R >>\nstartxref\n${positie}\n%%EOF\n`;
    stukken.push(latin(xref));
    return new Blob(stukken, { type: "application/pdf" });
  }

  window.Briefing = { maakDocx, maakPdf };
})();
