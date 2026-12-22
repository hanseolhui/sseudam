# -*- coding: utf-8 -*-
"""글에서 학생 이름을 찾는 규칙. 학생별 나누기(pipeline) · 이름 가리기(namemask) · 초안 다듬기(prompts)가 같이 쓴다.

성을 뺀 이름('민지')은 흔한 낱말 속에도 들어 있다('식민지' · '옳은지' · '목소리').
그래서 성 뺀 이름과 두 글자 이름은 앞 글자가 한글이 아니고, 뒤가 조사이거나 한글이 아닐 때만 이름으로 본다.
전체 이름(세 글자 이상)은 글 어디에 있든 이름으로 본다."""
import re

# 두 글자 성
DOUBLE_SURNAMES = ("남궁", "황보", "제갈", "사공", "선우", "서문", "독고", "동방")
# 흔한 성. 받아쓰기가 성을 자모 하나 틀리게 적은 것('방민지' → 박민지)을 알아보는 데만 쓴다
SURNAMES = "김이박최정강조윤장임한오서신권황안송류유전홍고문양손배백허남심노하곽성차주우구민나진엄채원천방공현함변염여추"
# 이름 뒤에 붙는 조사 · 호칭 (긴 것부터). '고 · 며 · 다'는 뺐다 — '지우고 · 지우며'가 이름이 되지 않게
JOSA = ("이에게|이한테|이처럼|이보다|이까지|이부터|이라고|이라는|이라서|이라도|이지만|이야말로|이에요|입니다|"
        "이랑|이가|이는|이도|이를|이와|이의|이만|이네|이야|이나|이란|이다|이든|이고|이며|"
        "에게서|한테서|야말로|에게|한테|께서|처럼|보다|까지|부터|라고|라는|라서|라도|밖에|마저|조차|에서|으로|예요|인데|대로|더러|답게|학생|"
        "이|가|는|은|도|를|을|랑|와|과|의|만|야|아|께|에|로|란|나|든|들|뿐|씨|네|님|군|양|임")
# 이름 바로 뒤: 조사(둘까지 겹침 — '민지한테는') 뒤에 한글이 더 없거나, '였음 · 이었다' 같은 말
REAR = r"(?=(?:%s){0,2}요?(?![가-힣])|이?[였었][가-힣]{0,3}(?![가-힣]))" % JOSA
TAIL = re.compile(r"(?:%s){0,2}요?" % JOSA)     # 이름 뒤에 붙은 글자가 조사뿐인지 (fullmatch 로)
# 끝 글자가 이것으로 바뀌어 있으면 이름을 잘못 들은 것이 아니라 다른 낱말이다 ('임하는' ≠ 임하은)
ENDINGS = set("은는이가을를도의에와과로만고며서게히함한할된적들")
# 이름과 글자가 같은 이음말: '~에 대한', '~을 위한'
_LINKING = {"대한": "에", "관한": "에", "의한": "에", "따른": "에", "위한": "을를", "통한": "을를", "인한": "로"}


def compact(name):
    return re.sub(r"\s", "", name or "")


def givens(name):
    """성을 뺀 이름들(두 글자 이상). 네 글자 이름이 두 글자 성으로 시작하면 그 뒤 두 글자도 ('남궁지우' → 지우)."""
    name = compact(name)
    out = []
    if len(name) >= 4 and name[:2] in DOUBLE_SURNAMES:
        out.append(name[2:])
    if len(name) >= 3:
        out.append(name[1:])
    return [g for g in out if len(g) >= 2]


def jamo_diff(a, b):
    """두 글자에서 다른 자모(첫소리 · 가운뎃소리 · 받침) 수. 한글이 아니면 같을 때 0, 다르면 9."""
    x, y = ord(a) - 0xAC00, ord(b) - 0xAC00
    if not (0 <= x <= 11171 and 0 <= y <= 11171):
        return 0 if a == b else 9
    return (x // 588 != y // 588) + (x // 28 % 21 != y // 28 % 21) + (x % 28 != y % 28)


def near_surnames(surname):
    """이 성과 자모 하나만 다른 성들 ('박' → 방 · 백)."""
    return "".join(s for s in SURNAMES if jamo_diff(s, surname) == 1) if surname else ""


def short_pattern(key, surname=""):
    """성 뺀 이름 · 두 글자 이름을 찾는 식. surname 을 주면 그 성을 자모 하나 틀리게 적은 글자가 앞에 붙은 것도 찾는다."""
    near = near_surnames(surname)
    return r"(?<![가-힣])%s%s%s" % ("[%s]?" % near if near else "", re.escape(key), REAR)


def whole_pattern(name):
    """전체 이름을 찾는 식. 받아쓰기가 글자 사이에 띄어쓰기를 넣는 일이 많아("샘플 준이") 공백 하나씩은 허용한다."""
    return r"\s?".join(re.escape(ch) for ch in compact(name))


def split_by_space(text, start, matched):
    """띄어쓰기가 낀 채 맞은 전체 이름인데 앞 글자가 한글이면 이름이 아니다 ('학생이 지은 시' 속의 '이 지은')."""
    return bool(re.search(r"\s", matched)) and start > 0 and "가" <= text[start - 1] <= "힣"


def linking_word(key, text, start):
    """'환경 문제에 대한 관심'의 '대한'처럼, 이름이 아니라 말을 잇는 낱말인가."""
    before = _LINKING.get(key)
    return bool(before) and re.search(r"[%s]\s?$" % before, text[max(0, start - 2):start]) is not None


def typo(name, heard):
    """받아쓰기가 이름을 한 글자, 그것도 자모 하나만 틀리게 적었는가 ('박지운' → 박지훈)."""
    if len(name) != len(heard):
        return False
    diff = [i for i in range(len(name)) if name[i] != heard[i]]
    if len(diff) != 1 or jamo_diff(name[diff[0]], heard[diff[0]]) != 1:
        return False
    return not (diff[0] == len(name) - 1 and heard[-1] in ENDINGS)
