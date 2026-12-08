"""
Beoordeling van artikelen met Claude via het Claude Pro-abonnement.

In GitHub Actions draait Claude Code in 'print'-modus (claude -p). De toegangspas staat als
geheim CLAUDE_CODE_OAUTH_TOKEN in GitHub (aangemaakt met /install-github-app). Er staat nooit
een sleutel of pas in de code.

Regels (zie run.py): max 10 aanvragen per run, max 25 artikelen per aanvraag, elk artikel één keer,
en bij 429 (te veel aanvragen), 503/529 (overbelast) of een bereikte Pro-limiet stopt de run direct.
"""

import json
import os
import re
import shutil
import subprocess
import time

MODEL = os.environ.get("AI_MODEL", "haiku")  # Claude Haiku: snel en zuinig met je Pro-limiet
MODEL_NAAM = f"Claude ({MODEL}) via Pro-abonnement"
TIMEOUT_SEC = 240

TABS_UITLEG = {
    "isey": "Ísey Skyr: IJslandse skyr (zuivel, eiwitrijk). Relevant: skyr, kwark, high-protein zuivel, concurrenten (huismerk-skyr, Arla, Danone, FrieslandCampina), zuivelschap in NL/BE-supermarkten, Ísey zelf.",
    "spraga": "Spraga: kombucha / gefermenteerde functionele drank. Relevant: Spraga zelf, kombucha, gefermenteerde of functionele dranken, en schap- of assortimentsnieuws over die categorie.",
    "lohilo": "LOHILO: eiwitrijk light-ijs. Relevant: (eiwit)ijs, ijsschap, ijsmerken en concurrenten (Halo Top, Ben & Jerry's, Magnum, Ola), LOHILO zelf.",
    "algemeen": "Algemeen / supermarkt: Nederlandse en Belgische supermarkten, retail en FMCG-trends die een salesteam van een A-merk zuivel/drank/ijs moet weten (promoties, huismerken, prijzen, listings, schap, inkoop, consumententrends).",
}

INSTRUCTIE = (
    "Je bent een nieuwsanalist voor het salesteam van Ísey Skyr Nederland, dat de merken Ísey Skyr, Spraga en LOHILO "
    "verkoopt aan Nederlandse en Belgische supermarkten. Beoordeel de nieuwsartikelen hieronder op relevantie voor dit salesteam.\n\n"
    "Tabbladen:\n" + "\n".join(f"- {k}: {v}" for k, v in TABS_UITLEG.items()) + "\n\n"
    "STRENGE REGELS VOOR SCORE 2:\n"
    "- spraga: score 2 ALLEEN bij nieuws over Spraga, kombucha, gefermenteerde of functionele dranken, of schap- en "
    "assortimentsnieuws over die categorie. Algemeen frisdrank-, Coca-Cola-, bier-, water- of drankenmarktnieuws krijgt MAXIMAAL score 1.\n"
    "- algemeen: score 2 ALLEEN als het nieuws direct invloed heeft op zuivel, gezonde voeding, prijzen en promoties, "
    "beschikbaarheid in het schap of assortimentsbeslissingen van supermarkten. Podcasts, weekoverzichten, nieuwsrubrieken "
    "(zoals 'Niet te missen' of 'Check-out'), opinies en algemene bedrijfsnieuwtjes (personeel, campagnes, beveiliging, "
    "IT, cyberhacks, winkeltechniek) krijgen MAXIMAAL score 1.\n"
    "- isey en lohilo: score 2 bij nieuws over het merk zelf, directe concurrenten of het schap/assortiment van die categorie.\n"
    "- gesponsord: artikelen met \"gesponsord\": true zijn reclame/advertorials (betaalde content). Die krijgen "
    "MAXIMAAL score 1, tenzij Ísey Skyr, Spraga of LOHILO zelf in het artikel genoemd worden.\n"
    "Twijfel je, geef dan score 1.\n\n"
    "VERHALEN SAMENVOEGEN: hetzelfde nieuws wordt vaak door meerdere bronnen gemeld (bijv. 'AH verplaatst productie skyr "
    "naar Heerenveen' en 'AH en A-ware breiden productie kwark en skyr uit'). Geef daarom per artikel ook:\n"
    "- zelfde_als: het verhaal_id uit de lijst 'Bekende verhalen' als het artikel over precies dezelfde gebeurtenis gaat, anders null\n"
    "- groep: een kort label (2-4 woorden) dat GELIJK is voor artikelen in deze aanvraag die over dezelfde gebeurtenis gaan; "
    "elk ander artikel krijgt een eigen, uniek label\n"
    "Alleen samenvoegen bij dezelfde gebeurtenis, niet bij alleen hetzelfde onderwerp.\n\n"
    "Geef per artikel:\n"
    "- score: 0 = niet relevant, 1 = twijfel, 2 = duidelijk relevant voor het salesteam\n"
    "- impact: 1 t/m 10, hoe groot de impact is op de verkoop of het gesprek met supermarkten (10 = zeer groot)\n"
    "- tabs: lijst met tabblad-id's waarvoor het artikel echt relevant is (alleen uit de kandidaten van dat artikel; leeg bij score 0)\n"
    "- uitleg: één korte Nederlandse zin waarom (max 25 woorden)\n"
    "- samenvatting: 1-2 Nederlandse zinnen in je EIGEN woorden over waar het artikel over gaat (max 40 woorden). "
    "Kopieer geen zinnen uit de tekst. Verzin niets wat niet in titel of tekst staat.\n\n"
    "Antwoord met ALLEEN geldige JSON, zonder uitleg ervoor of erna, in deze vorm:\n"
    '{"artikelen": [{"id": "...", "score": 0, "impact": 1, "tabs": [], "uitleg": "...", "samenvatting": "...", "zelfde_als": null, "groep": "..."}]}\n\n'

)

# Teksten waaraan we zien dat we moeten stoppen (te veel aanvragen, overbelast of Pro-limiet bereikt).
# Volgorde is belangrijk: de gebruikslimiet van het Pro-abonnement eerst, zodat die apart in het logboek komt
# ("limiet bereikt") en niet wordt verward met een tijdelijke 429 (te veel aanvragen tegelijk).
STOP_PATRONEN = [
    (r"session limit|weekly limit|usage limit|hit your .*limit|limit reached|limit will reset|resets? (at|in) ", "limiet"),
    (r"\b429\b|rate.?limit|too many requests|temporarily limiting", 429),
    (r"\b503\b|\b529\b|overloaded|service unavailable", 503),
]


class Gestopt(Exception):
    """Bij 429/503/529 of een bereikte Pro-limiet: de run stopt netjes, de rest blijft in de wachtrij."""

    def __init__(self, code, bericht):
        super().__init__(bericht)
        self.code = code


def _stopcode(tekst):
    for patroon, code in STOP_PATRONEN:
        if re.search(patroon, tekst, re.IGNORECASE):
            return code
    return None


def _claude(prompt):
    """Roept 'claude -p' aan zonder tools, één beurt, en geeft de antwoordtekst terug."""
    if not shutil.which("claude"):
        raise RuntimeError("Het programma 'claude' is niet geïnstalleerd in deze omgeving")
    opdracht = ["claude", "-p", "--output-format", "json", "--model", MODEL, "--max-turns", "1", "--tools", ""]
    try:
        proces = subprocess.run(opdracht, input=prompt, capture_output=True, text=True, timeout=TIMEOUT_SEC)
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"Claude gaf binnen {TIMEOUT_SEC} seconden geen antwoord") from None

    uitvoer = (proces.stdout or "").strip()
    fouttekst = (proces.stderr or "").strip()
    try:
        data = json.loads(uitvoer)
    except json.JSONDecodeError:
        data = None

    is_fout = proces.returncode != 0 or (isinstance(data, dict) and data.get("is_error"))
    if is_fout:
        melding = ((data or {}).get("result") if isinstance(data, dict) else None) or fouttekst or uitvoer
        melding = str(melding)[:300]
        code = _stopcode(melding)
        if code:
            raise Gestopt(code, f"Gestopt (code {code}): {melding}")
        raise RuntimeError(f"Claude gaf een fout (exitcode {proces.returncode}): {melding}")
    if not isinstance(data, dict) or "result" not in data:
        raise RuntimeError(f"Onverwacht antwoord van Claude: {uitvoer[:200]!r}")
    return data["result"], data


def _lees_json(tekst):
    tekst = tekst.strip()
    tekst = re.sub(r"^```(?:json)?\s*|\s*```$", "", tekst)
    begin, eind = tekst.find("{"), tekst.rfind("}")
    if begin == -1 or eind == -1:
        raise RuntimeError(f"Claude gaf geen JSON terug: {tekst[:200]!r}")
    return json.loads(tekst[begin:eind + 1])


def beoordeel_batch(batch, bekende_verhalen=None):
    """batch: lijst dicts met id, titel, bron, tabs (kandidaten), _snippet.
    bekende_verhalen: lijst {"verhaal_id", "titel"} van recente verhalen (om dubbel nieuws samen te voegen).
    Geeft dict id -> oordeel (met 'verhaal': het id van het verhaal waar het artikel bij hoort)."""
    bekende_verhalen = bekende_verhalen or []
    regels = [{
        "id": a["id"],
        "titel": a["titel"],
        "bron": a["bron"],
        "kandidaat_tabs": list(a["tabs"].keys()),
        "tekst": (a.get("_snippet") or "")[:400],
        **({"gesponsord": True} if a.get("gesponsord") else {}),
    } for a in batch]
    prompt = (INSTRUCTIE
              + "Bekende verhalen (laatste dagen):\n" + json.dumps(bekende_verhalen, ensure_ascii=False) + "\n\n"
              + "Artikelen:\n" + json.dumps(regels, ensure_ascii=False))
    antwoord, _meta = _claude(prompt)
    bekende_ids = {v["verhaal_id"] for v in bekende_verhalen}
    groep_naar_verhaal = {}
    data = _lees_json(antwoord)

    per_id = {a["id"]: a for a in batch}
    uit = {}
    for r in data.get("artikelen", []):
        art = per_id.get(str(r.get("id")))
        if not art:
            continue
        try:
            score = min(max(int(r.get("score", 0)), 0), 2)
            impact = round(min(max(float(r.get("impact", 1)), 1), 10), 1)
        except (TypeError, ValueError):
            continue
        tabs = [t for t in (r.get("tabs") or []) if t in art["tabs"]]
        if score == 2 and not tabs:
            tabs = list(art["tabs"].keys())
        zelfde = r.get("zelfde_als")
        groep = str(r.get("groep") or "").strip().lower()
        if zelfde in bekende_ids:
            verhaal = zelfde
        elif groep:
            verhaal = groep_naar_verhaal.setdefault(groep, art["id"])
        else:
            verhaal = art["id"]
        uit[art["id"]] = {
            "verhaal": verhaal,
            "score": score,
            "impact": impact,
            "tabs": tabs if score > 0 else [],
            "uitleg": str(r.get("uitleg", "")).strip()[:300],
            "samenvatting": str(r.get("samenvatting", "")).strip()[:400],
            "model": MODEL_NAAM,
        }
    return uit


def beoordeel_alles(wachtend, max_aanvragen=10, batch_grootte=25, pauze=5, bekende_verhalen=None):
    """Beoordeelt in batches. Geeft (oordelen, aantal_aanvragen, fout_of_None).
    Stopt direct bij 429/503 of een Pro-limiet; wat al beoordeeld is blijft bewaard.
    Na elke batch worden de nieuwe verhalen toegevoegd, zodat de volgende batch ze ook kent."""
    oordelen, aanvragen, fout = {}, 0, None
    bekende_verhalen = list(bekende_verhalen or [])
    per_id = {a["id"]: a for a in wachtend}
    for i in range(0, len(wachtend), batch_grootte):
        if aanvragen >= max_aanvragen:
            break
        aanvragen += 1
        try:
            nieuw = beoordeel_batch(wachtend[i:i + batch_grootte], bekende_verhalen[-80:])
            oordelen.update(nieuw)
            bekend = {v["verhaal_id"] for v in bekende_verhalen}
            for art_id, o in nieuw.items():
                if o["score"] >= 1 and o["verhaal"] not in bekend:
                    bekende_verhalen.append({"verhaal_id": o["verhaal"], "titel": per_id[art_id]["titel"]})
                    bekend.add(o["verhaal"])
        except Gestopt as e:
            fout = {"soort": "gestopt", "code": e.code, "melding": str(e)[:300]}
            break
        except Exception as e:  # noqa: BLE001
            fout = {"soort": "fout", "code": None, "melding": f"{type(e).__name__}: {e}"[:300]}
            break
        time.sleep(pauze)
    return oordelen, aanvragen, fout
