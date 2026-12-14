"""Proves de normalització i recollida de seguretat sense xarxa ni credencials."""

import io
import json
import sys
import unittest
import urllib.error
import zipfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import collect
from security_report import dependency_report, security_checks


def archive(doc, name="dependency-audit.json"):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as output:
        output.writestr(name, json.dumps(doc))
    return buffer.getvalue()


def job(name="Frontend dependency security audit", **overrides):
    return {"id": 9, "name": name, "conclusion": "success",
            "started_at": "2026-12-14T10:00:00Z", "completed_at": "2026-12-14T10:10:00Z", **overrides}


class DependencyReportTest(unittest.TestCase):
    def test_pip_deduplicates_advisories_and_drops_descriptions(self):
        vuln = {"id": "CVE-2026-1234", "description": "DO_NOT_PUBLISH"}
        report = dependency_report({"dependencies": [
            {"name": "example", "version": "1.0", "vulns": [vuln, vuln]}]}, "backend")
        self.assertEqual(report["finding_count"], 1)
        self.assertEqual(report["findings"][0]["severity"], "unknown")
        self.assertNotIn("DO_NOT_PUBLISH", json.dumps(report))

    def test_clean_and_incomplete_reports_are_distinct(self):
        self.assertTrue(dependency_report({"dependencies": []}, "backend")["complete"])
        skipped = dependency_report({"dependencies": [{"skip_reason": "not available"}]}, "backend")
        self.assertFalse(skipped["complete"])
        self.assertEqual(skipped["finding_count"], 0)
        self.assertEqual(dependency_report({"vulnerabilities": {}}, "frontend")["findings"], [])

    def test_npm_keeps_identifiers_and_severity_without_arbitrary_urls(self):
        report = dependency_report({"vulnerabilities": {"example": {"range": "<2.0", "via": [
            "transitive-package", {"url": "https://github.com/advisories/GHSA-abcd-efgh-ijkl",
                                   "severity": "high", "range": "<2.0", "title": "DO_NOT_PUBLISH"},
            {"source": 1234, "url": "https://untrusted.invalid/private", "severity": "low"}]}}}, "frontend")
        self.assertEqual(report["finding_count"], 2)
        self.assertEqual({v["severity"] for v in report["findings"]}, {"low", "high"})
        self.assertNotIn("untrusted", json.dumps(report))
        self.assertNotIn("DO_NOT_PUBLISH", json.dumps(report))

    def test_malformed_reports_are_not_reported_as_clean(self):
        for component, doc in (("backend", {}), ("backend", {"dependencies": [{}]}),
                               ("frontend", {"error": {"code": "network"}}),
                               ("frontend", {"vulnerabilities": {"example": {"via": [None]}}})):
            with self.subTest(component=component, doc=doc), self.assertRaises(ValueError):
                dependency_report(doc, component)

    def test_markup_in_public_fields_is_rejected(self):
        with self.assertRaises(ValueError):
            dependency_report({"dependencies": [{"name": "<script>", "version": "1.0",
                               "vulns": [{"id": "CVE-2026-1234"}]}]}, "backend")

    def test_long_reports_are_bounded_without_losing_the_total(self):
        report = dependency_report({"dependencies": [{"name": "example", "version": "1.0",
            "vulns": [{"id": f"CVE-2026-{index + 1000}"} for index in range(120)]}]}, "backend")
        self.assertEqual(report["finding_count"], 120)
        self.assertEqual(len(report["findings"]), 100)
        self.assertTrue(report["truncated"])


class SecurityChecksTest(unittest.TestCase):
    def test_ruff_uses_the_security_step_instead_of_the_entire_lint_job(self):
        checks = security_checks([job("Backend static analysis (Ruff)", conclusion="failure", steps=[
            {"name": "Run security rules with the existing Ruff installation", "conclusion": "skipped"}])],
            "backend", "UB-ES-F4-2026/backend", "42")
        self.assertEqual(checks["sast"]["outcome"], "skipped")
        self.assertTrue(checks["sast"]["url"].endswith("/actions/runs/42/job/9"))

    def test_old_lint_jobs_are_not_mistaken_for_security_scans(self):
        self.assertEqual(security_checks([job("Backend static analysis (Ruff)")], "backend", "repo", "42"), {})

    def test_job_links_are_constructed_and_logs_are_never_published(self):
        result = security_checks([job("Frontend secret detection", conclusion="failure",
            html_url="javascript:DO_NOT_PUBLISH", logs="DO_NOT_PUBLISH", secret="DO_NOT_PUBLISH")],
            "frontend", "UB-ES-F4-2026/frontend", "42")
        self.assertNotIn("DO_NOT_PUBLISH", json.dumps(result))
        self.assertEqual(result["secrets"]["outcome"], "failure")


class SecurityCollectionTest(unittest.TestCase):
    repo = "UB-ES-F4-2026/frontend"
    run_data = {"id": 42, "run_attempt": 3}
    artifact = {"id": 7, "name": "frontend-dependency-audit", "created_at": "2026-12-14T10:05:00Z"}

    def test_collects_the_current_attempt_and_its_dependency_report(self):
        with patch.object(collect, "api_json", return_value={"jobs": [job() ]}) as api, \
             patch.object(collect, "download_zip", return_value=archive({"vulnerabilities": {}})):
            result = collect.collect_security(self.repo, "frontend", self.run_data, [self.artifact], "unused")
        self.assertIn("/attempts/3/jobs", api.call_args.args[0])
        self.assertEqual(result["checks"]["dependencies"]["report"]["finding_count"], 0)

    def test_does_not_reuse_an_artifact_from_an_older_attempt(self):
        old = {**self.artifact, "created_at": "2026-12-13T10:05:00Z"}
        with patch.object(collect, "api_json", return_value={"jobs": [job()]}), \
             patch.object(collect, "download_zip") as download:
            result = collect.collect_security(self.repo, "frontend", self.run_data, [old], "unused")
        download.assert_not_called()
        self.assertIsNone(result["checks"]["dependencies"]["report"])

    def test_partial_reports_cannot_produce_a_green_dependency_result(self):
        backend_job = job("Backend dependency security audit")
        artifact = {**self.artifact, "name": "backend-dependency-audit"}
        with patch.object(collect, "api_json", return_value={"jobs": [backend_job]}), \
             patch.object(collect, "download_zip", return_value=archive({"dependencies": [{"skip_reason": "unavailable"}]})):
            result = collect.collect_security("UB-ES-F4-2026/backend", "backend", self.run_data, [artifact], "unused")
        self.assertEqual(result["checks"]["dependencies"]["outcome"], "unknown")
        self.assertFalse(result["checks"]["dependencies"]["report"]["complete"])

    def test_invalid_artifact_preserves_job_failure_and_no_clean_report(self):
        with patch.object(collect, "api_json", return_value={"jobs": [job(conclusion="failure")]}), \
             patch.object(collect, "download_zip", return_value=archive({"error": "network"})):
            result = collect.collect_security(self.repo, "frontend", self.run_data, [self.artifact], "unused")
        self.assertEqual(result["checks"]["dependencies"]["outcome"], "failure")
        self.assertIsNone(result["checks"]["dependencies"]["report"])

    def test_removed_artifact_does_not_hide_the_job_result(self):
        with patch.object(collect, "api_json", return_value={"jobs": [job(conclusion="failure")]}), \
             patch.object(collect, "download_zip", side_effect=urllib.error.HTTPError("url", 410, "gone", {}, None)):
            result = collect.collect_security(self.repo, "frontend", self.run_data, [self.artifact], "unused")
        self.assertEqual(result["checks"]["dependencies"]["outcome"], "failure")
        self.assertIsNone(result["checks"]["dependencies"]["report"])

    def test_job_pagination_keeps_security_jobs_after_the_first_page(self):
        with patch.object(collect, "api_json", side_effect=[
                {"jobs": [job("Unrelated job")] * 100}, {"jobs": [job()]}]) as api:
            result = collect.collect_security(self.repo, "frontend", self.run_data, [], "unused")
        self.assertEqual(api.call_count, 2)
        self.assertIn("dependencies", result["checks"])

    def test_existing_test_metrics_are_preserved(self):
        metric = {"schema": 1, "component": "frontend", "suite": "unit", "outcome": "success",
                  "tests": {"total": 2, "passed": 2}, "run": {"id": "42"}}
        with patch.object(collect, "api_json", side_effect=[{"artifacts": [
                {"id": 8, "name": "test-metrics-unit"}]}, {"jobs": []}]), \
             patch.object(collect, "download_zip", return_value=archive(metric, "metrics-unit.json")):
            result = collect.collect_run(self.repo, "frontend", "ci", self.run_data, "unused")
        self.assertEqual(result["suites"]["unit"]["tests"]["passed"], 2)
        self.assertNotIn("security", result)
        self.assertEqual(result["security_collected"], 1)

    def test_expired_backfill_preserves_previously_collected_tests(self):
        existing = {"id": "42", "attempt": 1, "workflow": "ci", "created_at": "2026-12-14T10:00:00Z",
                    "suites": {"unit": {"outcome": "success", "tests": {"passed": 2}}}}
        with patch.object(collect, "load_json", side_effect=[{"runs": [existing]}, {}]), \
             patch.object(collect, "list_candidate_runs", side_effect=[[self.run_data], []]), \
             patch.object(collect, "collect_run", return_value=None):
            result = collect.process_component("frontend", "unused")
        self.assertEqual(result["runs"][0]["suites"], existing["suites"])
        self.assertEqual(result["runs"][0]["security_collected"], 1)

    def test_security_only_runs_are_kept_without_inventing_test_metrics(self):
        with patch.object(collect, "api_json", side_effect=[{"artifacts": []}, {"jobs": [job()]}]):
            result = collect.collect_run(self.repo, "frontend", "ci", self.run_data, "unused")
        self.assertEqual(result["suites"], {})
        self.assertIn("dependencies", result["security"]["checks"])

    def test_e2e_does_not_fetch_security_jobs(self):
        with patch.object(collect, "api_json", return_value={"artifacts": []}) as api:
            self.assertIsNone(collect.collect_run(self.repo, "frontend", "e2e", self.run_data, "unused"))
        self.assertEqual(api.call_count, 1)

    def test_network_errors_are_retried_and_permission_errors_are_visible(self):
        for code, expected in ((503, collect.TransientError), (403, urllib.error.HTTPError)):
            with self.subTest(code=code), patch.object(collect, "api_json", side_effect=
                    urllib.error.HTTPError("https://api.github.com", code, "error", {}, None)):
                with self.assertRaises(expected):
                    collect.collect_security(self.repo, "frontend", self.run_data, [], "unused")

    def test_zip_reader_rejects_paths_and_nonfinite_json(self):
        with self.assertRaises(ValueError):
            collect.read_json_from_zip(archive({}, "../dependency-audit.json"), "dependency-audit.json")
        with self.assertRaises(ValueError):
            collect.read_json_from_zip(archive({"number": float("nan")}), "dependency-audit.json")


if __name__ == "__main__":
    unittest.main()
