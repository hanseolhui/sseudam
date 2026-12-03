import unittest
from unittest.mock import patch
import test_draft_sources as fixtures
import db, namemask, pipeline, plus, privacy_review as review, server


class PrivacyReviewTests(unittest.TestCase):
    setUp = fixtures.DraftSourcesTests.setUp
    tearDown = fixtures.DraftSourcesTests.tearDown

    def params(self):
        return {"student_id": self.sid, "area": "subject"}

    def enable(self):
        db.set_settings({"plus_token": "local-fixture", "plus_active": "1"})

    def test_korean_contacts_are_masked_even_with_format_variants(self):
        values = [
            "010-0000-0000", "０１０ ００００ ００００", "+82 (0)10‑0000‑0000",
            "02.000.0000", "031 000 0000", "1588-0000", "01000000000",
            "qa+학교@example.invalid", "qa+school @ example . invalid", "000000-1234567",
        ]
        for text in values:
            self.assertNotIn(text, review.redact_contacts(text), text)
        self.assertEqual(review.redact_contacts("2026-12-03 / 1학년 2반 / 3.14"), "2026-12-03 / 1학년 2반 / 3.14")
        self.assertEqual(review.redact_contacts("메일: qa@example.invalid."), "메일: [이메일 가림].")

    def test_review_is_local_and_requires_explicit_submission(self):
        self.enable()
        source = "가상학생과 미등록가명동백이 실험함. 010 0000 0000 / qa@example.invalid"
        with fixtures.connection() as c:
            c.execute("UPDATE notes SET content=? WHERE id=?", (source, self.nid))
        body = {"op": "draft", "params": self.params()}
        with patch("plus._call") as provider:
            result = server.ai_run(None, {}, body)
            provider.assert_not_called()
        p = result["review"]
        self.assertNotIn("010", p["prompt"])
        self.assertNotIn("qa@", p["prompt"])
        self.assertNotIn("가상학생", p["prompt"])
        self.assertIn("미등록가명동백", p["prompt"])
        edited = dict(p, prompt=p["prompt"].replace("미등록가명동백", "다른 사람"))
        with patch("pipeline.enqueue", return_value=42) as enqueue:
            self.assertEqual(server.ai_run(None, {}, dict(body, review=edited))["job_id"], 42)
        with patch("plus._call", return_value={"text":"실험 결과를 표로 정리함."}) as wire:
            pipeline._run_api("draft", enqueue.call_args.args[1])
            self.assertEqual(wire.call_args.kwargs["privacyReview"], 1)
            self.assertEqual(wire.call_args.kwargs["prompt"], edited["prompt"])
            self.assertEqual(wire.call_args.kwargs["system"], edited["system"])
        with fixtures.connection() as c:
            self.assertEqual(db.row(c,"SELECT content FROM notes WHERE id=?", (self.nid,))["content"], source)

    def test_new_contact_is_redacted_for_second_review_not_sent(self):
        self.enable()
        body = {"op":"draft","params":self.params()}
        p = server.ai_run(None,{},body)["review"]
        with patch("pipeline.enqueue") as enqueue:
            result = server.ai_run(None,{},dict(body,review=dict(p,system=p["system"]+" qa@example.invalid")))
            self.assertTrue(result["review"]["changed"])
            self.assertNotIn("qa@", result["review"]["system"])
            enqueue.assert_not_called()

    def test_unreviewed_or_stale_queue_fails_closed(self):
        self.enable()
        params = self.params()
        p, _ = review.draft_preview(params)
        _, queued = review.draft_preview(params, p)
        with fixtures.connection() as c:
            c.execute("UPDATE notes SET content='새 기록' WHERE id=?", (self.nid,))
        with patch("plus._call") as provider:
            for payload in [params,queued]:
                with self.assertRaisesRegex(ValueError,"전송을 확인"):
                    pipeline._run_api("draft",payload)
            provider.assert_not_called()
        p2, _ = review.draft_preview(params, p)
        self.assertIn("새 기록", p2["prompt"])

    def test_batch_is_not_enqueued_if_part_of_the_batch_unreviewed(self):
        self.enable()
        with fixtures.connection() as c:
            cid=db.row(c,"SELECT class_id FROM students WHERE id=?",(self.sid,))["class_id"]
            sid2=c.execute("INSERT INTO students(class_id,number,name) VALUES(?,2,'가상학생둘')",(cid,)).lastrowid
            c.execute("INSERT INTO notes(student_id,date,content,use_in_draft,area) VALUES(?,'2026-10-29','관찰 자료',1,'subject')",(sid2,))
        body={"class_id":cid,"area":"subject"}
        with patch("pipeline.enqueue") as enqueue:
            cards=server.drafts_batch(None,{},body)["reviews"]
            self.assertEqual(len(cards),2)
            reviews={str(x["id"]):x["review"] for x in cards}
            partial={str(self.sid):reviews[str(self.sid)]}
            self.assertIn("reviews", server.drafts_batch(None,{},dict(body,reviews=partial)))
            enqueue.assert_not_called()
            self.assertEqual(server.drafts_batch(None,{},dict(body,reviews=reviews))["count"],2)
            self.assertEqual(enqueue.call_count,2)
