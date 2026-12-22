"""기기끼리 기록 맞추기 · 가져오기에서 자료가 사라지거나 두 번 생기던 길.
임시 SQLite 와 지어낸 자료만 쓰고, 바깥으로 나가는 호출은 모두 막는다."""
import base64, json, os, sys, tempfile, time, unicodedata, unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
import test_draft_sources as fixtures
from test_draft_sources import connection
import db, feedback, pipeline, relay, server, sheets, sync_text, trash, update, watcher

KEY = b'k' * 32
CREDS = ('fake-channel', KEY, 'https://relay.invalid')


def tombstones(conn, sid, at):
    """학생과 딸린 기록을 다른 기기에서 지웠을 때 오는 '지움' 표시."""
    out = {t: {} for t in sync_text.TABLES}
    suid = db.row(conn, "SELECT uid FROM students WHERE id=?", (sid,))["uid"]
    out["students"][suid] = {"uid": suid, "deleted": True, "updated_at": at}
    for n in db.rows(conn, "SELECT uid FROM notes WHERE student_id=?", (sid,)):
        out["notes"][n["uid"]] = {"uid": n["uid"], "deleted": True, "updated_at": at}
    return out, suid


class SyncSafetyTests(unittest.TestCase):
    setUp = fixtures.DraftSourcesTests.setUp

    def stamped(self, now=None):
        with connection() as c:
            sync_text.migrate(c)
            sync_text.ensure_uids(c)
            return sync_text.stamp(c, sync_text.local_records(c), now)

    def test_local_edit_is_not_reverted_by_a_device_with_a_fast_clock(self):
        mine = self.stamped()
        future = time.time() + 3600
        with connection() as c:
            uid = db.row(c, "SELECT uid FROM notes WHERE id=?", (self.nid,))["uid"]
            remote = {t: {} for t in sync_text.TABLES}
            remote["notes"][uid] = dict(sync_text.local_records_one(c, "notes", uid), uid=uid,
                                        content="시계가 빠른 기기가 고친 글", updated_at=future)
            self.assertEqual(sync_text.apply_remote(c, mine, remote), 1)
            c.execute("UPDATE notes SET content='여기서 방금 고친 글' WHERE id=?", (self.nid,))
            mine = sync_text.stamp(c, sync_text.local_records(c))
            self.assertGreater(mine["notes"][uid][1], future)
            self.assertEqual(sync_text.apply_remote(c, mine, remote), 0)
            self.assertEqual(db.row(c, "SELECT content FROM notes WHERE id=?", (self.nid,))["content"], "여기서 방금 고친 글")

    def test_student_deleted_on_another_device_can_be_brought_back_from_trash(self):
        mine = self.stamped(now=1000.0)
        with connection() as c:
            remote, suid = tombstones(c, self.sid, 2000.0)
            self.assertEqual(sync_text.apply_remote(c, mine, remote), 1)
            self.assertIsNone(db.row(c, "SELECT id FROM students WHERE uid=?", (suid,)))
            item = db.row(c, "SELECT * FROM trash ORDER BY id DESC LIMIT 1")
            sync_text.stamp(c, sync_text.local_records(c), 2001.0)
        self.assertEqual(item["kind"], "student")
        self.assertIn("다른 기기에서 지움", item["detail"])
        trash.restore(item["id"])
        with connection() as c:
            self.assertEqual(db.row(c, "SELECT COUNT(*) AS n FROM notes n JOIN students s ON s.id=n.student_id WHERE s.uid=?", (suid,))["n"], 2)
            mine = sync_text.stamp(c, sync_text.local_records(c))
            self.assertEqual(sync_text.apply_remote(c, mine, remote), 0)   # 되살린 기록이 옛 '지움' 표시를 이긴다
            self.assertIsNotNone(db.row(c, "SELECT id FROM students WHERE uid=?", (suid,)))

    def test_restored_backup_is_not_deleted_again_by_old_delete_marks(self):
        self.stamped(now=1000.0)
        backup = Path(self.tmp.name) / 'before.db'
        db.backup_to(str(backup))
        with connection() as c:   # 백업 뒤에 지웠고, 그 '지움'이 다른 기기에 퍼져 있다
            remote, suid = tombstones(c, self.sid, 2000.0)
            c.execute("DELETE FROM students WHERE id=?", (self.sid,))
            sync_text.stamp(c, sync_text.local_records(c), 2000.0)
        with patch.object(sheets, '_call', side_effect=AssertionError('네트워크 금지')):
            sheets.restore_from_bytes(backup.read_bytes())
        with connection() as c:
            mine = sync_text.stamp(c, sync_text.local_records(c))
            self.assertEqual(sync_text.apply_remote(c, mine, remote), 0)
            self.assertIsNotNone(db.row(c, "SELECT id FROM students WHERE uid=?", (suid,)))
            self.assertEqual(db.row(c, "SELECT COUNT(*) AS n FROM notes")["n"], 2)

    def test_text_sync_switch_is_saved(self):
        db.set_settings({"text_sync": "0"})
        self.assertEqual(db.get_settings().get("text_sync"), "0")
        with patch.object(sync_text.platform_util, 'icloud_container_dir', side_effect=AssertionError('끈 뒤에는 폴더를 찾지 않는다')):
            self.assertIsNone(sync_text.sync_dir())

    def test_same_class_name_in_two_terms_gets_separate_sheets(self):
        with connection() as c:
            c.execute("INSERT INTO classes(year,semester,grade,class_no,subject,kind) VALUES(2026,1,2,3,'과학','교과')")
            names = [book[0] for book in sheets.workbook(c)]
        self.assertEqual(len(names), len(set(n.lower() for n in names)))
        self.assertIn("2학년 3반 과학 (2026-1학기)", names)
        self.assertIn("2학년 3반 과학 (2026-2학기)", names)


class RelaySafetyTests(unittest.TestCase):
    setUp = fixtures.DraftSourcesTests.setUp

    def poll(self, blobs):
        """blobs: {이름: bytes | Exception} — 중계 서버를 흉내 낸다. 보낸 요청 목록을 돌려준다."""
        calls = []

        def fake(method, path, c, body=None, timeout=60):
            calls.append((method, path))
            if method == "GET" and path == "/pc":
                return json.dumps({"items": [{"name": n} for n in blobs]}).encode()
            if method == "GET" and path.startswith("/pc/"):
                got = blobs[path[4:]]
                if isinstance(got, Exception):
                    raise got
                return got
            return b""
        with patch.object(relay, '_creds', return_value=CREDS), patch.object(relay, '_req', side_effect=fake), \
                patch.object(relay, 'poll_peers', return_value=0), patch.object(pipeline, 'auto_process'):
            relay.poll_once()
        return calls

    def test_failed_download_stays_on_relay_and_only_unreadable_item_is_removed(self):
        calls = self.poll({"a.bin": OSError("내려받다 끊김"), "b.bin": relay.MAGIC + b"x" * 60})
        self.assertNotIn(("DELETE", "/pc/a.bin"), calls)
        self.assertIn(("DELETE", "/pc/b.bin"), calls)

    def test_same_recording_from_watched_folder_and_relay_is_kept_once(self):
        audio = b"FAKE-AUDIO-BYTES-0001"
        with connection() as c:
            sync_text.migrate(c)
            sync_text.ensure_uids(c)
            suid = db.row(c, "SELECT uid FROM students WHERE id=?", (self.sid,))["uid"]
        meta = {"type": "rec", "device": "phone-1", "name": "수업 메모.m4a", "ext": ".m4a",
                "markers": [{"t": 3, "student_uid": suid, "name": "가상학생"}]}
        with tempfile.TemporaryDirectory() as folder, patch.object(pipeline, 'auto_process'):
            (Path(folder) / '수업 메모.m4a').write_bytes(audio)
            watcher._scan_folder(folder)
            self.assertEqual(watcher._scan_folder(folder), 1)
            calls = self.poll({"rec-1.bin": relay.seal(KEY, meta, audio)})
            self.assertEqual(watcher._scan_folder(folder), 0)
        with connection() as c:
            rows = db.rows(c, "SELECT class_id, phone_meta FROM recordings")
        self.assertEqual(len(rows), 1)
        self.assertIn(suid, rows[0]["phone_meta"])          # 휴대폰이 붙인 이름표는 보탠다
        self.assertIsNotNone(rows[0]["class_id"])
        self.assertIn(("DELETE", "/pc/rec-1.bin"), calls)    # 받은 것으로 치고 중계에서는 지운다
        self.assertIn(("PUT", "/phone/ack-phone-1.bin"), calls)

    def test_recording_received_by_relay_is_not_imported_again_from_folder(self):
        audio = b"FAKE-AUDIO-BYTES-0002"
        self.poll({"rec-2.bin": relay.seal(KEY, {"type": "rec", "device": "phone-1", "name": "상담.m4a", "ext": ".m4a"}, audio)})
        with tempfile.TemporaryDirectory() as folder, patch.object(pipeline, 'auto_process'):
            (Path(folder) / '상담.m4a').write_bytes(audio)
            watcher._scan_folder(folder)
            self.assertEqual(watcher._scan_folder(folder), 0)
        with connection() as c:
            self.assertEqual(db.row(c, "SELECT COUNT(*) AS n FROM recordings")["n"], 1)

    def test_roster_is_uploaded_again_after_new_pairing_and_every_few_days(self):
        doc = {"format": "sseudam-sync", "classes": [], "updated_at": 1}
        sent = []
        fake = lambda method, path, c, body=None, timeout=60: sent.append((c[0], path)) or b""
        with patch.object(relay, '_req', side_effect=fake):
            with patch.object(relay, '_creds', return_value=CREDS):
                self.assertTrue(relay.push_doc(doc))
                self.assertFalse(relay.push_doc(doc))
            with patch.object(relay, '_creds', return_value=('new-channel', KEY, 'https://relay.invalid')):
                self.assertTrue(relay.push_doc(doc))      # 새 QR 로 바꾼 뒤
                db.set_settings({"relay_doc_at": str(time.time() - 4 * 86400)})
                self.assertTrue(relay.push_doc(doc))      # 나흘 지남
        self.assertEqual([s[0] for s in sent], ['fake-channel', 'new-channel', 'new-channel'])
        db.set_settings({"relay_channel": "x", "relay_key": "eA", "relay_doc_sig": "old"})
        relay.unpair(remote=False)
        self.assertEqual(db.get_settings().get("relay_doc_sig"), "")


class ImportSafetyTests(unittest.TestCase):
    setUp = fixtures.DraftSourcesTests.setUp

    def test_decomposed_korean_file_name_is_stored_composed(self):
        name = "2학년 3반 과학 메모.txt"
        with tempfile.TemporaryDirectory() as folder, patch.object(pipeline, 'auto_process'):
            path = Path(folder) / unicodedata.normalize("NFD", name)
            path.write_text("시험 메모", encoding="utf-8")
            rid = watcher.import_file(str(path), auto=False)
        with connection() as c:
            row = db.row(c, "SELECT title, original_name FROM recordings WHERE id=?", (rid,))
        self.assertEqual(row["original_name"], name)
        self.assertEqual(row["title"], "2학년 3반 과학 메모")

    def test_watched_file_is_read_once_until_it_changes(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'long.wav'
            path.write_bytes(b'a' * 64)
            first = watcher.file_identity(str(path))
            with patch('builtins.open', side_effect=AssertionError('바뀌지 않은 파일을 다시 읽음')):
                self.assertEqual(watcher.file_identity(str(path)), first)
            path.write_bytes(b'b' * 65)
            self.assertNotEqual(watcher.file_identity(str(path)), first)

    def test_drive_inbox_file_is_not_imported_twice_when_marking_done_fails(self):
        done = []

        def fake(action, payload, timeout=120):
            if action == "list_inbox":
                return {"files": [{"id": "FILE-1", "name": "메모.txt", "meta": {}}]}
            if action == "get_inbox_file":
                return {"data": base64.b64encode("시험 메모".encode("utf-8")).decode("ascii")}
            done.append(payload["id"])
            if len(done) == 1:
                raise ValueError("구글 연결 실패")
            return {"ok": True}
        with patch.object(sheets, '_call', side_effect=fake), patch.object(pipeline, 'auto_process'):
            sheets.drive_inbox_scan()
            sheets.drive_inbox_scan()
        with connection() as c:
            self.assertEqual(db.row(c, "SELECT COUNT(*) AS n FROM recordings")["n"], 1)
        self.assertEqual(done, ["FILE-1", "FILE-1"])

    def test_update_refuses_code_that_cannot_be_read(self):
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, 'app'))
            Path(root, 'app', 'version.py').write_text('VERSION = "9.9.9"\n', encoding='utf-8')
            update.check_code(root)
            Path(root, 'app', 'server.py').write_text('def broken(:\n', encoding='utf-8')
            with self.assertRaises(ValueError):
                update.check_code(root)

    def test_diagnostics_leave_out_contact_region_and_home_folder(self):
        home = os.path.expanduser("~")
        payload = {"id": "device-x", "version": "1.0.0", "os": "가상OS", "email": "fake-teacher@example.com", "name": "가상교사",
                   "school": "가상중학교", "phone": "010-0000-0000", "region_sido": "가상도", "region_sigungu": "가상시",
                   "homeroom": "2-3", "subjects": "가상과목", "grades": "2", "share": True, "_quality_last": 7}
        with connection() as c:
            c.execute("INSERT INTO jobs(op, status, message) VALUES('transcribe', '실패', ?)", ("파일 없음: %s/녹음/a.m4a" % home,))
        with patch('telemetry.payload', return_value=dict(payload)):
            text = feedback.diagnostics()
        for secret in ("010-0000-0000", "가상도", "가상시", "가상교사", "가상중학교", "fake-teacher", "가상과목", "_quality_last", home):
            self.assertNotIn(secret, text)
        self.assertIn("version: 1.0.0", text)
        self.assertIn("~/녹음/a.m4a", text)

    def test_request_log_does_not_break_the_response_without_stderr(self):
        handler = server.Handler.__new__(server.Handler)
        with patch.object(sys, 'stderr', None):
            handler.log_message('"%s" %s', "GET /api/classes HTTP/1.1", 200)
            handler.log_message("code %d, message %s", 400, "Bad request")


if __name__ == '__main__':
    unittest.main()
