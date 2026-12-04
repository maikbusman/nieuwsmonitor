"""
Hoofdscript van de dagelijkse taak:
1. Tijdcontrole (alleen bij geplande runs): draai alleen als het in Nederland 10:00 of later is
   en er vandaag nog geen geplande run was. Wordt de run overgeslagen, dan komt er GEEN logregel
   (want er heeft geen run plaatsgevonden).
2. Nieuws ophalen (verzamel.py).
3. Nieuwe artikelen in de wachtrij zetten; maximaal 10 AI-aanvragen van 25 artikelen.
4. Alles opslaan in data/: artikelen.json, wachtrij.json, logboek.json, status.json.

Er wordt nooit artikeltekst opgeslagen: alleen titel, bron, datum, link, label en het AI-oordeel.
"""

import argparse
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))
import beoordeel  # noqa: E402
import verzamel  # noqa: E402

MAP = Path(__file__).resolve().parent.parent
DATA = MAP / "data"
NL = ZoneInfo("Europe/Amsterdam")
MAX_AANVRAGEN = 10
BATCH = 25
BEWAAR_DAGEN = 400          # oudere artikelen worden opgeruimd
MAX_LOGREGELS = 500


def lees(pad, standaard):
    try:
        with open(pad, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return standaard


def schrijf(pad, data):
    pad.parent.mkdir(parents=True, exist_ok=True)
    tmp = pad.with_suffix(".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    tmp.replace(pad)


def volgende_scan(nu_nl):
    """Volgende geplande scan: vandaag 10:00 als dat nog moet komen, anders morgen 10:00 (NL-tijd)."""
    kandidaat = nu_nl.replace(hour=10, minute=0, second=0, microsecond=0)
    if nu_nl >= kandidaat:
        kandidaat += timedelta(days=1)
    return kandidaat


def moet_draaien(trigger, logboek, nu_nl):
    if trigger != "schedule":
        return True, "handmatig gestart"
    if nu_nl.hour < 10:
        return False, f"het is pas {nu_nl:%H:%M} in Nederland (planning: 10:00)"
    vandaag = nu_nl.date().isoformat()
    for r in logboek:
        if r.get("trigger") == "schedule" and r.get("tijdstip_nl", "")[:10] == vandaag:
            return False, "de geplande run van vandaag is al gedaan"
    return True, "geplande run"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--trigger", default=os.environ.get("GITHUB_EVENT_NAME", "lokaal"))
    p.add_argument("--door", default=os.environ.get("GITHUB_ACTOR", "onbekend"))
    p.add_argument("--data", default=str(DATA))
    p.add_argument("--opnieuw", action="store_true",
                   help="eenmalig ALLE artikelen opnieuw beoordelen (alleen handmatig, bijv. na nieuwe regels)")
    args = p.parse_args()

    data_map = Path(args.data)
    nu = datetime.now(timezone.utc)
    nu_nl = nu.astimezone(NL)

    logboek = lees(data_map / "logboek.json", [])
    doorgaan, reden = moet_draaien(args.trigger, logboek, nu_nl)
    if not doorgaan:
        print(f"Run overgeslagen: {reden}. Er wordt niets gelogd.")
        return 0

    artikelen = lees(data_map / "artikelen.json", {})
    wachtrij = lees(data_map / "wachtrij.json", [])

    opnieuw = args.opnieuw and args.trigger != "schedule"
    if opnieuw:
        for a in artikelen.values():
            a["beoordeling"] = None
        wachtrij = list(artikelen.keys())

    # 1. Nieuws ophalen
    opgehaald, bron_log = verzamel.verzamel(nu)
    snippets = {k: v.get("_snippet", "") for k, v in opgehaald.items()}

    nieuw = 0
    for art_id, a in opgehaald.items():
        if art_id in artikelen:
            # al bekend: eventueel nieuwe kandidaat-tabs toevoegen, verder niets (nooit opnieuw beoordelen)
            for t, h in a["tabs"].items():
                artikelen[art_id]["tabs"].setdefault(t, h)
            continue
        artikelen[art_id] = {k: v for k, v in a.items() if not k.startswith("_")}
        artikelen[art_id]["beoordeling"] = None
        if art_id not in wachtrij:
            wachtrij.append(art_id)
        nieuw += 1

    # 2. Wachtrij beoordelen: merknieuws eerst, daarna nieuwste eerst
    wachtrij = [i for i in wachtrij if i in artikelen and not artikelen[i].get("beoordeling")]

    def prioriteit(i):
        a = artikelen[i]
        merk = any(t in a["tabs"] for t in ("isey", "spraga", "lohilo"))
        return (0 if merk else 1, -(datetime.fromisoformat(a["gepubliceerd"]).timestamp() if a.get("gepubliceerd") else 0))

    wachtrij.sort(key=prioriteit)
    te_doen = [dict(artikelen[i], _snippet=snippets.get(i, "")) for i in wachtrij[: MAX_AANVRAGEN * BATCH]]

    ai_fout = None
    aanvragen = 0
    oordelen = {}
    if te_doen and not os.environ.get("CLAUDE_CODE_OAUTH_TOKEN") and args.trigger != "lokaal":
        ai_fout = {"soort": "fout", "code": None,
                   "melding": "Geheim CLAUDE_CODE_OAUTH_TOKEN ontbreekt in GitHub (stel in met /install-github-app)"}
    elif te_doen:
        grens_verhaal = (nu - timedelta(days=10)).isoformat()
        bekende, gezien = [], set()
        for a in sorted(artikelen.values(), key=lambda x: x.get("gepubliceerd") or "", reverse=True):
            o = a.get("beoordeling")
            if o and o["score"] >= 1 and (a.get("gepubliceerd") or "") >= grens_verhaal:
                v = o.get("verhaal") or a["id"]
                if v not in gezien:
                    gezien.add(v)
                    bekende.append({"verhaal_id": v, "titel": a["titel"]})
        oordelen, aanvragen, ai_fout = beoordeel.beoordeel_alles(
            te_doen, MAX_AANVRAGEN, BATCH, bekende_verhalen=list(reversed(bekende[:80])))

    tijd = nu.isoformat(timespec="seconds")
    for art_id, o in oordelen.items():
        o["beoordeeld_op"] = tijd
        artikelen[art_id]["beoordeling"] = o
    wachtrij = [i for i in wachtrij if i not in oordelen]

    # 3. Oude artikelen opruimen
    grens = (nu - timedelta(days=BEWAAR_DAGEN)).isoformat()
    artikelen = {k: v for k, v in artikelen.items() if (v.get("gepubliceerd") or v["eerst_gezien"]) >= grens}
    wachtrij = [i for i in wachtrij if i in artikelen]

    # 4. Status bepalen en loggen
    bron_fouten = [{"bron": r["naam"], "fout": r["fout"]} for r in bron_log if r["status"] == "fout"]
    actieve = [r for r in bron_log if r["status"] != "uit"]
    if actieve and all(r["status"] == "fout" for r in actieve):
        status = "mislukt"
    elif bron_fouten or ai_fout:
        status = "gedeeltelijk"
    else:
        status = "ok"

    geselecteerd = sum(1 for o in oordelen.values() if o["score"] == 2)
    regel = {
        "tijdstip": tijd,
        "tijdstip_nl": nu_nl.isoformat(timespec="seconds"),
        "trigger": args.trigger,
        "gestart_door": "automatische planning" if args.trigger == "schedule" else f"handmatig door {args.door}",
        "status": status,
        "bekeken": sum(r.get("recent", 0) for r in bron_log),
        "door_trefwoordfilter": len(opgehaald),
        "nieuw": nieuw,
        "beoordeeld": len(oordelen),
        "geselecteerd": geselecteerd,
        "scores": {str(s): sum(1 for o in oordelen.values() if o["score"] == s) for s in (0, 1, 2)},
        "ai_aanvragen": aanvragen,
        "ai_model": beoordeel.MODEL_NAAM,
        "ai_fout": ai_fout,
        "wachtrij_over": len(wachtrij),
        "opnieuw_beoordeeld": opnieuw,
        "bronnen": bron_log,
        "bron_fouten": bron_fouten,
        "run_url": (f"{os.environ['GITHUB_SERVER_URL']}/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{os.environ['GITHUB_RUN_ID']}"
                    if os.environ.get("GITHUB_RUN_ID") else None),
    }
    logboek.insert(0, regel)
    logboek = logboek[:MAX_LOGREGELS]

    status_bestand = {
        "laatste_run": tijd,
        "laatste_status": status,
        "laatste_melding": (ai_fout or {}).get("melding") if ai_fout else (f"{len(bron_fouten)} bron(nen) met fout" if bron_fouten else None),
        "volgende_scan": volgende_scan(nu_nl).isoformat(),
        "aantal_artikelen": len(artikelen),
        "wachtrij": len(wachtrij),
    }

    schrijf(data_map / "artikelen.json", artikelen)
    schrijf(data_map / "wachtrij.json", wachtrij)
    schrijf(data_map / "logboek.json", logboek)
    schrijf(data_map / "status.json", status_bestand)

    print(f"Status: {status} | bekeken {regel['bekeken']} | door filter {len(opgehaald)} | nieuw {nieuw} | "
          f"beoordeeld {len(oordelen)} (score 0/1/2: {regel['scores']}) | AI-aanvragen {aanvragen} | wachtrij {len(wachtrij)}")
    if ai_fout:
        print("AI-melding:", ai_fout["melding"])
    for f in bron_fouten:
        print("Bronfout:", f["bron"], "-", f["fout"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
