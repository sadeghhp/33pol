"""python3 -m unittest discover -s tests/scripts -p "test_*.py" """

import importlib.util
import pathlib
import unittest

_PATH = pathlib.Path(__file__).resolve().parents[2] / "scripts" / "tenant-assign-keys.py"
_SPEC = importlib.util.spec_from_file_location("tenant_assign_keys", _PATH)
assign = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(assign)


def key(label, key_id=None, role="Inference", **extra):
    return {"id": key_id or f"id-{label}", "label": label, "role": role, **extra}


class TeamForTests(unittest.TestCase):
    def test_a_label_goes_to_the_team_whose_pattern_it_matches(self):
        for label, slug in [("easy-prod-main", "easy"), ("easy-stage", "easy"),
                            ("Fanus-MMT-Campaign", "fanus"), ("Fanus", "fanus"),
                            ("Mofid-App", "mofid-app"), ("Network-department", "network"),
                            ("Security-Team", "security"), ("Funds", "funds"), ("SRE", "sre"),
                            ("gpt.emofid.com", "gpt-emofid"), ("probe", "gateway-probe")]:
            self.assertEqual(assign.team_for(label)[0], slug, label)

    def test_a_label_no_team_claims_goes_to_the_personal_tenant(self):
        for label in ["s.shahrivari", "khermandar", "poc", "", None]:
            self.assertEqual(assign.team_for(label), assign.FALLBACK, label)

    def test_a_team_prefix_inside_a_longer_word_is_not_that_team(self):
        self.assertEqual(assign.team_for("easygoing-test"), assign.FALLBACK)
        self.assertEqual(assign.team_for("sregional"), assign.FALLBACK)

    def test_every_team_slug_is_one_the_gateway_accepts(self):
        for slug in [team[0] for team in assign.TEAMS] + [assign.FALLBACK[0]]:
            self.assertRegex(slug, r"^[a-z0-9-]{1,64}$")


class PlanMovesTests(unittest.TestCase):
    def test_inference_keys_move_and_carry_their_tenant(self):
        moves, kept = assign.plan_moves([key("easy-prod-main"), key("khermandar")])

        self.assertEqual([(m["label"], m["tenant"]) for m in moves],
                         [("easy-prod-main", "easy"), ("khermandar", "personal-keys")])
        self.assertEqual(kept, [])

    def test_admin_keys_stay_whether_the_role_is_a_name_or_a_number(self):
        moves, kept = assign.plan_moves([key("a", role="Admin"), key("b", role="Both"),
                                         key("c", role=1), key("d", role=2), key("e", role=0)])

        self.assertEqual([m["label"] for m in moves], ["e"])
        self.assertEqual([k["label"] for k in kept], ["a", "b", "c", "d"])

    def test_revoked_and_archived_keys_stay(self):
        moves, kept = assign.plan_moves([key("easy-old", revokedAt="2026-01-01T00:00:00Z"),
                                         key("fanus-old", archivedAt="2026-01-01T00:00:00Z")])

        self.assertEqual(moves, [])
        self.assertEqual(len(kept), 2)

    def test_a_key_without_a_label_is_still_planned(self):
        moves, _ = assign.plan_moves([{"id": "x", "role": "Inference"}])

        self.assertEqual(moves[0]["tenant"], "personal-keys")
        self.assertEqual(moves[0]["id"], "x")


if __name__ == "__main__":
    unittest.main()
