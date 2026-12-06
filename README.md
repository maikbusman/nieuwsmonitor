# Nieuwsmonitor Ísey Skyr Nederland

Testdashboard (stageproject) voor het salesteam van Ísey Skyr, Spraga en LOHILO.

**Dashboard:** https://maikbusman.github.io/nieuwsmonitor/

- `scripts/verzamel.py` haalt nieuws op uit RSS-feeds en filtert grof op trefwoorden (`config/`).
- `scripts/beoordeel.py` laat Claude (via het Claude Pro-abonnement, geheim `CLAUDE_CODE_OAUTH_TOKEN`) elk artikel één keer beoordelen (score 0/1/2, impact 1-10).
- `scripts/run.py` is de dagelijkse run: dagcontrole (draait alleen als er vandaag nog geen geslaagde scan is), wachtrij, max 10 AI-aanvragen per dag, logboek.
- `index.html` en `assets/` vormen het dashboard (GitHub Pages).
- `.github/workflows/nieuwsscan.yml` start elke ochtend op zes momenten tussen 08:05 en 10:40 UTC (09:05-11:40 NL in de winter). De eerste geslaagde start doet de scan, de rest stopt direct. Zo wordt een gemiste start opgevangen.
- `data/` bevat de resultaten (alleen titel, bron, datum, link en het AI-oordeel; geen artikeltekst).

Handmatig starten: tabblad **Actions** > **Dagelijkse nieuwsscan** > **Run workflow**.
