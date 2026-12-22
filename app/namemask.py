# -*- coding: utf-8 -*-
"""학생 이름 가리기 — 쓰담 플러스 AI로 보내기 전에 이름을 '학생1'처럼 바꾸고, 답이 오면 되돌린다.
우리 서버도 AI 회사도 실명을 보지 않게. 명단(학생 이름 · 다르게 들릴 수 있는 이름)에 있는 이름만 가린다.

전체 이름(세 글자 이상)과 별명은 글 어디에 있든 가린다. 성 뺀 이름과 두 글자 이름은 낱말 경계에서만 가린다
— '가능성은'(서성은) · '조사한 결과'(한결) 같은 흔한 말까지 가리면 보내는 글의 뜻이 깨진다. 규칙은 names.py."""
import re

import db
import names

TOKEN = re.compile(r"학생(\d{1,4})")
# 되돌릴 때 받침에 맞춰 고칠 조사 (뒤에 한글이 바로 이어지면 조사가 아니므로 그대로)
PAIR = {"이": ("이", "가"), "가": ("이", "가"), "은": ("은", "는"), "는": ("은", "는"),
        "을": ("을", "를"), "를": ("을", "를"), "과": ("과", "와"), "와": ("과", "와"), "이랑": ("이랑", "랑"), "랑": ("이랑", "랑")}
# '학생3명' · '학생 3번'처럼 세는 말이 붙은 것은 가린 이름이 아니라 AI 가 쓴 말이다
TOKEN_P = re.compile(r"학생(\d{1,4})(?!\s*(?:명|번|학년))(?:(이랑|랑|[이가은는을를과와])(?![가-힣]))?")


class Masker:
    def __init__(self, students):
        self.back = {}          # 번호 → 되돌릴 이름
        self.sent = None        # 가려서 내보낸 번호들 (mask 를 한 번도 안 불렀으면 None)
        pairs = []              # (가릴 글자, 번호) — 전체 이름 · 별명
        given = {}              # 성 뺀 이름 → [(번호, 성)…]
        for i, s in enumerate(students, 1):
            name = (s.get("name") or "").strip()
            if not name:
                continue
            self.back[i] = name
            pairs.append((names.compact(name), i))
            for g in names.givens(name):
                given.setdefault(g, []).append((i, name[:1]))
            for a in re.split(r"[,\s/·]+", s.get("aliases") or ""):
                if len(a) >= 2:
                    pairs.append((a, i))
        # 긴 것부터 (김민수 → 민수 순서)
        uniq = {}
        for text, i in sorted(pairs, key=lambda p: -len(p[0])):
            uniq.setdefault(text, i)
        self.map = dict(uniq)
        short = {t: "" for t in uniq if len(t) == 2}     # 두 글자 이름 · 별명 → 낱말 경계에서만
        extra = max(self.back, default=0)
        for g, owners in given.items():
            if g in uniq:
                continue
            if len(owners) == 1:
                self.map[g], short[g] = owners[0][0], owners[0][1]
            else:   # 같은 이름이 여럿(김서연 · 이서연): 누구인지 모르니 성 없이 그대로 되돌린다
                extra += 1
                self.back[extra] = g
                self.map[g], short[g] = extra, ""
        parts = []
        whole = sorted((t for t in uniq if len(t) >= 3), key=len, reverse=True)
        if whole:
            parts.append("|".join(names.whole_pattern(t) for t in whole))
        if short:   # 성 뺀 이름은 성을 자모 하나 틀리게 적은 것('방민지' → 박민지)까지 한 덩어리로
            alts = []
            for k in sorted(short, key=len, reverse=True):
                near = names.near_surnames(short[k])
                alts.append(("[%s]?" % near if near else "") + re.escape(k))
            parts.append(r"(?<![가-힣])(?:%s)%s" % ("|".join(alts), names.REAR))
        self.rx = re.compile("|".join("(?:%s)" % p for p in parts)) if parts else None

    def mask(self, text, preserve_tokens=False):
        if self.sent is None:
            self.sent = set()
        if not text:
            return text
        # 원래 글에 '학생3' 같은 말이 있으면 되돌릴 때 헷갈리므로 살짝 바꿔 둠
        if not preserve_tokens:
            text = TOKEN.sub(lambda m: "학생 " + m.group(1), text)

        def hide(m):
            found = m.group(0)
            key = names.compact(found)
            if key not in self.map:          # 틀리게 적힌 성이 앞에 붙어 있다
                key = key[1:]
            if key != found and names.split_by_space(text, m.start(), found):
                return found                 # '학생이 지은 시' 속의 '이 지은'
            if names.linking_word(key, text, m.end() - len(key)):
                return found                 # '~에 대한'
            return "학생%d" % self.map[key]
        out = self.rx.sub(hide, text) if self.rx else text
        self.sent.update(int(n) for n in TOKEN.findall(out))
        return out

    def unmask(self, text):
        if not text:
            return text

        def fix(m):
            n = int(m.group(1))
            name = self.back.get(n)
            if not name or (self.sent is not None and n not in self.sent):
                return m.group(0)            # 내보낸 적 없는 번호는 AI 가 지어낸 말 — 엉뚱한 학생 이름을 넣지 않는다
            p = m.group(2) or ""
            if p:   # 실명 받침에 맞게 조사 고치기 (학생2가 → 김민준이, 학생3은 → 이수아는)
                last = ord(name[-1]) - 0xAC00
                batchim = 0 <= last <= 11171 and last % 28 != 0
                p = PAIR[p][0 if batchim else 1]
            return name + p
        return TOKEN_P.sub(fix, text)


def for_all_students():
    conn = db.connect()
    try:
        rows = db.rows(conn, "SELECT id, name, aliases FROM students ORDER BY id")
    finally:
        conn.close()
    return Masker(rows)
