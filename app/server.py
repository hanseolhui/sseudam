# -*- coding: utf-8 -*-
"""쓰담 로컬 서버. 실행: python3 app/server.py"""
import datetime
from contextlib import closing
import json
import mimetypes
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import db  # noqa: E402
import cloudai  # noqa: E402
import plus  # noqa: E402
import gemini  # noqa: E402
import localai  # noqa: E402
import pipeline  # noqa: E402
import platform_util  # noqa: E402
import prompts  # noqa: E402
import sheets  # noqa: E402
import sync_text  # noqa: E402
import telemetry  # noqa: E402
import relay  # noqa: E402
import trash  # noqa: E402
import update  # noqa: E402
import version  # noqa: E402
import watcher  # noqa: E402
import whisper  # noqa: E402

HOST, PORT = "127.0.0.1", int(os.environ.get("SETEUK_PORT", "8765"))
STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
ALLOWED_HOSTS = {"127.0.0.1:%d" % PORT, "localhost:%d" % PORT}

ROUTES = []


def route(method, pattern):
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), fn))
        return fn
    return deco


class ApiError(Exception):
    def __init__(self, msg, code=400):
        Exception.__init__(self, msg)
        self.code = code


def now_str():
    return datetime.datetime.now().strftime("%Y-%m-%d %H:%M")


def _int(v, default=None):
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def open_in_finder(path, reveal=False):
    platform_util.open_path(path, reveal)


# ───────────────────────── 대시보드 ─────────────────────────

def term_range(year, sem):
    """학기 날짜 범위 [시작, 끝). 1학기 3~8월, 2학기 9월~이듬해 2월."""
    if sem == 1:
        return "%04d-03-01" % year, "%04d-09-01" % year
    return "%04d-09-01" % year, "%04d-03-01" % (year + 1)


def current_term(today=None):
    d = today or datetime.date.today()
    if 3 <= d.month <= 8:
        return d.year, 1
    return (d.year, 2) if d.month >= 9 else (d.year - 1, 2)


@route("GET", "/api/dashboard")
def dashboard(h, q, body):
    year, sem = _int(q.get("year")), _int(q.get("semester"))
    if year and sem in (1, 2):
        cf = "SELECT id FROM classes WHERE year=%d AND semester=%d" % (year, sem)
        t0, t1 = term_range(year, sem)
        rf = "(r.class_id IN (%s) OR (r.class_id IS NULL AND r.recorded_at >= '%s' AND r.recorded_at < '%s'))" % (cf, t0, t1)
    else:
        cf, t0, t1 = "SELECT id FROM classes", None, None
        rf = "1=1"
    sf = "SELECT id FROM students WHERE class_id IN (%s)" % cf
    conn = db.connect()
    try:
        one = lambda sql: conn.execute(sql).fetchone()[0]  # noqa: E731
        t = {
            "classes": one("SELECT COUNT(*) FROM classes WHERE id IN (%s)" % cf),
            "students": one("SELECT COUNT(*) FROM students WHERE class_id IN (%s)" % cf),
            "recordings": one("SELECT COUNT(*) FROM recordings r WHERE %s" % rf),
            "notes": one("SELECT COUNT(*) FROM notes WHERE student_id IN (%s)" % sf),
            "with_notes": one("SELECT COUNT(DISTINCT student_id) FROM notes WHERE student_id IN (%s)" % sf),
            "drafted": one("SELECT COUNT(DISTINCT student_id) FROM drafts WHERE student_id IN (%s)" % sf),
            "finalized": one("SELECT COUNT(DISTINCT student_id) FROM drafts WHERE status='확정' AND student_id IN (%s)" % sf),
            "pending_review": one("SELECT COUNT(*) FROM recordings r WHERE r.status IN ('확인필요','오류','보관됨') AND %s" % rf),
            "all_classes": one("SELECT COUNT(*) FROM classes"),
        }
        classes = db.rows(conn, """
            SELECT c.*,
              (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id) AS students,
              (SELECT COUNT(DISTINCT n.student_id) FROM notes n JOIN students s ON s.id=n.student_id WHERE s.class_id=c.id) AS with_notes,
              (SELECT COUNT(*) FROM notes n JOIN students s ON s.id=n.student_id WHERE s.class_id=c.id) AS notes,
              (SELECT COUNT(DISTINCT d.student_id) FROM drafts d JOIN students s ON s.id=d.student_id WHERE s.class_id=c.id) AS drafted,
              (SELECT COUNT(DISTINCT d.student_id) FROM drafts d JOIN students s ON s.id=d.student_id WHERE s.class_id=c.id AND d.status='확정') AS finalized,
              (SELECT COUNT(*) FROM recordings r WHERE r.class_id=c.id) AS recordings
            FROM classes c WHERE c.id IN (%s) ORDER BY c.year DESC, c.semester DESC, (c.grade IS NULL), c.grade, c.class_no, c.subject""" % cf)
        for c in classes:
            c["label"] = db.class_label(c)
        today = datetime.date.today()
        if t1:
            end = datetime.date.fromisoformat(t1) - datetime.timedelta(days=1)
            today = min(today, end)  # 지난 학기는 그 학기 마지막 주까지
        start = (today - datetime.timedelta(weeks=11)).isoformat()
        weekly_raw = db.rows(conn, "SELECT date, kind, COUNT(*) AS n FROM notes WHERE date >= ? AND student_id IN (%s) "
                                   "GROUP BY date, kind" % sf, (start,))
        weeks = []
        monday = today - datetime.timedelta(days=today.weekday())
        for i in range(11, -1, -1):
            ws = monday - datetime.timedelta(weeks=i)
            weeks.append({"start": ws.isoformat(), "label": "%d/%d" % (ws.month, ws.day), "수업": 0, "상담": 0})
        for r in weekly_raw:
            try:
                d = datetime.date.fromisoformat(r["date"][:10])
            except (TypeError, ValueError):
                continue
            idx = 11 - (monday - (d - datetime.timedelta(days=d.weekday()))).days // 7
            if 0 <= idx < 12:
                key = "상담" if r["kind"] == "상담" else "수업"
                weeks[idx][key] += r["n"]
        needy = db.rows(conn, """
            SELECT s.id, s.number, s.name, c.grade, c.class_no, c.subject, c.kind,
                   (SELECT COUNT(*) FROM notes n WHERE n.student_id=s.id) AS notes,
                   (SELECT MAX(date) FROM notes n WHERE n.student_id=s.id) AS last_date
            FROM students s JOIN classes c ON c.id=s.class_id WHERE c.id IN (%s)
            ORDER BY notes ASC, last_date ASC, c.grade, c.class_no, s.number LIMIT 12""" % cf)
        for n in needy:
            n["label"] = db.class_label(n)
        categories = db.rows(conn, "SELECT COALESCE(NULLIF(category,''),'기타') AS category, COUNT(*) AS n "
                                   "FROM notes WHERE student_id IN (%s) GROUP BY 1 ORDER BY n DESC" % sf)
        recent = db.rows(conn, """SELECT r.id, r.title, r.kind, r.status, r.recorded_at, c.grade, c.class_no, c.subject, c.kind AS ckind,
                   (SELECT COUNT(*) FROM notes n WHERE n.recording_id=r.id) AS notes
                   FROM recordings r LEFT JOIN classes c ON c.id=r.class_id WHERE %s
                   ORDER BY r.recorded_at DESC, r.id DESC LIMIT 8""" % rf)
        for r in recent:
            r["label"] = db.class_label(dict(r, kind=r.get("ckind"))) if (r.get("grade") or r.get("subject")) else "학급 미지정"
        return {"totals": t, "classes": classes, "weeks": weeks, "needy": needy,
                "categories": categories, "recent": recent}
    finally:
        conn.close()


@route("GET", "/api/term")
def term_now(h, q, b):
    y, s = current_term()
    return {"year": y, "semester": s}


# ───────────────────────── 검색 ─────────────────────────

def _snippet(text, term, before=40, after=70):
    text = " ".join((text or "").split())
    i = text.lower().find(term.lower())
    if i < 0:
        return text[:before + after] + ("…" if len(text) > before + after else "")
    a, z = max(0, i - before), min(len(text), i + len(term) + after)
    return ("…" if a else "") + text[a:z] + ("…" if z < len(text) else "")


@route("GET", "/api/search")
def search(h, q, b):
    term = (q.get("q") or "").strip()[:80]
    out = {"q": term, "classes": [], "students": [], "notes": [], "recordings": []}
    if not term:
        return out
    like = "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    esc = " ESCAPE '\\'"
    conn = db.connect()
    try:
        cls = db.rows(conn, "SELECT c.*, (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id) AS students FROM classes c "
                            "WHERE c.subject LIKE ?" + esc + " OR (CAST(c.grade AS TEXT) || '-' || CAST(c.class_no AS TEXT)) LIKE ?" + esc +
                            " ORDER BY c.year DESC, c.semester DESC, c.grade, c.class_no LIMIT 10", (like, like))
        for c in cls:
            c["label"] = db.class_label(c)
        out["classes"] = cls
        st = db.rows(conn, """SELECT s.id, s.number, s.name, s.aliases, c.id AS class_id, c.year, c.semester, c.grade, c.class_no,
                   c.subject, c.kind, (SELECT COUNT(*) FROM notes n WHERE n.student_id=s.id) AS notes
                   FROM students s JOIN classes c ON c.id=s.class_id
                   WHERE s.name LIKE ?""" + esc + " OR s.aliases LIKE ?" + esc + """
                   ORDER BY c.year DESC, c.semester DESC, c.grade, c.class_no, s.number LIMIT 20""", (like, like))
        for s in st:
            s["label"] = db.class_label(s)
        out["students"] = st
        notes = db.rows(conn, """SELECT n.id, n.student_id, n.date, n.kind AS nkind, n.category, n.content, n.evidence,
                   s.name, s.number, c.year, c.semester, c.grade, c.class_no, c.subject, c.kind
                   FROM notes n JOIN students s ON s.id=n.student_id JOIN classes c ON c.id=s.class_id
                   WHERE n.content LIKE ?""" + esc + " OR n.evidence LIKE ?" + esc + """
                   ORDER BY n.date DESC, n.id DESC LIMIT 30""", (like, like))
        for n in notes:
            n["label"] = db.class_label(n)
            n["snippet"] = _snippet(n["content"] if term.lower() in (n["content"] or "").lower() else n["evidence"], term)
            n.pop("evidence", None)
            n.pop("content", None)
        out["notes"] = notes
        recs = db.rows(conn, """SELECT r.id, r.title, r.kind AS rkind, r.recorded_at, r.status, r.transcript,
                   c.year, c.semester, c.grade, c.class_no, c.subject, c.kind
                   FROM recordings r LEFT JOIN classes c ON c.id=r.class_id
                   WHERE r.title LIKE ?""" + esc + " OR r.transcript LIKE ?" + esc + """
                   ORDER BY r.recorded_at DESC, r.id DESC LIMIT 15""", (like, like))
        for r in recs:
            r["label"] = db.class_label(r) if (r.get("grade") or r.get("subject")) else "학급 미지정"
            r["snippet"] = "" if term.lower() in (r["title"] or "").lower() else _snippet(r["transcript"], term)
            r.pop("transcript", None)
        out["recordings"] = recs
        return out
    finally:
        conn.close()


# ───────────────────────── 휴지통 ─────────────────────────

@route("GET", "/api/trash")
def trash_list(h, q, b):
    return trash.listing()


@route("POST", "/api/trash/restore")
def trash_restore(h, q, b):
    return trash.restore(int(b["id"]))


@route("POST", "/api/trash/delete")
def trash_delete(h, q, b):
    return {"ok": True, "deleted": trash.purge(trash_id=int(b["id"]))}


@route("POST", "/api/trash/empty")
def trash_empty(h, q, b):
    return {"ok": True, "deleted": trash.purge(everything=True)}


# ───────────────────────── 학급 / 학생 ─────────────────────────

@route("GET", "/api/classes")
def classes_list(h, q, body):
    conn = db.connect()
    cs = db.rows(conn, """SELECT c.*, (SELECT COUNT(*) FROM students s WHERE s.class_id=c.id) AS students,
                          (SELECT COUNT(*) FROM notes n JOIN students s ON s.id=n.student_id WHERE s.class_id=c.id) AS notes
                          FROM classes c ORDER BY c.year DESC, c.semester DESC, (c.grade IS NULL), c.grade, c.class_no, c.subject""")
    conn.close()
    for c in cs:
        c["label"] = db.class_label(c)
    return {"classes": cs}


@route("POST", "/api/classes/save")
def classes_save(h, q, b):
    kind = b.get("kind") if b.get("kind") in db.CLASS_KINDS else "교과"
    vals = (_int(b.get("year"), datetime.date.today().year), _int(b.get("semester"), 1),
            _int(b.get("grade")), _int(b.get("class_no")), (b.get("subject") or "").strip(), kind)
    if kind in ("교과", "담임") and (not vals[2] or not vals[3]):
        raise ApiError("학년과 반을 입력하세요.")
    if (kind in ("동아리", "기타") or kind in db.NAMED_KINDS) and not vals[4]:
        raise ApiError("%s 이름을 입력하세요." % {"동아리": "동아리", "유아반": "반", "학원·과외": "반 · 수업", "PT·필라테스": "수업"}.get(kind, "모둠"))
    conn = db.connect()
    if b.get("id"):
        conn.execute("UPDATE classes SET year=?, semester=?, grade=?, class_no=?, subject=?, kind=? WHERE id=?",
                     vals + (int(b["id"]),))
        cid = int(b["id"])
    else:
        cid = conn.execute("INSERT INTO classes(year, semester, grade, class_no, subject, kind) VALUES (?,?,?,?,?,?)",
                           vals).lastrowid
    conn.commit()
    conn.close()
    return {"ok": True, "id": cid}


@route("POST", "/api/classes/copy")
def classes_copy(h, q, b):
    """새 학기 준비: 학급 명단(번호·이름·별칭)을 다른 학기의 새 학급으로 복사. 관찰기록·초안은 복사하지 않음."""
    year, sem = _int(b.get("year")), _int(b.get("semester"))
    if not year or sem not in (1, 2):
        raise ApiError("옮길 학기를 고르세요.")
    items = b.get("items") or []
    if not items:
        raise ApiError("복사할 학급을 고르세요.")
    copy_memo = bool(b.get("memo"))
    conn = db.connect()
    made, added, ids = 0, 0, []
    try:
        for it in items:
            src = db.row(conn, "SELECT * FROM classes WHERE id=?", (int(it["id"]),))
            if not src:
                continue
            kind = it.get("kind") if it.get("kind") in db.CLASS_KINDS else (src.get("kind") or "교과")
            grade = _int(it.get("grade"), src.get("grade")) if "grade" in it else src.get("grade")
            class_no = _int(it.get("class_no"), src.get("class_no")) if "class_no" in it else src.get("class_no")
            subject = (it.get("subject") if "subject" in it else src.get("subject") or "") or ""
            subject = subject.strip()
            ex = db.row(conn, "SELECT id FROM classes WHERE year=? AND semester=? AND IFNULL(grade,0)=IFNULL(?,0) "
                              "AND IFNULL(class_no,0)=IFNULL(?,0) AND IFNULL(subject,'')=? AND IFNULL(kind,'교과')=?",
                        (year, sem, grade, class_no, subject, kind))
            if ex:
                cid = ex["id"]
            else:
                cid = conn.execute("INSERT INTO classes(year, semester, grade, class_no, subject, kind) VALUES (?,?,?,?,?,?)",
                                   (year, sem, grade, class_no, subject, kind)).lastrowid
                made += 1
            ids.append(cid)
            if cid == src["id"]:
                continue
            have = {r["name"] for r in db.rows(conn, "SELECT name FROM students WHERE class_id=?", (cid,))}
            for st in db.rows(conn, "SELECT * FROM students WHERE class_id=? ORDER BY number, id", (src["id"],)):
                if st["name"] in have:
                    continue
                conn.execute("INSERT INTO students(class_id, number, name, aliases, memo) VALUES (?,?,?,?,?)",
                             (cid, st["number"], st["name"], st.get("aliases") or "", (st.get("memo") or "") if copy_memo else ""))
                added += 1
        conn.commit()
    finally:
        conn.close()
    return {"ok": True, "classes": made, "students": added, "ids": ids}


@route("POST", "/api/classes/delete")
def classes_delete(h, q, b):
    conn = db.connect()
    tid = trash.move(conn, "class", b["id"])
    conn.commit()
    conn.close()
    return {"ok": True, "trash_id": tid}


@route("POST", "/api/classes/context")
def class_context_save(h, q, b):
    """초안에 함께 쓰는 수업 정보: 종목·단원 / 배우는 역량 / 교사의 철학 (학급·영역별)"""
    cid = _int(b.get("class_id"))
    if not cid:
        raise ApiError("학급을 골라 주세요.")
    area = b.get("area") or "subject"
    vals = tuple((b.get(k) or "").strip()[:2000] for k in ("topic", "competencies", "philosophy"))
    conn = db.connect()
    conn.execute("INSERT OR REPLACE INTO class_context(class_id, area, topic, competencies, philosophy) VALUES (?,?,?,?,?)",
                 (cid, area) + vals)
    conn.commit()
    conn.close()
    return {"ok": True}


@route("POST", "/api/students/target")
def student_target_save(h, q, b):
    """학생별 초안 분량(NEIS 바이트). 비우면 영역 기본 한도를 씀"""
    sid = _int(b.get("student_id"))
    if not sid:
        raise ApiError("학생을 골라 주세요.")
    area = b.get("area") or "subject"
    n = _int(b.get("bytes"))
    conn = db.connect()
    if n and n > 0:
        conn.execute("INSERT OR REPLACE INTO student_targets(student_id, area, bytes) VALUES (?,?,?)", (sid, area, min(n, 6000)))
    else:
        conn.execute("DELETE FROM student_targets WHERE student_id=? AND area=?", (sid, area))
    conn.commit()
    conn.close()
    return {"ok": True, "bytes": n if n and n > 0 else None}


@route("GET", r"/api/classes/(\d+)")
def class_detail(h, q, b, cid):
    conn = db.connect()
    try:
        c = db.row(conn, "SELECT * FROM classes WHERE id=?", (int(cid),))
        if not c:
            raise ApiError("학급이 없습니다.", 404)
        c["label"] = db.class_label(c)
        kind = c.get("kind") or "교과"
        areas = db.areas_for_kind(kind)
        area = q.get("area") if q.get("area") in [a["id"] for a in areas] else areas[0]["id"]
        settings = db.get_settings(conn)
        students = db.rows(conn, """
            SELECT s.*, (SELECT MAX(date) FROM notes n WHERE n.student_id=s.id) AS last_date
            FROM students s WHERE s.class_id=? ORDER BY s.number, s.name""", (int(cid),))
        for st in students:
            notes = db.rows(conn, "SELECT area FROM notes WHERE student_id=?", (st["id"],))
            st["notes"] = len(notes)
            st["area_notes"] = sum(1 for n in notes if db.note_in_area(n, kind, area))
            d = db.row(conn, "SELECT id, status, bytes, content FROM drafts WHERE student_id=? AND area=? "
                             "ORDER BY (status='확정') DESC, id DESC LIMIT 1", (st["id"], area))
            latest = db.row(conn, "SELECT MAX(id) AS id FROM drafts WHERE student_id=? AND area=?", (st["id"], area))
            st["has_newer_draft"] = bool(d and latest["id"] > d["id"])
            st["draft_status"] = d["status"] if d else None
            st["draft_bytes"] = d["bytes"] if d else None
            st["draft"] = d["content"] if d else None
            t = db.row(conn, "SELECT bytes FROM student_targets WHERE student_id=? AND area=?", (st["id"], area))
            st["byte_target"] = t["bytes"] if t else None
        ctx = db.row(conn, "SELECT topic, competencies, philosophy FROM class_context WHERE class_id=? AND area=?",
                     (int(cid), area)) or {"topic": "", "competencies": "", "philosophy": ""}
        return {"class": c, "students": students, "areas": areas, "area": area, "context": ctx,
                "byte_limit": db.area_limit(area, settings)}
    finally:
        conn.close()


def parse_roster(text):
    """'1 김민수', '1\t김민수', '1번 김민수', '김민수' 형식을 모두 허용. [(번호 또는 None, 이름)]"""
    out = []
    for line in (text or "").splitlines():
        line = line.strip()
        if not line:
            continue
        cells = [x for x in re.split(r"[\t,]+|\s{2,}", line) if x.strip()]
        if len(cells) == 1:
            cells = line.split()
        num, name = None, None
        for cell in cells:
            cell = cell.strip()
            m = re.fullmatch(r"(\d{1,5})\s*번?", cell)  # 번호 또는 학번(20315)
            if m and num is None:
                num = int(m.group(1))
            elif re.fullmatch(r"[가-힣A-Za-z·\s]{2,20}", cell) and name is None:
                name = cell.replace(" ", "")
        if not name:
            continue
        out.append((num, name))
    return out


def roster_plan(conn, cid, text):
    """붙여넣은 명단을 어떻게 넣을지: 번호를 쓴 줄은 그 번호로(같은 번호가 있으면 이름을 바꿈),
    번호 없이 이름만 쓴 줄은 이 반 마지막 번호 다음부터 차례로 — 이미 있는 이름은 건너뜀 (기존 학생을 덮어쓰지 않게)."""
    rows = db.rows(conn, "SELECT id, number, name FROM students WHERE class_id=?", (cid,))
    by_no = {r["number"]: r for r in rows if r["number"] is not None}
    names = {r["name"] for r in rows}
    parsed = parse_roster(text)
    taken = set(by_no) | {n for n, _ in parsed if n is not None}   # 번호를 쓴 줄의 번호는 자동 번호가 피함
    # 번호가 밀린 명단(앞에 한 명이 들어와 모두 한 칸씩 밀림)에서는, 그 번호에 있던 학생이 다른 번호로 옮겨 간다.
    # 이것을 '이름 바꿈'으로 보면 옮겨 간 학생의 기록 · 초안이 새 학생 것이 되어 버린다.
    pasted_no = {}
    for n, nm in parsed:
        if n is not None and nm not in pasted_no:
            pasted_no[nm] = n
    twice = {r["name"] for r in rows if sum(1 for x in rows if x["name"] == r["name"]) > 1}

    def moving(r):
        return r["name"] not in twice and r["name"] in pasted_no and pasted_no[r["name"]] != r["number"]
    nxt = max([r["number"] or 0 for r in rows] + [0]) + 1
    plan, seen = [], set()
    for num, name in parsed:
        if name in seen:
            continue
        seen.add(name)
        if num is None:
            if name in names:
                plan.append({"number": next((r["number"] for r in rows if r["name"] == name), None), "name": name, "action": "skip"})
                continue
            while nxt in taken:
                nxt += 1
            num = nxt
            taken.add(num)
        elif name in names:
            cur = next(r for r in rows if r["name"] == name)
            if cur["number"] != num and (num not in by_no or moving(by_no[num])):   # 같은 학생, 번호만 바뀜 (전학 등으로 번호가 밀린 명단)
                plan.append({"number": num, "name": name, "action": "renumber", "id": cur["id"], "old": cur["number"]})
            else:   # 그 번호에 다른 학생이 있으면 같은 이름을 하나 더 만들지 않음
                plan.append({"number": cur["number"], "name": name, "action": "skip"})
            continue
        ex = by_no.get(num)
        if ex and ex["name"] == name:
            plan.append({"number": num, "name": name, "action": "skip"})
        elif ex and moving(ex):   # 그 번호의 학생은 다른 번호로 옮겨 감 → 이름 바꿈이 아니라 새 학생
            plan.append({"number": num, "name": name, "action": "add"})
        elif ex:
            plan.append({"number": num, "name": name, "action": "update", "id": ex["id"], "old": ex["name"]})
        else:
            plan.append({"number": num, "name": name, "action": "add"})
    return plan


@route("POST", "/api/students/bulk_preview")
def students_bulk_preview(h, q, b):
    conn = db.connect()
    try:
        return {"plan": roster_plan(conn, int(b["class_id"]), b.get("text", ""))}
    finally:
        conn.close()


@route("POST", "/api/students/bulk")
def students_bulk(h, q, b):
    cid = int(b["class_id"])
    conn = db.connect()
    plan = roster_plan(conn, cid, b.get("text", ""))
    if not plan:
        conn.close()
        raise ApiError("명단을 읽지 못했습니다. 한 줄에 이름 하나씩(또는 '번호 이름') 붙여넣으세요.")
    added, updated = 0, 0
    for p in plan:
        if p["action"] == "update":
            conn.execute("UPDATE students SET name=? WHERE id=?", (p["name"], p["id"]))
            updated += 1
        elif p["action"] == "renumber":
            conn.execute("UPDATE students SET number=? WHERE id=?", (p["number"], p["id"]))
            updated += 1
        elif p["action"] == "add":
            conn.execute("INSERT INTO students(class_id, number, name) VALUES (?,?,?)", (cid, p["number"], p["name"]))
            added += 1
    conn.commit()
    conn.close()
    return {"ok": True, "added": added, "updated": updated}


@route("POST", "/api/students/save")
def students_save(h, q, b):
    name = (b.get("name") or "").strip()
    if not name:
        raise ApiError("이름을 입력하세요.")
    conn = db.connect()
    vals = (_int(b.get("number")), name, (b.get("aliases") or "").strip(), (b.get("memo") or "").strip())
    if b.get("id"):
        conn.execute("UPDATE students SET number=?, name=?, aliases=?, memo=? WHERE id=?", vals + (int(b["id"]),))
        sid = int(b["id"])
    else:
        sid = conn.execute("INSERT INTO students(number, name, aliases, memo, class_id) VALUES (?,?,?,?,?)",
                           vals + (int(b["class_id"]),)).lastrowid
    conn.commit()
    conn.close()
    return {"ok": True, "id": sid}


@route("POST", "/api/students/delete")
def students_delete(h, q, b):
    conn = db.connect()
    tid = trash.move(conn, "student", b["id"])
    conn.commit()
    conn.close()
    return {"ok": True, "trash_id": tid}


@route("GET", r"/api/students/(\d+)")
def student_detail(h, q, b, sid):
    conn = db.connect()
    try:
        s = db.row(conn, "SELECT * FROM students WHERE id=?", (int(sid),))
        if not s:
            raise ApiError("학생이 없습니다.", 404)
        c = db.row(conn, "SELECT * FROM classes WHERE id=?", (s["class_id"],))
        c["label"] = db.class_label(c)
        notes = db.rows(conn, """SELECT n.*, r.title AS rec_title, r.audio_path IS NOT NULL AS has_audio
                                 FROM notes n LEFT JOIN recordings r ON r.id=n.recording_id
                                 WHERE n.student_id=? ORDER BY n.date DESC, n.id DESC""", (int(sid),))
        drafts = db.rows(conn, "SELECT * FROM drafts WHERE student_id=? ORDER BY id DESC", (int(sid),))
        import quality
        rated = quality.rated_draft_ids(conn, int(sid))
        for d in drafts:
            d["rated"] = d["id"] in (rated or ())
            d["rating_available"] = rated is not None
            d["forbidden"] = prompts.check_forbidden(d["content"]) if (d.get("area") or "subject") in db.SCHOOL_AREA_IDS else []
            try:   # 관찰기록에 견줘 확인할 거리 (빠진 한정 기록 · 기록에 없는 변화 표현)
                d["review"] = prompts.review_hints(d["content"], json.loads(d.get("sources") or "[]"), keep_weak=not prompts.omit_weak(db.get_settings(conn)))
            except Exception:
                d["review"] = {"missing": [], "added": [], "negative": [], "uncovered": []}
        siblings = db.rows(conn, "SELECT id, number, name FROM students WHERE class_id=? ORDER BY number, name",
                           (s["class_id"],))
        kind = c.get("kind") or "교과"
        settings = db.get_settings(conn)
        targets = {t["area"]: t["bytes"] for t in db.rows(conn, "SELECT area, bytes FROM student_targets WHERE student_id=?", (int(sid),))}
        # 학생별 목표 분량이 있으면 그 영역 한도로 씀
        areas = [dict(a, limit=targets.get(a["id"]) or db.area_limit(a["id"], settings),
                      default_limit=db.area_limit(a["id"], settings), target=targets.get(a["id"]))
                 for a in db.areas_for_kind(kind)]
        for n in notes:
            n["area_eff"] = db.note_area(n, kind)
        return {"student": s, "class": c, "notes": notes, "drafts": drafts, "siblings": siblings,
                "areas": areas, "byte_limit": areas[0]["limit"]}
    finally:
        conn.close()


# ───────────────────────── 관찰기록 ─────────────────────────

@route("POST", "/api/notes/save")
def notes_save(h, q, b):
    content = (b.get("content") or "").strip()
    if not content:
        raise ApiError("내용을 입력하세요.")
    use_in_draft = bool(b["use_in_draft"]) if "use_in_draft" in b else None
    conn = db.connect()
    if b.get("id"):
        conn.execute("UPDATE notes SET student_id=COALESCE(?, student_id), date=?, kind=?, category=?, content=?, "
                     "use_in_draft=COALESCE(?, use_in_draft), area=? WHERE id=?",
                     (_int(b.get("student_id")), b.get("date") or datetime.date.today().isoformat(),
                      b.get("kind") or "수업", b.get("category") or "", content,
                      use_in_draft, b.get("area") or "", int(b["id"])))
    else:
        conn.execute("INSERT INTO notes(student_id, date, kind, category, content, recording_id, use_in_draft, area) "
                     "VALUES (?,?,?,?,?,?,COALESCE(?,1),?)",
                     (int(b["student_id"]), b.get("date") or datetime.date.today().isoformat(),
                      b.get("kind") or "수업", b.get("category") or "", content, _int(b.get("recording_id")), use_in_draft,
                      b.get("area") or ""))
    conn.commit()
    conn.close()
    return {"ok": True}


@route("POST", "/api/notes/delete")
def notes_delete(h, q, b):
    conn = db.connect()
    tid = trash.move(conn, "note", b["id"])
    conn.commit()
    conn.close()
    return {"ok": True, "trash_id": tid}


# ───────────────────────── 녹음 ─────────────────────────

@route("GET", "/api/recordings")
def recordings_list(h, q, b):
    conn = db.connect()
    where, args = "", []
    if q.get("class_id"):
        where, args = "WHERE r.class_id=?", [int(q["class_id"])]
    recs = db.rows(conn, """SELECT r.id, r.class_id, r.kind, r.title, r.recorded_at, r.status, r.error, r.original_name,
               r.audio_path IS NOT NULL AS has_audio, length(r.transcript) AS transcript_len,
               c.grade, c.class_no, c.subject, c.kind AS ckind,
               (SELECT COUNT(*) FROM notes n WHERE n.recording_id=r.id) AS notes,
               (SELECT COUNT(*) FROM unmatched u WHERE u.recording_id=r.id) AS unmatched
               FROM recordings r LEFT JOIN classes c ON c.id=r.class_id %s
               ORDER BY r.recorded_at DESC, r.id DESC LIMIT 500""" % where, args)
    conn.close()
    for r in recs:
        # 학년·반 없이 이름만 있는 학급(동아리 · 유아반 · 학원 반)도 제 이름으로. r.kind 는 녹음 유형이라 학급 유형을 따로 넘긴다
        r["label"] = db.class_label(dict(r, kind=r.get("ckind"))) if r.get("class_id") else "학급 미지정"
    return {"recordings": recs}


@route("GET", r"/api/recordings/(\d+)")
def recording_detail(h, q, b, rid):
    conn = db.connect()
    try:
        r = db.row(conn, "SELECT * FROM recordings WHERE id=?", (int(rid),))
        if not r:
            raise ApiError("녹음이 없습니다.", 404)
        r["has_audio"] = bool(r["audio_path"] and os.path.exists(r["audio_path"]))
        notes = db.rows(conn, """SELECT n.*, s.name, s.number FROM notes n JOIN students s ON s.id=n.student_id
                                 WHERE n.recording_id=? ORDER BY s.number, n.id""", (int(rid),))
        unmatched = db.rows(conn, "SELECT * FROM unmatched WHERE recording_id=? ORDER BY id", (int(rid),))
        if r["class_id"]:
            students = db.rows(conn, "SELECT id, number, name FROM students WHERE class_id=? ORDER BY number, name",
                               (r["class_id"],))
        else:   # 학급을 아직 안 정한 녹음: 이번 학기 모든 반 학생 중에서 고를 수 있게 (반 이름과 함께)
            import pipeline
            students = [{"id": x["id"], "number": x["number"], "name": x["name"], "class_label": x["class_label"]}
                        for x in pipeline._term_students(conn)]
        c = db.row(conn, "SELECT kind FROM classes WHERE id=?", (r["class_id"],)) if r["class_id"] else None
        kind = (c or {}).get("kind") or "교과"
        for n in notes:
            n["area_eff"] = db.note_area(n, kind)
        return {"recording": r, "notes": notes, "unmatched": unmatched, "students": students,
                "areas": db.areas_for_kind(kind)}
    finally:
        conn.close()


@route("POST", "/api/recordings/upload")
def recordings_upload(h, q, b):
    filename = os.path.basename(q.get("filename") or "recording.m4a")
    ext = os.path.splitext(filename)[1].lower()
    if ext not in watcher.AUDIO_EXTS | watcher.TEXT_EXTS:
        raise ApiError("지원하지 않는 파일 형식입니다: %s" % ext)
    tmpdir = tempfile.mkdtemp(prefix="seteuk-up-")
    tmp = os.path.join(tmpdir, filename)
    with open(tmp, "wb") as f:
        f.write(b)
    try:
        rid = watcher.import_file(tmp, class_id=_int(q.get("class_id")), kind=q.get("kind") or None,
                                  title=q.get("title") or None, recorded_at=q.get("recorded_at") or None,
                                  auto=(q.get("auto") == "1") or None, copy=False)
    finally:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
            os.rmdir(tmpdir)
        except OSError:
            pass
    return {"ok": True, "id": rid}


@route("POST", "/api/recordings/paste")
def recordings_paste(h, q, b):
    text = (b.get("transcript") or "").strip()
    if not text:
        raise ApiError("붙여넣은 글이 없어요.")
    conn = db.connect()
    rid = conn.execute("INSERT INTO recordings(class_id, kind, title, recorded_at, transcript, status, original_name) "
                       "VALUES (?,?,?,?,?,?,?)",
                       (_int(b.get("class_id")), b.get("kind") or "수업", b.get("title") or "붙여넣은 기록",
                        b.get("recorded_at") or now_str(), text, "전사완료", "붙여넣기")).lastrowid
    conn.commit()
    conn.close()
    return {"ok": True, "id": rid}


@route("POST", "/api/recordings/update")
def recordings_update(h, q, b):
    conn = db.connect()
    fields = {}
    for k in ("kind", "title", "recorded_at", "transcript"):
        if k in b:
            fields[k] = b[k]
    if "class_id" in b:
        fields["class_id"] = _int(b["class_id"])
    if "transcript" in b:
        r = db.row(conn, "SELECT status FROM recordings WHERE id=?", (int(b["id"]),))
        if r and r["status"] in ("보관됨", "오류") and (b["transcript"] or "").strip():
            fields["status"] = "전사완료"
    if fields:
        conn.execute("UPDATE recordings SET %s WHERE id=?" % ", ".join("%s=?" % k for k in fields),
                     list(fields.values()) + [int(b["id"])])
        if "kind" in fields:
            conn.execute("UPDATE notes SET kind=? WHERE recording_id=?", (fields["kind"], int(b["id"])))
        if "recorded_at" in fields:
            conn.execute("UPDATE notes SET date=? WHERE recording_id=?", ((fields["recorded_at"] or "")[:10], int(b["id"])))
    conn.commit()
    conn.close()
    return {"ok": True}


@route("POST", "/api/recordings/mark_done")
def recordings_done(h, q, b):
    conn = db.connect()
    conn.execute("UPDATE recordings SET status='완료' WHERE id=?", (int(b["id"]),))
    conn.commit()
    conn.close()
    return {"ok": True}


@route("POST", "/api/recordings/delete")
def recordings_delete(h, q, b):
    conn = db.connect()
    # 녹음 파일은 바로 지우지 않고, 휴지통에서 영구 삭제(또는 30일 뒤)될 때 함께 지운다
    tid = trash.move(conn, "recording", b["id"], delete_notes=bool(b.get("delete_notes")),
                     delete_audio=bool(b.get("delete_audio")))
    conn.commit()
    conn.close()
    return {"ok": True, "trash_id": tid}


@route("GET", "/api/recordings/excluded")
def recordings_excluded(h, q, b):
    conn = db.connect()
    try:
        items = db.rows(conn, "SELECT * FROM excluded_recordings WHERE restored_id IS NULL ORDER BY excluded_at DESC")
        result = []
        for item in items:
            r = json.loads(item["payload"])["rows"]["recordings"][0]
            available = bool((r.get("audio_path") and os.path.isfile(r["audio_path"])) or r.get("transcript"))
            result.append({"id": item["original_id"], "title": r.get("title") or "녹음", "recorded_at": r.get("recorded_at"),
                           "excluded_at": item["excluded_at"], "available": available, "transcript": r.get("transcript") or ""})
        return {"items": result}
    finally:
        conn.close()


def excluded_preview_data(rid):
    conn = db.connect()
    try:
        item = db.row(conn, "SELECT payload FROM excluded_recordings WHERE original_id=? AND restored_id IS NULL", (rid,))
        if not item:
            raise ApiError("제외 목록에 없는 녹음이에요.", 404)
        r = json.loads(item["payload"])["rows"]["recordings"][0]
        fp = r.get("audio_path") or ""
        safe_audio = bool(fp and os.path.isfile(fp) and os.path.commonpath([os.path.realpath(fp), os.path.realpath(db.AUDIO_DIR)]) == os.path.realpath(db.AUDIO_DIR))
        return r, fp if safe_audio else None
    finally:
        conn.close()


@route("GET", r"/api/recordings/excluded/(\d+)/preview")
def recordings_excluded_preview(h, q, b, rid):
    r, fp = excluded_preview_data(int(rid))
    return {"title": r.get("title") or "녹음", "transcript": r.get("transcript") or "", "has_audio": bool(fp)}


_excluded_restore_lock = threading.Lock()

@route("POST", "/api/recordings/excluded/restore")
def recordings_excluded_restore(h, q, b):
    ids = b.get("ids")
    if not isinstance(ids, list) or not 1 <= len(ids) <= 500:
        raise ApiError("다시 가져올 녹음을 선택해 주세요.")
    try:
        ids = list(dict.fromkeys(int(i) for i in ids))
    except (TypeError, ValueError):
        raise ApiError("녹음 번호를 확인해 주세요.")
    restored, failed = [], []
    with _excluded_restore_lock:
        for rid in ids:
            conn = db.connect()
            try:
                item = db.row(conn, "SELECT * FROM excluded_recordings WHERE original_id=? AND restored_id IS NULL", (rid,))
                if not item:
                    raise ValueError("이미 가져왔거나 목록이 변경됐어요.")
                payload = json.loads(item["payload"])
                r = payload["rows"]["recordings"][0]
                if not ((r.get("audio_path") and os.path.isfile(r["audio_path"])) or r.get("transcript")):
                    raise ValueError("보관 파일이 없어요. 원본을 '녹음 파일 올리기'로 가져와 주세요.")
                t = db.row(conn, "SELECT id FROM trash WHERE kind='recording' AND json_extract(payload,'$.rows.recordings[0].id')=?", (rid,))
                if t:
                    tid = t["id"]
                else:
                    tid = conn.execute("INSERT INTO trash(kind,title,detail,payload) VALUES('recording',?,'제외 목록에서 다시 가져오기',?)",
                                       (r.get("title") or "녹음", item["payload"])).lastrowid
                    conn.commit()
                conn.close(); conn = None
                result = trash.restore(tid)
                restored.append({"excluded_id": rid, "recording_id": result["id"]})
            except Exception as e:
                failed.append({"id": rid, "message": str(e)})
            finally:
                if conn:
                    conn.close()
    return {"restored": restored, "failed": failed}


@route("POST", "/api/recordings/review")
def recordings_review(h, q, b):
    action = b.get("action")
    raw = b.get("ids")
    if action not in ("general", "exclude") or not isinstance(raw, list) or not 1 <= len(raw) <= 500:
        raise ApiError("처리할 녹음과 작업을 선택해 주세요.")
    try:
        ids = list(dict.fromkeys(int(i) for i in raw))
    except (ValueError, TypeError):
        raise ApiError("녹음 번호를 확인해 주세요.")
    conn = db.connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        for rid in ids:
            r = db.row(conn, "SELECT status FROM recordings WHERE id=?", (rid,))
            if not r or r["status"] not in ("확인필요", "오류"):
                raise ApiError("목록이 바뀌었어요. 새로 확인한 뒤 다시 선택해 주세요.", 409)
            if db.row(conn, "SELECT id FROM jobs WHERE status IN ('대기','진행중') AND json_extract(params,'$.recording_id')=?", (rid,)):
                raise ApiError("처리 중인 녹음이 있어요. 완료 후 다시 시도해 주세요.", 409)
        moved = 0
        for rid in ids:
            if action == "exclude":
                trash.move(conn, "recording", rid, delete_notes=False, delete_audio=False)
            else:
                for n in db.rows(conn, "SELECT id FROM notes WHERE recording_id=?", (rid,)):
                    trash.move(conn, "note", n["id"])
                    moved += 1
                conn.execute("DELETE FROM unmatched WHERE recording_id=?", (rid,))
                conn.execute("UPDATE recordings SET status='일반메모', error='' WHERE id=?", (rid,))
        conn.commit()
        return {"ok": True, "processed": len(ids), "notes_moved": moved}
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


@route("POST", "/api/recordings/mark_general")
def recordings_mark_general(h, q, b):
    """일반 메모로 표시(이 녹음에서 나온 학생 기록은 휴지통으로) / 학생 기록으로 되돌리기."""
    rid = int(b["id"])
    conn = db.connect()
    try:
        if b.get("general", True):
            moved = 0
            for n in db.rows(conn, "SELECT id FROM notes WHERE recording_id=?", (rid,)):
                trash.move(conn, "note", n["id"])   # 30일 동안 휴지통에서 되살릴 수 있게
                moved += 1
            conn.execute("DELETE FROM unmatched WHERE recording_id=?", (rid,))
            conn.execute("UPDATE recordings SET status='일반메모', error='' WHERE id=?", (rid,))
            conn.commit()
            return {"ok": True, "moved": moved}
        conn.execute("UPDATE recordings SET status='보관됨', error='' WHERE id=?", (rid,))
        conn.commit()
    finally:
        conn.close()
    pipeline.segment_after_transcript(rid)   # 학생 기록으로 다시 나누기
    return {"ok": True}


@route("POST", "/api/recordings/rule_segment")
def recordings_rule(h, q, b):
    return pipeline.rule_segment(int(b["id"]))


@route("POST", "/api/recordings/reveal")
def recordings_reveal(h, q, b):
    conn = db.connect()
    r = db.row(conn, "SELECT audio_path FROM recordings WHERE id=?", (int(b["id"]),))
    conn.close()
    if not r or not r["audio_path"] or not os.path.exists(r["audio_path"]):
        raise ApiError("녹음 파일이 없습니다.")
    open_in_finder(r["audio_path"], reveal=True)
    return {"ok": True}


@route("POST", "/api/unmatched/assign")
def unmatched_assign(h, q, b):
    conn = db.connect()
    u = db.row(conn, "SELECT u.*, r.recorded_at, r.kind FROM unmatched u JOIN recordings r ON r.id=u.recording_id "
                     "WHERE u.id=?", (int(b["id"]),))
    if not u:
        conn.close()
        raise ApiError("항목이 없습니다.")
    sid = int(b.get("student_id") or 0)
    new_name = (b.get("new_name") or "").strip()[:20]
    if new_name:   # 명단에 없는 학생: 이 녹음의 반에 새로 넣음 (같은 이름이 있으면 그 학생)
        cid = db.row(conn, "SELECT class_id FROM recordings WHERE id=?", (u["recording_id"],))["class_id"]
        if not cid:
            conn.close()
            raise ApiError("이 녹음의 학급을 먼저 정해 주세요 (위의 학급 고르기).")
        ex = db.row(conn, "SELECT id FROM students WHERE class_id=? AND name=?", (cid, new_name))
        if ex:
            sid = ex["id"]
        else:
            no = conn.execute("SELECT COALESCE(MAX(number), 0) + 1 FROM students WHERE class_id=?", (cid,)).fetchone()[0]
            sid = conn.execute("INSERT INTO students(class_id, number, name) VALUES (?,?,?)", (cid, no, new_name)).lastrowid
    if not sid:
        conn.close()
        raise ApiError("학생을 골라 주세요.")
    alias = (b.get("alias") or "").strip()[:20]
    if alias:   # 들린 이름을 별칭으로 — 다음부터 자동 배정
        cur = db.row(conn, "SELECT aliases FROM students WHERE id=?", (sid,))
        have = [x.strip() for x in re.split(r"[,，/]", (cur or {}).get("aliases") or "") if x.strip()]
        if alias not in have:
            conn.execute("UPDATE students SET aliases=? WHERE id=?", (", ".join(have + [alias]), sid))
    conn.execute("INSERT INTO notes(student_id, recording_id, date, kind, category, content, evidence) "
                 "VALUES (?,?,?,?,?,?,?)",
                 (sid, u["recording_id"], (u["recorded_at"] or "")[:10], u["kind"],
                  u["category"], u["content"], u["evidence"]))
    conn.execute("DELETE FROM unmatched WHERE id=?", (u["id"],))
    # 학급을 안 정한 녹음이면 고른 학생의 반으로 정함 (남은 미배정 목록도 그 반 명단으로 좁혀짐)
    conn.execute("UPDATE recordings SET class_id=(SELECT class_id FROM students WHERE id=?) WHERE id=? AND class_id IS NULL",
                 (sid, u["recording_id"]))
    left = conn.execute("SELECT COUNT(*) FROM unmatched WHERE recording_id=?", (u["recording_id"],)).fetchone()[0]
    if not left:
        conn.execute("UPDATE recordings SET status='완료' WHERE id=? AND status='확인필요'", (u["recording_id"],))
    conn.commit()
    conn.close()
    return {"ok": True}


@route("POST", "/api/unmatched/delete")
def unmatched_delete(h, q, b):
    conn = db.connect()
    conn.execute("DELETE FROM unmatched WHERE id=?", (int(b["id"]),))
    conn.commit()
    conn.close()
    return {"ok": True}


# ───────────────────────── AI 작업 ─────────────────────────

@route("POST", "/api/ai/run")
def ai_run(h, q, b):
    op, params = b["op"], b.get("params", {})
    settings = db.get_settings()
    if op == "transcribe" and not b.get("manual") and pipeline.use_whisper(settings):
        if not whisper.available():
            raise ApiError("NEED_WHISPER_MODEL")
        jid = pipeline.enqueue(op, params, "이 컴퓨터에서 받아쓰기 %s" % b.get("label", ""))
        return {"ok": True, "job_id": jid}
    if b.get("manual"):
        p = pipeline.build_prompt(op, params)
        return {"manual": True, "prompt": p["prompt"], "has_audio": bool(p.get("audio_path")), "sources": params.get("_sources", [])}
    if op == "shorten":
        # 줄이기는 AI 없이 문장 단위로 (요금제 · 횟수와 무관). 맞출 수 없을 때만 요청문 복사로
        local = pipeline.shorten_local(params)
        if local:
            return local
        p = pipeline.build_prompt(op, params)
        return {"manual": True, "prompt": p["prompt"], "has_audio": False, "sources": params.get("_sources", []),
                "note": "문장을 덜어내는 것만으로는 분량을 맞출 수 없어요. 요청문을 복사해 쓰던 AI에서 줄여 주세요."}
    # 내 맥 AI (기기 안 AI · Ollama · LM Studio) — 키 없이, 기록이 맥 밖으로 나가지 않음
    if op == "segment" and pipeline.seg_engine(settings) in ("apple", "local"):
        eng = pipeline.seg_engine(settings)
        pipeline.build_prompt(op, params)  # 전사문 확인
        jid = pipeline.enqueue("segment_local", dict(params, engine=eng),
                               "%s 학생별로 나누기 %s" % ("기기 안 AI" if eng == "apple" else "이 컴퓨터 AI", b.get("label", "")))
        return {"ok": True, "job_id": jid}
    if op == "segment" and pipeline.seg_engine(settings) == "rules":
        pipeline.rule_segment(params["recording_id"])
        return {"ok": True}
    if op in ("draft", "shorten"):
        settings = dict(settings, api_provider="plus", mode="api")
    if (op in ("draft", "shorten") and not pipeline.draft_engine(settings)) or settings.get("mode") == "manual" or not cloudai.key_of(settings):
        # 쓸 AI가 없으면 오류 대신: 프롬프트를 복사해서 ChatGPT·Gemini 앱에 붙여넣기
        p = pipeline.build_prompt(op, params)
        return {"manual": True, "prompt": p["prompt"], "has_audio": bool(p.get("audio_path")), "sources": params.get("_sources", [])}
    if op == "draft":
        import privacy_review
        preview, reviewed = privacy_review.draft_preview(params, b.get("review"))
        if preview is not None:
            return {"review": preview}
        params = reviewed
    else:
        pipeline.build_prompt(op, params)
    labels = {"transcribe": "받아쓰기", "segment": "학생별로 나누기", "draft": "세특 초안", "shorten": "초안 줄이기"}
    jid = pipeline.enqueue(op, params, "%s %s" % (labels.get(op, op), b.get("label", "")))
    return {"ok": True, "job_id": jid}


@route("POST", "/api/ai/apply")
def ai_apply(h, q, b):
    return pipeline.apply(b["op"], b.get("params", {}), b.get("text", ""))


def _batch_targets(conn, class_id, area_in, only_missing):
    c = db.row(conn, "SELECT * FROM classes WHERE id=?", (int(class_id),))
    kind = c.get("kind") or "교과"
    area = area_in or db.areas_for_kind(kind)[0]["id"]
    out = []
    for st in db.rows(conn, "SELECT * FROM students WHERE class_id=? ORDER BY number", (c["id"],)):
        notes = [n for n in db.rows(conn, "SELECT * FROM notes WHERE student_id=? AND use_in_draft=1 ORDER BY date, id", (st["id"],))
                 if db.note_in_area(n, kind, area)]
        if not notes:
            continue
        if only_missing and db.row(conn, "SELECT id FROM drafts WHERE student_id=? AND area=?", (st["id"], area)):
            continue
        t = db.row(conn, "SELECT bytes FROM student_targets WHERE student_id=? AND area=?", (st["id"], area))
        out.append((st, notes, (t or {}).get("bytes")))
    return c, area, out


@route("POST", "/api/drafts/batch_prompt")
def drafts_batch_prompt(h, q, b):
    """AI 없이: 반 전체 초안 요청문 하나 (ChatGPT·Gemini 앱에 붙여넣기)."""
    conn = db.connect()
    try:
        c, area, items = _batch_targets(conn, b["class_id"], b.get("area"), b.get("only_missing"))
        if not items:
            raise ApiError("초안을 만들 학생이 없어요 (관찰기록이 있는 학생이 없거나 모두 초안이 있어요).")
        ci = dict(c)
        ci["label"] = db.class_label(c)
        ctx = db.row(conn, "SELECT topic, competencies, philosophy FROM class_context WHERE class_id=? AND area=?", (c["id"], area)) or {}
        return {"prompt": prompts.draft_batch(ci, items, db.get_settings(), area, context=ctx), "count": len(items)}
    finally:
        conn.close()


@route("GET", "/api/term_review")
def term_review(h, q, b):
    year, semester = _int(q.get("year")), _int(q.get("semester"))
    if not year or semester not in (1, 2):
        raise ApiError("학기를 고르세요.")
    with closing(db.connect()) as conn, conn:
        classes = db.rows(conn, "SELECT * FROM classes WHERE year=? AND semester=?", (year, semester))
    result = []
    for c in classes:
        for a in db.areas_for_kind(c.get("kind") or "교과"):
            detail = class_detail(h, {"area": a["id"]}, None, c["id"])
            for st in detail["students"]:
                result.append({**st, "class_label": detail["class"]["label"], "area": a["id"],
                               "area_name": a["name"], "limit": st["byte_target"] or detail["byte_limit"]})
    return {"items": result}


@route("POST", "/api/drafts/batch_preview")
def drafts_batch_preview(h, q, b):
    with closing(db.connect()) as conn, conn:
        c = db.row(conn, "SELECT * FROM classes WHERE id=?", (int(b["class_id"]),))
        if not c: raise ApiError("학급이 없습니다.", 404)
        area = b.get("area") or "subject"
        if area not in [a["id"] for a in db.areas_for_kind(c.get("kind") or "교과")]:
            raise ApiError("기재 영역을 확인하세요.")
        students = db.rows(conn, "SELECT * FROM students WHERE class_id=?", (c["id"],))
        text = (b.get("text") or "").replace("**", "")
        # 머리표: [3번] 은 번호, [가12] 는 번호가 없는 학생 (prompts.batch_tag 가 붙인 표시)
        parts = re.split(r"(?m)^\s*(?:#+\s*)?\[?\s*(\d{1,5}\s*번|가\s*\d{1,9})\s*\]?\s*[:：.)-]?\s*", text)
        items, issues, seen = [], [], set()
        for i in range(1, len(parts) - 1, 2):
            tag, content = re.sub(r"\s", "", parts[i]), parts[i + 1].strip()
            if tag.startswith("가"):
                num = None
                matches = [st for st in students if st["id"] == int(tag[1:]) and st["number"] is None]
            else:
                num = int(tag[:-1])
                matches = [st for st in students if st["number"] == num]
            if len(matches) != 1 or not content or tag in seen:
                issues.append(f"{tag}: 없는 번호·중복 번호·빈 내용인지 확인하세요.")
                continue
            seen.add(tag)
            st = matches[0]
            previous = db.row(conn, "SELECT id, content, status FROM drafts WHERE student_id=? AND area=? ORDER BY id DESC LIMIT 1", (st["id"], area)) or {}
            target = db.row(conn, "SELECT bytes FROM student_targets WHERE student_id=? AND area=?", (st["id"], area)) or {}
            items.append({"student_id": st["id"], "name": st["name"], "number": num, "content": content,
                          "previous": previous.get("content", ""), "expected_id": previous.get("id"),
                          "limit": target.get("bytes") or db.area_limit(area, db.get_settings(conn))})
        if not items: raise ApiError("[1번] 내용 형식으로 붙여넣어 주세요.")
        return {"items": items, "issues": issues}


@route("POST", "/api/drafts/batch_reviewed_save")
def drafts_batch_reviewed_save(h, q, b):
    items = b.get("items") or []
    if not items or len(items) > 500: raise ApiError("저장할 학생을 골라 주세요.")
    area = b.get("area") or "subject"
    with closing(db.connect()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        c = db.row(conn, "SELECT * FROM classes WHERE id=?", (int(b["class_id"]),))
        if not c or area not in [a["id"] for a in db.areas_for_kind(c.get("kind") or "교과")]:
            raise ApiError("학급과 기재 영역을 확인하세요.")
        seen = set()
        for item in items:
            sid = int(item["student_id"])
            content = (item.get("content") or "").strip()
            st = db.row(conn, "SELECT id FROM students WHERE id=? AND class_id=?", (sid, c["id"]))
            latest = db.row(conn, "SELECT id FROM drafts WHERE student_id=? AND area=? ORDER BY id DESC LIMIT 1", (sid, area)) or {}
            if not st or sid in seen or not content: raise ApiError("학생과 내용을 확인하세요.")
            if latest.get("id") != item.get("expected_id"):
                raise ApiError("미리보기 후 초안이 바뀌었어요. 다시 비교해 주세요.", 409)
            seen.add(sid)
            conn.execute("INSERT INTO drafts(student_id,content,bytes,status,area,origin,sources) VALUES(?,?,?,'초안',?,'external','[]')", (sid, content, db.neis_bytes(content), area))
        conn.commit()
    return {"saved": len(items)}


@route("POST", "/api/drafts/batch_apply")
def drafts_batch_apply(h, q, b):
    """AI 답을 붙여넣으면 '[3번] …' 줄마다 그 학생 초안으로 저장."""
    conn = db.connect()
    try:
        c = db.row(conn, "SELECT * FROM classes WHERE id=?", (int(b["class_id"]),))
        students = db.rows(conn, "SELECT * FROM students WHERE class_id=?", (c["id"],))
    finally:
        conn.close()
    area = b.get("area") or "subject"
    text = (b.get("text") or "").replace("**", "")
    parts = re.split(r"(?m)^\s*(?:#+\s*)?\[?\s*(\d{1,5})\s*번\s*\]?\s*[:：.)-]?\s*", text)
    saved, missing = 0, []
    for i in range(1, len(parts) - 1, 2):
        num, body = int(parts[i]), parts[i + 1].strip()
        st = next((s for s in students if s["number"] == num), None)
        if not st or not body:
            missing.append(num)
            continue
        pipeline.apply_draft(st["id"], body.split("\n\n")[0], area)
        saved += 1
    if not saved:
        raise ApiError("답에서 '[1번] …' 같은 줄을 찾지 못했어요. AI 답을 그대로 전부 붙여넣어 주세요.")
    return {"ok": True, "saved": saved, "missing": missing}


@route("POST", "/api/drafts/batch")
def drafts_batch(h, q, b):
    settings = db.get_settings()
    if pipeline.draft_engine(settings) != "gemini":
        raise ApiError("AI가 연결돼 있지 않아요. '반 전체 프롬프트 복사'로 ChatGPT·Gemini 앱에서 만들 수 있어요.")
    import privacy_review
    conn = db.connect()
    try:
        _, area, targets = _batch_targets(conn, b["class_id"], b.get("area"), b.get("only_missing"))
    finally:
        conn.close()
    reviews = b.get("reviews") if isinstance(b.get("reviews"), dict) else {}
    prepared, cards = [], []
    for student, _, __ in targets:
        sid = student["id"]
        submitted = reviews.get(str(sid))
        preview, reviewed = privacy_review.draft_preview({"student_id": sid, "area": area}, submitted)
        cards.append({"id": sid, "number": student["number"], "review": preview or reviewed["_reviewed_ai"]})
        prepared.append(reviewed)
    if not targets:
        raise ApiError("초안을 만들 학생이 없어요.")
    if not reviews or set(reviews) != {str(c["id"]) for c in cards} or any(p is None for p in prepared):
        return {"reviews": cards}
    for reviewed in prepared:
        pipeline.enqueue("draft", reviewed, "%s 초안" % db.area_name(area))
    return {"ok": True, "count": len(prepared)}



@route("GET", "/api/jobs")
def jobs_list(h, q, b):
    conn = db.connect()
    jobs = db.rows(conn, "SELECT * FROM jobs ORDER BY id DESC LIMIT 40")
    active = conn.execute("SELECT COUNT(*) FROM jobs WHERE status IN ('대기','진행중')").fetchone()[0]
    conn.close()
    return {"jobs": jobs, "active": active}


@route("POST", "/api/jobs/clear")
def jobs_clear(h, q, b):
    conn = db.connect()
    conn.execute("DELETE FROM jobs WHERE status IN ('완료','실패')")
    conn.commit()
    conn.close()
    return {"ok": True}


@route("POST", "/api/jobs/cancel")
def jobs_cancel(h, q, b):
    conn = db.connect()
    conn.execute("UPDATE jobs SET status='실패', message='사용자가 취소' WHERE status='대기'")
    conn.execute(db.REST_WAITING_SQL)   # 이미 받아쓴 글 · 나눈 기록이 있는 녹음은 그 상태로 되돌린다
    conn.commit()
    conn.close()
    return {"ok": True}


# ───────────────────────── 초안 ─────────────────────────

@route("POST", "/api/drafts/save")
def drafts_save(h, q, b):
    content = (b.get("content") or "").strip()
    if not content:
        raise ApiError("내용이 비어 있습니다.")
    conn = db.connect()
    try:
        status = b.get("status") or "초안"
        area = b.get("area") or "subject"
        sid = int(b["student_id"])
        if b.get("id") and not b.get("as_new"):
            did = int(b["id"])
            if not db.row(conn, "SELECT id FROM drafts WHERE id=? AND student_id=? AND area=?", (did, sid, area)):
                raise ApiError("이 학생·영역의 초안을 찾지 못했어요.", 404)
            conn.execute("UPDATE drafts SET content=?, bytes=?, status=? WHERE id=?",
                         (content, db.neis_bytes(content), status, did))
        else:
            # 같은 글을 연달아 저장하면(단추를 두 번 누름) 똑같은 버전을 또 만들지 않는다
            last = db.row(conn, "SELECT id, content, status FROM drafts WHERE student_id=? AND area=? ORDER BY id DESC LIMIT 1", (sid, area))
            if last and last["content"] == content and (last["status"] or "초안") == status:
                return {"ok": True, "id": last["id"], "same": True}
            src = db.row(conn, "SELECT ai_text, origin, sources FROM drafts WHERE id=? AND student_id=? AND area=?",
                         (b.get("source_draft_id"), sid, area)) or {}
            did = conn.execute("INSERT INTO drafts(student_id, content, bytes, status, area, ai_text, origin, sources) VALUES (?,?,?,?,?,?,?,?)",
                         (sid, content, db.neis_bytes(content), status, area,
                          src.get("ai_text") or "", src.get("origin") or "", src.get("sources") or "[]")).lastrowid
        if status == "확정":
            conn.execute("UPDATE drafts SET status='초안' WHERE student_id=? AND area=? AND status='확정' AND id<>?", (sid, area, did))
            import quality
            quality.on_confirm(conn, sid, area, content, draft_id=did)
        conn.commit()
        return {"ok": True, "id": did}
    finally:
        conn.close()


@route("POST", "/api/drafts/rate")
def drafts_rate(h, q, b):
    """초안 👍 / 👎 — 숫자만 남김 (내용은 보내지 않음)"""
    import quality
    conn = db.connect()
    try:
        recorded = quality.rate(conn, int(b["id"]), b.get("up"), b.get("reason") or "")
        if not recorded and not quality.is_rated(conn, int(b["id"])):
            raise ApiError("평가를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.", 503)
        conn.commit()
    except ValueError as e:
        raise ApiError(str(e))
    finally:
        conn.close()
    return {"ok": True, "recorded": recorded}


@route("POST", "/api/drafts/review")
def drafts_review(h, q, b):
    """고친 글도 선택한 버전의 관찰 원문과 비교한다. 외부 AI 호출·저장 없음."""
    text = (b.get("content") or "").strip()
    if len(text) > 30000:
        raise ApiError("검토할 글은 30,000자 이내로 입력해 주세요.")
    conn = db.connect()
    try:
        d = db.row(conn, "SELECT sources FROM drafts WHERE id=? AND student_id=? AND area=?",
                   (b.get("source_draft_id"), int(b["student_id"]), b.get("area") or "subject"))
        try:
            sources = json.loads(d["sources"] or "[]") if d else []
        except (ValueError, TypeError):
            sources = []
        sources = [n for n in sources if isinstance(n, dict)] if isinstance(sources, list) else []
        return {"hasSources": bool(sources), "review": prompts.review_hints(text, sources,
                keep_weak=not prompts.omit_weak(db.get_settings(conn))) if sources else {}}
    finally:
        conn.close()


@route("POST", "/api/drafts/delete")
def drafts_delete(h, q, b):
    conn = db.connect()
    tid = trash.move(conn, "draft", b["id"])
    conn.commit()
    conn.close()
    return {"ok": True, "trash_id": tid}


# ───────────────────────── 설정 ─────────────────────────

def _mask(k):
    return (k[:4] + "•" * 8 + k[-4:]) if len(k) > 10 else ("•" * len(k))


@route("GET", "/api/settings")
def settings_get(h, q, b):
    s = db.get_settings()
    s["active_seg"] = pipeline.seg_engine(s)
    s["active_draft"] = pipeline.draft_engine(s) or "manual"
    s["gemini_api_key_masked"] = _mask(s.get("gemini_api_key", ""))
    s["has_key"] = bool(s.get("gemini_api_key"))
    s["api_keys"] = {p: {"has": bool(s.get(i["key"])), "masked": _mask(s.get(i["key"], "")), "model": s.get(i["model"]) or i["default"],
                         "label": i["label"], "site": i["site"]} for p, i in cloudai.PROVIDERS.items()}
    for i in cloudai.PROVIDERS.values():
        s.pop(i["key"], None)
    s["inbox_exists"] = os.path.isdir(os.path.expanduser(s.get("inbox_dir") or ""))
    s["areas"] = [dict(a, limit=db.area_limit(a["id"], s)) for a in db.AREAS]
    s["class_kinds"] = db.CLASS_KINDS
    s["platform"] = "mac" if platform_util.IS_MAC else ("win" if platform_util.IS_WIN else "other")
    s["data_dir"] = db.DATA_DIR
    return s


@route("POST", "/api/settings")
def settings_save(h, q, b):
    vals = dict(b)
    clear = vals.pop("clear_key", None)
    for i in cloudai.PROVIDERS.values():
        k = i["key"]
        if k in vals and ("•" in vals[k] or not vals[k].strip()):
            vals.pop(k)
        if k in vals:
            vals[k] = vals[k].strip()
    if clear:   # true(옛 버전) = Gemini, 아니면 'openai' · 'claude'
        vals[cloudai.PROVIDERS.get(clear if isinstance(clear, str) else "gemini", cloudai.PROVIDERS["gemini"])["key"]] = ""
    if vals.get("api_provider") and vals["api_provider"] not in cloudai.PROVIDERS:
        vals.pop("api_provider")
    for retired in ("local_ai_url", "local_ai_model", "draft_local", "draft_light_ok"):
        vals.pop(retired, None)
    before = db.get_settings()
    db.set_settings(vals)
    # 선생님 정보·동의를 실제로 바꿨을 때만 바로 한 번 보냄 (관리자 쪽에 바로 보이게)
    if any(k in vals and str(vals[k]) != str(before.get(k, "")) for k in telemetry.PROFILE_KEYS + ("telemetry",)):
        telemetry.send_async(force=True)
    return {"ok": True}


@route("GET", "/api/relay")
def relay_get(h, q, b):
    out = relay.status()
    if out["paired"]:
        out.update(relay.pair_info())
    return out


@route("POST", "/api/relay/pair")
def relay_pair(h, q, b):
    """QR 만들기 (new=true 면 새 열쇠로 — 예전에 연결한 폰은 끊김)."""
    return dict(relay.status(), **relay.pair_info(new=bool(b.get("new"))), paired=True)


@route("POST", "/api/relay/join")
def relay_join(h, q, b):
    """다른 컴퓨터의 연결 코드로 그 컴퓨터와 같은 채널에 (쓰담 플러스: 컴퓨터끼리 자동 맞추기)."""
    if not relay.peer_enabled() and not (plus.ENABLED and plus.active()):
        raise ApiError("컴퓨터끼리 자동 맞추기는 쓰담 플러스에서 쓸 수 있어요.")
    try:
        info = relay.join(b.get("code") or "")
    except ValueError as e:
        raise ApiError(str(e))
    try:
        relay.poll_once()
        sync_text.sync_once()
    except Exception:  # noqa
        pass
    return dict(relay.status(), **info, paired=True)


@route("POST", "/api/relay/unpair")
def relay_unpair(h, q, b):
    relay.unpair()
    return {"ok": True}


@route("POST", "/api/relay/poll")
def relay_poll(h, q, b):
    try:
        r = relay.poll_once()
        sync_text.sync_once()
        return r
    except Exception as e:  # noqa
        raise ApiError("연결 서버에 닿지 못했어요: %s" % e)


@route("GET", "/api/telemetry/preview")
def telemetry_preview(h, q, b):
    """설정 화면: 실제로 무엇을 보내는지 그대로 보여 주기."""
    return telemetry.payload()


@route("GET", "/api/localai/status")
def localai_status(h, q, b):
    s = db.get_settings()
    out = localai.status(s)
    out["seg_engine"] = pipeline.seg_engine(s)
    out["draft_engine"] = pipeline.draft_engine(s)
    return out


def _ai_choice(s):
    if s.get("ai_choice") == "plus":
        return "plus"
    return "apple" if pipeline.seg_engine(s) == "apple" else "manual"


def _ai_state():
    s = db.get_settings()
    st = localai.apple_state()
    return {"choice": _ai_choice(s), "active_seg": pipeline.seg_engine(s),
            "draft": pipeline.draft_engine(s) or "manual", "plus_enabled": plus.ENABLED,
            "apple": {"state": st, "text": localai.APPLE_TEXT.get(st, "")}}


@route("GET", "/api/ai/state")
def ai_state(h, q, b):
    return _ai_state()


@route("POST", "/api/ai/choose")
def ai_choose(h, q, b):
    """기록 정리와 플러스 연결. 별도 모델/API 선택은 제공하지 않는다."""
    c = b.get("choice")
    if c == "plus":
        if not plus.ENABLED or not plus.active():
            raise ApiError("먼저 쓰담 플러스에 로그인하고 이용 상태를 확인해 주세요.")
        vals = {"ai_choice": c, "api_provider": "plus", "mode": "api"}
    elif c in ("apple", "manual"):
        vals = {"ai_choice": c, "seg_engine": "apple" if c == "apple" else "rules"}
    else:
        raise ApiError("별도 로컬 모델과 API 키 연결은 지원하지 않아요. 기록 정리는 기기 안에서, 앱 내 세특 초안은 쓰담 플러스로 만들어요.")
    db.set_settings(vals)
    return _ai_state()


def _plus_loop():
    """구독 상태를 가끔 확인 (끝났으면 이름 기준 · 프롬프트 복사로 자연스럽게 넘어감)."""
    while True:
        try:
            plus.refresh_if_stale()
        except Exception:  # noqa
            pass
        time.sleep(3600)


@route("POST", "/api/feedback/send")
def feedback_send(h, q, b):
    import feedback
    try:
        return feedback.send(b.get("kind"), b.get("message"), b.get("email"), b.get("diag", True) is not False)
    except ValueError as e:
        raise ApiError(str(e))


@route("GET", "/api/feedback/preview")
def feedback_preview(h, q, b):
    import feedback
    return {"text": feedback.diagnostics()}


@route("GET", "/api/plus")
def plus_status(h, q, b):
    if not plus.ENABLED:
        return {"loggedIn": False, "enabled": False}
    d = plus.status(refresh=q.get("refresh", "1") == "1")
    if not d.get("loggedIn"):
        d = dict(d, googleUrl=plus.login_url(PORT))
    return d


@route("POST", "/api/plus/adopt")
def plus_adopt(h, q, b):
    """구글 로그인 페이지 → plus-done.html → 여기로 토큰이 옴"""
    if not plus.ENABLED:
        raise ApiError("쓰담 플러스는 아직 열리지 않았어요.")
    try:
        d = plus.adopt(b.get("token") or "", b.get("state") or "")
    except plus.PlusError as e:
        raise ApiError(str(e))
    if (d.get("sub") or {}).get("active"):
        ai_choose(h, q, {"choice": "plus"})
    return dict(d, token=None, loggedIn=True)


@route("POST", "/api/plus/start")
def plus_start(h, q, b):
    if not plus.ENABLED:
        raise ApiError("쓰담 플러스는 아직 열리지 않았어요.")
    try:
        return plus.start((b.get("email") or "").strip())
    except plus.PlusError as e:
        raise ApiError(str(e))


@route("POST", "/api/plus/verify")
def plus_verify(h, q, b):
    if not plus.ENABLED:
        raise ApiError("쓰담 플러스는 아직 열리지 않았어요.")
    try:
        d = plus.verify((b.get("email") or "").strip().lower(), b.get("code") or "")
    except plus.PlusError as e:
        raise ApiError(str(e))
    if (d.get("sub") or {}).get("active"):      # 구독 중이면 바로 쓰담 플러스로
        ai_choose(h, q, {"choice": "plus"})
    return dict(d, token=None, loggedIn=True)


@route("POST", "/api/plus/beta")
def plus_beta(h, q, b):
    if not plus.ENABLED:
        raise ApiError("쓰담 플러스는 아직 열리지 않았어요.")
    try:
        return plus.beta_request(b.get("message") or "")
    except plus.PlusError as e:
        raise ApiError(str(e))


@route("POST", "/api/plus/logout")
def plus_logout(h, q, b):
    plus.logout()
    s = db.get_settings()
    if s.get("ai_choice") == "plus":
        db.set_settings({"ai_choice": "apple", "api_provider": "gemini", "seg_engine": "auto"})
    return {"ok": True}


@route("POST", "/api/localai/test")
def localai_test(h, q, b):
    """짧은 예시로 학생 고르기를 시험해 본다 (엔진: apple | local)."""
    s = dict(db.get_settings())
    for k in ("local_ai_url", "local_ai_model"):
        if b.get(k):
            s[k] = b[k]
    eng = b.get("engine") or "apple"
    if eng != "apple":
        raise ApiError("기기 안 AI 기록 정리만 시험할 수 있어요.")
    import time as _t
    t0 = _t.time()
    sents = ["오늘 체육 시간이었어요.", "김민수는 줄넘기를 끝까지 해냈어요.", "그 친구는 친구들 줄도 세어 줬어요.",
             "이서연은 질문을 많이 했어요.", "다만 마무리가 조금 아쉬웠어요.", "모두 열심히 참여했어요."]
    try:
        got = localai.owners(eng, s, sents, ["김민수", "이서연"], {1: 1, 3: 2})
    except Exception as e:  # noqa
        raise ApiError("시험 실패: %s" % e)
    want = [0, 1, 1, 2, 2, 0]
    return {"ok": True, "correct": sum(1 for a, b2 in zip(got, want) if a == b2), "total": len(want),
            "seconds": round(_t.time() - t0, 1)}


@route("POST", "/api/settings/test")
def settings_test(h, q, b):
    prov = b.get("provider") if b.get("provider") in cloudai.PROVIDERS else "gemini"
    key = (b.get("key") or "").strip()
    if not key or "•" in key:
        key = cloudai.key_of(db.get_settings(), prov)
    if not key:
        raise ApiError("API 키를 입력하세요.")
    try:
        models = cloudai.list_models(prov, key)
    except (gemini.GeminiError, cloudai.CloudError) as e:
        raise ApiError(str(e))
    return {"ok": True, "models": models}


@route("POST", "/api/inbox/scan")
def inbox_scan(h, q, b):
    return watcher.scan_once()


@route("POST", "/api/inbox/create")
def inbox_create(h, q, b):
    folder = os.path.expanduser(db.get_settings().get("inbox_dir") or "")
    if not folder:
        raise ApiError("수신 폴더 경로를 입력하세요.")
    try:
        os.makedirs(folder, exist_ok=True)
    except OSError as e:
        raise ApiError("폴더를 만들 수 없습니다: %s" % e)
    open_in_finder(folder)
    return {"ok": True}


@route("POST", "/api/open_data")
def open_data(h, q, b):
    open_in_finder(db.DATA_DIR)
    return {"ok": True}


@route("POST", "/api/backup")
def backup_now(h, q, b):
    path = os.path.join(db.BACKUP_DIR, "seteuk-manual-%s.db" % datetime.datetime.now().strftime("%Y%m%d-%H%M%S"))
    db.backup_to(path)
    open_in_finder(path, reveal=True)
    return {"ok": True, "path": path}


# ───────────────────────── 내보내기 ─────────────────────────

@route("GET", "/api/export/counts")
def export_counts(h, q, b):
    with closing(db.connect()) as conn:
        return sheets.export_counts(conn, int(q["class_id"]) if q.get("class_id") else None)


@route("GET", "/api/export/table")
def export_table(h, q, b):
    with closing(db.connect()) as conn:
        label, header, rows = sheets.class_table(conn, int(q["class_id"]), q.get("confirmed_only") == "1")
    keep = [i for i, h in enumerate(header) if h != "관찰기록 요약"]
    return {"label": label, "header": header, "rows": rows,
            "tsv": sheets.to_tsv([header[i] for i in keep], [[r[i] for i in keep] for r in rows])}


@route("POST", "/api/export/xlsx")
def export_xlsx(h, q, b):
    path = sheets.export_xlsx(_int(b.get("class_id")), b.get("confirmed_only") is True)
    open_in_finder(path, reveal=True)
    return {"ok": True, "path": path, "name": os.path.basename(path)}


@route("POST", "/api/export/csv")
def export_csv(h, q, b):
    with closing(db.connect()) as conn:
        label, header, rows = sheets.class_table(conn, int(b["class_id"]), b.get("confirmed_only") is True)
    if b.get("confirmed_only") is True:
        label = "확정본_" + label
    path = os.path.join(platform_util.downloads_dir(), "세특_%s_%s.csv" % (label, datetime.date.today().isoformat()))
    with open(path, "w", encoding="utf-8", newline="") as f:   # 윈도우에서 줄 끝이 \r\r\n 이 되어 빈 줄이 끼지 않게
        f.write(sheets.to_csv(header, rows))
    open_in_finder(path, reveal=True)
    return {"ok": True, "path": path, "name": os.path.basename(path)}


# ───────────────────────── 구글시트·드라이브 / 백업·복원 ─────────────────────────

def ensure_token():
    s = db.get_settings()
    if not s.get("sheets_token"):
        import secrets
        db.set_settings({"sheets_token": secrets.token_urlsafe(18)})
        s = db.get_settings()
    return s["sheets_token"]


def ensure_upload_token():
    s = db.get_settings()
    if not s.get("upload_token"):
        import secrets
        db.set_settings({"upload_token": "u" + secrets.token_urlsafe(16)})
        s = db.get_settings()
    return s["upload_token"]


@route("GET", "/api/phone/pairing")
def phone_pairing(h, q, b):
    """휴대폰 앱이 QR로 읽어 갈 연결 정보 (업로드 전용 토큰만 포함)."""
    s = db.get_settings()
    if not s.get("sheets_url"):
        return {"ready": False}
    payload = "sseudam://pair?" + urllib.parse.urlencode({"u": s["sheets_url"], "t": ensure_upload_token(),
                                                         "n": s.get("teacher_name") or ""})
    return {"ready": True, "payload": payload}


@route("POST", "/api/phone/scan")
def phone_scan(h, q, b):
    return {"ok": True, "imported": sheets.drive_inbox_scan()}


@route("POST", "/api/export/sheets")
def export_sheets(h, q, b):
    return sheets.sync_now(force=True)


@route("POST", "/api/sheets/test")
def sheets_test(h, q, b):
    res = sheets.ping()
    return {"ok": True, "url": res.get("url"), "version": res.get("version")}


@route("POST", "/api/drive/backup")
def drive_backup_now(h, q, b):
    return sheets.drive_backup()


@route("GET", "/api/backup-folder")
def backup_folder_get(h, q, b):
    import cloudfolder
    return cloudfolder.status()


@route("POST", "/api/backup-folder")
def backup_folder_set(h, q, b):
    """내 클라우드 폴더 백업 켜기(폴더 주소 또는 찾아 둔 클라우드) · 끄기(둘 다 비움)."""
    import cloudfolder
    try:
        return cloudfolder.set_folder(path=b.get("path") or "", candidate=b.get("candidate") or "")
    except ValueError as e:
        raise ApiError(str(e))


@route("POST", "/api/backup-folder/now")
def backup_folder_now(h, q, b):
    import cloudfolder
    r = cloudfolder.copy_now(force=True)
    if not r.get("ok"):
        raise ApiError(r.get("error") or "먼저 백업할 폴더를 정해 주세요.")
    return dict(cloudfolder.status(), made=r["made"])


@route("POST", "/api/backup-folder/audio")
def backup_folder_audio(h, q, b):
    import cloudfolder
    try:
        return cloudfolder.set_audio_enabled(b.get("enabled"))
    except ValueError as e:
        raise ApiError(str(e))


@route("POST", "/api/backup-folder/open")
def backup_folder_open(h, q, b):
    import cloudfolder
    f = cloudfolder.folder()
    if not f or not os.path.isdir(f):
        raise ApiError("폴더를 찾을 수 없어요.")
    open_in_finder(f)
    return {"ok": True}


@route("GET", "/api/backups")
def backups_list(h, q, b):
    out = {"local": sheets.local_backups(), "drive": [], "drive_error": ""}
    if db.get_settings().get("sheets_url"):
        try:
            out["drive"] = sheets.drive_list()
        except Exception as e:  # noqa
            out["drive_error"] = str(e)
    return out


@route("POST", "/api/restore")
def restore(h, q, b):
    if b.get("kind") == "local":
        name = os.path.basename(b.get("name") or "")
        p = os.path.join(db.BACKUP_DIR, name)
        if not name or not os.path.exists(p):
            raise ApiError("백업 파일이 없습니다.")
        with open(p, "rb") as f:
            data = f.read()
    elif b.get("kind") == "drive":
        data = sheets.drive_get(b["id"])
    else:
        raise ApiError("복원할 백업을 고르세요.")
    return sheets.restore_from_bytes(data)


@route("POST", "/api/restore/upload")
def restore_upload(h, q, b):
    if not b:
        raise ApiError("파일이 비어 있습니다.")
    return sheets.restore_from_bytes(b)


# ───────────────────────── 프롬프트 안내 ─────────────────────────

@route("GET", "/api/prompts")
def prompts_guide(h, q, b):
    return {"templates": prompts.guide(db.get_settings())}


@route("GET", r"/api/students/(\d+)/notes_text")
def student_notes_text(h, q, b, sid):
    conn = db.connect()
    s = db.row(conn, "SELECT * FROM students WHERE id=?", (int(sid),))
    c = db.row(conn, "SELECT kind FROM classes WHERE id=?", (s["class_id"],))
    notes = db.rows(conn, "SELECT * FROM notes WHERE student_id=? AND use_in_draft=1 ORDER BY date, id", (int(sid),))
    conn.close()
    if q.get("area"):
        notes = [n for n in notes if db.note_in_area(n, c["kind"] or "교과", q["area"])]
    lines = ["- [%s/%s%s] %s" % (n["date"] or "", n["kind"] or "", ("/" + n["category"]) if n["category"] else "", n["content"])
             for n in notes]
    return {"text": "\n".join(lines), "count": len(notes)}


# ───────────────────────── Whisper (내 맥에서 받아쓰기) ─────────────────────────

@route("GET", "/api/whisper")
def whisper_status(h, q, b):
    st = whisper.status()
    s = db.get_settings()
    st.update(engine=s.get("stt_engine") or "auto", selected=s.get("whisper_model") or "",
              active=pipeline.use_whisper(s) and whisper.available())
    return st


@route("POST", "/api/whisper/download")
def whisper_download(h, q, b):
    if not whisper.supported():
        raise ApiError("Whisper는 Apple Silicon(M1 이상) 맥에서만 쓸 수 있습니다.")
    whisper.download(b["id"])
    return {"ok": True}


@route("POST", "/api/whisper/cancel")
def whisper_cancel(h, q, b):
    whisper.cancel(b["id"])
    return {"ok": True}


@route("POST", "/api/whisper/delete")
def whisper_delete(h, q, b):
    whisper.delete(b["id"])
    return {"ok": True}


# ───────────────────────── 가져오기 경로 ─────────────────────────

@route("GET", "/api/sources")
def sources_status(h, q, b):
    s = db.get_settings()
    vm_state, vm_dir = watcher.voicememo_access()
    conn = db.connect()
    counts = {r["source"]: r["n"] for r in db.rows(conn, "SELECT source, COUNT(*) AS n FROM imported "
                                                          "WHERE sig != 'skip' GROUP BY source")}
    conn.close()
    return {
        "inbox": {"dir": s["inbox_dir"], "exists": os.path.isdir(os.path.expanduser(s["inbox_dir"] or ""))},
        "voicememo": {"enabled": s["voicememo_enabled"] == "1", "access": vm_state, "dir": vm_dir,
                      "since": s["voicememo_since"], "keyword": s["voicememo_keyword"],
                      "count": counts.get("voicememo", 0)},
        "notes": {"enabled": s["notes_enabled"] == "1", "folder": s["notes_folder"], "count": counts.get("notes", 0)},
        "downloads": {"enabled": s["downloads_import"] == "1", "count": counts.get("downloads", 0)},
        "status": watcher.status(),
        "app_name": "쓰담" if os.environ.get("SETEUK_APP") else "터미널",
    }


@route("POST", "/api/sources/voicememo")
def sources_voicememo(h, q, b):
    vals = {"voicememo_enabled": "1" if b.get("enabled") else "0"}
    if "keyword" in b:
        vals["voicememo_keyword"] = (b.get("keyword") or "").strip()
    if b.get("enabled") and (b.get("reset_since") or not db.get_settings().get("voicememo_since")):
        # 켜는 날 0시 이후 녹음부터 가져옴 (예전 개인 녹음은 가져오지 않음)
        vals["voicememo_since"] = datetime.date.today().strftime("%Y-%m-%d 00:00")
    if b.get("since"):
        vals["voicememo_since"] = b["since"].replace("T", " ")[:16]
    db.set_settings(vals)
    return {"ok": True, "access": watcher.voicememo_access()[0]}


@route("POST", "/api/sources/notes")
def sources_notes(h, q, b):
    db.set_settings({"notes_enabled": "1" if b.get("enabled") else "0",
                     "notes_folder": (b.get("folder") or "세특").strip()})
    if not b.get("enabled"):
        return {"ok": True}
    try:
        notes = watcher.read_notes((b.get("folder") or "세특").strip())  # 처음이면 권한 요청 창이 뜸
    except PermissionError as e:
        raise ApiError(str(e))
    except Exception as e:  # noqa
        raise ApiError("메모 앱을 읽지 못했습니다: %s" % e)
    return {"ok": True, "found": len(notes)}


@route("POST", "/api/open_privacy")
def open_privacy(h, q, b):
    panes = {"fda": "Privacy_AllFiles", "automation": "Privacy_Automation"}
    pane = panes.get(b.get("pane"), "Privacy_AllFiles")
    if not platform_util.IS_MAC:
        return {"ok": False}
    subprocess.Popen(["open", "x-apple.systempreferences:com.apple.preference.security?" + pane])
    return {"ok": True}


# ───────────────────────── 업데이트 ─────────────────────────

@route("GET", "/api/sync/text")
def sync_text_status(h, q, b):
    return sync_text.status()


@route("POST", "/api/sync/text")
def sync_text_set(h, q, b):
    if "enabled" in b:
        db.set_settings({"text_sync": "1" if b["enabled"] else "0"})
    return sync_text.sync_once()


@route("GET", "/api/version")
def version_info(h, q, b):
    out = {"version": version.VERSION, "repo": version.UPDATE_REPO, "code_dir": db.APP_DIR,
           "shell": update.shell_version(), "shell_outdated": update.shell_outdated(),
           "auto": update.auto_status()}
    if q.get("notice") == "1":
        out["just_updated"] = update.just_updated(consume=True)
    return out


@route("POST", "/api/update/install_app")
def update_install_app(h, q, b):
    db.backup_to(os.path.join(db.BACKUP_DIR, "seteuk-before-app-update-%s.db" % datetime.datetime.now().strftime("%Y%m%d-%H%M%S")))
    update.mark_updating(version.VERSION, "app")
    try:
        return update.install_app()
    except Exception:
        update.mark_updating("", "")
        raise


@route("GET", "/api/update/check")
def update_check(h, q, b):
    if db.get_settings().get("update_check") != "1" and not q.get("force"):
        return {"enabled": False, "current": version.VERSION}
    return update.check(force=bool(q.get("force")))


@route("POST", "/api/update/apply")
def update_apply(h, q, b):
    conn = db.connect()
    busy = conn.execute("SELECT COUNT(*) FROM jobs WHERE status='진행중'").fetchone()[0]
    conn.close()
    if busy:
        raise ApiError("AI 작업이 진행 중입니다. 끝난 뒤 업데이트하세요.")
    db.backup_to(os.path.join(db.BACKUP_DIR, "seteuk-before-update-%s.db" % datetime.datetime.now().strftime("%Y%m%d-%H%M%S")))
    info = update.check()
    update.mark_updating(version.VERSION, info.get("latest") or "", info.get("notes") or "")
    try:
        return update.apply()
    except Exception:
        update.mark_updating("", "")
        raise


@route("POST", "/api/shutdown")
def shutdown(h, q, b):
    threading.Timer(0.5, lambda: os._exit(0)).start()
    return {"ok": True}


# ───────────────────────── HTTP 처리 ─────────────────────────

class Handler(BaseHTTPRequestHandler):
    server_version = "Seteuk/1.0"

    def log_message(self, fmt, *args):
        if "/api/jobs" in str(args[0] if args else ""):
            return
        try:   # 윈도우에서 창 없이 다시 켜지면 stderr 가 없다 — 기록을 못 남겨도 응답은 보내야 한다
            sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))
        except Exception:  # noqa
            pass

    def _send(self, code, payload, ctype="application/json; charset=utf-8", extra=None):
        data = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")   # 글로 내주는 파일을 다른 사이트가 스크립트로 불러 읽지 못하게
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def _host_ok(self):
        return self.headers.get("Host", "") in ALLOWED_HOSTS

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def _dispatch(self, method):
        db.begin_scope()
        try:
            return self._dispatch_inner(method)
        finally:
            db.end_scope()   # 오류로 닫지 못한 DB 연결이 쓰기 잠금을 쥔 채 남지 않게

    def _dispatch_inner(self, method):
        if not self._host_ok():
            return self._send(403, {"error": "forbidden host"})
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        q = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
        if method == "GET" and not path.startswith("/api/"):
            if path.startswith("/audio/"):
                return self._serve_audio(path)
            if path.startswith("/export/csv"):
                return self._serve_csv(q)
            return self._serve_static(path)
        if method == "POST" and self.headers.get("X-Seteuk") != "1":
            return self._send(403, {"error": "missing header"})
        if method == "POST":
            update.LAST_POST[0] = time.time()  # 자동 업데이트는 조작이 없을 때만
        for m, rx, fn in ROUTES:
            if m != method:
                continue
            match = rx.match(path)
            if not match:
                continue
            try:
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                if method == "POST" and not path.endswith("/upload"):
                    body = json.loads(raw.decode("utf-8") or "{}")
                else:
                    body = raw
                res = fn(self, q, body, *match.groups())
                return self._send(200, res)
            except ApiError as e:
                return self._send(e.code, {"error": str(e)})
            except (ValueError, KeyError, gemini.GeminiError) as e:
                return self._send(400, {"error": str(e)})
            except Exception as e:  # noqa
                traceback.print_exc()
                return self._send(500, {"error": "처리하다가 문제가 생겼어요. 한 번 더 해 보세요. (%s)" % e})
        self._send(404, {"error": "쓰담이 모르는 요청이에요. 창을 새로 고친 뒤 다시 해 보세요."})

    def _serve_static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        if path == "/google_apps_script.gs":
            with open(os.path.join(db.APP_DIR, "google_apps_script.gs"), encoding="utf-8") as f:
                text = f.read().replace("var TOKEN = '';", "var TOKEN = '%s';" % ensure_token()) \
                    .replace("var UPLOAD_TOKEN = '';", "var UPLOAD_TOKEN = '%s';" % ensure_upload_token())
            return self._send(200, text.encode("utf-8"), "text/plain; charset=utf-8")
        full = os.path.normpath(os.path.join(STATIC_DIR, path.lstrip("/")))
        if not full.startswith(STATIC_DIR) or not os.path.isfile(full):
            full = os.path.join(STATIC_DIR, "index.html")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            self._send(200, f.read(), ctype)

    def _serve_csv(self, q):
        conn = db.connect()
        try:
            label, header, rows = sheets.class_table(conn, int(q.get("class_id", 0)))
        except Exception as e:  # noqa
            conn.close()
            return self._send(400, {"error": str(e)})
        conn.close()
        data = sheets.to_csv(header, rows).encode("utf-8")
        fname = urllib.parse.quote("세특_%s_%s.csv" % (label, datetime.date.today().isoformat()))
        self._send(200, data, "text/csv; charset=utf-8",
                   {"Content-Disposition": "attachment; filename*=UTF-8''%s" % fname})

    def _serve_audio(self, path):
        rid = _int(path.rsplit("/", 1)[-1])
        if path.startswith("/audio/excluded/"):
            try:
                _, fp = excluded_preview_data(rid)
            except ApiError:
                fp = None
        else:
            conn = db.connect()
            r = db.row(conn, "SELECT audio_path FROM recordings WHERE id=?", (rid,))
            conn.close()
            fp = r.get("audio_path") if r else None
        if not fp or not os.path.isfile(fp):
            return self._send(404, {"error": "no audio"})
        size = os.path.getsize(fp)
        ctype = mimetypes.guess_type(fp)[0] or "audio/mp4"
        if fp.lower().endswith(".m4a"):
            ctype = "audio/mp4"
        start, end = 0, size - 1
        rng = self.headers.get("Range")
        code = 200
        if rng:
            m = re.match(r"bytes=(\d*)-(\d*)", rng)
            if m:
                if m.group(1):
                    start = int(m.group(1))
                    if m.group(2):
                        end = min(int(m.group(2)), size - 1)
                elif m.group(2):
                    start = max(0, size - int(m.group(2)))
                code = 206
        if size == 0 or start >= size or start > end:
            return self._send(416, {"error": "invalid range"}, extra={"Content-Range": "bytes */%d" % size})
        length = end - start + 1
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if code == 206:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.end_headers()
        with open(fp, "rb") as f:
            f.seek(start)
            left = length
            try:
                while left > 0:
                    chunk = f.read(min(65536, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass


def main():
    platform_util.migrate_support()  # 예전 이름 폴더 → 쓰담 (서버 시작 때만)
    db.init()
    httpd = None
    for _ in range(12):
        try:
            httpd = ThreadingHTTPServer((HOST, PORT), Handler)
            break
        except OSError:
            if os.environ.get("SETEUK_APP") and _ < 11:
                import time as _t
                _t.sleep(0.5)  # 업데이트 재시작 중이면 이전 서버가 포트를 놓을 때까지 대기
                continue
            break
    if httpd is None:
        print("이미 실행 중입니다.")
        if os.environ.get("SETEUK_NO_BROWSER") != "1":
            webbrowser.open("http://%s:%d" % (HOST, PORT))
        return
    httpd.daemon_threads = True
    import signal
    signal.signal(signal.SIGTERM, lambda *_: os._exit(0))
    ensure_token()
    ensure_upload_token()
    try:
        import whisper
        whisper.clear_work()   # 받아쓰는 도중 꺼져서 남은 녹음 사본 치우기 (이 시점엔 도는 작업이 없다)
    except Exception:  # noqa
        pass
    pipeline.start_worker()
    db.start_daily_backup()   # 켜 둔 채 날짜가 바뀌어도 그날 자동 백업
    import cloudfolder
    cloudfolder.start()       # 내 클라우드 폴더를 정해 둔 경우 날마다 그곳에도 (zip + 엑셀)
    watcher.start()
    sheets.start()
    sync_text.start()
    telemetry.start()
    relay.start()
    if plus.ENABLED:
        threading.Thread(target=_plus_loop, daemon=True, name="plus").start()
    if update.start_auto():
        print("자동 업데이트 확인 켜짐")
    url = "http://%s:%d" % (HOST, PORT)
    print("쓰담 %s 실행 중: %s  (코드: %s, 데이터: %s)" % (version.VERSION, url, db.APP_DIR, db.DATA_DIR))
    if os.environ.get("SETEUK_NO_BROWSER") != "1":
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
