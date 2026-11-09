"""python3 -m unittest discover -s tests/scripts -p "test_*.py" """

import datetime as dt
import importlib.util
import io
import pathlib
import unittest
from unittest import mock
from contextlib import redirect_stdout, redirect_stderr

_PATH = pathlib.Path(__file__).resolve().parents[2] / "scripts" / "easy-openrouter-smoke.py"
_SPEC = importlib.util.spec_from_file_location("easy_openrouter_smoke", _PATH)
smoke = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(smoke)


class FakeGateway:
    """Answers from a table keyed by (method, path); records every call."""

    def __init__(self, answers):
        self.answers = answers
        self.calls = []

    def call(self, method, path, body=None):
        self.calls.append((method, path, body))
        return self.answers.get((method, path), (404, {"error": {"message": "not found"}}))


class ProbeTableTests(unittest.TestCase):
    def test_every_probe_goes_under_the_openrouter_prefix_easy_uses(self):
        paths = {probe["path"] for probe in smoke.PROBES}
        self.assertEqual(paths, {"/v1/chat/completions", "/v1/embeddings", "/v1/rerank", "/alpha/decisions"})

    def test_model_ids_are_bare_because_easy_moves_provider_suffixes_into_provider_order(self):
        for model in smoke.probed_models():
            self.assertNotIn(":", model, model)

    def test_the_key_gets_each_model_once_including_the_fallback_chain(self):
        models = smoke.probed_models()
        self.assertEqual(len(models), len(set(models)))
        self.assertIn("cloudflare/clef", models)
        self.assertIn("qwen/qwen3-reranker-8b", models)

    def test_the_key_expires_thirty_minutes_after_creation(self):
        now = dt.datetime(2026, 11, 9, 12, 0, tzinfo=dt.timezone.utc)
        self.assertEqual(smoke.expiry(now), "2026-11-09T12:30:00Z")


class ShapeTests(unittest.TestCase):
    def test_each_kind_accepts_the_answer_easy_reads(self):
        self.assertIsNone(smoke.shape_problem("chat", {"choices": [{"message": {"content": "ok"}}]}))
        self.assertIsNone(smoke.shape_problem("embeddings", {"data": [{"embedding": [0.1, 0.2]}]}))
        self.assertIsNone(smoke.shape_problem("rerank", {"results": [{"index": 0, "relevance_score": 0.9}]}))
        self.assertIsNone(smoke.shape_problem(
            "decisions", {"answers": {"verdict": {"type": "choice", "choice": "customer_claim"}}}))

    def test_an_empty_or_foreign_answer_is_a_problem(self):
        self.assertIsNotNone(smoke.shape_problem("chat", {"choices": []}))
        self.assertIsNotNone(smoke.shape_problem("embeddings", {"data": [{"embedding": []}]}))
        self.assertIsNotNone(smoke.shape_problem("rerank", {"error": {"message": "x"}}))
        self.assertIsNotNone(smoke.shape_problem("decisions", {"answers": {"verdict": {"choice": "maybe"}}}))
        self.assertIsNotNone(smoke.shape_problem("chat", "data: [DONE]"))


class TenantTests(unittest.TestCase):
    def test_the_slug_resolves_to_the_id_the_tenant_header_needs(self):
        tenants = {"tenants": [{"id": "t-1", "slug": "other"}, {"id": "t-2", "slug": "easy"}]}
        self.assertEqual(smoke.find_tenant(tenants, "easy"), "t-2")
        self.assertEqual(smoke.find_tenant(tenants, "t-1"), "t-1")
        self.assertIsNone(smoke.find_tenant(tenants, "missing"))


class CleanupTests(unittest.TestCase):
    def test_an_unused_key_is_deleted_after_revocation(self):
        gateway = FakeGateway({
            ("POST", "/admin/api/keys/k/revoke"): (204, None),
            ("DELETE", "/admin/api/keys/k"): (204, None),
        })
        outcome, failed = smoke.remove_key(gateway, "k", "sk-33pol-abc")
        self.assertEqual(outcome, "revoked and deleted")
        self.assertEqual(failed, [])
        self.assertEqual(gateway.calls[1][2], {"confirmKeyPrefix": "sk-33pol-abc"})

    def test_a_used_key_is_archived_since_the_gateway_will_not_delete_it(self):
        gateway = FakeGateway({
            ("POST", "/admin/api/keys/k/revoke"): (204, None),
            ("DELETE", "/admin/api/keys/k"): (409, {"message": "has usage"}),
            ("POST", "/admin/api/keys/k/archive"): (204, None),
        })
        outcome, failed = smoke.remove_key(gateway, "k", "p")
        self.assertTrue(outcome.startswith("revoked and archived"))
        self.assertEqual(failed, [])

    def test_a_failed_revocation_stops_and_is_reported(self):
        gateway = FakeGateway({("POST", "/admin/api/keys/k/revoke"): (500, {"message": "boom"})})
        outcome, failed = smoke.remove_key(gateway, "k", "p")
        self.assertEqual(outcome, "left active")
        self.assertEqual(len(failed), 1)
        self.assertEqual(len(gateway.calls), 1)


class MainTests(unittest.TestCase):
    def test_without_apply_nothing_is_sent_and_no_admin_key_is_needed(self):
        out = io.StringIO()
        with redirect_stdout(out):
            code = smoke.main(["--gateway", "http://127.0.0.1:1"])
        self.assertEqual(code, 0)
        self.assertIn("nothing was sent", out.getvalue())

    def test_the_key_is_removed_even_when_a_probe_step_fails_and_the_secret_is_never_printed(self):
        secret = "sk-33pol-SECRETVALUE"
        removed = []

        original = (smoke.Gateway, smoke.tenant_id, smoke.create_key, smoke.open_key, smoke.remove_key)
        try:
            smoke.Gateway = lambda *a, **k: FakeGateway({})
            smoke.tenant_id = lambda admin, wanted: "t-2"
            smoke.create_key = lambda admin: ("k", secret, "sk-33pol-SEC")

            def failing_open(admin, key_id):
                raise SystemExit("PUT grants answered 400")

            smoke.open_key = failing_open
            smoke.remove_key = lambda admin, key_id, prefix: (removed.append(key_id) or ("revoked and deleted", []))

            out, err = io.StringIO(), io.StringIO()
            with redirect_stdout(out), redirect_stderr(err), self.assertRaises(SystemExit),                     mock.patch.dict("os.environ", {"POL33_ADMIN_KEY": "admin"}):
                smoke.main(["--gateway", "http://gw", "--apply"])
        finally:
            smoke.Gateway, smoke.tenant_id, smoke.create_key, smoke.open_key, smoke.remove_key = original

        self.assertEqual(removed, ["k"])
        self.assertNotIn(secret, out.getvalue() + err.getvalue())


if __name__ == "__main__":
    unittest.main()
