"""python3 -m unittest discover -s tests/scripts -p "test_*.py" """

import importlib.util
import pathlib
import unittest

_PATH = pathlib.Path(__file__).resolve().parents[2] / "scripts" / "easy-openrouter-onboarding.py"
_SPEC = importlib.util.spec_from_file_location("easy_openrouter_onboarding", _PATH)
onboard = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(onboard)

REFERENCE = {
    "model": {
        "id": "google/gemini-3.8-flash",
        "url": "https://openrouter.ai/api",
        "upstreamAuth": {"type": "bearer", "envVar": "OPENROUTER_API_KEY", "secretRef": ""},
    },
    "provider": "openrouter",
}


def spec(model_id):
    return next(m for m in onboard.NEW_MODELS if m["id"] == model_id)


class ModelRequestTests(unittest.TestCase):
    def test_a_new_model_takes_the_reference_credential_and_the_catalogue_price(self):
        reference = onboard.find_reference([REFERENCE])
        body, warnings = onboard.model_request(
            spec("qwen/qwen3.8-27b"),
            reference,
            {"id": "qwen/qwen3.8-27b", "contextLength": 262144,
             "inputPricePerMillionTokens": 0.1, "outputPricePerMillionTokens": 0.4})

        self.assertEqual(body["model"]["upstreamAuth"], {"type": "bearer", "envVar": "OPENROUTER_API_KEY"})
        self.assertEqual(body["model"]["url"], "https://openrouter.ai/api")
        self.assertEqual(body["model"]["provider"], "openrouter")
        self.assertEqual(body["model"]["maxContextLength"], 262144)
        self.assertEqual(body["pricing"], {"inputPricePerMillionTokens": 0.1, "outputPricePerMillionTokens": 0.4})
        self.assertEqual(warnings, [])

    def test_a_reranker_without_a_per_request_price_is_flagged(self):
        body, warnings = onboard.model_request(
            spec("cohere/rerank-4-pro"), REFERENCE["model"],
            {"id": "cohere/rerank-4-pro", "inputPricePerMillionTokens": 0, "outputPricePerMillionTokens": 0})

        self.assertEqual(body["model"]["modelType"], "rerank")
        self.assertTrue(any("per request" in w for w in warnings))

    def test_a_model_missing_from_the_catalogue_is_registered_unpriced_and_flagged(self):
        body, warnings = onboard.model_request(spec("cloudflare/clef"), REFERENCE["model"], None)

        self.assertNotIn("pricing", body)
        self.assertTrue(any("not in OpenRouter's catalogue" in w for w in warnings))

    def test_no_reference_model_stops_the_plan(self):
        with self.assertRaises(ValueError):
            onboard.find_reference([{"model": {"id": "clef"}}])


class PlanKeysTests(unittest.TestCase):
    def test_a_closed_key_is_opened_and_its_list_keeps_what_it_had(self):
        keys = [{"id": "k1", "label": "easy-stage"}]
        access = {"k1": {"providers": [{"provider": "openrouter", "open": False}]}}
        grants = {"k1": {"modelIds": ["easy-Qwen3.8-27B", "google/gemini-3.8-flash"],
                         "patterns": ["easy-*"], "deniedModelIds": []}}

        rows, _ = onboard.plan_keys(keys, access, grants)

        requests = rows[0]["requests"]
        self.assertEqual(requests[0], ("PUT", "/admin/api/keys/k1/provider-access/openrouter", {"open": True}))
        method, path, body = requests[1]
        self.assertEqual(path, "/admin/api/keys/k1/model-grants")
        self.assertEqual(body["modelIds"][:2], ["easy-Qwen3.8-27B", "google/gemini-3.8-flash"])
        self.assertEqual(set(body["modelIds"]), {"easy-Qwen3.8-27B", *onboard.ALL_MODELS})
        self.assertEqual(body["patterns"], ["easy-*"])

    def test_a_key_already_done_sends_nothing(self):
        keys = [{"id": "k1", "label": "easy-prod-main"}]
        access = {"k1": {"providers": [{"provider": "openrouter", "open": True}]}}
        grants = {"k1": {"modelIds": list(onboard.ALL_MODELS)}}

        rows, _ = onboard.plan_keys(keys, access, grants)

        self.assertEqual(rows[0]["requests"], [])
        self.assertEqual(rows[0]["action"], "keep: already done")

    def test_other_and_revoked_keys_are_left_alone_and_missing_keys_noted(self):
        keys = [{"id": "k1", "label": "someone-else"},
                {"id": "k2", "label": "easy-bench", "revokedAt": "2026-10-01T00:00:00Z"}]

        rows, notes = onboard.plan_keys(keys, {}, {})

        self.assertTrue(all(not row["requests"] for row in rows))
        self.assertTrue(any("easy-stage" in note for note in notes))


class TenantListTests(unittest.TestCase):
    def test_a_tenant_without_its_own_list_is_not_touched(self):
        self.assertIsNone(onboard.tenant_list_request({"modelIds": [], "usesDefaultAccess": True}))

    def test_a_tenant_list_gets_the_models_added(self):
        method, path, body = onboard.tenant_list_request({"modelIds": ["clef"], "usesDefaultAccess": False})

        self.assertEqual(path, "/admin/api/tenant/model-grants")
        self.assertEqual(body["modelIds"][0], "clef")
        self.assertEqual(len(body["modelIds"]), 1 + len(onboard.ALL_MODELS))


class UsageOfTests(unittest.TestCase):
    def test_streamed_usage_is_read_from_the_last_usage_frame(self):
        stream = 'data: {"choices":[]}\n\ndata: {"usage":{"cost":0.001,"prompt_tokens_details":{"cached_tokens":0}}}\n\ndata: [DONE]\n'
        self.assertEqual(onboard.usage_of(stream)["cost"], 0.001)


if __name__ == "__main__":
    unittest.main()
