# Nieuwsmonitor Ísey Skyr Nederland

Testdashboard (stageproject) voor het salesteam van Ísey Skyr, Spraga en LOHILO.

**Dashboard:** https://maikbusman.github.io/nieuwsmonitor/

- `scripts/verzamel.py` haalt nieuws op uit RSS-feeds en filtert grof op trefwoorden (`config/`).
- `scripts/beoordeel.py` laat Claude (via het Claude Pro-abonnement, geheim `CLAUDE_CODE_OAUTH_TOKEN`) elk artikel één keer beoordelen (score 0/1/2, impact 1-10).
- `scripts/run.py` is de dagelijkse run: tijdcontrole 10:00 NL, wachtrij, logboek.
- `index.html` en `assets/` vormen het dashboard (GitHub Pages).
- `.github/workflows/nieuwsscan.yml` draait dagelijks om 08:00 en 09:00 UTC (= 10:00 NL in zomer- of wintertijd).
- `data/` bevat de resultaten (alleen titel, bron, datum, link en het AI-oordeel; geen artikeltekst).

Handmatig starten: tabblad **Actions** > **Dagelijkse nieuwsscan** > **Run workflow**.
