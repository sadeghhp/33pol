"""python3 -m unittest discover -s tests/scripts -p "test_*.py" """

import importlib.util
import json
import pathlib
import unittest

_PATH = pathlib.Path(__file__).resolve().parents[2] / "scripts" / "gateway-probe.py"
_SPEC = importlib.util.spec_from_file_location("gateway_probe", _PATH)
probe = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(probe)


class FakeGateway:
    """Answers from a table of path -> (status, body); a missing path is an unreachable gateway."""

    def __init__(self, answers):
        self.answers = answers
        self.sent = []

    def call(self, method, path, payload=None):
        self.sent.append((method, path, payload))
        answer = self.answers.get(path)
        if callable(answer):
            answer = answer(payload)
        if answer is None:
            return None, None
        status, body = answer
        return status, body if isinstance(body, bytes) else json.dumps(body).encode()

    def list_models(self):
        return probe.Gateway.list_models(self)


CHAT_OK = {"choices": [{"message": {"role": "assistant", "content": None,
                                    "tool_calls": [{"function": {"name": "get_weather"}}]}}]}
EMBED_OK = {"data": [{"embedding": [0.1, 0.2]}]}


class RequestShapeTests(unittest.TestCase):
    def test_a_chat_probe_carries_a_strict_tool_with_a_closed_schema(self):
        body = probe.build_request("qwen3", probe.CHAT)

        function = body["tools"][0]["function"]
        self.assertIs(function["strict"], True)
        self.assertIs(function["parameters"]["additionalProperties"], False)
        self.assertEqual(function["parameters"]["required"], ["city"])
        self.assertLessEqual(body["max_tokens"], 32)
        self.assertIs(body["stream"], False)

    def test_embedding_and_rerank_models_get_their_own_request(self):
        self.assertEqual(probe.build_request("bge-m3", probe.EMBEDDINGS), {"model": "bge-m3", "input": "gateway probe"})
        self.assertIn("documents", probe.build_request("bge-reranker", probe.RERANK))

    def test_an_ocr_model_is_sent_a_small_image_and_no_tools(self):
        body = probe.build_request("deepseek-ocr-2", probe.OCR)

        image, text = body["messages"][0]["content"]
        self.assertEqual(image["type"], "image_url")
        self.assertTrue(image["image_url"]["url"].startswith("data:image/png;base64,"))
        self.assertLess(len(image["image_url"]["url"]), 400)
        self.assertEqual(text["type"], "text")
        self.assertNotIn("tools", body)
        self.assertLessEqual(body["max_tokens"], 32)
        self.assertEqual(probe.PATHS[probe.OCR], "/v1/chat/completions")

    def test_the_probe_image_is_a_png_a_decoder_accepts(self):
        import base64
        import struct
        import zlib

        raw = base64.b64decode(probe.PROBE_IMAGE.split(",", 1)[1])
        self.assertEqual(raw[:8], b"\x89PNG\r\n\x1a\n")
        width, height = struct.unpack(">II", raw[16:24])
        self.assertEqual((width, height), (64, 64))
        length = struct.unpack(">I", raw[33:37])[0]
        self.assertEqual(raw[37:41], b"IDAT")
        pixels = zlib.decompress(raw[41:41 + length])
        self.assertEqual(len(pixels), height * (1 + width * 3))
        self.assertEqual(struct.unpack(">I", raw[41 + length:45 + length])[0], zlib.crc32(raw[37:41 + length]))

    def test_an_ocr_answer_with_no_text_in_it_is_still_an_answer(self):
        body = json.dumps({"choices": [{"message": {"role": "assistant", "content": ""}}]}).encode()

        self.assertEqual(probe.classify(probe.OCR, 200, body), probe.OK)
        self.assertEqual(probe.classify(probe.OCR, 500, b"{}"), probe.HTTP_ERROR)

    def test_the_kind_is_guessed_from_the_id(self):
        self.assertEqual(probe.guess_kind("deepseek-ocr-2"), probe.OCR)
        self.assertEqual(probe.guess_kind("unlimited-ocr"), probe.OCR)
        self.assertEqual(probe.guess_kind("BAAI/bge-reranker-v2-m3"), probe.RERANK)
        self.assertEqual(probe.guess_kind("BAAI/bge-m3"), probe.EMBEDDINGS)
        self.assertEqual(probe.guess_kind("text-embedding-3-small"), probe.EMBEDDINGS)
        self.assertEqual(probe.guess_kind("multilingual-e5-large"), probe.EMBEDDINGS)
        self.assertEqual(probe.guess_kind("Qwen3-32B"), probe.CHAT)

    def test_a_kind_override_must_name_a_known_kind(self):
        self.assertEqual(probe.parse_kinds(["org/model=rerank"]), {"org/model": "rerank"})
        with self.assertRaises(ValueError):
            probe.parse_kinds(["model=vision"])
        with self.assertRaises(ValueError):
            probe.parse_kinds(["chat"])


class ClassifyTests(unittest.TestCase):
    def test_a_tool_call_and_plain_text_are_both_an_answer(self):
        text = {"choices": [{"message": {"role": "assistant", "content": "Sunny."}}]}

        self.assertEqual(probe.classify(probe.CHAT, 200, json.dumps(CHAT_OK).encode()), probe.OK)
        self.assertEqual(probe.classify(probe.CHAT, 200, json.dumps(text).encode()), probe.OK)

    def test_reasoning_cut_off_before_any_text_is_an_answer(self):
        # What Qwen3.8-27B answers: finish_reason "length", every other field null.
        for field in ("reasoning", "reasoning_content"):
            body = {"choices": [{"finish_reason": "length",
                                 "message": {"role": "assistant", "content": None, "tool_calls": None,
                                             field: "The user is asking for the weather"}}]}

            self.assertEqual(probe.classify(probe.CHAT, 200, json.dumps(body).encode()), probe.OK)

    def test_a_message_with_nothing_in_it_is_a_failure(self):
        body = {"choices": [{"message": {"role": "assistant", "content": None, "reasoning": None}}]}

        self.assertEqual(probe.classify(probe.CHAT, 200, json.dumps(body).encode()), probe.BAD_BODY)

    def test_the_failure_this_exists_for_is_a_failure(self):
        # What the backend answered to every strict-tool request for five days.
        self.assertEqual(probe.classify(probe.CHAT, 500, b'{"error":"Internal Server Error"}'), probe.HTTP_ERROR)

    def test_a_200_with_the_wrong_shape_is_a_failure(self):
        self.assertEqual(probe.classify(probe.CHAT, 200, b'{"choices":[]}'), probe.BAD_BODY)
        self.assertEqual(probe.classify(probe.CHAT, 200, b"<html>gateway timeout</html>"), probe.BAD_BODY)
        self.assertEqual(probe.classify(probe.EMBEDDINGS, 200, b'{"data":[{"embedding":[]}]}'), probe.BAD_BODY)
        self.assertEqual(probe.classify(probe.EMBEDDINGS, 200, json.dumps(EMBED_OK).encode()), probe.OK)
        self.assertEqual(probe.classify(probe.RERANK, 200, b'{"results":[{"index":0,"relevance_score":0.9}]}'), probe.OK)

    def test_a_429_is_the_probes_own_key_and_not_a_failure(self):
        result = probe.Result("m", probe.CHAT, probe.classify(probe.CHAT, 429, b"{}"), 429, 0.1)

        self.assertEqual(result.outcome, probe.RATE_LIMITED)
        self.assertFalse(result.failed)

    def test_no_answer_is_unreachable(self):
        self.assertEqual(probe.classify(probe.CHAT, None, None), probe.UNREACHABLE)


class RoundTests(unittest.TestCase):
    def test_every_listed_model_is_probed_with_the_request_for_its_kind(self):
        gateway = FakeGateway({
            "/v1/models": (200, {"data": [{"id": "qwen3"}, {"id": "bge-m3"}]}),
            "/v1/chat/completions": (200, CHAT_OK),
            "/v1/embeddings": (200, EMBED_OK),
        })

        last = probe.run_round(gateway, None, {})

        self.assertTrue(last.listed)
        self.assertEqual([(r.model, r.kind, r.outcome) for r in last.results],
                         [("bge-m3", "embeddings", "ok"), ("qwen3", "chat", "ok")])
        self.assertFalse(last.gateway_unreachable)

    def test_one_model_failing_does_not_make_the_gateway_unreachable(self):
        gateway = FakeGateway({
            "/v1/models": (200, {"data": [{"id": "qwen3"}, {"id": "deepseek"}]}),
            "/v1/chat/completions": lambda body: (500, {}) if body["model"] == "deepseek" else (200, CHAT_OK),
        })

        last = probe.run_round(gateway, None, {})

        self.assertEqual({r.model: r.failed for r in last.results}, {"qwen3": False, "deepseek": True})
        self.assertFalse(last.gateway_unreachable)

    def test_a_listing_that_fails_is_the_gateway_being_unreachable(self):
        last = probe.run_round(FakeGateway({}), None, {})

        self.assertFalse(last.listed)
        self.assertEqual(last.results, [])
        self.assertTrue(last.gateway_unreachable)

    def test_named_models_are_probed_when_the_listing_fails_and_an_override_wins_over_the_guess(self):
        gateway = FakeGateway({"/v1/rerank": (200, {"results": [{"index": 0}]})})

        last = probe.run_round(gateway, ["custom"], {"custom": probe.RERANK})

        self.assertEqual([path for _, path, _ in gateway.sent], ["/v1/models", "/v1/rerank"])
        self.assertEqual(last.results[0].outcome, probe.OK)
        self.assertTrue(last.listed)

    def test_a_named_model_the_gateway_does_not_list_is_skipped_not_sent(self):
        # gpu1 2026-11-16: PROBE_MODELS still named two stopped models, and each 404 a minute was
        # a line in the gateway's error log and a GatewayProbeFailing alert.
        gateway = FakeGateway({
            "/v1/models": (200, {"data": [{"id": "qwen3"}]}),
            "/v1/chat/completions": (200, CHAT_OK),
        })

        last = probe.run_round(gateway, ["qwen3", "stopped-model"], {})

        sent = [payload["model"] for _, path, payload in gateway.sent if path == "/v1/chat/completions"]
        self.assertEqual(sent, ["qwen3"])
        outcomes = {r.model: r.outcome for r in last.results}
        self.assertEqual(outcomes, {"qwen3": probe.OK, "stopped-model": probe.NOT_LISTED})
        self.assertFalse(any(r.failed for r in last.results))
        self.assertFalse(last.gateway_unreachable)

    def test_only_skipped_models_is_not_the_gateway_being_unreachable(self):
        gateway = FakeGateway({"/v1/models": (200, {"data": []})})

        last = probe.run_round(gateway, ["stopped-model"], {})

        self.assertFalse(last.gateway_unreachable)


class MetricsTests(unittest.TestCase):
    def test_the_last_round_is_rendered_per_model(self):
        last = probe.Round(True, [
            probe.Result("qwen3", probe.CHAT, probe.OK, 200, 1.25),
            probe.Result("deepseek", probe.CHAT, probe.HTTP_ERROR, 500, 0.5),
            probe.Result("bge-m3", probe.EMBEDDINGS, probe.RATE_LIMITED, 429, 0.01),
        ], finished_at=1_760_000_000)

        text = probe.render_metrics(last, "gpu1")

        self.assertIn('gateway_probe_success{model="qwen3",kind="chat",origin="gpu1"} 1', text)
        self.assertIn('gateway_probe_success{model="deepseek",kind="chat",origin="gpu1"} 0', text)
        self.assertIn('gateway_probe_http_status{model="deepseek",kind="chat",origin="gpu1"} 500', text)
        self.assertIn('gateway_probe_success{model="bge-m3",kind="embeddings",origin="gpu1"} 1', text)
        self.assertIn('gateway_probe_rate_limited{model="bge-m3",kind="embeddings",origin="gpu1"} 1', text)
        self.assertIn('gateway_probe_duration_seconds{model="qwen3",kind="chat",origin="gpu1"} 1.250', text)
        self.assertIn('gateway_probe_models_listed{origin="gpu1"} 1', text)
        self.assertIn('gateway_probe_last_round_timestamp_seconds{origin="gpu1"} 1760000000', text)

    def test_a_skipped_model_has_no_success_series_and_listed_zero(self):
        last = probe.Round(True, [
            probe.Result("qwen3", probe.CHAT, probe.OK, 200, 1.0),
            probe.Result("stopped-model", probe.CHAT, probe.NOT_LISTED, None, 0.0),
        ], finished_at=0)

        text = probe.render_metrics(last, "gpu1")

        self.assertNotIn('gateway_probe_success{model="stopped-model"', text)
        self.assertNotIn('gateway_probe_http_status{model="stopped-model"', text)
        self.assertIn('gateway_probe_listed{model="stopped-model",kind="chat",origin="gpu1"} 0', text)
        self.assertIn('gateway_probe_listed{model="qwen3",kind="chat",origin="gpu1"} 1', text)

    def test_before_the_first_round_there_are_no_model_series(self):
        text = probe.render_metrics(None, "gpu1")

        self.assertNotIn("gateway_probe_success{", text)
        self.assertIn('gateway_probe_last_round_timestamp_seconds{origin="gpu1"} 0', text)

    def test_label_values_are_escaped(self):
        last = probe.Round(True, [probe.Result('a"b\\c', probe.CHAT, probe.OK, 200, 0)], 0)

        self.assertIn('model="a\\"b\\\\c"', probe.render_metrics(last, "x"))


class NotifierTests(unittest.TestCase):
    def setUp(self):
        self.posted = []
        self.notifier = probe.Notifier("http://hook", after=3, origin="gpu2", post=self.posted.append)
        self.down = probe.Round(False, [], 0)
        self.up = probe.Round(True, [probe.Result("m", probe.CHAT, probe.OK, 200, 0)], 0)

    def test_it_posts_once_after_enough_failed_rounds_and_once_on_recovery(self):
        for _ in range(5):
            self.notifier.observe(self.down, "https://gw")
        self.assertEqual(len(self.posted), 1)
        self.assertIn("failed every probe from gpu2 for 3 rounds", self.posted[0])

        self.notifier.observe(self.up, "https://gw")
        self.notifier.observe(self.up, "https://gw")
        self.assertEqual(len(self.posted), 2)
        self.assertIn("answers probes from gpu2 again", self.posted[1])

    def test_a_short_blip_posts_nothing(self):
        self.notifier.observe(self.down, "https://gw")
        self.notifier.observe(self.down, "https://gw")
        self.notifier.observe(self.up, "https://gw")
        self.notifier.observe(self.down, "https://gw")

        self.assertEqual(self.posted, [])


if __name__ == "__main__":
    unittest.main()
