"""
Stap 1 van de nieuwsmonitor: nieuws ophalen uit RSS-feeds en grof filteren op trefwoorden.

- Gebruikt alleen standaard-Python (niets extra te installeren).
- Elke bron wordt apart opgehaald. Faalt een bron, dan gaat het script door met de rest.
- Er wordt GEEN artikeltekst opgeslagen: alleen titel, bron, datum, link en tabbladen.
  De korte tekst uit de feed (als die er is) wordt alleen in het geheugen gebruikt,
  zodat Gemini hem later in dezelfde run kan beoordelen.
"""

import argparse
import email.utils
import hashlib
import html
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path

MAP = Path(__file__).resolve().parent.parent
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124 Safari/537.36 Nieuwsmonitor"
)
MAX_DAGEN_OUD = 14          # oudere artikelen uit vakbronnen negeren
MAX_DAGEN_OUD_MERK = 180    # merkzoekopdrachten mogen ouder zijn (Spraga/LOHILO komen weinig in het nieuws)
TIMEOUT = 25                # seconden per bron


def lees_json(pad):
    with open(pad, encoding="utf-8") as f:
        return json.load(f)


def haal_op(url, pogingen=3):
    """Haal een feed op. Bij fout 429 (te veel verzoeken) of 503 even wachten en opnieuw proberen."""
    for poging in range(1, pogingen + 1):
        try:
            return _haal_op(url)
        except urllib.error.HTTPError as e:
            if e.code in (429, 503) and poging < pogingen:
                time.sleep(20 * poging)
                continue
            raise


def _haal_op(url):
    verzoek = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*"})
    with urllib.request.urlopen(verzoek, timeout=TIMEOUT) as antwoord:
        return antwoord.read(), antwoord.status


def tekst(el):
    return (el.text or "").strip() if el is not None else ""


def schoon(t):
    """HTML-codes en tags weghalen, witruimte samenvoegen."""
    t = html.unescape(t or "")
    t = re.sub(r"<[^>]+>", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def lees_datum(t):
    if not t:
        return None
    t = t.strip()
    # Dagnaam vooraan weghalen: FoodClicks schrijft "Vri, 04 Dec 2026" (Nederlands) i.p.v. "Fri".
    t = re.sub(r"^[A-Za-z]{2,4},\s*", "", t)
    # Nederlandse maandafkortingen (FoodClicks) omzetten naar Engels.
    for nl, en in (("Maa", "Mar"), ("Mrt", "Mar"), ("Mei", "May"), ("Okt", "Oct")):
        t = re.sub(r"\b" + nl + r"\b", en, t)
    try:
        d = email.utils.parsedate_to_datetime(t)  # RSS-formaat
    except (TypeError, ValueError):
        try:
            d = datetime.fromisoformat(t.replace("Z", "+00:00"))  # Atom-formaat
        except ValueError:
            return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(timezone.utc)


def lokale_naam(tag):
    return tag.split("}", 1)[-1]


def html_tekens_naar_xml(data):
    """Sommige feeds (FoodClicks) gebruiken HTML-tekens zoals &nbsp; die in XML niet bestaan.
    Die zetten we om naar gewone tekens, zodat de feed toch te lezen is."""
    t = data.decode("utf-8", errors="replace")
    xml_eigen = {"amp", "lt", "gt", "quot", "apos"}

    def vervang(m):
        naam = m.group(1)
        if naam in xml_eigen:
            return m.group(0)
        teken = html.unescape("&" + naam + ";")
        return teken if teken != "&" + naam + ";" else ""

    return re.sub(r"&([A-Za-z][A-Za-z0-9]*);", vervang, t).encode("utf-8")


# Herkenning van gesponsorde artikelen (advertorials). Alleen deze regels, niets anders:
# 1. de feed markeert het zelf (Distrifood: <vmn:sponsored>true</vmn:sponsored>)
# 2. het auteursveld bevat "Contentmarketing", "Partner" of "Advertorial"
# 3. titel of tekst bevat "Gesponsord", "Advertorial" of "Partnercontent"
# Bronnen zonder (gevuld) auteursveld (RetailDetail, Boerderij, FoodClicks, Google Nieuws) worden dus alleen via
# regel 3 herkend. "In samenwerking met" telt bewust NIET mee: dat staat ook in gewoon nieuws.
SPONSOR_AUTEUR = re.compile(r"contentmarketing|partner|advertorial", re.I)
SPONSOR_TEKST = re.compile(r"\b(gesponsord|advertorial|partnercontent)\b", re.I)


def sponsor_check(it):
    """Geeft een korte reden (tekst) als het artikel gesponsord is, anders None."""
    if it.get("sponsored_veld") == "true":
        return "feed markeert het als gesponsord"
    if it.get("auteur") and SPONSOR_AUTEUR.search(it["auteur"]):
        return f"auteur: {it['auteur']}"
    m = SPONSOR_TEKST.search(it.get("titel", "")) or SPONSOR_TEKST.search(it.get("snippet", ""))
    if m:
        return f"tekst bevat '{m.group(1)}'"
    return None


def parse_feed(data):
    """Leest RSS 2.0 en Atom. Geeft een lijst dicts met titel/link/datum/snippet/bron_extern."""
    try:
        wortel = ET.fromstring(data)
    except ET.ParseError:
        wortel = ET.fromstring(html_tekens_naar_xml(data))
    items = []
    if lokale_naam(wortel.tag) == "feed":  # Atom
        for entry in wortel:
            if lokale_naam(entry.tag) != "entry":
                continue
            velden = {lokale_naam(c.tag): c for c in entry}
            auteur_el = velden.get("author")
            auteur = ""
            if auteur_el is not None:
                naam = next((c for c in auteur_el if lokale_naam(c.tag) == "name"), None)
                auteur = schoon(tekst(naam) if naam is not None else tekst(auteur_el))
            link = ""
            for c in entry:
                if lokale_naam(c.tag) == "link" and c.get("rel", "alternate") == "alternate":
                    link = c.get("href", "")
                    break
            items.append({
                "titel": schoon(tekst(velden.get("title"))),
                "link": link,
                "datum": lees_datum(tekst(velden.get("published")) or tekst(velden.get("updated"))),
                "snippet": schoon(tekst(velden.get("summary")) or tekst(velden.get("content"))),
                "bron_extern": "",
                "auteur": auteur,
                "sponsored_veld": tekst(velden.get("sponsored")).strip().lower(),
            })
    else:  # RSS
        for item in wortel.iter("item"):
            velden = {lokale_naam(c.tag): c for c in item}
            link = tekst(velden.get("link"))
            guid = tekst(velden.get("guid"))
            if not link and guid.startswith("http"):  # FoodClicks heeft alleen een guid
                link = guid.split("#")[0]
            snippet = schoon(tekst(velden.get("description")))
            if snippet.lower() in ("intro", ""):
                snippet = ""
            items.append({
                "titel": schoon(tekst(velden.get("title"))),
                "link": link,
                "datum": lees_datum(tekst(velden.get("pubDate")) or tekst(velden.get("date"))),
                "snippet": snippet,
                "bron_extern": tekst(velden.get("source")),
                "auteur": schoon(tekst(velden.get("creator")) or tekst(velden.get("author"))),
                "sponsored_veld": tekst(velden.get("sponsored")).strip().lower(),
            })
    return items


def maak_id(link, titel):
    sleutel = link.split("?")[0].rstrip("/") if link else titel.lower()
    return hashlib.sha1(sleutel.encode("utf-8")).hexdigest()[:16]


def titel_sleutel(titel):
    # Google Nieuws plakt " - Bronnaam" achter de titel; dat halen we weg om dubbelen te vinden.
    t = re.sub(r"\s+-\s+[^-]{2,60}$", "", titel)
    return re.sub(r"[^a-z0-9]", "", t.lower())[:90]


def vind_tabs(tekst_klein, trefwoorden):
    gevonden = {}
    for tab_id, tab in trefwoorden["tabs"].items():
        hits = [w.strip() for w in tab["woorden"] if woord_komt_voor(w, tekst_klein)]
        if hits:
            gevonden[tab_id] = hits
    return gevonden


def woord_komt_voor(woord, tekst_klein):
    w = woord.lower()
    if w.endswith(" "):  # woorden als "plus " of "spar ": alleen als los woord
        return re.search(r"\b" + re.escape(w.strip()) + r"\b", tekst_klein) is not None
    return re.search(r"\b" + re.escape(w), tekst_klein) is not None


def verzamel(nu=None):
    nu = nu or datetime.now(timezone.utc)
    bronnen = lees_json(MAP / "config" / "bronnen.json")["bronnen"]
    trefwoorden = lees_json(MAP / "config" / "trefwoorden.json")

    artikelen = {}
    gezien_titels = set()
    bron_log = []

    for bron in bronnen:
        if bron.get("actief", True) is False:
            bron_log.append({"id": bron["id"], "naam": bron["naam"], "status": "uit",
                             "fout": None, "in_feed": 0, "recent": 0, "na_filter": 0, "dubbel": 0,
                             "opmerking": bron.get("_reden_uit", "")})
            continue
        start = time.time()
        regel = {"id": bron["id"], "naam": bron["naam"], "status": "ok", "fout": None,
                 "in_feed": 0, "recent": 0, "na_filter": 0, "dubbel": 0}
        try:
            data, status = haal_op(bron["url"])
            items = parse_feed(data)
            regel["in_feed"] = len(items)
            if not items:
                regel["status"] = "leeg"
        except urllib.error.HTTPError as e:
            regel["status"], regel["fout"] = "fout", f"HTTP {e.code} ({e.reason})"
            items = []
        except urllib.error.URLError as e:
            regel["status"], regel["fout"] = "fout", f"Niet bereikbaar: {e.reason}"
            items = []
        except ET.ParseError as e:
            regel["status"], regel["fout"] = "fout", f"Geen geldige feed: {e}"
            items = []
        except Exception as e:  # noqa: BLE001 - één bron mag de rest nooit blokkeren
            regel["status"], regel["fout"] = "fout", f"{type(e).__name__}: {e}"
            items = []

        grens = nu - timedelta(days=MAX_DAGEN_OUD_MERK if bron.get("tab") else MAX_DAGEN_OUD)
        for it in items:
            if not it["titel"] or not it["link"]:
                continue
            if not it["datum"]:
                regel["zonder_datum"] = regel.get("zonder_datum", 0) + 1
                continue
            if it["datum"] < grens or it["datum"] > nu + timedelta(days=1):
                continue
            regel["recent"] += 1
            sponsor = sponsor_check(it)
            if sponsor:
                regel["gesponsord"] = regel.get("gesponsord", 0) + 1

            tabs = vind_tabs((it["titel"] + " " + it["snippet"]).lower(), trefwoorden)
            if bron.get("tab"):
                tabs.setdefault(bron["tab"], ["merkzoekopdracht"])
            if not tabs:
                continue

            art_id = maak_id(it["link"], it["titel"])
            tk = titel_sleutel(it["titel"])
            if art_id in artikelen or tk in gezien_titels:
                regel["dubbel"] += 1
                # tabbladen samenvoegen als hetzelfde artikel via een andere bron binnenkomt
                bestaand = artikelen.get(art_id) or next((a for a in artikelen.values() if titel_sleutel(a["titel"]) == tk), None)
                if bestaand:
                    for t, h in tabs.items():
                        bestaand["tabs"].setdefault(t, h)
                continue
            gezien_titels.add(tk)

            bronnaam = bron.get("bronnaam_vast") or it["bron_extern"] or bron["naam"]
            titel = it["titel"]
            if it["bron_extern"] and titel.endswith(" - " + it["bron_extern"]):
                titel = titel[: -len(" - " + it["bron_extern"])]

            artikelen[art_id] = {
                "id": art_id,
                "titel": titel,
                "bron": bronnaam,
                "via": bron["id"],
                "link": it["link"],
                "gepubliceerd": it["datum"].isoformat() if it["datum"] else None,
                "eerst_gezien": nu.isoformat(),
                "toegang": bron.get("toegang", "onbekend"),
                "tabs": tabs,
                **({"gesponsord": True, "gesponsord_reden": sponsor} if sponsor else {}),
                # alleen in het geheugen, wordt NIET opgeslagen:
                "_snippet": it["snippet"][:600],
            }
            regel["na_filter"] += 1

        regel["duur_sec"] = round(time.time() - start, 1)
        bron_log.append(regel)
        if "news.google.com" in bron["url"]:
            time.sleep(3)  # Google Nieuws niet te snel achter elkaar bevragen (anders fout 429)

    return artikelen, bron_log


def zonder_snippet(artikelen):
    return {k: {kk: vv for kk, vv in v.items() if not kk.startswith("_")} for k, v in artikelen.items()}


def main():
    p = argparse.ArgumentParser(description="Nieuws ophalen en grof filteren")
    p.add_argument("--uit", default=str(MAP / "data"), help="map waar het resultaat komt")
    args = p.parse_args()

    artikelen, bron_log = verzamel()
    uit = Path(args.uit)
    uit.mkdir(parents=True, exist_ok=True)
    with open(uit / "verzameling.json", "w", encoding="utf-8") as f:
        json.dump({"artikelen": zonder_snippet(artikelen), "bronnen": bron_log}, f, ensure_ascii=False, indent=1)

    print(f"{'Bron':45} {'status':6} {'in feed':>8} {'recent':>7} {'filter':>7} {'dubbel':>7}  fout")
    for r in bron_log:
        extra = f"zonder datum: {r['zonder_datum']}" if r.get("zonder_datum") else ""
        print(f"{r['naam']:45} {r['status']:6} {r['in_feed']:>8} {r['recent']:>7} {r['na_filter']:>7} {r['dubbel']:>7}  {r['fout'] or ''}{extra}")
    print(f"\nTotaal na filter (uniek): {len(artikelen)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
