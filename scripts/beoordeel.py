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
    "spraga": "Spraga: kombucha / gefermenteerde functionele frisdrank. Relevant: kombucha, functionele en gezonde frisdranken, concurrenten, frisdrankschap, Spraga zelf.",
    "lohilo": "LOHILO: eiwitrijk light-ijs. Relevant: (eiwit)ijs, ijsschap, ijsmerken en concurrenten (Halo Top, Ben & Jerry's, Magnum, Ola), LOHILO zelf.",
    "algemeen": "Algemeen / supermarkt: Nederlandse en Belgische supermarkten, retail en FMCG-trends die een salesteam van een A-merk zuivel/drank/ijs moet weten (promoties, huismerken, prijzen, listings, schap, inkoop, consumententrends).",
}

INSTRUCTIE = (
    "Je bent een nieuwsanalist voor het salesteam van Ísey Skyr Nederland, dat de merken Ísey Skyr, Spraga en LOHILO "
    "verkoopt aan Nederlandse en Belgische supermarkten. Beoordeel de nieuwsartikelen hieronder op relevantie voor dit salesteam.\n\n"
    "Tabbladen:\n" + "\n".join(f"- {k}: {v}" for k, v in TABS_UITLEG.items()) + "\n\n"
    "Geef per artikel:\n"
    "- score: 0 = niet relevant, 1 = twijfel, 2 = duidelijk relevant voor het salesteam\n"
    "- impact: 1 t/m 10, hoe groot de impact is op de verkoop of het gesprek met supermarkten (10 = zeer groot)\n"
    "- tabs: lijst met tabblad-id's waarvoor het artikel echt relevant is (alleen uit de kandidaten van dat artikel; leeg bij score 0)\n"
    "- uitleg: één korte Nederlandse zin waarom (max 25 woorden)\n"
    "- samenvatting: 1-2 Nederlandse zinnen in je EIGEN woorden over waar het artikel over gaat (max 40 woorden). "
    "Kopieer geen zinnen uit de tekst. Verzin niets wat niet in titel of tekst staat.\n\n"
    "Antwoord met ALLEEN geldige JSON, zonder uitleg ervoor of erna, in deze vorm:\n"
    '{"artikelen": [{"id": "...", "score": 0, "impact": 1, "tabs": [], "uitleg": "...", "samenvatting": "..."}]}\n\n'
    "Artikelen:\n"
)

# Teksten waaraan we zien dat we moeten stoppen (te veel aanvragen, overbelast of Pro-limiet bereikt).
STOP_PATRONEN = [
    (r"\b429\b|rate.?limit|too many requests|temporarily limiting", 429),
    (r"\b503\b|\b529\b|overloaded|service unavailable", 503),
    (r"session limit|weekly limit|usage limit|hit your .*limit", 429),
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


def beoordeel_batch(batch):
    """batch: lijst dicts met id, titel, bron, tabs (kandidaten), _snippet. Geeft dict id -> oordeel."""
    regels = [{
        "id": a["id"],
        "titel": a["titel"],
        "bron": a["bron"],
        "kandidaat_tabs": list(a["tabs"].keys()),
        "tekst": (a.get("_snippet") or "")[:400],
    } for a in batch]
    antwoord, _meta = _claude(INSTRUCTIE + json.dumps(regels, ensure_ascii=False))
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
        uit[art["id"]] = {
            "score": score,
            "impact": impact,
            "tabs": tabs if score > 0 else [],
            "uitleg": str(r.get("uitleg", "")).strip()[:300],
            "samenvatting": str(r.get("samenvatting", "")).strip()[:400],
            "model": MODEL_NAAM,
        }
    return uit


def beoordeel_alles(wachtend, max_aanvragen=10, batch_grootte=25, pauze=5):
    """Beoordeelt in batches. Geeft (oordelen, aantal_aanvragen, fout_of_None).
    Stopt direct bij 429/503 of een Pro-limiet; wat al beoordeeld is blijft bewaard."""
    oordelen, aanvragen, fout = {}, 0, None
    for i in range(0, len(wachtend), batch_grootte):
        if aanvragen >= max_aanvragen:
            break
        aanvragen += 1
        try:
            oordelen.update(beoordeel_batch(wachtend[i:i + batch_grootte]))
        except Gestopt as e:
            fout = {"soort": "gestopt", "code": e.code, "melding": str(e)[:300]}
            break
        except Exception as e:  # noqa: BLE001
            fout = {"soort": "fout", "code": None, "melding": f"{type(e).__name__}: {e}"[:300]}
            break
        time.sleep(pauze)
    return oordelen, aanvragen, fout
