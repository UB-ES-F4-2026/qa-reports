# qa-reports

Panell de resultats de proves del backend i el frontend, pensat per veure d'un cop d'ull com van les proves sense entrar als registres d'Actions.

Pàgina: https://ub-es-f4-2026.github.io/qa-reports/

## D'on surten les dades

Cada execució de `Backend CI` (repo `UB-ES-F4-2026/backend`) i de `Frontend CI` (repo `UB-ES-F4-2026/frontend`) puja uns artefactes `test-metrics-<suite>` amb un `metrics-<suite>.json` (suites `unit`, `integration` i, només al backend, `production`).

El workflow `Recollida de mètriques` (`.github/workflows/collect.yml`) executa `scripts/collect.py` cada 15 minuts. L'script baixa els artefactes nous, els valida i els fusiona a `data/`; si hi ha canvis, fa commit a `main` amb el missatge `data: actualitza les mètriques`. La pàgina només llegeix aquests fitxers:

- `data/backend.json` i `data/frontend.json`: darreres execucions (màxim 400) amb les seves suites.
- `data/prs.json`: PR obertes de cada repo.
- `data/status.json`: `checked_at`, l'instant de l'última recollida completa (sense errors). Es renova com a màxim cada hora, per no omplir l'historial de commits. La pàgina l'usa per avisar si la recollida sembla aturada; `updated_at` dels altres fitxers només indica l'últim canvi de contingut.
- `data/state.json`: intern del recol·lector (execucions sense mètriques ja revisades).

El recol·lector ignora les execucions de forks (executen codi aliè), rebutja valors no finits o fora de rang (NaN, comptadors negatius, cobertura per sobre del 100 %) i reintenta a la recollida següent les execucions amb errors temporals de xarxa. Un 403 només es tracta com a límit de taxa si l'API ho indica; qualsevol altre 403 (permisos del token) fa fallar el workflow.

## Forçar una actualització

A GitHub: pestanya Actions, workflow `Recollida de mètriques`, `Run workflow`. O des del terminal:

```sh
gh workflow run collect.yml -R UB-ES-F4-2026/qa-reports
```

## Provar en local

```sh
GH_TOKEN=$(gh auth token) python3 scripts/collect.py
python3 -m http.server
```

Després obre http://localhost:8000. No calen dependències: només Python 3 i, a la pàgina, HTML/CSS/JS sense build.
