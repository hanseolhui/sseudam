"""학생 이름 찾기 · 이름 가리기 · 초안 다듬기 — 흔한 낱말을 이름으로 보지 않고, 이름은 놓치지 않는지.
임시 SQLite 와 지어낸 이름만 쓴다."""
import datetime, sys, unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
import test_draft_sources as fixtures
from test_draft_sources import connection
import db, namemask, names, pipeline, privacy_review, prompts, server, trim

ROSTER = ["김가람", "이나래", "박다온", "최라온", "정마루", "김은지", "박민지", "이정은", "한로운", "오아름", "윤이나",
          "최준수", "조대한", "서성은", "문다해", "신진수", "박지수", "박소리", "이하나", "임하은", "이지은", "박지훈",
          "남궁지우", "하지원"]


def term():
    t = datetime.date.today()
    return (t.year - 1, 2) if t.month <= 2 else (t.year, 1 if t.month <= 8 else 2)


class Base(unittest.TestCase):
    setUp = fixtures.DraftSourcesTests.setUp

    def make_class(self, grade, class_no, roster, kind="교과", subject="국어", numbered=True):
        y, s = term()
        with connection() as c:
            cid = c.execute("INSERT INTO classes(year,semester,grade,class_no,subject,kind) VALUES(?,?,?,?,?,?)",
                            (y, s, grade, class_no, subject, kind)).lastrowid
            for i, n in enumerate(roster, 1):
                c.execute("INSERT INTO students(class_id,number,name) VALUES(?,?,?)", (cid, i if numbered else None, n))
        return cid

    def split(self, cid, text, title=""):
        """이름 규칙으로 나눈 결과: ([(학생, 기록)…], [(들린 이름, 기록)…], 녹음의 반)"""
        with connection() as c:
            rid = c.execute("INSERT INTO recordings(class_id,kind,title,recorded_at,transcript,status) VALUES(?,?,?,?,?,?)",
                            (cid, "수업", title, "2026-12-01 10:00", text, "전사완료")).lastrowid
        pipeline.rule_segment(rid)
        with connection() as c:
            notes = [(r["name"], r["content"]) for r in db.rows(
                c, "SELECT s.name, n.content FROM notes n JOIN students s ON s.id=n.student_id WHERE n.recording_id=? ORDER BY n.id", (rid,))]
            loose = [(r["name_heard"], r["content"]) for r in db.rows(c, "SELECT name_heard, content FROM unmatched WHERE recording_id=?", (rid,))]
            cls = db.row(c, "SELECT class_id FROM recordings WHERE id=?", (rid,))["class_id"]
        return notes, loose, cls


class SplitByNameTests(Base):
    def test_common_words_are_not_students(self):
        cid = self.make_class(2, 1, ROSTER)
        for text in [
            "김가람은 토론에서 무엇이 옳은지 근거를 들어 말함.",                       # 김은지
            "김가람은 식민지 시기 경제를 조사해 발표함.",                             # 박민지
            "김가람은 과정은 꼼꼼했으나 결론이 약함.",                               # 이정은
            "김가람은 새로운 풀이 방법을 찾아 발표함.",                               # 한로운
            "김가람은 아름다운 우리말 쓰기 활동에 참여함.",                           # 오아름
            "김가람은 책이나 자료를 스스로 찾아봄. 규칙을 준수하고 발표함.",             # 윤이나 · 최준수
            "김가람은 환경 문제에 대한 관심이 높음. 가능성은 충분함. 최선을 다해 노력함.",  # 조대한 · 서성은 · 문다해
            "김가람은 십진수와 지수법칙을 설명함. 목소리가 큼.",                       # 신진수 · 박지수 · 박소리
            "김가람은 학생이 지은 시를 낭독함.",                                     # 이지은
            "김가람은 수업에 임하는 태도가 바르고 질문이 많음. 하지만 숙제는 늦음.",      # 임하은 · 하지원
            "이번 수행평가에서 김가람은 근거를 들어 발표함.",                          # 2번
            "김가람은 3번 문제를 칠판에 나와서 풀었음. 풀이 과정을 친구들에게 설명함.",    # 3번
            "김가람은 발표를 2번 함. 목소리가 또렷함.",                               # 2번
        ]:
            notes, loose, _ = self.split(cid, text)
            self.assertEqual([n for n, _ in notes], ["김가람"], text)
            self.assertEqual(notes[0][1], text, text)       # 글도 잘리거나 지워지지 않는다
            self.assertEqual(loose, [], text)

    def test_names_are_still_found_the_ways_teachers_say_them(self):
        cid = self.make_class(2, 1, ROSTER)
        found = lambda text: [n for n, _ in self.split(cid, text)[0]]
        self.assertEqual(found("가람이는 발표를 잘함. 나래가 질문을 많이 함. 다온이 모둠 활동을 주도함."), ["김가람", "이나래", "박다온"])
        self.assertEqual(found("민지한테 질문이 많았음. 은지처럼 꼼꼼함. 모둠장을 다온이가 맡음."), ["박민지", "김은지", "박다온"])
        self.assertEqual(found("라온 발표 잘함. 마루도 열심히 참여함."), ["최라온", "정마루"])
        self.assertEqual(found("지우가 발표를 맡음. 실험 결과를 정리함."), ["남궁지우"])          # 두 글자 성
        self.assertEqual(found("박지운이가 실험을 주도함."), ["박지훈"])                       # 자모 하나 틀린 이름
        self.assertEqual(found("방민지는 기록을 맡음. 꼼꼼하게 정리함."), ["박민지"])           # 자모 하나 틀린 성
        self.assertEqual(found("이 나 래는 발표를 잘함."), ["이나래"])                         # 글자 사이 띄어쓰기

    def test_a_name_inside_another_students_sentence_does_not_cut_it(self):
        cid = self.make_class(2, 1, ROSTER + ["한바다"])
        for text in ["가람이는 민지를 도와 실험을 끝까지 마침.", "김가람은 바다에 대한 글에서 근거를 들어 말함.",
                     "가람이는 나래한테 풀이 방법을 설명해 줌."]:
            notes, _, _ = self.split(cid, text)
            self.assertEqual(notes, [("김가람", text)], text)
        notes, _, _ = self.split(cid, "가람이는 발표를 맡고 나래는 기록을 맡음.")          # 둘 다 주인공이면 지금처럼 나눈다
        self.assertEqual([n for n, _ in notes], ["김가람", "이나래"])

    def test_numbers_mean_students_only_where_they_are_called(self):
        cid = self.make_class(2, 1, ROSTER)
        notes, _, _ = self.split(cid, "3번 발표 잘함. 5번은 질문을 많이 함. 그리고 4번 학생이 사회를 봄.")
        self.assertEqual([n for n, _ in notes], ["박다온", "정마루", "최라온"])
        self.assertEqual(notes[0][1], "발표 잘함.")
        notes, _, _ = self.split(cid, "[100:05] 이나래는 질문을 많이 함. [101:10] 모둠 활동을 이끎.")
        self.assertEqual(notes, [("이나래", "이나래는 질문을 많이 함. 모둠 활동을 이끎.")])     # 100분 넘는 시각 표시

    def test_two_students_with_one_name_are_left_for_the_teacher(self):
        cid = self.make_class(1, 4, ["김서연", "박하람", "이서연"])
        notes, loose, _ = self.split(cid, "서연이는 모둠 토의를 이끌었음. 하람이는 기록을 맡음. 이서연은 발표를 함.")
        self.assertEqual(notes, [("박하람", "하람이는 기록을 맡음."), ("이서연", "이서연은 발표를 함.")])
        self.assertEqual(loose, [("서연 (같은 이름 2명)", "서연이는 모둠 토의를 이끌었음.")])
        with connection() as c:
            roster = db.rows(c, "SELECT * FROM students WHERE class_id=?", (cid,))
        self.assertEqual(pipeline.match_student(roster, 3, "서연이")["name"], "이서연")      # 번호를 같이 들었으면 그 번호
        self.assertIsNone(pipeline.match_student(roster, None, "서연이"))
        twins = self.make_class(1, 5, ["김가람", "이나래", "김가람"])
        notes, loose, _ = self.split(twins, "김가람은 발표를 잘함. 나래는 질문함.")
        self.assertEqual([n for n, _ in notes], ["이나래"])
        self.assertEqual([h for h, _ in loose], ["김가람 (같은 이름 2명)"])

    def test_class_is_not_guessed_from_everyday_words(self):
        one = self.make_class(2, 1, ["김가람", "이나래", "박소리"])
        two = self.make_class(2, 2, ["정가람", "최다온"])
        _, _, cls = self.split(None, "이 반 아이들은 대체로 조용함. 다온이가 오늘 발표를 자원함.")
        self.assertIsNone(cls)
        notes, _, cls = self.split(None, "일반 선택 과목 설명을 함. 다온이가 질문을 많이 함.")
        self.assertEqual((cls, [n for n, _ in notes]), (None, ["최다온"]))
        notes, _, cls = self.split(None, "3번 발표 잘함. 소리가 질문을 많이 함.")              # 반을 모르면 번호를 쓰지 않는다
        self.assertEqual([n for n, _ in notes], ["박소리"])
        _, _, cls = self.split(None, "2학년 2반 수업. 다온이가 발표를 자원함.")
        self.assertEqual(cls, two)
        _, _, cls = self.split(None, "다온이가 1반과 한 토론에서 발표를 자원함.")               # 글 속의 '1반'
        self.assertIsNone(cls)
        _, _, cls = self.split(None, "다온이가 발표를 자원함.", title="1반 국어")               # 제목의 '1반'
        self.assertEqual(cls, one)

    def test_counts_and_question_numbers_stay_in_the_record(self):
        keep = ["발표를 3번 함", "3번 문제를 칠판에 나와서 풂", "스쿼트 10번 반복함", "문제 5번 틀림", "이번 시간에 발표함",
                "일반 선택 과목을 고름", "이 반 아이들은 조용함", "3반과 축구 경기를 함"]
        for text in keep:
            self.assertEqual(pipeline.strip_class_words(text), text)
        self.assertEqual(pipeline.strip_class_words("2학년 6반 3번 김가람은 발표함"), "김가람은 발표함")
        self.assertEqual(pipeline.strip_class_words("3번은 발표를 잘함"), "발표를 잘함")
        self.assertEqual(pipeline.strip_class_words("이학년 육반 수업에서 발표함"), "수업에서 발표함")


class MaskTests(unittest.TestCase):
    def masker(self):
        people = ["김가람", "조대한", "이지은", "한결", "김서연", "이서연", "박민지", "남궁지우", "한가람 A", "이나래", "서성은", "박소리"]
        return namemask.Masker([{"name": n, "aliases": "밍지" if n == "박민지" else ""} for n in people])

    def test_common_words_are_sent_as_written(self):
        m = self.masker()
        for text in ["환경 문제에 대한 관심이 높음.", "학생이 지은 시를 낭독함.", "설문을 조사한 결과를 표로 정리함.",
                     "가능성은 충분함. 목소리가 큼."]:
            self.assertEqual(m.mask(text), text)

    def test_roster_names_never_go_out(self):
        m = self.masker()
        text = ("서연이 발표를 잘함. 서연이만 남음. 나래보다 빠름. 나래였음. 나래로 정함. 지우가 발표함. 방민지와 밍지가 기록함. "
                "한가람 A와 짝 활동을 함. 대한이와 토론함. 한결이가 도움. 이지은과 소리가 질문함. 가람이까지 참여함.")
        out = m.mask(text)
        for part in ["서연", "나래", "지우", "민지", "밍지", "가람", "대한이", "한결", "지은", "소리"]:
            self.assertNotIn(part, out, out)
        back = m.unmask(out)
        self.assertIn("서연이 발표를 잘함", back)            # 같은 이름이 둘이면 누구라고 정하지 않고 그대로
        self.assertIn("이나래보다 빠름", back)
        self.assertIn("박민지와 박민지가 기록함", back)
        self.assertIn("한가람 A와 짝 활동", back)            # 이름에 띄어쓰기가 있어도 오류 없이

    def test_only_numbers_that_were_sent_come_back_as_names(self):
        m = self.masker()
        self.assertEqual(m.mask("김가람은 성실함."), "학생1은 성실함.")
        self.assertEqual(m.unmask("학생1은 학생3명과 모둠을 이룸. 학생2와 학생99도 함께함."),
                         "김가람은 학생3명과 모둠을 이룸. 학생2와 학생99도 함께함.")

    def test_teacher_can_put_a_common_word_back_and_send(self):
        m = self.masker()
        reviewed = "환경 문제에 대한 관심이 높아 학생3과 토론함."
        self.assertEqual(privacy_review.sanitize(reviewed, m, reviewed=True), reviewed)   # 다시 가려지지 않아 «다시 확인»이 되풀이되지 않는다


class DraftCleanupTests(unittest.TestCase):
    def test_own_name_is_removed_but_words_are_kept(self):
        clean = lambda name, text: prompts.clean_draft(text, {"name": name})
        self.assertEqual(clean("박지수", "지수함수의 그래프를 그리고 지수법칙을 설명함. 지수는 발표도 함."), "지수함수의 그래프를 그리고 지수법칙을 설명함. 발표도 함.")
        self.assertEqual(clean("박소리", "목소리가 또렷하고 소리가 질문함."), "목소리가 또렷하고 질문함.")
        self.assertEqual(clean("김민주", "민주주의의 원리를 설명함."), "민주주의의 원리를 설명함.")
        self.assertEqual(clean("박재현", "실험 결과를 재현함."), "실험 결과를 재현함.")
        self.assertEqual(clean("김지우", "틀린 답을 지우고 다시 씀. 지우한테 질문이 많음."), "틀린 답을 지우고 다시 씀. 학생한테 질문이 많음.")
        self.assertEqual(clean("김대한", "환경 문제에 대한 관심이 높음. 대한이는 성실함."), "환경 문제에 대한 관심이 높음. 성실함.")
        self.assertEqual(clean("남궁지우", "지우는 발표를 맡음. 남궁지우가 정리함."), "발표를 맡음. 정리함.")
        self.assertEqual(clean("김민지", "김민지는 2026년 10월 24일에 일반 화학의 원리를 이해함. 이 반 친구들과 협력함."),
                         "일반 화학의 원리를 이해함. 이 반 친구들과 협력함.")

    def test_dates_stay_in_letters_to_parents(self):
        text = "숙제는 12월 5일까지 해 오면 좋겠어요. 오늘 수업은 잘했어요."
        self.assertEqual(prompts.clean_draft(text, {"name": "김민지"}, "lesson_msg"), text)
        self.assertEqual(prompts.clean_draft("12월 5일에 발표함.", {"name": "김민지"}, "subject"), "발표함.")

    def test_contact_filter_leaves_years_and_formulas_alone(self):
        for text in ["임진왜란(1592-1598)의 원인을 발표함", "1500-2000자 분량으로 씀", "ISBN 9788901234567", "x²+2x+1, H₂O, 10⁻³, ①번"]:
            self.assertEqual(privacy_review.redact_contacts(text), text)
        for text in ["010/1234/5678", "010·1234·5678", "1588-1234", "900101-1234567", "9001011234567"]:
            self.assertNotIn(text, privacy_review.redact_contacts(text))

    def test_forbidden_check_has_fewer_false_alarms_and_gaps(self):
        for text in ["해외 사례와 비교", "조선 유학 사상", "수상한 점을 발견", "설문 대상을 정하고", "발명 아이디어 수업", "부모 세대와 자녀 세대"]:
            self.assertEqual(prompts.check_forbidden(text), [], text)
        for text, word in [("전국연합학력평가 수학 1등급", "학력평가"), ("교내 장학금 대상자", "장학금"), ("금상을 수상한 경험", "수상"),
                           ("대상을 받음", "대상을"), ("해외 봉사 활동", "해외"), ("미국 유학 경험", "유학"), ("부모님이 의사", "부모")]:
            self.assertIn(word, prompts.check_forbidden(text), text)

    def test_numbered_list_keeps_its_numbers_when_sentences_are_split(self):
        self.assertEqual(trim.sentences("1. 실험 설계를 주도함. 2. 결과를 표로 정리함. 12. 발표를 맡음. 평균은 3.5. 끝."),
                         ["1. 실험 설계를 주도함.", "2. 결과를 표로 정리함.", "12. 발표를 맡음.", "평균은 3.5.", "끝."])


class BatchPasteTests(Base):
    def test_students_without_numbers_get_their_own_drafts(self):
        y, s = term()
        with connection() as c:
            cid = c.execute("INSERT INTO classes(year,semester,grade,class_no,subject,kind,label) VALUES(?,?,NULL,NULL,'','동아리','과학 탐구반')", (y, s)).lastrowid
            for pad in range(8):   # 내부 번호가 6 · 7 쯤 되도록 자리를 채운다
                c.execute("INSERT INTO students(class_id,number,name) VALUES(?,?,?)", (cid, 20 + pad, "자리%d" % pad))
            a = c.execute("INSERT INTO students(class_id,number,name) VALUES(?,NULL,'김가람')", (cid,)).lastrowid
            b = c.execute("INSERT INTO students(class_id,number,name) VALUES(?,NULL,'이나래')", (cid,)).lastrowid
            n = c.execute("INSERT INTO students(class_id,number,name) VALUES(?,?,'박다온')", (cid, a)).lastrowid   # 김가람의 내부 번호와 같은 번호
            rows = {r["id"]: r for r in db.rows(c, "SELECT * FROM students WHERE class_id=?", (cid,))}
        tags = [prompts.batch_tag(rows[i]) for i in (a, b, n)]
        self.assertEqual(tags, ["가%d" % a, "가%d" % b, "%d번" % a])
        self.assertEqual(len(set(tags)), 3)
        pasted = "[가%d] 현미경 관찰 결과를 정리하여 발표함.\n[%d번] 실험 도구를 준비함.\n[가%d] 관찰 일지를 꾸준히 씀." % (a, a, b)
        res = server.drafts_batch_preview(None, {}, {"class_id": cid, "area": "club", "text": pasted})
        self.assertEqual([(i["name"], i["content"]) for i in res["items"]],
                         [("김가람", "현미경 관찰 결과를 정리하여 발표함."), ("박다온", "실험 도구를 준비함."), ("이나래", "관찰 일지를 꾸준히 씀.")])
        self.assertEqual(res["issues"], [])


if __name__ == '__main__':
    unittest.main()
