"""Normalitza els resultats de seguretat sense publicar registres ni secrets."""

import re

MAX_FINDINGS = 100
OUTCOMES = {"success", "failure", "cancelled", "skipped"}
SEVERITIES = {"critical", "high", "moderate", "low", "info", "unknown"}


def _text(value, pattern, limit=200):
    if not isinstance(value, str) or not re.fullmatch(pattern, value) or len(value) > limit:
        raise ValueError("camp de l'informe de dependències no vàlid")
    return value


def dependency_report(doc, component):
    """Publica només paquet, versió/rang, identificador i severitat dels avisos."""
    if not isinstance(doc, dict) or doc.get("error"):
        raise ValueError("informe de dependències absent o amb error")
    findings = {}
    complete = True

    def add(package, version, advisory, severity):
        package = _text(package, r"[@A-Za-z0-9_./-]+")
        version = _text(version, r"[A-Za-z0-9._+!*<>=^~| /-]*")
        advisory = _text(advisory, r"(?:CVE-\d{4}-\d+|GHSA-[A-Za-z0-9-]+|PYSEC-\d{4}-\d+|npm-\d+)", 100)
        if not isinstance(severity, str) or severity not in SEVERITIES:
            severity = "unknown"
        findings[(package, version, advisory)] = {
            "package": package, "version": version,
            "advisory": advisory, "severity": severity,
        }

    if component == "backend":
        dependencies = doc.get("dependencies")
        if not isinstance(dependencies, list):
            raise ValueError("no hi ha dependencies a l'informe de pip-audit")
        for package in dependencies:
            if not isinstance(package, dict):
                raise ValueError("dependència no vàlida")
            if package.get("skip_reason"):
                complete = False
                continue
            vulnerabilities = package.get("vulns")
            if not isinstance(vulnerabilities, list):
                raise ValueError("recompte de vulnerabilitats no disponible")
            for vuln in vulnerabilities:
                if not isinstance(vuln, dict):
                    raise ValueError("avís de pip-audit no vàlid")
                add(package.get("name"), package.get("version"), vuln.get("id"), "unknown")
    elif component == "frontend":
        vulnerabilities = doc.get("vulnerabilities")
        if not isinstance(vulnerabilities, dict):
            raise ValueError("no hi ha vulnerabilities a l'informe de npm")
        for name, package in vulnerabilities.items():
            if not isinstance(package, dict) or not isinstance(package.get("via"), list):
                raise ValueError("avís de npm no vàlid")
            for vuln in package["via"]:
                # npm també hi posa noms de paquets transitivament afectats;
                # els avisos corresponents són als objectes de la mateixa llista.
                if isinstance(vuln, str):
                    continue
                if not isinstance(vuln, dict):
                    raise ValueError("avís de npm no vàlid")
                url = vuln.get("url")
                match = re.fullmatch(r"https://github.com/advisories/(GHSA-[A-Za-z0-9-]+)", url) if isinstance(url, str) else None
                source = vuln.get("source")
                if match:
                    advisory = match[1]
                elif isinstance(source, int) and not isinstance(source, bool) and source > 0:
                    advisory = f"npm-{source}"
                else:
                    raise ValueError("identificador de npm no vàlid")
                add(name, vuln.get("range", package.get("range", "")), advisory, vuln.get("severity"))
        if vulnerabilities and not findings:
            complete = False
    else:
        raise ValueError("component desconegut")

    ordered = [findings[key] for key in sorted(findings)]
    return {"finding_count": len(ordered), "findings": ordered[:MAX_FINDINGS],
            "complete": complete, "truncated": len(ordered) > MAX_FINDINGS}


def security_checks(jobs, component, repo, run_id):
    """L'estat ve dels jobs de l'intent actual, mai del text dels logs."""
    label = component.capitalize()
    names = {f"{label} dependency security audit": "dependencies",
             f"{label} secret detection": "secrets",
             "Frontend static security analysis": "sast"}
    checks = {}
    for job in jobs:
        if not isinstance(job, dict):
            continue
        key = names.get(job.get("name"))
        result = job
        if component == "backend" and job.get("name") == "Backend static analysis (Ruff)":
            steps = job.get("steps") if isinstance(job.get("steps"), list) else []
            result = next((step for step in steps if isinstance(step, dict)
                           and step.get("name") == "Run security rules with the existing Ruff installation"), None)
            key = "sast" if result else None
        if not key:
            continue
        job_id = job.get("id")
        url = f"https://github.com/{repo}/actions/runs/{run_id}"
        if isinstance(job_id, int) and not isinstance(job_id, bool) and job_id > 0:
            url += f"/job/{job_id}"
        outcome = result.get("conclusion")
        checks[key] = {"outcome": outcome if outcome in OUTCOMES else "unknown", "url": url}
    return checks
