# -*- coding: utf-8 -*-
"""SQLite 저장소. Python 3.9 표준 라이브러리만 사용."""
import os
import shutil
import sqlite3
import datetime
import json
import tempfile
import threading

import platform_util

APP_DIR = os.path.dirname(os.path.abspath(__file__))
BASE_DIR = os.path.dirname(APP_DIR)
# 데이터는 프로그램(코드)과 분리해 사용자 라이브러리에 둔다 → 업데이트·재설치해도 기록이 보존됨
SUPPORT_DIR = platform_util.support_dir()
DATA_DIR = os.environ.get("SETEUK_DATA") or os.path.join(SUPPORT_DIR, "data")
AUDIO_DIR = os.path.join(DATA_DIR, "audio")
BACKUP_DIR = os.path.join(DATA_DIR, "backups")
DB_PATH = os.path.join(DATA_DIR, "seteuk.db")
_audio_archive_lock = threading.Lock()

DEFAULT_SETTINGS = {
    "mode": "api",                      # api | manual
    "gemini_api_key": "",
    "gemini_model": "gemini-2.5-flash",
    "api_provider": "gemini",           # 외부 AI API: gemini | openai | claude
    "openai_api_key": "",
    "openai_model": "",                 # 비우면 키로 받은 목록에서 가장 좋은 모델
    "claude_api_key": "",
    "claude_model": "claude-opus-5-5",
    "plus_token": "",                   # 쓰담 플러스(구독) 로그인 — 이 컴퓨터 토큰
    "plus_email": "",
    "plus_active": "0",
    "plus_status": "",
    "plus_checked": "0",
    "relay_peer_sig": "",               # 컴퓨터끼리 맞추기: 마지막으로 올린 내 기록
    "relay_peer_at": "0",
    "byte_limit": "1500",
    "school_level": "고등학교",
    "school_level_custom": "",
    "teacher_subject": "",
    "style_examples": "",
    "draft_guidance": "",
    "weak_notes": "keep",              # 미흡한 관찰: keep = 초안에 그대로 / omit = 초안에서 빼기
    "inbox_dir": os.path.join(platform_util.icloud_drive_dir(), "쓰담 녹음"),
    "auto_process": "1",                # 수신 폴더 파일을 자동 전사·분리
    "sheets_url": "",
    "sheets_token": "",
    # 아이폰 음성메모 자동 가져오기 (iCloud 동기화된 맥의 음성메모 보관함)
    "voicememo_enabled": "0",
    "voicememo_since": "",          # 이 시각 이후 녹음만 가져옴 (켜는 순간으로 설정)
    "voicememo_keyword": "",        # 제목에 이 단어가 있는 녹음만 (비우면 전부)
    # 메모 앱(받아쓰기) 가져오기
    "notes_enabled": "0",
    "notes_folder": "세특",
    # 시간표: 녹음 시각으로 학급 자동 지정
    "period_times": "09:00-09:50\n10:00-10:50\n11:00-11:50\n12:00-12:50\n13:40-14:30\n14:40-15:30\n15:40-16:30",
    "timetable": "{}",              # {"1-3": 학급id} = 월요일 3교시
    "update_check": "1",
    # 받아쓰기 엔진: whisper(기본, 내 맥 안에서만) | gemini(외부 전송)
    "stt_engine": "whisper",
    # 학생별 분리 엔진: auto | gemini | local(Ollama·LM Studio) | apple(기기 안 AI) | rules(이름 기준)
    "seg_engine": "auto",
    # 사용 정보 보내기 (문제 해결·업데이트 지원): 익명 사양은 기본 켬, 이름·학교·이메일은 선생님이 켤 때만
    "telemetry": "1",
    # QR 연동 (휴대폰 ↔ 컴퓨터, 종단 암호화): 채널·열쇠는 이 컴퓨터와 연결한 폰만 앎
    "relay_channel": "",
    "relay_key": "",
    "relay_url": "",
    "relay_devices": "",
    "relay_acks": "{}",          # 폰마다 받은 녹음 이름 (폰에 '컴퓨터가 받음' 알림 · 다시 보낸 것 한 번만 담기)
    "relay_doc_sig": "",
    "relay_doc_at": "0",         # 휴대폰 상자에 기록을 마지막으로 올린 때 (중계가 오래된 것을 지우기 전에 다시 올림)
    "text_sync": "1",            # 기기끼리 기록 맞추기 (0 = 끔)
    "install_id": "",
    "last_ping": "",
    "share_info": "0",              # 선생님 정보 보내기 = 개인정보 수집·이용 동의
    "contact_email": "",
    "school_name": "",
    "org_type": "",                 # 소속 유형: 학교 · 유치원·어린이집 · 학원·교습소 · 방과후·돌봄 · 기타 기관
    "region_sido": "",
    "region_sigungu": "",
    "teacher_grades": "",           # 맡은 학년 (예: 1, 2)
    "homeroom": "",                 # 1 담임 · 0 비담임 · 빈칸 모름
    "phone": "",
    "marketing_ok": "0",            # (선택) 새 기능·지원 사업·연수 소식 받기
    "profile_asked": "0",           # 이미 쓰던 선생님께 정보 적기를 한 번 물어봤는지
    "ai_choice": "",                # 설정의 AI 고르기: plus | apple | manual (비면 기존 설정으로 추정)
    "whisper_model": "",
    # 구글시트 자동 동기화 + 구글 드라이브 백업
    "sheets_auto": "1",
    "drive_backup": "1",
    "sheets_last_hash": "",
    "sheets_last_sync": "",
    "sheets_last_error": "",
    "drive_last_backup": "",
    # 내 클라우드 폴더 백업 (cloudfolder.py): 고른 폴더에 날마다 복원용 zip + 엑셀. 비면 꺼짐
    "backup_folder": "",
    "backup_folder_last": "",
    "backup_folder_error": "",
    "backup_audio": "0",                 # 따로 동의한 경우에만 원본 음성도 고른 폴더에 보관
    "backup_audio_last": "",
    "backup_audio_error": "",
    "backup_audio_summary": "",
    # 휴대폰 앱(아이폰·안드로이드) → 구글 드라이브 → 이 컴퓨터
    "drive_inbox": "1",
    "upload_token": "",
    # 기재 영역별 NEIS 바이트 한도 (학교 기재요령에 맞게 조정)
    "area_limits": "",
    "onboarded": "0",
    # 다운로드 폴더(AirDrop·퀵 셰어)로 받은 '쓰담 …' 파일·AirDrop 녹음 자동 가져오기
    "downloads_import": "1",
    "downloads_since": "",
    "teacher_name": "",
    # 자동 업데이트 (쉬는 틈에 새 버전으로) + 업데이트 뒤 한 번 보여 줄 안내
    "auto_update": "1",
    "updated_from": "",
    "updated_to": "",
    "updated_notes": "",
}

# 학교생활기록부 기재 영역. 학급 유형에 따라 쓸 수 있는 영역이 정해진다.
AREAS = [
    {"id": "subject", "name": "교과 세특", "full": "과목별 세부능력 및 특기사항", "bytes": 1500, "kinds": ["교과"]},
    {"id": "individual", "name": "개인별 세특", "full": "개인별 세부능력 및 특기사항", "bytes": 1500, "kinds": ["담임"]},
    {"id": "behavior", "name": "행동특성", "full": "행동특성 및 종합의견", "bytes": 900, "kinds": ["담임"]},
    {"id": "autonomy", "name": "자율·자치", "full": "자율·자치활동 특기사항", "bytes": 1500, "kinds": ["담임"]},
    {"id": "career", "name": "진로활동", "full": "진로활동 특기사항", "bytes": 2100, "kinds": ["담임"]},
    {"id": "club", "name": "동아리", "full": "동아리활동 특기사항", "bytes": 1500, "kinds": ["동아리"]},
    # 학교 밖 선생님 (유치원 · 학원 · 과외 · PT · 필라테스): NEIS가 아니라 보내는 글이라 분량은 넉넉하게 기본값만
    {"id": "kinder_obs", "name": "관찰 기록", "full": "유아 관찰 기록 (누리과정 5개 영역)", "bytes": 1500, "kinds": ["유아반"], "school": False},
    {"id": "kinder_eval", "name": "발달 평가", "full": "학기말 유아 발달 종합 의견", "bytes": 1500, "kinds": ["유아반"], "school": False},
    {"id": "kinder_home", "name": "가정 알림", "full": "학부모에게 보내는 알림장 글", "bytes": 900, "kinds": ["유아반"], "school": False},
    {"id": "lesson_report", "name": "학습 리포트", "full": "학부모에게 보내는 학습 리포트", "bytes": 1500, "kinds": ["학원·과외"], "school": False},
    {"id": "lesson_msg", "name": "수업 피드백", "full": "수업 뒤 학부모에게 보내는 피드백 문자", "bytes": 600, "kinds": ["학원·과외"], "school": False},
    {"id": "fit_log", "name": "수업 일지", "full": "회원 수업 일지 (운동 · 자세 · 다음 목표)", "bytes": 1200, "kinds": ["PT·필라테스"], "school": False},
    {"id": "fit_report", "name": "회원 리포트", "full": "회원에게 보내는 진행 리포트", "bytes": 1500, "kinds": ["PT·필라테스"], "school": False},
    {"id": "fit_msg", "name": "회원 메시지", "full": "수업 뒤 회원에게 보내는 메시지", "bytes": 600, "kinds": ["PT·필라테스"], "school": False},
]
AREA_IDS = [a["id"] for a in AREAS]
CLASS_KINDS = ["교과", "담임", "동아리", "유아반", "학원·과외", "PT·필라테스", "기타"]
SCHOOL_AREA_IDS = [a["id"] for a in AREAS if a.get("school", True)]
NAMED_KINDS = ["유아반", "학원·과외", "PT·필라테스"]   # 학년 · 반 없이 이름만 있는 학급


def areas_for_kind(kind):
    """학급 유형별 영역. 첫 번째가 기본 영역."""
    order = {"담임": ["behavior", "autonomy", "career", "individual"],
             "동아리": ["club"], "기타": SCHOOL_AREA_IDS,
             "유아반": ["kinder_obs", "kinder_eval", "kinder_home"],
             "학원·과외": ["lesson_report", "lesson_msg"],
             "PT·필라테스": ["fit_log", "fit_report", "fit_msg"]}.get(kind, ["subject"])
    return [next(a for a in AREAS if a["id"] == i) for i in order]


def area_name(area_id):
    a = next((x for x in AREAS if x["id"] == area_id), None)
    return a["name"] if a else (area_id or "")


def area_limit(area_id, settings=None):
    settings = settings or get_settings()
    try:
        custom = json.loads(settings.get("area_limits") or "{}")
    except ValueError:
        custom = {}
    if area_id in custom:
        try:
            return int(custom[area_id])
        except (TypeError, ValueError):
            pass
    if area_id == "subject" and settings.get("byte_limit"):
        return int(settings["byte_limit"])  # 1.x 설정 호환
    a = next((x for x in AREAS if x["id"] == area_id), None)
    return a["bytes"] if a else 1500

SCHEMA = """
CREATE TABLE IF NOT EXISTS classes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    year INTEGER, semester INTEGER, grade INTEGER, class_no INTEGER,
    subject TEXT DEFAULT '', label TEXT, kind TEXT DEFAULT '교과',
    created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS students (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    number INTEGER, name TEXT NOT NULL, aliases TEXT DEFAULT '', memo TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS recordings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
    kind TEXT DEFAULT '수업', title TEXT DEFAULT '',
    recorded_at TEXT, audio_path TEXT, original_name TEXT,
    transcript TEXT DEFAULT '', status TEXT DEFAULT '보관됨', error TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    recording_id INTEGER REFERENCES recordings(id) ON DELETE SET NULL,
    date TEXT, kind TEXT DEFAULT '수업', category TEXT DEFAULT '',
    content TEXT NOT NULL, evidence TEXT DEFAULT '', use_in_draft INTEGER DEFAULT 1,
    area TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS unmatched (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recording_id INTEGER REFERENCES recordings(id) ON DELETE CASCADE,
    name_heard TEXT, content TEXT, evidence TEXT DEFAULT '', category TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    area TEXT DEFAULT 'subject', content TEXT, bytes INTEGER, status TEXT DEFAULT '초안',
    created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    op TEXT, params TEXT, label TEXT DEFAULT '', status TEXT DEFAULT '대기',
    message TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime')), finished_at TEXT
);
CREATE TABLE IF NOT EXISTS class_context (
    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    area TEXT NOT NULL DEFAULT 'subject',
    topic TEXT DEFAULT '', competencies TEXT DEFAULT '', philosophy TEXT DEFAULT '',
    PRIMARY KEY (class_id, area)
);
CREATE TABLE IF NOT EXISTS student_targets (
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    area TEXT NOT NULL DEFAULT 'subject',
    bytes INTEGER,
    PRIMARY KEY (student_id, area)
);
CREATE TABLE IF NOT EXISTS excluded_recordings (
    original_id INTEGER PRIMARY KEY, payload TEXT NOT NULL,
    excluded_at TEXT DEFAULT (datetime('now','localtime')), restored_id INTEGER
);
CREATE TABLE IF NOT EXISTS auto_import_exclusions (
    source TEXT NOT NULL, ext_id TEXT NOT NULL, PRIMARY KEY(source, ext_id)
);
CREATE TABLE IF NOT EXISTS imported (
    source TEXT, ext_id TEXT, sig TEXT DEFAULT '', body TEXT DEFAULT '', recording_id INTEGER,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (source, ext_id)
);
CREATE TABLE IF NOT EXISTS trash (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT, title TEXT DEFAULT '', detail TEXT DEFAULT '', payload TEXT,
    deleted_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_id);
CREATE INDEX IF NOT EXISTS idx_notes_student ON notes(student_id);
CREATE INDEX IF NOT EXISTS idx_drafts_student ON drafts(student_id);
"""


_scope = threading.local()


def begin_scope():
    """요청 하나를 처리하는 동안 이 스레드가 여는 연결을 적어 둔다."""
    _scope.conns = []


def end_scope():
    """요청이 끝나면 아직 열려 있는 연결을 닫는다. 처리 중 오류가 나서 닫지 못한 연결이 쓰기 잠금을 쥔 채 남으면,
    프로그램을 다시 켤 때까지 모든 저장이 'database is locked' 로 실패한다."""
    conns, _scope.conns = getattr(_scope, "conns", None), None
    for c in conns or []:
        try:
            c.close()
        except Exception:  # noqa
            pass


def connect():
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    held = getattr(_scope, "conns", None)
    if held is not None:
        held.append(conn)
    return conn


# 줄만 서 있다가 멈춘 녹음은 하던 일이 없으니 오류가 아니다 — 줄 서기 전 모습으로 돌려 다시 누를 수 있게 한다
REST_WAITING_SQL = """UPDATE recordings SET error='', status = CASE
    WHEN EXISTS (SELECT 1 FROM unmatched u WHERE u.recording_id=recordings.id) THEN '확인필요'
    WHEN EXISTS (SELECT 1 FROM notes n WHERE n.recording_id=recordings.id) THEN '완료'
    WHEN TRIM(COALESCE(transcript,'')) <> '' THEN '전사완료' ELSE '보관됨' END
    WHERE status='대기중'"""


def _migrate_legacy_data():
    """1.0.x는 프로그램 폴더 안 data/ 에 저장했음 → 새 위치로 옮김."""
    legacy = os.path.join(BASE_DIR, "data")
    if os.path.abspath(legacy) == os.path.abspath(DATA_DIR):
        return
    if os.path.exists(os.path.join(legacy, "seteuk.db")) and not os.path.exists(DB_PATH):
        os.makedirs(os.path.dirname(DATA_DIR), exist_ok=True)
        if os.path.isdir(DATA_DIR):
            os.rmdir(DATA_DIR)  # 비어 있는 경우만
        shutil.copytree(legacy, DATA_DIR)
        # 녹음 경로를 새 위치로 고침
        conn = sqlite3.connect(DB_PATH)
        conn.execute("UPDATE recordings SET audio_path = REPLACE(audio_path, ?, ?) WHERE audio_path IS NOT NULL",
                     (os.path.abspath(legacy), os.path.abspath(DATA_DIR)))
        conn.commit()
        conn.close()
        os.rename(legacy, legacy + "_옮겨짐")


def init():
    try:
        _migrate_legacy_data()
    except OSError as e:
        print("이전 데이터 옮기기 실패:", e)
    for d in (DATA_DIR, AUDIO_DIR, BACKUP_DIR):
        os.makedirs(d, exist_ok=True)
    conn = connect()
    conn.execute("PRAGMA journal_mode = WAL")
    conn.executescript(SCHEMA)
    _migrate_columns(conn)
    for k, v in DEFAULT_SETTINGS.items():
        conn.execute("INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)", (k, v))
    conn.execute("UPDATE recordings SET status='확인필요', error='말소리를 찾지 못했어요. 녹음을 확인하고 일반 메모로 보관하거나 쓰담에서 제외해 주세요.' "
                 "WHERE status='오류' AND error='녹음에서 말소리를 찾지 못했습니다.'")
    # 비정상 종료로 '진행중'에 남은 작업 정리
    conn.execute("UPDATE jobs SET status='실패', message='프로그램 재시작으로 중단됨' WHERE status IN ('대기','진행중')")
    conn.execute("UPDATE recordings SET status='오류', error='프로그램 재시작으로 중단됨' WHERE status IN ('전사중','분리중')")
    conn.execute(REST_WAITING_SQL)   # 작업은 위에서 실패로 정리됐는데 녹음만 '대기중'에 남으면 단추가 영영 안 눌린다
    conn.commit()
    conn.close()
    daily_backup()
    try:
        import trash  # 30일 지난 휴지통 항목 비우기
        c = connect()
        try:
            import json
            for item in rows(c, "SELECT payload FROM trash WHERE kind='recording'"):
                payload = json.loads(item["payload"])
                for recording in payload.get("rows", {}).get("recordings", []):
                    trash.remember_exclusion(c, recording["id"], payload)
            c.commit()
        finally:
            c.close()
        trash.purge()
    except Exception as e:  # noqa
        print("휴지통 정리 실패:", e)


def _migrate_columns(conn):
    """예전 버전 DB에 새 컬럼 추가."""
    def cols(t):
        return {r[1] for r in conn.execute("PRAGMA table_info(%s)" % t)}
    if "kind" not in cols("classes"):
        conn.execute("ALTER TABLE classes ADD COLUMN kind TEXT DEFAULT '교과'")
    if "area" not in cols("notes"):
        conn.execute("ALTER TABLE notes ADD COLUMN area TEXT DEFAULT ''")
    if "phone_meta" not in cols("recordings"):   # 휴대폰이 보낸 학생 이름표·⭐·교시 (JSON)
        conn.execute("ALTER TABLE recordings ADD COLUMN phone_meta TEXT DEFAULT ''")
    conn.execute("UPDATE drafts SET area='subject' WHERE area IS NULL OR area='' OR area='세특'")
    # 데이터 폴더 이름이 바뀐 경우(세특도우미 → 쓰담) 녹음 경로 고침
    old = os.sep + platform_util.OLD_APP_NAME + os.sep
    new = os.sep + platform_util.APP_NAME + os.sep
    conn.execute("UPDATE recordings SET audio_path = REPLACE(audio_path, ?, ?) WHERE audio_path LIKE ?",
                 (old, new, "%" + old + "%"))
    import sync_text  # 텍스트 동기화용 uid·source 컬럼
    sync_text.migrate(conn)
    import quality  # 초안 통계 (숫자만)
    quality.migrate(conn)
    if "sources" not in cols("drafts"):
        conn.execute("ALTER TABLE drafts ADD COLUMN sources TEXT DEFAULT '[]'")


def note_area(note, class_kind):
    """관찰기록의 영역. 비어 있으면 학급 유형의 기본 영역."""
    if note.get("area"):
        return note["area"]
    return areas_for_kind(class_kind or "교과")[0]["id"]


def note_in_area(note, class_kind, area):
    """이 영역 초안에 쓸 기록인지. 학교 밖 영역(수업 일지 · 리포트 · 문자)은 같은 관찰을 글 모양만 달리 쓰므로 모든 기록."""
    return area not in SCHOOL_AREA_IDS or note_area(note, class_kind) == area


DAILY_BACKUP_KEEP = 30


def _is_daily_backup(name):
    """매일 자동 백업 파일 이름인지 (seteuk-20261112.db). seteuk-before-… · seteuk-manual-… 은 아니다."""
    stamp = name[len("seteuk-"):-len(".db")]
    return name.startswith("seteuk-") and name.endswith(".db") and len(stamp) == 8 and stamp.isdigit()


AUTO_COPY_KEEP = 10
# 자동으로 남기는 사본의 묶음. 업데이트가 잦아도 '복원 전' 사본이 밀려나지 않게 따로 센다
_AUTO_COPY_GROUPS = {"before-update": "update", "before-app-update": "update", "before-auto-update": "update",
                     "before-restore": "restore"}


def _auto_copy(name):
    """업데이트 전 · 복원 전 자동 사본(seteuk-before-…-20261112-101500.db)이면 (묶음, 시각), 아니면 None."""
    if not (name.startswith("seteuk-") and name.endswith(".db")):
        return None
    body = name[len("seteuk-"):-len(".db")]
    kind, sep, stamp = body[:-16], body[-16:-15], body[-15:]
    if sep != "-" or len(stamp) != 15 or stamp[8] != "-" or not (stamp[:8] + stamp[9:]).isdigit():
        return None
    group = _AUTO_COPY_GROUPS.get(kind)
    return (group, stamp) if group else None


def daily_backup():
    if not os.path.exists(DB_PATH):
        return
    today = datetime.date.today().strftime("%Y%m%d")
    target = os.path.join(BACKUP_DIR, "seteuk-%s.db" % today)
    if not os.path.exists(target):
        # 임시 이름으로 다 쓴 뒤에 제 이름을 붙인다 — 쓰는 도중 꺼져도 덜 쓴 파일이 그날 사본 자리를 차지하지 않게
        tmp = target + ".tmp"
        if os.path.exists(tmp):
            os.remove(tmp)
        backup_to(tmp)
        os.replace(tmp, target)
    # 날짜 사본(seteuk-YYYYMMDD.db)만 30개로 센다. 업데이트 전 · 복원 전 · 수동 사본은 여기서 세지 않는다
    # (함께 세면 이름순으로 뒤에 오는 그 사본들이 자리를 차지해 날짜 사본이 30일치보다 적게 남는다).
    files = sorted(f for f in os.listdir(BACKUP_DIR) if _is_daily_backup(f))
    for f in files[:-DAILY_BACKUP_KEEP]:
        try:
            os.remove(os.path.join(BACKUP_DIR, f))
        except OSError:
            pass
    _prune_auto_copies()


def _prune_auto_copies():
    """업데이트 전 · 복원 전에 자동으로 남긴 사본은 묶음마다 최근 것만 둔다. 수동 백업과 다른 파일은 건드리지 않는다."""
    groups = {}
    for f in os.listdir(BACKUP_DIR):
        found = _auto_copy(f)
        if found:
            groups.setdefault(found[0], []).append((found[1], f))
    for items in groups.values():
        for _, f in sorted(items)[:-AUTO_COPY_KEEP]:
            try:
                os.remove(os.path.join(BACKUP_DIR, f))
            except OSError:
                pass


BACKUP_CHECK_SECONDS = 3600


def _backup_loop():
    """쓰담을 며칠씩 켜 둬도 날마다 사본이 생기게 한 시간마다 확인 (그날 사본이 있으면 아무것도 안 함)."""
    import time
    while True:
        time.sleep(BACKUP_CHECK_SECONDS)
        try:
            daily_backup()
        except Exception as e:  # noqa — 디스크가 가득 찼을 때 등. 다음 차례에 다시
            print("자동 백업 실패:", e)


def start_daily_backup():
    import threading
    threading.Thread(target=_backup_loop, daemon=True, name="daily-backup").start()


def backup_to(path):
    src = connect()
    dst = sqlite3.connect(path)
    with dst:
        src.backup(dst)
    dst.close()
    src.close()
    return path


def rows(conn, sql, args=()):
    return [dict(r) for r in conn.execute(sql, args).fetchall()]


def row(conn, sql, args=()):
    r = conn.execute(sql, args).fetchone()
    return dict(r) if r else None


def get_settings(conn=None):
    own = conn is None
    conn = conn or connect()
    s = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM settings")}
    if own:
        conn.close()
    for k, v in DEFAULT_SETTINGS.items():
        s.setdefault(k, v)
    return s


def set_settings(values):
    conn = connect()
    for k, v in values.items():
        if k in DEFAULT_SETTINGS:
            conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)", (k, str(v)))
    conn.commit()
    conn.close()


def class_label(c):
    kind = c.get("kind") or "교과"
    if kind == "동아리":
        return "동아리 %s" % (c.get("subject") or "")
    if kind == "기타" and not c.get("grade"):
        return c.get("subject") or "모둠"
    if kind in NAMED_KINDS:   # 유치원 반 · 학원 반 · PT 수업은 이름 그대로
        return c.get("subject") or kind
    label = "%s학년 %s반" % (c.get("grade") or "?", c.get("class_no") or "?")
    if kind == "담임":
        label += " (담임)"
    elif c.get("subject"):
        label += " " + c["subject"]
    return label


def neis_bytes(text):
    """NEIS 기준 바이트: 한글 등 비ASCII 3B, ASCII 1B, 줄바꿈 2B."""
    if not text:
        return 0
    text = text.replace("\r\n", "\n")
    n = 0
    for ch in text:
        if ch == "\n":
            n += 2
        elif ord(ch) < 128:
            n += 1
        else:
            n += 3
    return n


def move_audio_into_archive(src_path, recorded_at, class_hint, kind, copy=True):
    """원본 녹음을 data/audio/YYYY/MM/ 아래로 보관하고 새 경로 반환."""
    try:
        dt = datetime.datetime.strptime(recorded_at[:16], "%Y-%m-%d %H:%M")
    except (ValueError, TypeError):
        dt = datetime.datetime.now()
    folder = os.path.join(AUDIO_DIR, dt.strftime("%Y"), dt.strftime("%m"))
    os.makedirs(folder, exist_ok=True)
    ext = os.path.splitext(src_path)[1].lower() or ".m4a"
    safe_hint = "".join(ch for ch in (class_hint or "") if ch.isalnum() or ch in "-_")
    base = "%s_%s%s" % (dt.strftime("%Y%m%d-%H%M"), kind, ("_" + safe_hint) if safe_hint else "")
    # 복사 중인 파일을 자동 백업이 완성된 녹음으로 읽지 않도록 .tmp로 다 쓴 뒤 공개한다.
    with _audio_archive_lock:
        fd, tmp = tempfile.mkstemp(prefix=".recording-", suffix=".tmp", dir=folder)
        try:
            try:
                # 원본의 READONLY/권한은 복제하지 않는다. Windows에서 읽기 전용 .tmp는
                # 성공·실패 뒤 모두 삭제할 수 없으므로 mkstemp의 쓰기 가능한 권한을 유지한다.
                shutil.copyfile(src_path, tmp)
                source_stat = os.stat(src_path)
                os.utime(tmp, ns=(source_stat.st_atime_ns, source_stat.st_mtime_ns))
                os.fsync(fd)  # mkstemp의 쓰기 가능한 핸들을 유지 (Windows _commit 호환)
            finally:
                os.close(fd)
            dest = os.path.join(folder, base + ext)
            i = 2
            while True:
                try:
                    os.link(tmp, dest)  # 다른 프로세스도 같은 이름을 골랐다면 덮어쓰지 않는다
                    break
                except FileExistsError:
                    dest = os.path.join(folder, "%s-%d%s" % (base, i, ext))
                    i += 1
            if not copy:
                os.remove(src_path)
            return dest
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)
