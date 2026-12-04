"""
Beoordeling van artikelen met een AI-model via GitHub Models (gratis bij een GitHub-account).

In GitHub Actions wordt de ingebouwde GITHUB_TOKEN gebruikt (met 'models: read' rechten).
Er is dus geen aparte sleutel nodig en er staat nooit een sleutel in de code.
"""

import json
import os
import time
import urllib.error
import urllib.request

ENDPOINT = "https://models.github.ai/inference/chat/completions"
MODEL = os.environ.get("AI_MODEL", "openai/gpt-4o-mini")

TABS_UITLEG = {
    "isey": "Ísey Skyr: IJslandse skyr (zuivel, eiwitrijk). Relevant: skyr, kwark, high-protein zuivel, concurrenten (huismerk-skyr, Arla, Danone, FrieslandCampina), zuivelschap in NL/BE-supermarkten, Ísey zelf.",
    "spraga": "Spraga: kombucha / gefermenteerde functionele frisdrank. Relevant: kombucha, functionele en gezonde frisdranken, concurrenten, frisdrankschap, Spraga zelf.",
    "lohilo": "LOHILO: eiwitrijk light-ijs. Relevant: (eiwit)ijs, ijsschap, ijsmerken en concurrenten (Halo Top, Ben & Jerry's, Magnum, Ola), LOHILO zelf.",
    "algemeen": "Algemeen / supermarkt: Nederlandse en Belgische supermarkten, retail en FMCG-trends die een salesteam van een A-merk zuivel/drank/ijs moet weten (promoties, huismerken, prijzen, listings, schap, inkoop, consumententrends).",
}

SYSTEEM = (
    "Je bent een nieuwsanalist voor het salesteam van Ísey Skyr Nederland, dat de merken Ísey Skyr, Spraga en LOHILO "
    "verkoopt aan Nederlandse en Belgische supermarkten. Je beoordeelt nieuwsartikelen op relevantie voor dit salesteam.\n\n"
    "Tabbladen:\n" + "\n".join(f"- {k}: {v}" for k, v in TABS_UITLEG.items()) + "\n\n"
    "Geef per artikel:\n"
    "- score: 0 = niet relevant, 1 = twijfel, 2 = duidelijk relevant voor het salesteam\n"
    "- impact: 1 t/m 10, hoe groot de impact is op de verkoop/het gesprek met supermarkten (10 = zeer groot)\n"
    "- tabs: lijst met tabblad-id's waarvoor het artikel echt relevant is (alleen uit de kandidaten van dat artikel; leeg bij score 0)\n"
    "- uitleg: één korte Nederlandse zin waarom (max 25 woorden)\n"
    "- samenvatting: 1-2 Nederlandse zinnen in je EIGEN woorden over waar het artikel over gaat (max 40 woorden). "
    "Kopieer geen zinnen uit de tekst. Verzin niets dat niet in titel of tekst staat.\n\n"
    'Antwoord alleen met JSON: {"artikelen": [{"id": "...", "score": 0, "impact": 1, "tabs": [], "uitleg": "...", "samenvatting": "..."}]}'
)


class Gestopt(Exception):
    """Wordt gegooid bij 429 (te veel aanvragen) of 503 (dienst niet beschikbaar): de run stopt dan netjes."""

    def __init__(self, code, bericht):
        super().__init__(f"HTTP {code}: {bericht}")
        self.code = code


def _vraag(berichten, token):
    body = json.dumps({
        "model": MODEL,
        "messages": berichten,
        "temperature": 0.2,
        "max_tokens": 3500,
        "response_format": {"type": "json_object"},
    }).encode("utf-8")
    verzoek = urllib.request.Request(ENDPOINT, data=body, method="POST", headers={
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    })
    try:
        with urllib.request.urlopen(verzoek, timeout=120) as antwoord:
            ruw = antwoord.read().decode("utf-8", errors="replace")
            try:
                return json.loads(ruw)
            except json.JSONDecodeError:
                raise RuntimeError(
                    f"Onverwacht antwoord (HTTP {antwoord.status}, {antwoord.headers.get('Content-Type')}): {ruw[:200]!r}"
                ) from None
    except urllib.error.HTTPError as e:
        tekst = e.read().decode("utf-8", errors="replace")[:300]
        if e.code in (429, 503):
            raise Gestopt(e.code, tekst) from None
        raise RuntimeError(f"HTTP {e.code}: {tekst}") from None


def beoordeel_batch(batch, token):
    """batch: lijst dicts met id, titel, bron, tabs (kandidaten), _snippet. Geeft dict id -> oordeel."""
    regels = []
    for a in batch:
        regels.append({
            "id": a["id"],
            "titel": a["titel"],
            "bron": a["bron"],
            "kandidaat_tabs": list(a["tabs"].keys()),
            "tekst": (a.get("_snippet") or "")[:400],
        })
    berichten = [
        {"role": "system", "content": SYSTEEM},
        {"role": "user", "content": "Beoordeel deze artikelen:\n" + json.dumps(regels, ensure_ascii=False)},
    ]
    antwoord = _vraag(berichten, token)
    inhoud = antwoord["choices"][0]["message"].get("content") or ""
    inhoud = inhoud.strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip()
    try:
        data = json.loads(inhoud)
    except json.JSONDecodeError:
        raise RuntimeError(f"Model gaf geen geldige JSON: {inhoud[:200]!r}") from None

    geldig_ids = {a["id"]: a for a in batch}
    uit = {}
    for r in data.get("artikelen", []):
        art = geldig_ids.get(str(r.get("id")))
        if not art:
            continue
        try:
            score = int(r.get("score", 0))
            impact = float(r.get("impact", 1))
        except (TypeError, ValueError):
            continue
        score = min(max(score, 0), 2)
        impact = round(min(max(impact, 1), 10), 1)
        tabs = [t for t in (r.get("tabs") or []) if t in art["tabs"]]
        if score == 2 and not tabs:
            tabs = list(art["tabs"].keys())
        uit[art["id"]] = {
            "score": score,
            "impact": impact,
            "tabs": tabs if score > 0 else [],
            "uitleg": str(r.get("uitleg", "")).strip()[:300],
            "samenvatting": str(r.get("samenvatting", "")).strip()[:400],
            "model": MODEL,
        }
    return uit


def beoordeel_alles(wachtend, token, max_aanvragen=10, batch_grootte=25, pauze=5):
    """Beoordeelt artikelen in batches. Geeft (oordelen, aantal_aanvragen, fout_of_None) terug.
    Bij 429/503 stopt het direct; wat al beoordeeld is blijft bewaard."""
    oordelen = {}
    aanvragen = 0
    fout = None
    for i in range(0, len(wachtend), batch_grootte):
        if aanvragen >= max_aanvragen:
            break
        batch = wachtend[i:i + batch_grootte]
        aanvragen += 1
        try:
            oordelen.update(beoordeel_batch(batch, token))
        except Gestopt as e:
            fout = {"soort": "gestopt", "code": e.code, "melding": str(e)}
            break
        except Exception as e:  # noqa: BLE001
            fout = {"soort": "fout", "code": None, "melding": f"{type(e).__name__}: {e}"[:300]}
            break
        time.sleep(pauze)  # niet te snel achter elkaar (limiet per minuut)
    return oordelen, aanvragen, fout
