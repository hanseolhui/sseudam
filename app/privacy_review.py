# -*- coding: utf-8 -*-
"""Local-only preparation and review of text sent to the Plus AI provider."""
import hashlib
import hmac
import json
import re
import unicodedata

import namemask

EMAIL = re.compile(r"(?<![\w.+-])[\w][\w.!#$%&'*+/=?^_`{|}~-]*[ ]*@[ ]*(?:[a-z0-9-]+[ ]*\.[ ]*)+[a-z]{2,63}(?![a-z0-9-])", re.I)
SEP = r"[ .()\-/·]{0,3}"
AREA = r"(?:1[016789]|2|[3-6][1-5]|70|80|50[2-8])"
# 대표번호(1588-0000)는 '-'로 잇거나 붙여 쓴 것만 — 띄어 쓴 네 자리 수 둘은 전화번호로 보지 않는다
PHONE = re.compile(r"(?<![0-9])(?:(?:\+?82" + SEP + r"(?:0" + SEP + r")?|0)" + AREA + SEP + r"[0-9]{3,4}" + SEP + r"[0-9]{4}|(1[568][0-9]{2})-?([0-9]{4}))(?![0-9])")
ID = re.compile(r"(?<![0-9])([0-9]{2})([0-9]{2})([0-9]{2})(" + SEP + r")[1-8][0-9]{6}(?![0-9])")
# 숨은 글자 · 여러 모양의 줄표 · 전각 글자(０１０)만 맞춘다. 위첨자(x²) · 아래첨자(H₂O) · 동그라미 숫자(①)는 내용이라 그대로 둔다
NORMALIZE = {0x200b: None, 0x200c: None, 0x200d: None, 0xfeff: None, 0x00a0: " ", 0x3000: " "}
NORMALIZE.update({ord(ch): "-" for ch in "–—−‐‑"})
NORMALIZE.update({code: code - 0xFEE0 for code in range(0xFF01, 0xFF5F)})


def _phone(m):
    if m.group(1) and 1000 <= int(m.group(2)) <= 2099 and int(m.group(2)) > int(m.group(1)):
        return m.group(0)      # 1592-1598(연도) · 1500-2000자(범위)는 전화번호가 아니다
    return "[전화번호 가림]"


def _id(m):
    if not m.group(4) and not (1 <= int(m.group(2)) <= 12 and 1 <= int(m.group(3)) <= 31):
        return m.group(0)      # 붙여 쓴 열세 자리인데 앞이 생년월일 꼴이 아니다 (ISBN 9788901234567)
    return "[식별번호 가림]"


def redact_contacts(text):
    text = unicodedata.normalize("NFC", text or "").translate(NORMALIZE).replace("\r\n", "\n").replace("\r", "\n")
    for pattern, replacement in ((EMAIL, "[이메일 가림]"), (ID, _id), (PHONE, _phone)):
        text = pattern.sub(replacement, text)
    return text


def sanitize(text, masker, reviewed=False):
    return redact_contacts(masker.mask(redact_contacts(text), preserve_tokens=reviewed))


def fields(p, m, reviewed=False):
    return {k: sanitize(p.get(k) or "", m, reviewed) for k in ("prompt", "system")}


def draft_snapshot(params):
    import pipeline
    safe_params = {k: params[k] for k in ("student_id", "area", "extra", "deep") if k in params}
    safe_params["_compact"] = True
    p = pipeline.build_prompt("draft", safe_params)
    m = namemask.for_all_students()
    fingerprint = hashlib.sha256(json.dumps([p, safe_params, m.back, m.map], ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    return safe_params, p, m, fingerprint


def draft_preview(params, review=None):
    """Return exactly what can be sent, or validated reviewed text for a later send."""
    safe_params, p, m, version = draft_snapshot(params)
    outgoing = fields(p, m)
    if not isinstance(review, dict) or not hmac.compare_digest(str(review.get("version") or ""), version):
        return dict(outgoing, version=version), None
    edited = {k: review.get(k) for k in ("prompt", "system")}
    if any(not isinstance(v, str) or len(v) > 64000 for v in edited.values()) or not edited["prompt"].strip():
        raise ValueError("관찰 내용을 비우지 말고, 전송 문장을 확인해 주세요.")
    clean = fields(edited, m, reviewed=True)
    if clean != edited:
        return dict(clean, version=version, changed=True), None
    safe_params["_reviewed_ai"] = dict(clean, version=version)
    return None, safe_params
