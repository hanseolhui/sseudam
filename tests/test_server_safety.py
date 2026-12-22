"""저장이 멈추거나 되살리기 · 복원 · 명단 붙여넣기에서 자료가 어긋나던 길. 임시 SQLite 와 지어낸 자료만 쓴다."""
import io, json, os, re, sqlite3, sys, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
import test_draft_sources as fixtures
from test_draft_sources import connection
import backupsafe, db, pipeline, server, sheets, trash


def request(path, body=None, method="POST"):
    """진짜 Handler 로 요청 하나를 처리해 (상태 줄, 머리글+본문) 을 돌려준다. 소켓은 쓰지 않는다."""
    raw = json.dumps(body or {}).encode("utf-8")
    h = server.Handler.__new__(server.Handler)
    h.headers = {"Host": sorted(server.ALLOWED_HOSTS)[0], "X-Seteuk": "1", "Content-Length": str(len(raw))}
    h.path, h.command, h.request_version, h.requestline = path, method, "HTTP/1.1", "%s %s HTTP/1.1" % (method, path)
    h.rfile, h.wfile, h.client_address = io.BytesIO(raw), io.BytesIO(), ("127.0.0.1", 0)
    with patch.object(server.Handler, 'log_message'), patch.object(server.traceback, 'print_exc'):
        h._dispatch(method)
    out = h.wfile.getvalue().decode("utf-8", "replace")
    return out.split("\r\n", 1)[0], out


class ServerSafetyTests(unittest.TestCase):
    setUp = fixtures.DraftSourcesTests.setUp

    def test_failed_save_does_not_leave_the_database_locked(self):
        def leaky(h, q, b):
            conn = db.connect()
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("UPDATE notes SET content='쓰다 만 글'")
            self.leaked = conn            # 닫지 않고 오류로 끝나는 핸들러 (참조가 남아 저절로 닫히지도 않는다)
            raise RuntimeError("저장 중 오류")
        route = ("POST", re.compile(r"^/api/__leak$"), leaky)
        server.ROUTES.append(route)
        self.addCleanup(server.ROUTES.remove, route)
        status, _ = request("/api/__leak")
        self.assertIn("500", status)
        other = sqlite3.connect(db.DB_PATH, timeout=0.2)
        try:
            other.execute("UPDATE notes SET content='다음 저장' WHERE id=?", (self.nid,))   # 잠겨 있으면 여기서 오류
            other.commit()
        finally:
            other.close()

    def test_responses_tell_the_browser_not_to_guess_the_type(self):
        _, out = request("/api/sync/text", method="GET")
        self.assertIn("X-Content-Type-Options: nosniff", out)

    def test_waiting_recordings_are_released_after_restart(self):
        with connection() as c:
            ids = [c.execute("INSERT INTO recordings(title, status, transcript) VALUES (?, '대기중', ?)", (t, tr)).lastrowid
                   for t, tr in (("처음 줄 선 녹음", ""), ("받아쓴 글이 있는 녹음", "가상학생이 발표함"), ("나눈 기록이 있는 녹음", "가상학생이 발표함"))]
            c.execute("UPDATE notes SET recording_id=? WHERE id=?", (ids[2], self.nid))
            c.execute("INSERT INTO jobs(op, params, status) VALUES ('transcribe', '{}', '대기')")
        db.init()   # 다시 켬
        with connection() as c:
            got = [db.row(c, "SELECT status FROM recordings WHERE id=?", (i,))["status"] for i in ids]
        self.assertEqual(got, ["보관됨", "전사완료", "완료"])

    def test_worker_thread_survives_a_database_error(self):
        class Stop(Exception):
            pass
        with patch.object(pipeline, '_run_next_job', side_effect=sqlite3.OperationalError("database is locked")), \
                patch.object(pipeline.time, 'sleep'), patch.object(pipeline.traceback, 'print_exc'), patch.object(pipeline, '_wake') as wake:
            wake.wait.side_effect = [None, Stop()]
            with self.assertRaises(Stop):     # 오류로 죽지 않고 다음 바퀴까지 돈다
                pipeline._worker()

    def test_failed_job_is_recorded_and_next_one_can_run(self):
        with connection() as c:
            rid = c.execute("INSERT INTO recordings(title, status) VALUES ('가상 녹음', '대기중')").lastrowid
            jid = c.execute("INSERT INTO jobs(op, params, status) VALUES ('transcribe', ?, '대기')", (json.dumps({"recording_id": rid}),)).lastrowid
        with patch.object(pipeline, '_run_api', side_effect=ValueError("가짜 실패")), patch.object(pipeline.traceback, 'print_exc'):
            self.assertTrue(pipeline._run_next_job())
            self.assertFalse(pipeline._run_next_job())
        with connection() as c:
            self.assertEqual(db.row(c, "SELECT status FROM jobs WHERE id=?", (jid,))["status"], "실패")
            self.assertEqual(db.row(c, "SELECT status FROM recordings WHERE id=?", (rid,))["status"], "오류")

    def test_shifted_roster_moves_students_instead_of_renaming_them(self):
        with connection() as c:
            cid = c.execute("INSERT INTO classes(year,semester,grade,class_no,subject,kind) VALUES(2026,2,1,1,'국어','교과')").lastrowid
            ids = {n: c.execute("INSERT INTO students(class_id,number,name) VALUES(?,?,?)", (cid, i + 1, n)).lastrowid
                   for i, n in enumerate(["김가람", "이나래", "박다온"])}
            c.execute("INSERT INTO notes(student_id,content) VALUES(?, '김가람의 관찰기록')", (ids["김가람"],))
        text = "1 정마루\n2 김가람\n3 이나래\n4 박다온"
        with connection() as c:
            plan = server.roster_plan(c, cid, text)
        self.assertEqual([(p["name"], p["action"]) for p in plan],
                         [("정마루", "add"), ("김가람", "renumber"), ("이나래", "renumber"), ("박다온", "renumber")])
        server.students_bulk(None, {}, {"class_id": cid, "text": text})
        with connection() as c:
            roster = [(r["number"], r["name"]) for r in db.rows(c, "SELECT number, name FROM students WHERE class_id=? ORDER BY number", (cid,))]
            owner = db.row(c, "SELECT s.name FROM notes n JOIN students s ON s.id=n.student_id WHERE n.content='김가람의 관찰기록'")["name"]
        self.assertEqual(roster, [(1, "정마루"), (2, "김가람"), (3, "이나래"), (4, "박다온")])
        self.assertEqual(owner, "김가람")
        with connection() as c:   # 번호는 그대로 두고 이름만 고친 명단은 지금처럼 이름 바꿈
            plan = server.roster_plan(c, cid, "1 정마로")
        self.assertEqual([(p["action"], p.get("old")) for p in plan], [("update", "정마루")])

    def test_csv_file_is_written_without_newline_translation(self):
        with connection() as c:
            cid = db.row(c, "SELECT class_id FROM students WHERE id=?", (self.sid,))["class_id"]
        seen = {}
        real_open = open

        def spy(path, *a, **kw):
            if str(path).endswith(".csv"):
                seen.update(kw)
            return real_open(path, *a, **kw)
        with patch.object(server.platform_util, 'downloads_dir', return_value=self.tmp.name), \
                patch.object(server, 'open_in_finder'), patch('builtins.open', side_effect=spy):
            server.export_csv(None, {}, {"class_id": cid})
        self.assertEqual(seen.get("newline"), "")


class RestoreSafetyTests(unittest.TestCase):
    setUp = fixtures.DraftSourcesTests.setUp

    def restore_with(self, before, backup):
        """backup 설정으로 만든 백업을, before 설정인 이 컴퓨터에 복원한 뒤의 설정."""
        with connection() as c:
            for k, v in backup.items():
                c.execute("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)", (k, v))
        path = Path(self.tmp.name) / 'full.db'
        db.backup_to(str(path))
        with connection() as c:
            for k, v in before.items():
                if v is None:
                    c.execute("DELETE FROM settings WHERE key=?", (k,))
                else:
                    c.execute("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)", (k, v))
        with patch.object(sheets, '_call', side_effect=AssertionError('네트워크 금지')):
            sheets.restore_from_bytes(path.read_bytes())
        with connection() as c:
            return {r["key"]: r["value"] for r in db.rows(c, "SELECT key, value FROM settings")}

    def test_restore_never_turns_consent_back_on(self):
        s = self.restore_with(before={"share_info": "0", "marketing_ok": "0", "telemetry": "0"},
                              backup={"share_info": "1", "marketing_ok": "1", "telemetry": "1"})
        self.assertEqual((s["share_info"], s["marketing_ok"], s["telemetry"]), ("0", "0", "0"))
        s = self.restore_with(before={"telemetry": "1", "share_info": "1"}, backup={"telemetry": "0", "share_info": "1"})
        self.assertEqual((s["telemetry"], s["share_info"]), ("0", "1"))   # 옛 컴퓨터에서 꺼 둔 것은 새 컴퓨터에서도 꺼짐

    def test_restore_keeps_this_computers_device_name_tag(self):
        s = self.restore_with(before={"device_id": "mac-thiscomputer"}, backup={"device_id": "mac-othercomputer"})
        self.assertEqual(s["device_id"], "mac-thiscomputer")
        s = self.restore_with(before={"device_id": None}, backup={"device_id": "mac-othercomputer"})
        self.assertNotEqual(s.get("device_id"), "mac-othercomputer")   # 없으면 다음 맞추기 때 새로 만든다
        copy = Path(self.tmp.name) / 'outgoing.db'
        db.backup_to(str(copy))
        backupsafe.scrub(str(copy))
        c = sqlite3.connect(str(copy))
        try:
            self.assertIsNone(c.execute("SELECT value FROM settings WHERE key='device_id'").fetchone())
        finally:
            c.close()

    def test_restoring_a_class_from_trash_brings_back_lesson_info_and_targets(self):
        with connection() as c:
            cid = db.row(c, "SELECT class_id FROM students WHERE id=?", (self.sid,))["class_id"]
            c.execute("INSERT INTO class_context(class_id, area, topic, competencies, philosophy) VALUES (?, 'subject', '전기 회로', '탐구', '직접 해 보기')", (cid,))
            c.execute("INSERT INTO student_targets(student_id, area, bytes) VALUES (?, 'subject', 900)", (self.sid,))
            tid = trash.move(c, 'class', cid)
            self.assertIsNone(db.row(c, "SELECT 1 FROM class_context WHERE class_id=?", (cid,)))
        trash.restore(tid)
        with connection() as c:
            self.assertEqual(db.row(c, "SELECT topic FROM class_context WHERE class_id=?", (cid,))["topic"], "전기 회로")
            self.assertEqual(db.row(c, "SELECT bytes FROM student_targets WHERE student_id=?", (self.sid,))["bytes"], 900)

    def test_restoring_an_old_confirmed_draft_does_not_make_two_confirmed(self):
        with connection() as c:
            kept = c.execute("INSERT INTO drafts(student_id, area, content, status) VALUES (?, 'subject', '남긴 글', '초안')", (self.sid,)).lastrowid
            thrown = c.execute("INSERT INTO drafts(student_id, area, content, status) VALUES (?, 'subject', '버린 글', '확정')", (self.sid,)).lastrowid
            tid = trash.move(c, 'draft', thrown)
            c.execute("UPDATE drafts SET status='확정' WHERE id=?", (kept,))
        trash.restore(tid)
        with connection() as c:
            rows = {r["content"]: r["status"] for r in db.rows(c, "SELECT content, status FROM drafts WHERE student_id=?", (self.sid,))}
            _, _, table = sheets.class_table(c, db.row(c, "SELECT class_id FROM students WHERE id=?", (self.sid,))["class_id"], True)
        self.assertEqual(rows, {"남긴 글": "확정", "버린 글": "초안"})
        self.assertEqual(table[0][3], "남긴 글")   # 확정본만 내보내기는 지금 확정한 글


class TableTextTests(unittest.TestCase):
    def test_notes_that_start_with_a_dash_are_not_read_as_formulas(self):
        import csv, io, sheets
        rows = [[1, "김가람", "- 발표를 자원함", -3, "-2.5", "=SUM(A1)", "@모둠장", "+ 질문 많음", "평소처럼 성실함"]]
        back = list(csv.reader(io.StringIO(sheets.to_csv(["a"] * 9, rows).lstrip("\ufeff"))))[1]
        self.assertEqual(back, ["1", "김가람", " - 발표를 자원함", "-3", "-2.5", " =SUM(A1)", " @모둠장", " + 질문 많음", "평소처럼 성실함"])
        self.assertEqual(sheets.to_tsv(["a", "b"], [["- 발표", "-3"]]), "a\tb\n - 발표\t-3")


class WorkFolderTests(unittest.TestCase):
    def test_leftover_copies_are_cleared_only_by_the_real_app(self):
        import os, tempfile, whisper
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as models:
            left = os.path.join(models, "_work", "123-456")
            os.makedirs(left)
            with patch.object(whisper, "MODEL_DIR", models):
                with patch.dict(os.environ, {"SETEUK_DATA": models}):
                    whisper.clear_work()                 # 시험용으로 띄운 서버는 같이 쓰는 모델 폴더를 건드리지 않는다
                    self.assertTrue(os.path.isdir(left))
                env = {k: v for k, v in os.environ.items() if k != "SETEUK_DATA"}
                with patch.dict(os.environ, env, clear=True):
                    whisper.clear_work()
                    self.assertFalse(os.path.exists(os.path.join(models, "_work")))


if __name__ == '__main__':
    unittest.main()
