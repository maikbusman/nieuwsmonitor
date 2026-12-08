"""
Hoofdscript van de dagelijkse taak:
1. Dagcontrole (alleen bij geplande runs): draai alleen als er voor vandaag (Nederlandse datum) nog
   geen geslaagde scan in het logboek staat. De taak staat op meerdere momenten gepland
   (SCAN_TIJDEN_UTC), zodat een gemiste of mislukte start later die ochtend wordt opgevangen.
   Wordt de run overgeslagen, dan komt er GEEN logregel (er heeft geen scan plaatsgevonden).
2. Nieuws ophalen (verzamel.py).
3. Nieuwe artikelen in de wachtrij zetten; maximaal 10 AI-aanvragen PER DAG (alle runs samen) van 25 artikelen.
4. Alles opslaan in data/: artikelen.json, wachtrij.json, logboek.json, status.json.

Er wordt nooit artikeltekst opgeslagen: alleen titel, bron, datum, link, label en het AI-oordeel.
"""

import argparse
import json
import os
import re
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
# Gesponsorde artikelen krijgen maximaal score 1, tenzij een van onze merken genoemd wordt.
EIGEN_MERK = re.compile(r"\b[ií]sey\b|\bspraga\b|\blohilo\b", re.I)


def sponsor_plafond(art, oordeel, tekst=""):
    """Past de regel toe op een oordeel. Geeft True als de score is verlaagd."""
    if not art.get("gesponsord") or not oordeel or oordeel.get("score", 0) < 2:
        return False
    if EIGEN_MERK.search(art.get("titel", "") + " " + tekst):
        return False
    oordeel["score"] = 1
    oordeel["tabs"] = oordeel.get("tabs") or []
    oordeel["uitleg"] = (oordeel.get("uitleg", "") + " (Gesponsord artikel: maximaal score 1.)").strip()
    return True


MAX_AANVRAGEN = 10          # per dag (Nederlandse datum), alle runs van die dag samen
# Moet gelijk zijn aan de cron-regels in .github/workflows/nieuwsscan.yml en SCAN_TIJDEN_UTC in assets/app.js.
SCAN_TIJDEN_UTC = [(8, 5), (8, 40), (9, 5), (9, 40), (10, 5), (10, 40)]
# Een scan telt als "gedaan voor vandaag" bij status ok of gedeeltelijk (nieuws is opgehaald en opgeslagen).
# Alleen een mislukte scan (alle bronnen fout) of een afgebroken run wordt bij het volgende moment opnieuw geprobeerd.
GESLAAGD = ("ok", "gedeeltelijk")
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


def runs_van_dag(logboek, dag):
    return [r for r in logboek if r.get("tijdstip_nl", "")[:10] == dag]


def geslaagde_scan_vandaag(logboek, nu_nl):
    for r in runs_van_dag(logboek, nu_nl.date().isoformat()):
        if r.get("status") in GESLAAGD:
            return r
    return None


def volgende_scan(nu, klaar_vandaag):
    """Eerstvolgende geplande moment in de toekomst. Is de scan van vandaag al gedaan, dan het eerste moment morgen."""
    dag = nu.date()
    for extra in range(0, 3):
        d = dag + timedelta(days=extra)
        for uur, minuut in SCAN_TIJDEN_UTC:
            t = datetime(d.year, d.month, d.day, uur, minuut, tzinfo=timezone.utc)
            if t <= nu:
                continue
            if klaar_vandaag and t.astimezone(NL).date() == nu.astimezone(NL).date():
                continue
            return t
    return None


def moet_draaien(trigger, logboek, nu_nl):
    if trigger != "schedule":
        return True, "handmatig gestart"
    r = geslaagde_scan_vandaag(logboek, nu_nl)
    if r:
        return False, f"er staat vandaag al een geslaagde scan in het logboek ({r['tijdstip_nl'][11:16]}, {r['status']})"
    return True, "nog geen geslaagde scan vandaag"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--trigger", default=os.environ.get("GITHUB_EVENT_NAME", "lokaal"))
    p.add_argument("--door", default=os.environ.get("GITHUB_ACTOR", "onbekend"))
    p.add_argument("--data", default=str(DATA))
    p.add_argument("--opnieuw", action="store_true",
                   help="eenmalig ALLE artikelen opnieuw beoordelen (alleen handmatig, bijv. na nieuwe regels)")
    p.add_argument("--alleen-controle", action="store_true",
                   help="alleen bepalen of de scan moet draaien (schrijft doen=true/false naar GITHUB_OUTPUT)")
    args = p.parse_args()

    data_map = Path(args.data)
    nu = datetime.now(timezone.utc)
    nu_nl = nu.astimezone(NL)

    logboek = lees(data_map / "logboek.json", [])
    doorgaan, reden = moet_draaien(args.trigger, logboek, nu_nl)
    if args.alleen_controle:
        print(f"Controle {nu_nl:%Y-%m-%d %H:%M} NL: {'scan draait' if doorgaan else 'scan overgeslagen'} ({reden}).")
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a") as f:
                f.write(f"doen={'true' if doorgaan else 'false'}\n")
        return 0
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

    # Al bewaarde artikelen met een Google Nieuws-link vervangen door de directe link als dezelfde titel nu
    # rechtstreeks uit een vakbladfeed komt. Het oordeel blijft staan (geen nieuwe AI-aanvraag).
    google_per_titel = {verzamel.titel_sleutel(x["titel"]): k for k, x in artikelen.items()
                        if "news.google.com" in (x.get("link") or "")}
    omgezet = 0
    for art_id, a in list(opgehaald.items()):
        oud_id = google_per_titel.get(verzamel.titel_sleutel(a["titel"]))
        if oud_id and "news.google.com" not in a["link"] and art_id not in artikelen:
            oud = artikelen[oud_id]
            oud.update({"link": a["link"], "via": a["via"], "bron": a["bron"],
                        "gepubliceerd": a.get("gepubliceerd") or oud.get("gepubliceerd"),
                        "toegang": a.get("toegang", oud.get("toegang"))})
            for t, h in a["tabs"].items():
                oud["tabs"].setdefault(t, h)
            del opgehaald[art_id]
            omgezet += 1

    # Al bewaarde artikelen die nu als gesponsord herkend worden: vlag zetten en plafond toepassen (geen AI nodig).
    sponsor_verlaagd = 0
    for art_id, a in opgehaald.items():
        oud = artikelen.get(art_id)
        if oud and a.get("gesponsord") and not oud.get("gesponsord"):
            oud["gesponsord"], oud["gesponsord_reden"] = True, a["gesponsord_reden"]
            if sponsor_plafond(oud, oud.get("beoordeling"), snippets.get(art_id, "")):
                sponsor_verlaagd += 1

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
    # Daglimiet: de AI-aanvragen van eerdere runs van vandaag tellen mee.
    al_vandaag = sum(r.get("ai_aanvragen") or 0 for r in runs_van_dag(logboek, nu_nl.date().isoformat()))
    over_vandaag = max(0, MAX_AANVRAGEN - al_vandaag)
    te_doen = [dict(artikelen[i], _snippet=snippets.get(i, "")) for i in wachtrij[: over_vandaag * BATCH]]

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
            te_doen, over_vandaag, BATCH, bekende_verhalen=list(reversed(bekende[:80])))

    tijd = nu.isoformat(timespec="seconds")
    for art_id, o in oordelen.items():
        o["beoordeeld_op"] = tijd
        if sponsor_plafond(artikelen[art_id], o, snippets.get(art_id, "")):
            sponsor_verlaagd += 1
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

    # Reden in gewone taal, zodat het logboek een bereikte gebruikslimiet onderscheidt van andere fouten.
    # (Een planningsfout herken je juist aan het ONTBREKEN van een run in het logboek.)
    if ai_fout and ai_fout.get("code") == "limiet":
        reden = "limiet bereikt"
        ai_fout["melding"] = "Limiet bereikt: de gebruikslimiet van het Claude Pro-abonnement is op. " \
                             "Niet-beoordeelde artikelen blijven in de wachtrij. Details: " + ai_fout["melding"]
    elif ai_fout and ai_fout.get("code") == 429:
        reden = "te veel aanvragen (429)"
    elif ai_fout and ai_fout.get("code") == 503:
        reden = "Claude overbelast (503)"
    elif ai_fout:
        reden = "AI-fout"
    elif status == "mislukt":
        reden = "alle bronnen onbereikbaar"
    elif bron_fouten:
        reden = "bronfout"
    else:
        reden = None

    geselecteerd = sum(1 for o in oordelen.values() if o["score"] == 2)
    regel = {
        "tijdstip": tijd,
        "tijdstip_nl": nu_nl.isoformat(timespec="seconds"),
        "trigger": args.trigger,
        "gestart_door": "automatische planning" if args.trigger == "schedule" else f"handmatig door {args.door}",
        "status": status,
        "reden": reden,
        "bekeken": sum(r.get("recent", 0) for r in bron_log),
        "door_trefwoordfilter": len(opgehaald),
        "nieuw": nieuw,
        "beoordeeld": len(oordelen),
        "geselecteerd": geselecteerd,
        "scores": {str(s): sum(1 for o in oordelen.values() if o["score"] == s) for s in (0, 1, 2)},
        "ai_aanvragen": aanvragen,
        "ai_model": beoordeel.MODEL_NAAM,
        "ai_fout": ai_fout,
        "ai_aanvragen_vandaag_eerder": al_vandaag,
        "wachtrij_over": len(wachtrij),
        "opnieuw_beoordeeld": opnieuw,
        "google_links_omgezet": omgezet,
        "gesponsord_herkend": sum(r.get("gesponsord", 0) for r in bron_log),
        "gesponsord_door_filter": sum(1 for a in opgehaald.values() if a.get("gesponsord")),
        "gesponsord_verlaagd": sponsor_verlaagd,
        "bronnen": bron_log,
        "bron_fouten": bron_fouten,
        "run_url": (f"{os.environ['GITHUB_SERVER_URL']}/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{os.environ['GITHUB_RUN_ID']}"
                    if os.environ.get("GITHUB_RUN_ID") else None),
    }
    logboek.insert(0, regel)
    logboek = logboek[:MAX_LOGREGELS]

    geslaagd = [r for r in logboek if r.get("status") in GESLAAGD]
    status_bestand = {
        "laatste_run": tijd,
        "laatste_geslaagde_run": geslaagd[0]["tijdstip"] if geslaagd else None,
        "laatste_status": status,
        "laatste_melding": (ai_fout or {}).get("melding") if ai_fout else (f"{len(bron_fouten)} bron(nen) met fout" if bron_fouten else None),
        "volgende_scan": (lambda t: t.isoformat() if t else None)(volgende_scan(nu, status in GESLAAGD)),
        "aantal_artikelen": len(artikelen),
        "wachtrij": len(wachtrij),
    }

    schrijf(data_map / "artikelen.json", artikelen)
    schrijf(data_map / "wachtrij.json", wachtrij)
    schrijf(data_map / "logboek.json", logboek)
    schrijf(data_map / "status.json", status_bestand)

    print(f"Status: {status} | bekeken {regel['bekeken']} | door filter {len(opgehaald)} | nieuw {nieuw} | "
          f"beoordeeld {len(oordelen)} (score 0/1/2: {regel['scores']}) | AI-aanvragen {aanvragen} | wachtrij {len(wachtrij)}")
    if over_vandaag == 0 and wachtrij:
        print(f"Daglimiet van {MAX_AANVRAGEN} AI-aanvragen is vandaag al bereikt; {len(wachtrij)} artikel(en) wachten tot morgen.")
    print(f"Gesponsord herkend: {regel['gesponsord_herkend']} in de feeds, {regel['gesponsord_door_filter']} door het "
          f"trefwoordfilter, {sponsor_verlaagd} score(s) verlaagd naar 1")
    if reden:
        print("Reden:", reden)
    if ai_fout:
        print("AI-melding:", ai_fout["melding"])
    for f in bron_fouten:
        print("Bronfout:", f["bron"], "-", f["fout"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
