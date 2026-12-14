#!/usr/bin/env python3
"""Recol·lector de mètriques de proves.

Llegeix de l'API REST de GitHub els artefactes "test-metrics-*" que pugen les
execucions de CI (ci.yml) i de E2E (e2e-playwright.yml) del backend i del
frontend, els valida i els fusiona a data/<component>.json. També desa les PR obertes a data/prs.json.
Recull també els jobs de seguretat i els informes de dependències de la mateixa CI.

Només utilitza la llibreria estàndard de Python 3. Necessita GH_TOKEN a l'entorn.
"""

import io
import json
import math
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from security_report import dependency_report, security_checks

ORG = "UB-ES-F4-2026"
COMPONENTS = ("backend", "frontend")
# Workflows que es recullen: nom curt (camp "workflow" del registre) -> fitxer, i les
# suites que pot pujar cadascun.
WORKFLOWS = {"ci": "ci.yml", "e2e": "e2e-playwright.yml"}
WORKFLOW_SUITES = {"ci": ("unit", "integration", "production"), "e2e": ("e2e",)}
API = "https://api.github.com"

DATA_DIR = Path(__file__).resolve().parent.parent / "data"

RUNS_TO_EXAMINE = 100        # execucions noves a revisar per component, workflow i recollida
MAX_PAGES = 5                # pàgines de 100 execucions com a màxim
MAX_RUNS_STORED = 400        # per component i workflow: les E2E no expulsen les de CI ni al revés
MAX_RUNS_WITH_CASES = 30     # execucions E2E per fitxer que conserven el detall de casos
MAX_CHECKED_STORED = 1000
GRACE_PERIOD = timedelta(hours=2)
MAX_ZIP_BYTES = 5 * 1024 * 1024
MAX_JSON_BYTES = 1024 * 1024
HTTP_TIMEOUT = 60

SUITES = tuple(s for suites in WORKFLOW_SUITES.values() for s in suites)
OUTCOMES = ("success", "failure", "skipped", "cancelled", "unknown")
TEST_KEYS = ("total", "passed", "failed", "errors", "skipped", "todo")
COVERAGE_REQUIRED = ("lines", "branches")
COVERAGE_OPTIONAL = ("functions", "statements")
HEARTBEAT_INTERVAL = timedelta(hours=1)  # cada quant es renova data/status.json

# Ampliació E2E
CASE_STATUSES = ("passed", "failed", "flaky", "skipped")
STEP_STATUSES = ("passed", "failed")
MAX_CASES = 300
MAX_STEPS = 40
MAX_TITLE = 200
MAX_REF = 200


class RateLimited(Exception):
    """L'API de GitHub ha respost amb límit de taxa (429 o 403 amb quota esgotada)."""


class TransientError(Exception):
    """Error temporal (xarxa, 5xx): l'execució es reintentarà a la recollida següent."""


def warn(message):
    print(f"avís: {message}", file=sys.stderr)


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def _is_rate_limit(err, url):
    """Només l'API de GitHub indica un límit de taxa; un 403 de permisos no ho és."""
    if urllib.parse.urlparse(url).netloc != urllib.parse.urlparse(API).netloc:
        return False
    if err.code == 429:
        return True
    return err.code == 403 and (err.headers.get("X-RateLimit-Remaining") == "0"
                                or err.headers.get("Retry-After") is not None)


def _open(url, headers):
    req = urllib.request.Request(url, headers=headers)
    try:
        return _opener.open(req, timeout=HTTP_TIMEOUT)
    except urllib.error.HTTPError as err:
        if err.code in (301, 302, 303, 307, 308):
            return err
        if _is_rate_limit(err, url):
            raise RateLimited(f"{err.code} a {url.split('?')[0]}") from err
        raise


def api_json(path, token):
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "qa-reports-collector",
    }
    with _open(API + path, headers) as resp:
        return json.loads(resp.read())


def download_zip(path, token):
    """Baixa un artefacte. La redirecció es segueix SENSE la capçalera Authorization."""
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "qa-reports-collector",
    }
    resp = _open(API + path, headers)
    location = resp.headers.get("Location") if resp.status in (301, 302, 303, 307, 308) else None
    if location is None:
        raise ValueError("la descàrrega no ha redirigit")
    parsed = urllib.parse.urlparse(location)
    if parsed.scheme != "https":
        raise ValueError("redirecció no HTTPS")
    plain = {"User-Agent": "qa-reports-collector"}  # sense Authorization
    try:
        with _open(location, plain) as final:
            data = final.read(MAX_ZIP_BYTES + 1)
    except urllib.error.HTTPError as err:
        if err.code >= 500 or err.code == 408:
            raise
        # 4xx de l'emmagatzematge (p. ex. URL caducada): error permanent d'aquest artefacte
        raise ValueError(f"descàrrega rebutjada (HTTP {err.code})") from err
    if len(data) > MAX_ZIP_BYTES:
        raise ValueError("artefacte massa gran")
    return data


# --------------------------------------------------------------------------
# Validació
# --------------------------------------------------------------------------

def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _count_or_none(value):
    return value is None or (_is_int(value) and value >= 0)


def _duration_or_none(value):
    return value is None or (isinstance(value, (int, float)) and not isinstance(value, bool)
                             and math.isfinite(value) and value >= 0)


def _valid_ratio(value):
    return (isinstance(value, dict) and _is_int(value.get("covered"))
            and _is_int(value.get("total"))
            and 0 <= value["covered"] <= value["total"])


def _truncate(value, limit=MAX_TITLE):
    return value[:limit]


def _valid_duration(value):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(value) and value >= 0)


def normalize_step(step):
    """Retorna el pas normalitzat o None si no és vàlid (es descarta)."""
    if not isinstance(step, dict):
        return None
    title, status = step.get("title"), step.get("status")
    if not isinstance(title, str) or not title or status not in STEP_STATUSES:
        return None
    if not _valid_duration(step.get("duration_seconds")):
        return None
    return {"title": _truncate(title), "status": status,
            "duration_seconds": step["duration_seconds"]}


def normalize_case(case):
    """Retorna el cas normalitzat o None si no és vàlid (es descarta)."""
    if not isinstance(case, dict):
        return None
    title, status = case.get("title"), case.get("status")
    if not isinstance(title, str) or not title or status not in CASE_STATUSES:
        return None
    if not _valid_duration(case.get("duration_seconds")):
        return None
    file = case.get("file")
    raw_steps = case.get("steps")
    steps = []
    if isinstance(raw_steps, list):
        for step in raw_steps[:MAX_STEPS]:
            norm = normalize_step(step)
            if norm is not None:
                steps.append(norm)
    return {"title": _truncate(title),
            "file": _truncate(file) if isinstance(file, str) else "",
            "status": status,
            "duration_seconds": case["duration_seconds"],
            "steps": steps}


def normalize_cases(raw):
    if not isinstance(raw, list):
        return []
    out = []
    for case in raw[:MAX_CASES]:
        norm = normalize_case(case)
        if norm is not None:
            out.append(norm)
    return out


def valid_report_url(value):
    if not isinstance(value, str) or not value.startswith("https://"):
        return None
    parsed = urllib.parse.urlparse(value)
    host = parsed.hostname or ""
    if parsed.scheme != "https" or parsed.username or parsed.password:
        return None
    if not host.endswith(".surge.sh") or len(host) <= len(".surge.sh") or len(value) > 500:
        return None
    return value


def valid_paired_ref(value):
    if isinstance(value, str) and 0 < len(value) <= MAX_REF:
        return value
    return None


def _reject_constant(name):
    raise ValueError(f"constant no vàlida a JSON: {name}")


def parse_json(raw):
    """json.loads que rebutja NaN i Infinity (no són JSON vàlid al navegador)."""
    return json.loads(raw, parse_constant=_reject_constant)


def validate_metrics(doc, component, suite, run_id):
    """Retorna la suite normalitzada o llança ValueError."""
    if not isinstance(doc, dict):
        raise ValueError("no és un objecte")
    if doc.get("schema") != 1:
        raise ValueError("schema desconegut")
    if doc.get("component") != component:
        raise ValueError("component no coincideix")
    if doc.get("suite") != suite:
        raise ValueError("suite no coincideix")
    if doc.get("outcome") not in OUTCOMES:
        raise ValueError("outcome no vàlid")
    tests = doc.get("tests")
    if not isinstance(tests, dict) or not all(_count_or_none(tests.get(k)) for k in TEST_KEYS):
        raise ValueError("tests no vàlid")
    if suite == "e2e" and not _count_or_none(tests.get("flaky")):
        raise ValueError("tests.flaky no vàlid")
    if not _duration_or_none(doc.get("duration_seconds")):
        raise ValueError("duration_seconds no vàlid")
    coverage = doc.get("coverage")
    if coverage is not None:
        if not isinstance(coverage, dict):
            raise ValueError("coverage no vàlid")
        for key in COVERAGE_REQUIRED:
            if not _valid_ratio(coverage.get(key)):
                raise ValueError(f"coverage.{key} no vàlid")
        for key in COVERAGE_OPTIONAL:
            if key in coverage and not _valid_ratio(coverage[key]):
                raise ValueError(f"coverage.{key} no vàlid")
    run = doc.get("run")
    if not isinstance(run, dict) or str(run.get("id")) != str(run_id):
        raise ValueError("run.id no coincideix amb l'execució")
    pr = run.get("pr")
    if pr is not None and not _is_int(pr):
        raise ValueError("run.pr no vàlid")

    normalized_cov = None
    if coverage is not None:
        normalized_cov = {}
        for key in COVERAGE_REQUIRED + COVERAGE_OPTIONAL:
            if key in coverage:
                normalized_cov[key] = {"covered": coverage[key]["covered"],
                                       "total": coverage[key]["total"]}
    result = {
        "outcome": doc["outcome"],
        "tests": {k: tests.get(k) for k in TEST_KEYS},
        "duration_seconds": doc.get("duration_seconds"),
        "coverage": normalized_cov,
    }
    if suite == "e2e":
        result["tests"]["flaky"] = tests.get("flaky")
        result["cases"] = normalize_cases(doc.get("cases"))
        result["report_url"] = valid_report_url(doc.get("report_url"))
        result["paired_ref"] = valid_paired_ref(doc.get("paired_ref"))
    return result, pr


def read_json_from_zip(data, wanted):
    """Llegeix només el membre indicat, sense extreure fitxers ni acceptar rutes."""
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        for info in zf.infolist():
            if info.is_dir() or info.filename != wanted:
                continue
            if info.file_size > MAX_JSON_BYTES:
                raise ValueError("JSON massa gran")
            with zf.open(info) as handle:
                raw = handle.read(MAX_JSON_BYTES + 1)
            if len(raw) > MAX_JSON_BYTES:
                raise ValueError("JSON massa gran")
            return parse_json(raw)
    raise ValueError(f"no hi ha {wanted} al zip")


def read_metrics_from_zip(data, suite):
    return read_json_from_zip(data, f"metrics-{suite}.json")


# --------------------------------------------------------------------------
# Fitxers de data/
# --------------------------------------------------------------------------

def dumps(obj):
    return json.dumps(obj, sort_keys=True, indent=2, ensure_ascii=False, allow_nan=False) + "\n"


def load_json(path, default):
    try:
        return parse_json(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def write_if_changed(path, obj, stamp=True):
    """Escriu amb updated_at nou només si el contingut (sense updated_at) canvia."""
    old = load_json(path, None)
    if stamp:
        old_cmp = dict(old) if isinstance(old, dict) else None
        if old_cmp is not None:
            old_cmp.pop("updated_at", None)
        new_cmp = {k: v for k, v in obj.items() if k != "updated_at"}
        if old_cmp == new_cmp:
            return False
        obj = dict(obj)
        obj["updated_at"] = now_iso()
    elif old == obj:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(dumps(obj), encoding="utf-8")
    return True


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_ts(value):
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


# --------------------------------------------------------------------------
# Recollida
# --------------------------------------------------------------------------

def _is_same_repo(run, repo):
    """Les execucions de forks (o sense repositori d'origen) no són de confiança:
    executen codi aliè i podrien pujar mètriques inventades."""
    head = run.get("head_repository")
    name = head.get("full_name") if isinstance(head, dict) else None
    return isinstance(name, str) and name.lower() == repo.lower()


def list_candidate_runs(repo, workflow_file, known, checked, token):
    """Execucions completades recents d'un workflow que encara no s'han processat."""
    candidates = []
    for page in range(1, MAX_PAGES + 1):
        data = api_json(f"/repos/{repo}/actions/workflows/{workflow_file}/runs"
                        f"?status=completed&per_page=100&page={page}", token)
        runs = data.get("workflow_runs", [])
        for run in runs:
            run_id = str(run["id"])
            if not _is_same_repo(run, repo):
                continue
            if run_id in checked:
                continue
            if run_id in known and known[run_id] >= run.get("run_attempt", 1):
                continue
            candidates.append(run)
        if len(runs) < 100 or len(candidates) >= RUNS_TO_EXAMINE:
            break
    return candidates[:RUNS_TO_EXAMINE]


def collect_security(repo, component, run, artifacts, token):
    """Combina els jobs de l'intent actual amb l'informe de dependències."""
    run_id = str(run["id"])
    attempt = run.get("run_attempt", 1)
    jobs = []
    try:
        for page in range(1, MAX_PAGES + 1):
            response = api_json(f"/repos/{repo}/actions/runs/{run_id}/attempts/{attempt}/jobs"
                                f"?per_page=100&page={page}", token)
            batch = response.get("jobs", [])
            jobs.extend(batch)
            if len(batch) < 100:
                break
        checks = security_checks(jobs, component, repo, run_id)
        if not checks:
            return None
        report = None
        candidates = sorted((art for art in artifacts
                             if art.get("name") == f"{component}-dependency-audit" and not art.get("expired")),
                            key=lambda art: (art.get("created_at", ""), art["id"]), reverse=True)
        dependency_job = next((job for job in jobs if job.get("name") == f"{component.capitalize()} dependency security audit"), None)
        for artifact in candidates:
            # Un reintent no pot reutilitzar l'informe d'un intent anterior.
            if not dependency_job or not dependency_job.get("started_at") or not dependency_job.get("completed_at"):
                continue
            if not dependency_job["started_at"] <= artifact.get("created_at", "") <= dependency_job["completed_at"]:
                continue
            try:
                raw = download_zip(f"/repos/{repo}/actions/artifacts/{int(artifact['id'])}/zip", token)
                report = dependency_report(read_json_from_zip(raw, "dependency-audit.json"), component)
                break
            except urllib.error.HTTPError as err:
                if err.code not in (404, 410):
                    raise
                warn(f"{repo} #{run_id}: artefacte de dependències caducat o eliminat")
            except (ValueError, KeyError, zipfile.BadZipFile):
                warn(f"{repo} #{run_id}: informe de dependències no vàlid")
        if "dependencies" in checks:
            checks["dependencies"]["report"] = report
            if report and (report["finding_count"] or not report["complete"]) and checks["dependencies"]["outcome"] == "success":
                checks["dependencies"]["outcome"] = "unknown"
        return {"schema": 1, "checks": checks}
    except urllib.error.HTTPError as err:
        if err.code >= 500 or err.code == 408:
            raise TransientError(f"seguretat: HTTP {err.code}") from err
        if err.code in (401, 403):
            raise
        if err.code in (404, 410):
            warn(f"{repo} #{run_id}: dades de seguretat no disponibles (HTTP {err.code})")
            return None
        raise
    except (urllib.error.URLError, OSError) as err:
        raise TransientError("seguretat: error temporal de xarxa") from err


def collect_run(repo, component, workflow, run, token):
    """Retorna l'entrada de run, o None si no té proves ni controls de seguretat."""
    run_id = str(run["id"])
    arts = api_json(f"/repos/{repo}/actions/runs/{run_id}/artifacts?per_page=100", token)
    suites = {}
    artifact_prs = set()
    for art in arts.get("artifacts", []):
        name = art.get("name", "")
        if not name.startswith("test-metrics-") or art.get("expired"):
            continue
        suite = name[len("test-metrics-"):]
        if suite not in WORKFLOW_SUITES[workflow]:
            warn(f"{repo} #{run_id}: suite desconeguda '{suite}'")
            continue
        try:
            data = download_zip(f"/repos/{repo}/actions/artifacts/{int(art['id'])}/zip", token)
            doc = read_metrics_from_zip(data, suite)
            normalized, pr = validate_metrics(doc, component, suite, run_id)
        except RateLimited:
            raise
        except urllib.error.HTTPError as err:
            if err.code >= 500 or err.code == 408:
                raise TransientError(f"{suite}: HTTP {err.code}") from err
            if err.code in (401, 403):
                raise  # permisos del token: ha de fallar de manera visible
            warn(f"{repo} #{run_id} {suite}: s'ignora (HTTP {err.code})")
            continue
        except (urllib.error.URLError, OSError) as err:  # xarxa, temps d'espera...
            raise TransientError(f"{suite}: {err}") from err
        except (ValueError, KeyError, zipfile.BadZipFile) as err:
            warn(f"{repo} #{run_id} {suite}: s'ignora ({err})")
            continue
        suites[suite] = normalized
        if pr is not None:
            artifact_prs.add(pr)
    security = collect_security(repo, component, run, arts.get("artifacts", []), token) if workflow == "ci" else None
    if not suites and not security:
        return None
    # La PR ve de l'API de GitHub; la de l'artefacte només serveix si l'API no en dona
    # (les execucions de forks ja s'han descartat, així que l'artefacte és de confiança).
    api_prs = [p.get("number") for p in run.get("pull_requests") or [] if isinstance(p, dict)]
    pr_number = api_prs[0] if api_prs else (min(artifact_prs) if artifact_prs else None)
    if api_prs and artifact_prs and artifact_prs != {api_prs[0]}:
        warn(f"{repo} #{run_id}: la PR de l'artefacte {sorted(artifact_prs)} no coincideix amb la de l'API ({api_prs[0]})")
    result = {
        "id": run_id,
        "attempt": run.get("run_attempt", 1),
        "url": run.get("html_url"),
        "event": run.get("event"),
        "ref": run.get("head_branch"),
        "sha": run.get("head_sha"),
        "pr": pr_number,
        "created_at": run.get("created_at"),
        "conclusion": run.get("conclusion"),
        "workflow": workflow,
        "suites": suites,
    }
    if security:
        result["security"] = security
    if workflow == "ci":
        result["security_collected"] = 1
    return result


def _branch(run):
    ref = run.get("ref")
    return ref[len("refs/heads/"):] if isinstance(ref, str) and ref.startswith("refs/heads/") else ref


def prune_cases(runs):
    """Treu el detall de "cases" de les execucions E2E que la pàgina no llegeix.

    La pàgina només mostra els casos de l'última execució E2E de cada branca (o d'una
    execució d'un altre esdeveniment del mateix commit), així que només es conserven
    aquests, amb un màxim de MAX_RUNS_WITH_CASES execucions per fitxer. De les altres
    es mantenen els recomptes, el resultat, la durada, report_url i paired_ref, que
    són els que fan servir les tendències. `runs` ha d'anar de més nova a més antiga."""
    newest_sha = {}
    keep = set()
    for run in runs:
        if run.get("workflow") != "e2e":
            continue
        branch = _branch(run)
        if branch not in newest_sha:
            newest_sha[branch] = run.get("sha")
        if run.get("sha") == newest_sha[branch] and len(keep) < MAX_RUNS_WITH_CASES:
            keep.add(run["id"])
    for run in runs:
        if run.get("workflow") != "e2e" or run["id"] in keep:
            continue
        for suite in (run.get("suites") or {}).values():
            if isinstance(suite, dict):
                suite.pop("cases", None)


def process_component(component, token):
    repo = f"{ORG}/{component}"
    path = DATA_DIR / f"{component}.json"
    doc = load_json(path, None)
    existing = doc.get("runs", []) if isinstance(doc, dict) else []
    state_all = load_json(DATA_DIR / "state.json", {})
    checked = list(state_all.get(component, {}).get("checked", []))
    checked_set = set(checked)

    runs_by_id = {}
    for r in existing:
        if isinstance(r, dict) and "id" in r:
            # els registres antics no tenen "workflow": equivalen a "ci"
            r = dict(r)
            r["workflow"] = r.get("workflow") if r.get("workflow") in WORKFLOWS else "ci"
            runs_by_id[r["id"]] = r
    # Actualitza gradualment execucions ja desades abans d'afegir seguretat.
    # Vint per recollida limita el consum de l'API i evita repetir-les indefinidament.
    refresh = {r["id"] for r in list(runs_by_id.values())
               if r["workflow"] == "ci" and r.get("security_collected") != 1}
    refresh = set(sorted(refresh, key=int, reverse=True)[:20])
    known = {rid: r.get("attempt", 1) for rid, r in runs_by_id.items() if rid not in refresh}
    rate_limited = False
    transient = 0
    try:
        for workflow, workflow_file in WORKFLOWS.items():
            try:
                candidates = list_candidate_runs(repo, workflow_file, known, checked_set, token)
            except RateLimited:
                raise
            except urllib.error.HTTPError as err:
                if err.code == 404:
                    # el workflow encara no existeix al repositori: no hi ha res a recollir
                    warn(f"{repo}: no hi ha el workflow {workflow_file}")
                    continue
                if err.code >= 500 or err.code == 408:
                    warn(f"{repo} {workflow_file}: error temporal, es reintentarà (HTTP {err.code})")
                    transient += 1
                    continue
                raise
            except (urllib.error.URLError, OSError) as err:
                warn(f"{repo} {workflow_file}: error temporal, es reintentarà ({err})")
                transient += 1
                continue
            for run in candidates:
                try:
                    entry = collect_run(repo, component, workflow, run, token)
                except TransientError as err:
                    # no es desa ni es marca com a revisada: es reintentarà a la propera recollida
                    warn(f"{repo} #{run['id']}: error temporal, es reintentarà ({err})")
                    transient += 1
                    continue
                if entry is not None:
                    runs_by_id[entry["id"]] = entry
                    continue
                if str(run["id"]) in refresh:
                    # Els artefactes antics poden haver caducat: conserva les proves
                    # ja publicades, però no hi inventa cap resultat de seguretat.
                    runs_by_id[str(run["id"])]["security_collected"] = 1
                    continue
                created = run.get("created_at")
                try:
                    old_enough = datetime.now(timezone.utc) - parse_ts(created) > GRACE_PERIOD
                except (TypeError, ValueError):
                    old_enough = False
                if old_enough:
                    checked.append(str(run["id"]))
    except RateLimited as err:
        warn(f"{component}: límit de taxa ({err}); es desa el que s'ha recollit")
        rate_limited = True

    # el límit s'aplica per workflow perquè les E2E no expulsin les de CI ni al revés
    runs = []
    for workflow in WORKFLOWS:
        group = sorted((r for r in runs_by_id.values() if r["workflow"] == workflow),
                       key=lambda r: (r["created_at"], int(r["id"])), reverse=True)
        runs.extend(group[:MAX_RUNS_STORED])
    runs.sort(key=lambda r: (r["created_at"], int(r["id"])), reverse=True)
    prune_cases(runs)
    kept = {r["id"] for r in runs}
    checked = [rid for rid in dict.fromkeys(checked) if rid not in kept][-MAX_CHECKED_STORED:]
    return {"component": component, "runs": runs, "checked": checked,
            "rate_limited": rate_limited, "transient": transient}


def write_heartbeat(path):
    """Desa l'instant de l'última recollida completa, però només si l'anterior fa més
    de HEARTBEAT_INTERVAL, per no fer un commit cada 15 minuts."""
    old = load_json(path, {})
    try:
        last = parse_ts(old.get("checked_at")) if isinstance(old, dict) else None
    except (TypeError, ValueError):
        last = None
    if last is not None and datetime.now(timezone.utc) - last < HEARTBEAT_INTERVAL:
        return False
    path.write_text(dumps({"schema": 1, "checked_at": now_iso()}), encoding="utf-8")
    return True


def fetch_prs(component, token):
    repo = f"{ORG}/{component}"
    out = []
    for page in range(1, 4):
        data = api_json(f"/repos/{repo}/pulls?state=open&per_page=100&page={page}", token)
        for pr in data:
            out.append({
                "number": pr["number"],
                "title": pr["title"],
                "url": pr["html_url"],
                "head_ref": pr["head"]["ref"],
                "base_ref": pr["base"]["ref"],
                "author": (pr.get("user") or {}).get("login"),
                "draft": bool(pr.get("draft")),
                "updated_at": pr["updated_at"],
            })
        if len(data) < 100:
            break
    out.sort(key=lambda p: (p["updated_at"], p["number"]), reverse=True)
    return out


def main():
    token = os.environ.get("GH_TOKEN")
    if not token:
        print("error: cal definir GH_TOKEN", file=sys.stderr)
        return 2

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    processed = 0
    complete = True  # cap component amb error, límit de taxa o errors temporals
    state = load_json(DATA_DIR / "state.json", {})
    prs = load_json(DATA_DIR / "prs.json", {})
    prs_new = {c: prs.get(c, []) for c in COMPONENTS}

    for component in COMPONENTS:
        try:
            result = process_component(component, token)
        except RateLimited as err:
            warn(f"{component}: límit de taxa ({err})")
            result = None
        except Exception as err:  # un component no ha d'impedir l'altre
            warn(f"{component}: error ({type(err).__name__}: {err})")
            result = None
        if result is None or result["rate_limited"] or result["transient"]:
            complete = False
        if result is not None:
            processed += 1
            write_if_changed(DATA_DIR / f"{component}.json",
                             {"schema": 1, "component": component, "runs": result["runs"]})
            state[component] = {"checked": result["checked"]}
            if result["rate_limited"]:
                continue
        try:
            prs_new[component] = fetch_prs(component, token)
        except RateLimited as err:
            warn(f"{component}: límit de taxa a les PR ({err})")
            complete = False
        except Exception as err:
            warn(f"{component}: no s'han pogut llegir les PR ({type(err).__name__}: {err})")
            complete = False

    write_if_changed(DATA_DIR / "prs.json", dict(prs_new))
    write_if_changed(DATA_DIR / "state.json", state, stamp=False)
    if complete:
        write_heartbeat(DATA_DIR / "status.json")

    if processed == 0:
        print("error: no s'ha pogut processar cap component", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
