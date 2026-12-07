# qa-reports

Panell de resultats de proves del backend i el frontend, pensat per veure d'un cop d'ull com van les proves sense entrar als registres d'Actions.

Pàgina: https://ub-es-f4-2026.github.io/qa-reports/

## D'on surten les dades

Cada execució de `Backend CI` (repo `UB-ES-F4-2026/backend`) i de `Frontend CI` (repo `UB-ES-F4-2026/frontend`) puja uns artefactes `test-metrics-<suite>` amb un `metrics-<suite>.json` (suites `unit`, `integration` i, només al backend, `production`). El workflow `e2e-playwright.yml` de cada repo puja `test-metrics-e2e` amb un `metrics-e2e.json` que, a més dels recomptes (amb `flaky`), duu un `cases` per flux d'usuari de Playwright (amb els `steps`, cada un un criteri d'acceptació), `report_url` (informe a Surge, només en PR) i `paired_ref` (branca de l'altre repo contra la qual s'han executat).

El workflow `Recollida de mètriques` (`.github/workflows/collect.yml`) executa `scripts/collect.py` quan la CI o els E2E de backend o frontend l'avisen en acabar: l'últim pas d'aquests workflows el llança amb el secret `QA_REPORTS_TOKEN` (un token personal amb permís «Actions: escriptura» només sobre aquest repo, desat als dos repositoris) i li passa quina execució ha d'esperar. Sense el secret l'avís s'omet i cal llançar la recollida a mà des d'Actions. El `schedule` del workflow es manté com a reserva, però GitHub no l'ha arribat a executar mai en aquest repo. L'script baixa els artefactes nous, els valida i els fusiona a `data/`; si hi ha canvis, fa commit a `main` amb el missatge `data: actualitza les mètriques`. Abans de recollir, el workflow comprova l'últim desplegament de GitHub Pages i, si va fallar, en demana un de nou, perquè la pàgina no es quedi amb dades antigues. La pàgina només llegeix aquests fitxers:

- `data/backend.json` i `data/frontend.json`: darreres execucions amb les seves suites, màxim 400 per workflow (`ci` i `e2e`) perquè unes no expulsin les altres. Cada registre té `workflow` (`ci` o `e2e`); els registres antics sense aquest camp equivalen a `ci`. Una execució d'`e2e-playwright.yml` porta només la suite `e2e`; la pàgina uneix les execucions per component, branca i commit.
- `data/prs.json`: PR obertes de cada repo.
- `data/status.json`: `checked_at`, l'instant de l'última recollida completa (sense errors). Es renova com a màxim cada hora, per no omplir l'historial de commits. La pàgina l'usa per avisar si la recollida sembla aturada; `updated_at` dels altres fitxers només indica l'últim canvi de contingut.
- `data/state.json`: intern del recol·lector (execucions sense mètriques ja revisades).

El recol·lector valida l'ampliació E2E de manera estricta: `tests.flaky` ha de ser un enter >= 0 o null, `cases` es limita a 300 casos de 40 passos, es descarten els casos o passos amb `status` o durada no vàlids, els títols es trunquen a 200 caràcters, `report_url` només es desa si és `https://` i acaba en `.surge.sh`, i `paired_ref` ha de ser un text curt. Si un repo encara no té cap execució E2E amb artefacte, no passa res: les execucions sense mètriques es marquen com a revisades només passades 2 hores.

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
