import unittest

import factory


def issue(number, created_at, labels=(), state="open", **extra):
    return {
        "number": number,
        "title": f"Issue {number}",
        "html_url": f"https://github.com/o/r/issues/{number}",
        "created_at": created_at,
        "state": state,
        "labels": [{"name": name} for name in labels],
        "user": {"login": "alice"},
        **extra,
    }


class PickNextIssueTest(unittest.TestCase):
    def test_picks_oldest_unclaimed_factory_issue(self):
        issues = [
            issue(3, "2026-12-03T00:00:00Z", ["factory"]),
            issue(1, "2026-12-01T00:00:00Z", ["factory", "factory:working"]),
            issue(2, "2026-12-02T00:00:00Z", ["factory", "bug"]),
            issue(4, "2026-11-30T00:00:00Z", ["bug"]),
        ]
        self.assertEqual(factory.pick_next_issue(issues)["number"], 2)

    def test_skips_pull_requests_and_closed_issues(self):
        issues = [
            issue(1, "2026-12-01T00:00:00Z", ["factory"], pull_request={}),
            issue(2, "2026-12-02T00:00:00Z", ["factory"], state="closed"),
        ]
        self.assertIsNone(factory.pick_next_issue(issues))


class RunLifecycleTest(unittest.TestCase):
    def test_new_run_and_events(self):
        run = factory.new_run(issue(7, "2026-12-01T00:00:00Z", ["factory"]), "o/r", "s1", "https://x/omnigent/c/s1", "2026-12-16T10:00:00+00:00")
        self.assertEqual(run["branch"], "factory/issue-7-issue-7")
        self.assertEqual(run["status"], "working")

        reviewed = factory.apply_event(run, None, "Review round 1", {"review_rounds": 1}, "2026-12-16T10:05:00+00:00")
        self.assertEqual(reviewed["status"], "working")
        self.assertEqual(reviewed["review_rounds"], 1)
        self.assertEqual(len(reviewed["events"]), 2)

        merged = factory.apply_event(reviewed, "merged", None, {}, "2026-12-16T11:00:00+00:00")
        self.assertEqual(merged["finished_at"], "2026-12-16T11:00:00+00:00")
        self.assertEqual(run["status"], "working", "apply_event must not mutate its input")

    def test_parse_field_reads_json_values(self):
        self.assertEqual(factory.parse_field("checks_passed=true"), ("checks_passed", True))
        self.assertEqual(factory.parse_field("review_verdict=approve"), ("review_verdict", "approve"))
        with self.assertRaises(ValueError):
            factory.parse_field("no-equals")


class BranchNameTest(unittest.TestCase):
    def test_slug_is_safe_and_bounded(self):
        name = factory.branch_name(12, "Add a --json flag to `cafe quote` (and docs!) " * 3)
        self.assertTrue(name.startswith("factory/issue-12-add-a-json-flag-to-cafe-quote"))
        self.assertLessEqual(len(name.split("-", 2)[-1]), factory.MAX_SLUG_LENGTH + 3)
        self.assertRegex(name, r"^[a-z0-9/-]+$")


class FeedbackTest(unittest.TestCase):
    def test_keeps_only_human_comments(self):
        pr = {"number": 9, "title": "Add coupons", "merged_at": "2026-12-16T00:00:00Z", "state": "closed"}
        comments = [
            {"user": {"login": "owner"}, "body": f"Picked this up {factory.FACTORY_MARKER}", "created_at": "2026-12-15T01:00:00Z"},
            {"user": {"login": "github-actions[bot]"}, "body": "CI passed", "created_at": "2026-12-15T02:00:00Z"},
            {"user": {"login": "owner"}, "body": "Always include a currency field", "path": "billing/__main__.py", "created_at": "2026-12-15T03:00:00Z"},
            {"user": {"login": "bob"}, "body": "  ", "created_at": "2026-12-15T04:00:00Z"},
        ]
        feedback = factory.human_feedback(comments, pr)
        self.assertEqual([item["body"] for item in feedback], ["Always include a currency field"], "the owner's own review counts; the factory's tagged comment doesn't")
        self.assertEqual(feedback[0]["pr_outcome"], "merged")


class PrBodyTest(unittest.TestCase):
    def test_body_links_issue_session_and_artifacts(self):
        run = factory.new_run(issue(5, "2026-12-01T00:00:00Z", ["factory"]), "o/r", "s1", "https://x/omnigent/c/s1", "2026-12-16T10:00:00+00:00")
        run = factory.apply_event(run, None, None, {"checks_passed": True, "review_verdict": "approve", "review_rounds": 1}, "2026-12-16T10:10:00+00:00")
        body = factory.render_pr_body(run, "Adds coupon codes.", {"plan": "1. Add a coupon table", "review": "", "checks": "OK"})
        self.assertIn("Closes #5", body)
        self.assertIn("[Omnigent session](https://x/omnigent/c/s1)", body)
        self.assertIn("<summary>Plan</summary>", body)
        self.assertNotIn("<summary>Review</summary>", body)
        self.assertIn("never merges", body)
        self.assertIn(factory.FACTORY_MARKER, body)

    def test_numbered_rules(self):
        self.assertEqual(factory.numbered_rules("# Rules\n\n- Keep money in cents.\n- Add a test.\nnot a rule"), ["Keep money in cents.", "Add a test."])


class IntakeTest(unittest.TestCase):
    REQUEST = {
        "source": "slack",
        "source_id": "C1:1797526709.000100",
        "source_url": "https://example.slack.com/archives/C1/p1797526709000100",
        "requester": "Dana",
        "title": "Export invoices as CSV",
        "feature": "Add a --format csv option.",
        "acceptance": "",
    }

    def test_issue_body_matches_the_form_and_links_the_source(self):
        body = factory.intake_issue_body(self.REQUEST)
        self.assertIn("### What should the feature do?\n\nAdd a --format csv option.", body)
        self.assertIn("Not given yet", body, "a request without acceptance criteria says so instead of inventing them")
        self.assertIn("_Filed from Slack for Dana: https://example.slack.com/", body)
        self.assertNotIn("### Notes", body)

    def test_record_and_notify_once_per_pull_request(self):
        state = factory.record_intake({}, self.REQUEST, {"number": 12, "html_url": "https://github.com/o/r/issues/12"}, False, "2026-12-17T10:00:00+00:00")
        self.assertEqual(state["seen"], [self.REQUEST["source_id"]])
        self.assertEqual(factory.pending_intake_updates(state, []), [])

        runs = [{"issue_number": 12, "pr_url": "https://github.com/o/r/pull/13", "status": "pr_open"}]
        updates = factory.pending_intake_updates(state, runs)
        self.assertEqual([(u["pr_url"], u["draft"]) for u in updates], [("https://github.com/o/r/pull/13", False)])

        state["requests"][self.REQUEST["source_id"]]["notified_pr_url"] = "https://github.com/o/r/pull/13"
        self.assertEqual(factory.pending_intake_updates(state, runs), [])


if __name__ == "__main__":
    unittest.main()
