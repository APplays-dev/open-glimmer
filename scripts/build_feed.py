#!/usr/bin/env python3
"""Open Glimmer feed builder.

Fetches an allow-list of positive-news RSS feeds, cleans and filters every item,
drops doom / engagement bait / non-stories, removes duplicates, matches each story
to a country, and writes the static site data:

    data/stories.json      live feed (used by the app)
    data/archive.json      older stories (keeps old share links alive)
    s/<id>/index.html      one static, shareable page per story with Open Graph tags
    feed.xml               Open Glimmer's own RSS feed
    sitemap.xml, robots.txt
    scripts/image-cache.json  cached og:image lookups

No API keys. No accounts. Standard library only.
"""
from __future__ import annotations

import concurrent.futures
import datetime as dt
import hashlib
import html
import json
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(ROOT, "scripts")
DATA = os.path.join(ROOT, "data")
CONFIG = json.load(open(os.path.join(SCRIPTS, "sources.json"), encoding="utf-8"))
GAZETTEER = json.load(open(os.path.join(SCRIPTS, "gazetteer.json"), encoding="utf-8"))
TEMPLATES = os.path.join(SCRIPTS, "templates")

UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/124.0 Safari/537.36 OpenGlimmer/1.0 (+https://github.com/APplays-dev/open-glimmer)")
NOW = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)

CATEGORIES = [
    {"id": "kindness", "name": "Kindness", "color": "#FF9273"},
    {"id": "breakthroughs", "name": "Breakthroughs", "color": "#82C7FF"},
    {"id": "planet", "name": "Planet", "color": "#7FE0BE"},
    {"id": "community", "name": "Community", "color": "#FFCF7A"},
    {"id": "creatures", "name": "Creatures", "color": "#C9A8FF"},
    {"id": "culture", "name": "Culture & Joy", "color": "#FF9EB8"},
]

# --------------------------------------------------------------------------------------
# Text helpers
# --------------------------------------------------------------------------------------

_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")
_IMG_RE = re.compile(r"<img[^>]+?src=[\"']([^\"']+)[\"']", re.I)


def fix_broken_entities(s: str) -> str:
    """Some feeds double-escape or mangle entities (e.g. 'and#039;')."""
    if not s:
        return ""
    s = re.sub(r"&?and#(\d+);", lambda m: chr(int(m.group(1))), s)
    s = re.sub(r"&?and(quot|amp|lt|gt);", lambda m: {"quot": '"', "amp": "&", "lt": "<", "gt": ">"}[m.group(1)], s)
    for _ in range(2):
        if "&" in s:
            s = html.unescape(s)
    return s


def strip_html(raw: str) -> str:
    if not raw:
        return ""
    s = fix_broken_entities(raw)
    s = re.sub(r"(?is)<(script|style|noscript)[^>]*>.*?</\1>", " ", s)
    s = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</li>", " ", s)
    s = _TAG_RE.sub(" ", s)
    s = html.unescape(s)
    s = _WS_RE.sub(" ", s).strip()
    return s


def clean_title(raw: str) -> str:
    s = strip_html(raw)
    s = re.sub(r"^\s*(watch|video|listen|podcast|exclusive|opinion|photos?|pictures?)\s*[:\-–—]\s*", "", s, flags=re.I)
    s = re.sub(r"\s+[\|\-–—]\s+(Good News Network|Good Good Good|The Optimist Daily|Reasons to be Cheerful|Sunny Skyz|Nice News)$", "", s, flags=re.I)
    s = _WS_RE.sub(" ", s).strip(" -–—|")
    return s


_BOILERPLATE = [
    re.compile(r"\s*The post .{0,160}? appeared first on .*$", re.I | re.S),
    re.compile(r"\s*(Continue reading|Read more|Read the full story|Keep reading)\b.*$", re.I | re.S),
    re.compile(r"\s*(The post|Source|Image|Photo|Credit)s?:?\s*$", re.I),
    re.compile(r"\s*\[(…|\.\.\.)\]\s*$"),
    re.compile(r"\s*(Click here|Subscribe|Sign up)\b.*$", re.I | re.S),
    re.compile(r"\s*The post was .*$", re.I | re.S),
]


def clean_summary(raw: str, max_len: int = 320) -> str:
    s = strip_html(raw)
    # Remove a leading image caption style fragment like "Photo: ..." at the very start.
    s = re.sub(r"^\s*BY\s+[A-Z][A-Z\s.'’&-]{2,60}?\b(EDITORIAL TEAM|STAFF|CONTRIBUTOR|REPORTER)\b\s*", "", s)
    for rx in _BOILERPLATE:
        s = rx.sub("", s)
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > max_len:
        cut = s[:max_len]
        # Prefer a sentence boundary near the end, otherwise a word boundary.
        m = re.search(r"(.{140,}?[.!?])\s", cut)
        if m:
            s = m.group(1)
        else:
            s = cut.rsplit(" ", 1)[0].rstrip(",;:-–— ") + "…"
    return s


def norm_url(u: str) -> str:
    if not u:
        return ""
    u = fix_broken_entities(u).strip()
    if u.startswith("//"):
        u = "https:" + u
    try:
        p = urllib.parse.urlsplit(u)
    except ValueError:
        return ""
    if p.scheme not in ("http", "https"):
        return ""
    q = [(k, v) for k, v in urllib.parse.parse_qsl(p.query, keep_blank_values=False)
         if not k.lower().startswith("utm_") and k.lower() not in ("fbclid", "gclid", "ref", "mc_cid", "mc_eid", "output", "campaign")]
    path = re.sub(r"/+$", "", p.path) or "/"
    path = urllib.parse.quote(urllib.parse.unquote(path), safe="/:@!$&'()*+,;=-._~")
    return urllib.parse.urlunsplit((p.scheme.lower(), p.netloc.lower(), path, urllib.parse.urlencode(q), ""))


def story_id(url: str) -> str:
    return hashlib.sha1(norm_url(url).encode("utf-8")).hexdigest()[:10]


def iso(d: dt.datetime) -> str:
    return d.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_date(raw: str):
    if not raw:
        return None
    raw = raw.strip()
    try:
        d = parsedate_to_datetime(raw)
        if d.tzinfo is None:
            d = d.replace(tzinfo=dt.timezone.utc)
        return d.astimezone(dt.timezone.utc)
    except Exception:
        pass
    try:
        s = raw.replace("Z", "+00:00")
        d = dt.datetime.fromisoformat(s)
        if d.tzinfo is None:
            d = d.replace(tzinfo=dt.timezone.utc)
        return d.astimezone(dt.timezone.utc)
    except Exception:
        pass
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return dt.datetime.strptime(raw[:19], fmt).replace(tzinfo=dt.timezone.utc)
        except Exception:
            continue
    return None


# --------------------------------------------------------------------------------------
# Fetching
# --------------------------------------------------------------------------------------

def fetch(url: str, timeout: int = 25, attempts: int = 3) -> bytes:
    last = None
    headers = {
        "User-Agent": UA,
        "Accept": "application/rss+xml, application/atom+xml, application/xml, application/json, text/xml, */*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }
    for i in range(attempts):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1.0 * (i + 1))
    # Some hosts drop Python's TLS handshake now and then; curl is a reliable second path.
    try:
        import subprocess
        out = subprocess.run(
            ["curl", "-sS", "-L", "--http1.1", "--compressed", "--max-time", str(timeout), "-A", UA, "-H", "Accept-Language: en-US,en;q=0.9", url],
            capture_output=True, timeout=timeout + 8, check=False)
        if out.returncode == 0 and len(out.stdout) > 200:
            return out.stdout
    except Exception:  # noqa: BLE001
        pass
    raise RuntimeError(f"{type(last).__name__}: {last}")


def localname(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def child_text(el, names):
    for ch in el:
        if localname(ch.tag) in names:
            txt = "".join(ch.itertext()).strip() if len(ch) else (ch.text or "").strip()
            if txt:
                return txt
    return ""


def attr_dict(el):
    return {localname(k): (v or "") for k, v in el.attrib.items()}


def looks_like_image(url: str) -> bool:
    if not url:
        return False
    u = url.lower()
    if u.startswith("data:"):
        return False
    bad = ("logo", "avatar", "sprite", "pixel", "gravatar", "emoji", "icon-", "favicon", "/ads/", "doubleclick", "feedburner")
    return not any(b in u for b in bad)


def parse_rss(xml_bytes: bytes):
    root = ET.fromstring(xml_bytes)
    items = []
    if localname(root.tag) == "feed":
        entries = [e for e in root if localname(e.tag) == "entry"]
    else:
        channel = next((c for c in root if localname(c.tag) == "channel"), root)
        entries = [e for e in channel if localname(e.tag) == "item"]
    for it in entries:
        d = {"title": "", "link": "", "description": "", "content": "", "date": "", "categories": [], "images": []}
        d["title"] = child_text(it, {"title"})
        link = ""
        for ch in it:
            ln = localname(ch.tag)
            if ln == "link":
                href = ch.attrib.get("href")
                rel = ch.attrib.get("rel", "alternate")
                if href and rel == "alternate":
                    link = href
                elif (ch.text or "").strip() and not href:
                    link = ch.text.strip()
            if ln == "guid" and not link and ch.attrib.get("ispermalink", "true") != "false":
                link = (ch.text or "").strip()
        d["link"] = link
        d["description"] = child_text(it, {"description", "summary"})
        d["content"] = child_text(it, {"encoded", "content"})
        d["date"] = child_text(it, {"pubdate", "published", "updated", "date"})
        d["creator"] = child_text(it, {"creator", "author"})[:80]
        for ch in it:
            ln = localname(ch.tag)
            if ln == "category":
                t = (ch.text or "").strip() or ch.attrib.get("term", "")
                if t:
                    d["categories"].append(fix_broken_entities(t))
            a = attr_dict(ch)
            if ln == "thumbnail" and a.get("url"):
                d["images"].append(a["url"])
            elif ln == "content" and a.get("url"):
                typ = (a.get("type") or "").lower()
                med = (a.get("medium") or "").lower()
                if med == "image" or typ.startswith("image") or looks_like_image(a.get("url", "")):
                    d["images"].append(a["url"])
            elif ln == "enclosure" and a.get("url"):
                typ = (a.get("type") or "").lower()
                if typ.startswith("image") or looks_like_image(a.get("url", "")):
                    d["images"].append(a["url"])
            elif ln == "image" and a.get("href"):
                d["images"].append(a["href"])
            elif ln == "link" and a.get("rel") == "enclosure" and a.get("href"):
                if (a.get("type") or "").lower().startswith("image"):
                    d["images"].append(a["href"])
        for field in ("content", "description"):
            for m in _IMG_RE.finditer(d[field] or ""):
                d["images"].append(fix_broken_entities(m.group(1)))
        d["images"] = [norm_url(u) for u in d["images"] if looks_like_image(u)]
        d["images"] = [u for u in d["images"] if u]
        items.append(d)
    return items


def parse_rss2json(payload: bytes):
    data = json.loads(payload.decode("utf-8", "replace"))
    if data.get("status") != "ok":
        raise RuntimeError(f"rss2json error: {data.get('message')}")
    items = []
    for it in data.get("items", []):
        d = {"title": it.get("title", ""), "link": it.get("link", ""), "description": it.get("description", ""),
             "content": it.get("content", ""), "date": it.get("pubDate", ""), "categories": it.get("categories") or [], "images": []}
        if it.get("thumbnail"):
            d["images"].append(it["thumbnail"])
        enc = it.get("enclosure") or {}
        if isinstance(enc, dict) and enc.get("link"):
            d["images"].append(enc["link"])
        for field in ("content", "description"):
            for m in _IMG_RE.finditer(d[field] or ""):
                d["images"].append(fix_broken_entities(m.group(1)))
        d["images"] = [norm_url(u) for u in d["images"] if looks_like_image(u)]
        d["images"] = [u for u in d["images"] if u]
        items.append(d)
    return items


# --------------------------------------------------------------------------------------
# Quality gates
# --------------------------------------------------------------------------------------

# Headlines that lead with tragedy, outrage, violence or crisis do not enter the feed.
DOOM_RE = re.compile(r"""(?ix)\b(
 dead|dies|died|dying|death|deaths|killed|killing|killings|murder\w*|shooting|shot\s+dead|stabbed|stabbing|
 attack\w*|assault\w*|bomb\w*|explosion|explode[sd]?|crash\w*|collision|disaster\w*|earthquake\w*|flood\w*|flooding|
 hurricane\w*|typhoon\w*|wildfire\w*|tsunami\w*|tornado\w*|landslide\w*|drought\w*|famine|starvation|victim\w*|
 tragedy|tragic\w*|fatal\w*|fatality|fatalities|kidnap\w*|abduct\w*|abuse[sd]?|rape|rapist|
 trafficking|fraud\w*|scam\w*|arrested|arrest\w*|indicted|convicted|sentenced|jailed|guilty|plead\w*|sued|
 lawsuit\w*|feud\w*|fight\w*|brawl\w*|riot\w*|clash\w*|war|wars|invasion|missile\w*|airstrike\w*|hostage\w*|terror\w*|
 extremist\w*|militant\w*|insurgent\w*|coup|sanctions|tariff\w*|recession|layoff\w*|shutdown\w*|crisis|collapse[sd]?|
 melted\s+down|meltdown|outbreak\w*|epidemic\w*|pandemic\w*|recall\w*|warns?|warning\w*|evacuat\w*|corpse\w*|
 funeral\w*|mourn\w*|grief\w*|obituar\w*|passed\s+away|killer|slain|massacre\w*|genocide\w*|suicide\w*|overdose\w*|
 pollut\w*|toxic\w*|oil\s+spill\w*|extinction\w*|bleaching|deforestation|heatwave\w*|catastroph\w*|devastat\w*|
 destroy\w*|destroyed|ruined|damaging|scandal\w*|corrupt\w*|bribe\w*|misconduct|harass\w*|discriminat\w*|racist\w*|
 racism|sexist\w*|sexism|hate\s+crime|propaganda|misinformation\w*|disinformation\w*|conspiracy\w*|hoax\w*|deepfake\w*|
 burning\s+(home|house|building|apartment|car|vehicle|bus|train|church|school|factory|forest|flat)|blaze|inferno|arson\w*|homicide\w*|gunman|gunmen|rifle\w*|pistol\w*|ammunition|hostilities|strikes?\s+on\b|
 shelling|shelled|bombed|besieged|hunger\s+crisis|climate\s+crisis|opioid\w*|fentanyl\w*|cartel\w*|gang\w*\s+violence|
 poach\w*|trophy\s+hunting|animal\s+cruelty|abandoned\s+and\s+alone|found\s+dead|died\s+after|kill\s+the|kills?\b
)\b""")

# Clickbait, engagement bait and hype.
BAIT_RE = re.compile(r"""(?ix)\b(
 you\s+won['’]?t\s+believe|can['’]?t\s+believe|won['’]?t\s+believe|will\s+blow\s+your\s+mind|blows?\s+your\s+mind|
 mind[\s-]blowing|what\s+happens\s+next|goes\s+viral|went\s+viral|\bviral\b|breaks?\s+the\s+internet|the\s+internet\s+can['’]?t|
 internet\s+is\s+losing|shocking|shocks?|slam(?:s|med)?|destroys?|rips?\s+into|blasts?|rants?|claps?\s+back|
 fires?\s+back|hits?\s+back|brutally|savage[sd]?|epic\s+fail|you\s+need\s+to\s+see|must[\s-]see|
 wait\s+for\s+it|watch\s+until\s+the\s+end|this\s+one\s+trick|number\s+\d+\s+will|here['’]?s\s+why.{0,40}(shocked|speechless)|
 left\s+speechless|speechless|insane|unbelievable|jaw[\s-]dropping|you['’]?ll\s+never\s+guess|
 click\s+here|subscribe|sign\s+up\s+now|sponsored|promo\s+code|giveaway|deal\s+of\s+the\s+day|\d+%\s+off|coupon|
 discount\s+code|buy\s+now|limited\s+time|act\s+now|exclusive\s+offer|affiliate|partner\s+content|
 what\s+is\s+wrong\s+with|you\s+won['’]?t\s+want\s+to\s+miss
)\b""")

# Not a story: promos, roundups, listicles, SEO filler, lifestyle.
NONSTORY_RE = re.compile(r"""(?ix)\b(
 annual\s+report|membership\s+drive|year[\s-]end\s+(appeal|drive|membership|campaign)|report\s+card\s+is\s+in|
 our\s+top\s+\d+|top\s+\d+\s+.{0,40}(stories|good\s+news|moments|wins|victories|highlights|breakthroughs|discoveries|innovations)\b|
 best\s+of\s+(the\s+)?(month|week|year|december|january|february|march|april|may|june|july|august|september|october|november)\b|
 good\s+news\s+(stories\s+)?(from|of)\s+(the\s+)?week\b|week\s+in\s+good\s+news|
 what\s+went\s+right\s+(in\s+\d{4}|(this|last)\s+week)|year\s+in\s+review|good\s+news\s+(stories\s+)?from\s+this\s+week|good\s+news\s+in\s+history|on\s+this\s+day\s+in\s+history|
 newsletter|subscribe|podcast(\s+transcript)?|episode\s+\d+|horoscope|astrology|crossword|sudoku|quiz\s*:|
 recipes?|what\s+to\s+(cook|eat|watch|wear|buy|read)|gift\s+guide|gift\s+ideas|holiday\s+gift|
 best\s+(deals|sales|discounts)|prime\s+day|black\s+friday|cyber\s+monday|stock\s+market|stocks?\s+(to\s+buy|soar|plunge)|
 crypto|bitcoin|price\s+prediction|how\s+to\s+(make\s+money|earn)|casino|betting|\bodds\b|press\s+release|webinar|
 job\s+vacancy|we['’]?re\s+hiring|careers?\s+at|weather\s+forecast|
 (birthday|wedding|festival|good\s+morning)\s+(wishes|messages|quotes|status)|wishes|quotes|hd\s+images|wallpapers?|mehndi|rangoli|skincare|hairstyle|makeup|weight\s+loss|diet\s+plan|
 happy\s+(diwali|christmas|new\s+year|eid|hanukkah|thanksgiving|valentine|holi|onam|pongal|baisakhi|raksha)\b|
 merry\s+christmas|greetings\s+from|what\s+we['’]?re\s+(reading|watching|cooking)|
 dessert|sweet\s+dish|halwa|history\s+of|significance|date\s+and\s+time|bank\s+holiday|
 (appeared\s+first\s+on|all\s+you\s+need\s+to\s+know|everything\s+you\s+need\s+to\s+know|here['’]?s\s+how|here['’]?s\s+what|full\s+list|complete\s+list)\b|
 here\s+are\s+(\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b|
 \b(one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\s+(?:[\w'’-]+\s+){0,2}(presents|picks|ideas|tips)\s+(with|for|to|that|worth|under)\b|
 (inspired|wowed|amazed|moved)\s+us\b|
 launch\w*\b[^.]{0,45}\b(appeal|fundrais\w*|collection)\b|
 (holds|announces|organi[sz]es|hosts|plans|to\s+hold|to\s+launch|to\s+host)\b[^.]{0,45}\b(appeal|fundraiser|fundraising|campaign|drive|collection)\b|
 (appeal|fundraiser)\s+(to|for)\s+(support|help|raise)\b|
 prepares?\s+for\b|
 likes?\s+on\s+(instagram|tiktok|facebook)|instagram\s+vs|tiktok\s+trend|
 (adult|nsfw|nude|naked|sexy|onlyfans|porn)\b
)\b""")



# Anchored patterns (checked against the start of the headline).
NONSTORY_START_RE = re.compile(r"""(?ix)^(
 best\s+of\b|top\s+\d+\b|(watch|listen|video|photos?|pictures?)\s*:|
 how\s+to\b|could\s+you\b|would\s+you\b|
 (did|who\s+was|who\s+were|why\s+do|why\s+does|why\s+is|why\s+are|what\s+is|what\s+are|when\s+is|where\s+is|how\s+did|how\s+do|how\s+does|do\s+you|does\s+your|should\s+you|can\s+a|can\s+an|can\s+you|is\s+it|are\s+you)\b[^?!.]{0,95}\?|
 (\d+\+?|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+([\w'’-]+\s+){0,4}(stories|things|ways|tips|ideas|reasons|lessons|photos|pictures|moments|acts|movies|films|books|gifts|foods|habits|facts|quotes|wishes|officers|heroes|celebrities|destinations|places|jobs|companies|brands|shows|blockbusters|traditions|resolutions|predictions|innovations|inventions|breakthroughs|discoveries|cities|towns|villages|animals|signs|zodiac|songs)\b
)""")

# Words that signal a genuinely positive or solution-oriented story (used to gate broader desks).
SIGNAL_RE = re.compile(r"""(?ix)\b(
 help(s|ed|ing)?|rescue[sd]?|rescuing|save[sd]?|saving|kind|kindness|donat\w*|volunteer\w*|fundrais\w*|fundraisers?|
 raise[sd]?|raised|\braise\s+\$|award\w*|won|wins|winner\w*|winning|breakthrough\w*|discover\w*|cure[sd]?|
 heal(s|ed|ing)?|recover\w*|restor\w*|protect\w*|conserv\w*|reunit\w*|rehabilitat\w*|adopt(s|ed|ion)?|
 reforest\w*|plant(s|ed|ing)?|solar|renewable\w*|clean\s+energy|wind\s+farm|wind\s+power|geothermal\w*|
 decline[sd]?|drop(s|ped)?|fell|fall(s|ing)?|ris(e|es|ing)|gain(s|ed)?|thriv\w*|flourish\w*|return(s|ed|ing)?|
 comeback\w*|milestone\w*|record[\s-](low|high|breaking|number|shattering)|surpass\w*|ban(s|ned|ning)?|
 pass(es|ed)?|launch\w*|open(s|ed|ing)?|build(s|ing)?|built|creat\w*|invent\w*|innovat\w*|triumph\w*|
 celebrat\w*|festival\w*|smile[sd]?|joy\w*|hope\w*|hopeful|free|surpris\w*|reunion\w*|friendship\w*|
 peace\w*|reduc\w*|eradicat\w*|eliminat\w*|wipe[sd]?\s+out|graduat\w*|scholarship\w*|literacy|vaccin\w*|
 treatment\w*|therap\w*|improv\w*|increas\w*|expand\w*|boost\w*|empower\w*|support\w*|achievement\w*|achiev\w*|
 honor\w*|honour\w*|tribute\w*|legacy|inspir\w*|uplift\w*|generous\w*|generosity|brave\w*|hero\w*|champion\w*|
 medal\w*|victory|victories|prosper\w*|progress\w*|solution\w*|solve[sd]?|fix(es|ed|ing)?|repair\w*|revive[sd]?|
 revival\w*|bloom\w*|boom\w*|soar\w*|surg\w*|spread(s|ing)?|shines?|shining|bright\w*|better|best|safe\w*|health\w*|
 happier|happiness|laugh\w*|delight\w*|wonder\w*|magical|remarkable|extraordinary|incredible|stunning|heartwarming|
 heart[\s-]warming|wholesome|feel[\s-]good|good\s+news|good\s+deed\w*|angel\w*|miracle\w*|dream(s|ed|ing)?|
 score[sd]?|first[\s-]ever|world['’]?s\s+first|historic\w*|landmark\w*|reopen\w*|reunit\w*|regain\w*|revers\w*|
 affordable|access\w*|equality|inclusion|inclusive|divers\w*|fair\w*|justice|freedom|liberty|democracy\w*|rights|
 rescued|saves|thriving|flourishing|record\s+breaking|record-breaking|shatter\w*|pioneer\w*|trailblaz\w*|
 kind[\s-]hearted|pay\s+it\s+forward|good\s+samaritan\w*|changed\s+(his|her|their|our)\s+li(fe|ves)|
 makes?\s+a\s+difference|difference\s+in|give\s+back|giving\s+back|gives?\s+back|donation\w*|charity|charities|
 nonprofit\w*|foundation\w*|scholars|mentor\w*|tutor\w*|teach\w*|educat\w*|learn\w*|innovat\w*|
 restored|reef|reforested|reintroduc\w*|rewild\w*|coexist\w*|
 biodegrad\w*|compostable|plastic[\s-]free|breaks?\s+down|upcycl\w*|reus(e|able|ing)|refill\w*|zero[\s-]waste|\bEVs?\b|electric\s+vehicle\w*
)\b""")

# Things we never want as images.
BAD_IMAGE_HOSTS = ("doubleclick.net", "googlesyndication.com", "facebook.com/tr", "feeds.feedburner.com/~r", "pixel.wp.com", "stats.wp.com", "b.scorecardresearch.com", "feedsportal.com")
BAD_IMAGE_WORDS = ("logo", "favicon", "sprite", "avatar", "placeholder", "default-image", "spacer", "1x1", "pixel.", "/ads/", "banner-ad", "emoji")


def o_title(old: dict) -> str:
    return old.get("title") or ""


def good_image(url: str) -> bool:
    if not url or not url.startswith("http"):
        return False
    u = url.lower()
    if any(h in u for h in BAD_IMAGE_HOSTS) or any(w in u for w in BAD_IMAGE_WORDS):
        return False
    path = urllib.parse.urlsplit(u).path
    if re.search(r"\.(jpe?g|png|webp|avif|gif)$", path) or "format=" in u or "image" in u or "cdn" in u or "upload" in u or "media" in u:
        return True
    return False


# --------------------------------------------------------------------------------------
# Categorisation
# --------------------------------------------------------------------------------------

CAT_RULES = [
    ("creatures", re.compile(r"(?i)\b(animal\w*|wildlife|pets?|dogs?|pupp(y|ies)|cats?|kittens?|whales?|tigers?|otter\w*|penguins?|elephants?|birds?|owls?|eagles?|pandas?|koalas?|dolphins?|turtles?|octopus\w*|bison|wolves|wolf|bears?|lions?|cheetahs?|gorillas?|orangutans?|frogs?|bees?|butterfl(y|ies)|sharks?|rays?|seals?|horses?|cows?|goats?|sheep|chickens?|ducks?|parrots?|monkeys?|hippos?|hippopotamus|rhinos?|zebras?|giraffes?|camels?|deer|foxes|squirrels?|rabbits?|hedgehogs?|bats?|crabs?|salmon|corals?|species|shelter\w*|sanctuar(y|ies)|aquarium\w*|zoo|zookeepers?|veterinar\w*|adopt\w*|breeds?|migrat\w*|nesting|hatch\w*|paws?|litter)\b")),
    ("planet", re.compile(r"(?i)\b(solar|wind\s+(farm|power|turbine\w*|energy)|renewable\w*|climate|emissions?|carbon|forest\w*|reforest\w*|trees?|ocean\w*|marine|wetland\w*|mangrove\w*|rivers?|lakes?|glaciers?|conservation\w*|national\s+park\w*|protected\s+area\w*|endangered|extinct\w*|biodiversity|recycl\w*|plastic\w*|clean\s+energy|electric\s+vehicle\w*|\bEVs?\b|geothermal\w*|hydropower|tidal|batter(y|ies)|rewild\w*|habitat\w*|reef\w*|rainforest\w*|amazon\s+(?:rainforest|basin|region|river)|arctic|antarctic\w*|ozone|pollution|sustainab\w*|compost\w*|organic|seagrass|peat\w*|ecosystem\w*|environment\w*|green\s+(energy|economy|roof\w*|space\w*)|heat\s+pumps?|energy\s+efficien\w*|zero[\s-]waste|landfill\w*|single[\s-]use|biodegradable|wildflower\w*|pollinator\w*|watershed\w*|riverbank|coastline\w*|fisher(y|ies)|fishing\s+ban|no[\s-]take|nature\s+reserve)\b")),
    ("breakthroughs", re.compile(r"(?i)\b(scientists?|researchers?|stud(y|ies)|breakthrough\w*|cure[sd]?|vaccin\w*|treatment\w*|therap\w*|clinical\s+trial\w*|cancer|alzheimer\w*|malaria|disease\w*|virus\w*|medic\w*|hospital\w*|surgery|surgical|robot\w*|artificial\s+intelligence|\bAI\b|technolog\w*|invent\w*|innovation\w*|spacecraft|nasa|telescope\w*|mars|moon\s+mission|quantum|semiconductor\w*|engineers?|engineer\w*|lab\w*|gene\s+therapy|genes?|DNA|protein\w*|drug\w*|health\w*|hearing|prosthetic\w*|wheelchair\w*|bionic|exoskeleton|biotech\w*|microscop\w*|particle\w*|fusion|satellite\w*|lunar|astronaut\w*|astronomer\w*|fossil\w*|archaeolog\w*|archeolog\w*|researchers?\s+found|scientists?\s+found|new\s+study|discovery|discovered|3D[\s-]print\w*|battery\s+tech\w*|milestone\s+in|first[\s-]in[\s-]the[\s-]world|medical)\b")),
    ("kindness", re.compile(r"(?i)\b(kindness|random\s+acts?|strangers?|good\s+samaritan\w*|pay\s+it\s+forward|donat\w*|volunteer\w*|fundrais\w*|food\s+bank\w*|shelter\w*|homeless|free\s+meals?|free\s+lunch\w*|free\s+food|tips?\s+(a|the|his|her|their|big)|generous\w*|generosity|rescue[sd]?|rescu\w*|saved\s+(a|an|his|her|their|the|\d+)|surprise\s+gift|care\s+package\w*|helped\s+(a|an|his|her|their|the|\d+)|goes?\s+(above\s+and\s+beyond|the\s+extra\s+mile)|gifts?|raises?\s+(?:\$|£|€)|raises?\s+(?:more\s+than|over|nearly)|small\s+act\w*|acts?\s+of\s+(kindness|love|service))\b")),
    ("culture", re.compile(r"(?i)\b(music\w*|musicians?|bands?|songs?|albums?|concerts?|festivals?|art\w*|artists?|paint\w*|museums?|books?|library|libraries|librar\w*|authors?|poems?|poets?|films?|movies?|cinema|theat(er|re)|dance|ballet|photograph\w*|comedy|cartoons?|sports?|olympic\w*|football|soccer|basketball|baseball|cricket|tennis|marathon\w*|runners?|athletes?|champions?|medals?|carnival\w*|parades?|graduations?|students?|classrooms?|playground\w*|games?|chess|storytelling|storyteller\w*|cook\w*|chefs?|bakers?|baking|cuisine|fashion|design\w*)\b")),
    ("community", re.compile(r"(?i)\b(communit(y|ies)|town\w*|villages?|cit(y|ies)|neighbou?rhood\w*|locals?|residents?|mayors?|councils?|parks?|gardens?|urban|housing|school\w*|hospitals?|clinics?|bridges?|roads?|transit|trains?|bike\s+lane\w*|firefighters?|teachers?|neighbou?rs?|neighbou?rly|public\s+space\w*|civic|municipal\w*|volunteer\s+fire\w*|community\s+center|village\w*|church\w*|mosque\w*|temple\w*|nonprofit\w*|charity|charities)\b")),
]

FEED_CAT_MAP = {
    "animals": "creatures", "animal": "creatures", "pets": "creatures", "wildlife": "creatures", "nature": "planet",
    "environment": "planet", "climate": "planet", "climate action": "planet", "climate + environment": "planet",
    "circularity": "planet", "sustainability": "planet", "earth": "planet", "energy": "planet",
    "health": "breakthroughs", "science": "breakthroughs", "science + tech": "breakthroughs", "tech": "breakthroughs",
    "technology": "breakthroughs", "innovation": "breakthroughs", "space": "breakthroughs", "evergreen": "breakthroughs",
    "inspiring": "kindness", "inspiration": "kindness", "positive people": "kindness", "kindness": "kindness",
    "acts of kindness": "kindness", "heroes": "kindness", "uplifting": "kindness", "good talks": "culture",
    "culture": "culture", "arts": "culture", "arts + culture": "culture", "music": "culture", "sports": "culture",
    "education": "community", "cities + towns": "community", "cities": "community", "community": "community",
    "world": "community", "world news": "community", "society": "community", "business": "community", "politics": "community",
}


def categorize(title: str, summary: str, feed_cats, default="community") -> str:
    scores = {c[0]: 0.0 for c in CAT_RULES}
    for fc in feed_cats or []:
        m = FEED_CAT_MAP.get(fc.strip().lower())
        if m:
            scores[m] += 2.0
    for cat, rx in CAT_RULES:
        for m in rx.finditer(title):
            scores[cat] += 2.0 if m.start() < 28 else 1.2
        for _ in rx.finditer(summary or ""):
            scores[cat] += 0.25
    scores.setdefault(default, 0)
    order = ["creatures", "planet", "breakthroughs", "kindness", "culture", "community"]
    best = max(order, key=lambda c: (scores[c], -order.index(c)))
    if scores[best] <= 0:
        return default
    return best


# --------------------------------------------------------------------------------------
# Geolocation
# --------------------------------------------------------------------------------------

def build_geo_index():
    entries = []
    for c in GAZETTEER["countries"]:
        for a in c["aliases"]:
            entries.append((a, c))
    # Longest aliases first so "New Mexico" beats "Mexico", "South Sudan" beats "Sudan".
    entries.sort(key=lambda t: (-len(t[0]), t[0]))
    lookup = {}
    for alias, c in entries:
        lookup.setdefault(alias.lower(), c)
    # one alternation regex, longest-first
    aliases = sorted(lookup.keys(), key=lambda s: (-len(s), s))
    rx = re.compile(r"(?<![\w])(?:" + "|".join(re.escape(a) for a in aliases) + r")(?![\w])", re.I)
    by_code = {c['code']: c for c in GAZETTEER['countries']}
    return lookup, rx, by_code


GEO_LOOKUP, GEO_RX, GEO_BY_CODE = build_geo_index()
_GEO_PRE = [
    (re.compile(r"(?i)\b(south|north|central|latin|urban)\s+america\b"), " "),
    (re.compile(r"(?i)\bnew\s+south\s+wales\b"), " new south wales "),
    (re.compile(r"(?i)\bwestern\s+australia\b"), " western australia "),
    (re.compile(r"(?i)\bsouth\s+australia\b"), " south australia "),
    (re.compile(r"(?i)\bnorthern\s+territory\b"), " northern territory "),
]


def geolocate(title: str, summary: str, feed_cats, default_code=None):
    def find(text):
        if not text:
            return None
        best = None
        for m in GEO_RX.finditer(text):
            c = GEO_LOOKUP.get(m.group(0).lower())
            if not c:
                continue
            key = (m.start(), -len(m.group(0)))
            if best is None or key < best[0]:
                best = (key, c)
        return best[1] if best else None

    t = title or ""
    for rx, rep in _GEO_PRE:
        t = rx.sub(rep, t)
    c = find(t)
    if c:
        return c
    # Local desks: if the headline names no place, the story is from the desk's home country.
    if default_code and default_code in GEO_BY_CODE:
        return GEO_BY_CODE[default_code]
    # Feed categories that are exact country names are a good hint (e.g. Positive News region tags).
    for fc in feed_cats or []:
        c = GEO_LOOKUP.get(fc.strip().lower())
        if c:
            return c
    s = summary or ""
    for rx, rep in _GEO_PRE:
        s = rx.sub(rep, s)
    return find(s)


# --------------------------------------------------------------------------------------
# og:image lookup (for feeds that ship no pictures, e.g. Good News Network)
# --------------------------------------------------------------------------------------

_CACHE_PATH = os.path.join(SCRIPTS, "image-cache.json")
IMAGE_CACHE = {}
if os.path.exists(_CACHE_PATH):
    try:
        IMAGE_CACHE = json.load(open(_CACHE_PATH, encoding="utf-8"))
    except Exception:
        IMAGE_CACHE = {}

_OG_RES = [
    re.compile(r"""(?is)<meta[^>]+(?:property|name)=["']og:image(?::secure_url|:url)?["'][^>]+content=["']([^"']+)["']"""),
    re.compile(r"""(?is)<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image(?::secure_url|:url)?["']"""),
    re.compile(r"""(?is)<meta[^>]+(?:property|name)=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']"""),
    re.compile(r"""(?is)<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']"""),
]


def og_image_for(url: str):
    if url in IMAGE_CACHE:
        return IMAGE_CACHE[url] or None
    try:
        raw = fetch(url, timeout=10, attempts=1).decode("utf-8", "replace")
    except Exception:
        IMAGE_CACHE[url] = ""
        return None
    img = ""
    for rx in _OG_RES:
        m = rx.search(raw[:200000])
        if m:
            img = html.unescape(m.group(1)).strip()
            break
    if img:
        img = urllib.parse.urljoin(url, img)
        img = norm_url(img)
        if not good_image(img):
            img = ""
    IMAGE_CACHE[url] = img
    return img or None


# --------------------------------------------------------------------------------------
# Main pipeline
# --------------------------------------------------------------------------------------

def load_json(path, default):
    try:
        return json.load(open(path, encoding="utf-8"))
    except Exception:
        return default


def tier_rank(tier, source_index):
    return (0 if tier == "positive" else 1, source_index)


def truncate_title(t: str, n: int = 110) -> str:
    return t if len(t) <= n else t[: n - 1].rstrip() + "…"


def main():
    started = time.time()
    os.makedirs(DATA, exist_ok=True)
    prev = load_json(os.path.join(DATA, "stories.json"), {})
    archive = load_json(os.path.join(DATA, "archive.json"), {})
    prev_stories = {s["id"]: s for s in prev.get("stories", [])}
    archive_stories = {s["id"]: s for s in archive.get("stories", [])}
    known_first_seen = {**{k: v.get("firstSeen") for k, v in archive_stories.items()},
                        **{k: v.get("firstSeen") for k, v in prev_stories.items()}}

    sources = CONFIG["sources"]
    source_meta = {}
    raw_items = []
    fetch_report = []

    # 1) Fetch every allow-listed source.
    for idx, src in enumerate(sources):
        rep = {"id": src["id"], "name": src["name"], "homepage": src["homepage"], "ok": False, "items": 0, "kept": 0, "error": None, "about": src.get("about", ""), "tier": src.get("tier", "positive")}
        try:
            payload = fetch(src["feed"])
            items = parse_rss2json(payload) if src.get("format") == "rss2json" else parse_rss(payload)
            rep["ok"] = True
            rep["items"] = len(items)
            for it in items:
                raw_items.append((src, idx, it))
        except Exception as e:  # noqa: BLE001
            rep["error"] = str(e)[:180]
            print(f"[warn] source {src['id']} failed: {rep['error']}", file=sys.stderr)
        source_meta[src["id"]] = rep

    # 2) Normalise + apply quality gates.
    candidates = []
    stats = {"total": 0, "bad_date": 0, "too_old": 0, "doom": 0, "bait": 0, "nonstory": 0, "no_signal": 0, "dup_url": 0, "dup_title": 0, "short": 0}
    seen_urls = set()
    source_default_cat = {"betterindia": "community", "goodnewsuk": "community", "squirrel": "community", "positive": "community"}
    for src, idx, it in raw_items:
        stats["total"] += 1
        title = clean_title(it.get("title", ""))
        link = norm_url(it.get("link", ""))
        if not title or len(title) < 18 or not link or not link.startswith("http"):
            stats["short"] += 1
            continue
        pub = parse_date(it.get("date", ""))
        if not pub:
            stats["bad_date"] += 1
            continue
        age = (NOW - pub).total_seconds() / 86400.0
        if age > CONFIG["maxAgeDays"] or age < -2.0:
            stats["too_old"] += 1
            continue
        summary = clean_summary(it.get("description") or it.get("content") or "")
        cats = [c for c in (it.get("categories") or []) if isinstance(c, str)]
        title_for_gate = re.sub(r"(?i)\banti[-\s]war\b", " ", title)
        title_for_gate = re.sub(
            r"(?i)\b(cuts?|cut|reduces?|reduced|halves|halved|lower(s|ed)?|prevents?|prevented)\s+(?:[\w-]+\s+){0,4}deaths?\b",
            " ", title_for_gate)
        if DOOM_RE.search(title_for_gate):
            stats["doom"] += 1
            continue
        if BAIT_RE.search(title_for_gate):
            stats["bait"] += 1
            continue
        if NONSTORY_RE.search(title_for_gate) or NONSTORY_START_RE.search(title_for_gate):
            stats["nonstory"] += 1
            continue
        # Filtered desks must carry a clear positive signal in the headline itself.
        if src.get("tier") != "positive" and not SIGNAL_RE.search(title):
            stats["no_signal"] += 1
            continue
        if link in seen_urls:
            stats["dup_url"] += 1
            continue
        seen_urls.add(link)
        image = ""
        for u in it.get("images", []):
            if good_image(u):
                image = u
                break
        candidates.append({
            "title": title, "link": link, "summary": summary, "pub": pub, "source": src, "src_idx": idx,
            "feed_cats": cats, "image": image, "categories": cats,
        })

    # 3) De-duplicate near-identical headlines (prefer trusted desks, then fresher stories).
    STOP = set("the a an and or of to in on for with at by from is are was were be been this that it its as after into over about more new".split())

    def toks(t):
        return {w for w in re.findall(r"[a-z0-9']+", t.lower()) if len(w) > 2 and w not in STOP}

    candidates.sort(key=lambda c: (tier_rank(c["source"].get("tier", "positive"), c["src_idx"]), -c["pub"].timestamp()))
    kept = []
    kept_tokens = []
    for c in candidates:
        st = toks(c["title"])
        dup = False
        for kt in kept_tokens:
            inter = len(st & kt)
            if inter >= 4 and inter / max(1, len(st | kt)) > 0.6:
                dup = True
                break
        if dup:
            stats["dup_title"] += 1
            continue
        kept.append(c)
        kept_tokens.append(st)

    # 3b) Balance: no single newsroom can fill the feed. Keep each desk's newest stories.
    cap = int(CONFIG.get("maxPerSource", 26))
    kept.sort(key=lambda c: c["pub"].timestamp(), reverse=True)
    per_src = {}
    balanced = []
    for c in kept:
        sid_ = c["source"]["id"]
        if per_src.get(sid_, 0) >= cap:
            continue
        per_src[sid_] = per_src.get(sid_, 0) + 1
        balanced.append(c)
    kept = balanced

    # 4) Merge with previously known stories (so a temporarily failing feed never empties the page).
    merged = {}
    for c in kept:
        sid = story_id(c["link"])
        src = c["source"]
        loc = geolocate(c["title"], c["summary"], c.get("feed_cats"), src.get("defaultLocation"))
        first_seen = known_first_seen.get(sid) or iso(NOW)
        cat = categorize(c["title"], c["summary"], c.get("feed_cats"), default=source_default_cat.get(src["id"], "community"))
        merged[sid] = {
            "id": sid, "title": c["title"], "summary": c["summary"], "url": c["link"], "image": c["image"] or "",
            "source": {"id": src["id"], "name": src["name"], "homepage": src["homepage"], "about": src.get("about", "")},
            "category": cat, "publishedAt": iso(c["pub"]), "firstSeen": first_seen,
            "location": ({"code": loc["code"], "name": loc["name"], "lat": loc["lat"], "lon": loc["lon"], "region": loc["region"]} if loc else None),
            "_fresh": True, "_age": (NOW - c["pub"]).total_seconds() / 86400.0, "_tier": src.get("tier", "positive"),
        }
        source_meta[src["id"]]["kept"] += 1

    for sid, old in prev_stories.items():
        if sid in merged:
            continue
        try:
            pub = parse_date(old.get("publishedAt", ""))
            age = (NOW - pub).total_seconds() / 86400.0
        except Exception:
            continue
        if age > CONFIG["maxAgeDays"]:
            continue
        # Re-check stories kept from the last run, so a tightened gate also
        # clears anything that slipped through before.
        gate_title = re.sub(r"(?i)\banti[-\s]war\b", " ", o_title(old))
        gate_title = re.sub(
            r"(?i)\b(cuts?|cut|reduces?|reduced|halves|halved|lower(s|ed)?|prevents?|prevented)\s+(?:[\w-]+\s+){0,4}deaths?\b",
            " ", gate_title)
        if DOOM_RE.search(gate_title) or NONSTORY_RE.search(gate_title) or NONSTORY_START_RE.search(gate_title):
            continue
        o = dict(old)
        o["_fresh"] = False
        o["_age"] = age
        o["_tier"] = "positive" if o.get("source", {}).get("id") in ("gnn", "ggg", "r2bc", "squirrel", "sunnyskyz", "positive") else "filtered"
        merged[sid] = o

    all_stories = list(merged.values())
    all_stories.sort(key=lambda s: s["publishedAt"], reverse=True)
    if len(all_stories) > CONFIG["maxStories"]:
        overflow = all_stories[CONFIG["maxStories"]:]
        all_stories = all_stories[: CONFIG["maxStories"]]
    else:
        overflow = []

    # 5) og:image lookups for image-less stories (newest first, capped per run).
    need_images = [s for s in all_stories if not s.get("image") and s.get("url") and s["url"] not in IMAGE_CACHE]
    need_images.sort(key=lambda s: s["publishedAt"], reverse=True)
    lookup_budget = CONFIG.get("ogImageLookupsPerRun", 80)
    to_lookup = need_images[:lookup_budget]
    if to_lookup:
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
            results = list(ex.map(lambda s: (s["id"], og_image_for(s["url"])), to_lookup))
        by_id = {s["id"]: s for s in all_stories}
        for sid, img in results:
            if img and sid in by_id:
                by_id[sid]["image"] = img

    # 6) Transparent "brightness" score for the Brightest sort + spotlight.
    #    base  = tier + recency + photo + place + good-signal words + readable title
    #    depth = up to +3.4 for a newsroom's top stories (steep drop after its
    #    first six), so one busy local desk cannot flood the top of the feed.
    # The depth term keeps one busy local desk from flooding the top of the feed:
    # every newsroom's best stories can reach the top, not just the fastest feed.
    for s in all_stories:
        age = s.get("_age", 0)
        tier_bonus = 2.0 if s.get("_tier") == "positive" else 1.0
        recency = max(0.0, 3.0 - age * 0.28)
        img_bonus = 0.8 if s.get("image") else 0.0
        loc_bonus = 0.4 if s.get("location") else 0.0
        sig = len(SIGNAL_RE.findall(s["title"] + " " + s.get("summary", "")))
        title = s["title"]
        quality = 1.0 if 35 <= len(title) <= 125 else 0.0
        if title.isupper():
            quality -= 1.0
        s["_base"] = tier_bonus + recency + img_bonus + loc_bonus + min(1.5, sig * 0.2) + quality
    by_source = {}
    for s in all_stories:
        by_source.setdefault(s["source"]["id"], []).append(s)
    for items in by_source.values():
        items.sort(key=lambda x: (-x["_base"], x.get("publishedAt", "")))
        n = len(items)
        for i, s in enumerate(items):
            depth = max(0.0, 1.0 - i / 6.0) ** 1.25
            s["score"] = round(s["_base"] + 2.2 + 3.4 * depth, 2)

    # 7) Archive anything that dropped out of the live feed (keeps shared links alive).
    live_ids = {s["id"] for s in all_stories}
    for s in prev_stories.values():
        if s["id"] not in live_ids:
            archive_stories.setdefault(s["id"], {k: v for k, v in s.items() if not k.startswith("_")})
    for s in overflow:
        archive_stories.setdefault(s["id"], {k: v for k, v in s.items() if not k.startswith("_")})
    arch_list = sorted(archive_stories.values(), key=lambda s: s.get("publishedAt", ""), reverse=True)
    arch_list = [a for a in arch_list if a["id"] not in live_ids][: CONFIG["archiveMax"]]

    clean_live = [{k: v for k, v in s.items() if not k.startswith("_")} for s in all_stories]
    clean_arch = [{k: v for k, v in a.items() if not k.startswith("_")} for a in arch_list]

    countries = sorted({s["location"]["name"] for s in clean_live if s.get("location")})
    regions = sorted({s["location"]["region"] for s in clean_live if s.get("location")})
    cat_counts = {c["id"]: sum(1 for s in clean_live if s["category"] == c["id"]) for c in CATEGORIES}
    sources_out = []
    for src in sources:
        m = source_meta[src["id"]]
        sources_out.append({k: m[k] for k in ("id", "name", "homepage", "ok", "items", "kept", "error", "about", "tier")})

    stories_doc = {
        "generatedAt": iso(NOW),
        "siteUrl": CONFIG["siteUrl"],
        "repo": CONFIG["repo"],
        "bountyUrl": CONFIG["bountyUrl"],
        "categories": CATEGORIES,
        "meta": {
            "total": len(clean_live),
            "countries": len(countries),
            "countryNames": countries,
            "regions": regions,
            "categoryCounts": cat_counts,
            "sourcesOk": sum(1 for x in sources_out if x["ok"]),
            "sourcesTotal": len(sources_out),
            "archiveTotal": len(clean_arch),
            "maxAgeDays": CONFIG["maxAgeDays"],
            "refreshMinutes": 30,
            "filteredOut": {k: stats[k] for k in ("doom", "bait", "nonstory", "no_signal", "dup_title", "dup_url", "too_old", "bad_date", "short")},
        },
        "sources": sources_out,
        "stories": clean_live,
    }
    archive_doc = {"generatedAt": iso(NOW), "stories": clean_arch}

    with open(os.path.join(DATA, "stories.json"), "w", encoding="utf-8") as f:
        json.dump(stories_doc, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(DATA, "archive.json"), "w", encoding="utf-8") as f:
        json.dump(archive_doc, f, ensure_ascii=False, separators=(",", ":"))
    IMAGE_CACHE_NEW = {k: v for k, v in IMAGE_CACHE.items() if v}
    with open(_CACHE_PATH, "w", encoding="utf-8") as f:
        json.dump(IMAGE_CACHE_NEW, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)

    # 8) Static per-story share pages (live + archive), RSS, sitemap, robots.
    write_story_pages(clean_live, clean_arch)
    write_feed_xml(clean_live)
    write_sitemap(clean_live, clean_arch)
    with open(os.path.join(ROOT, "robots.txt"), "w", encoding="utf-8") as f:
        f.write(f"User-agent: *\nAllow: /\nSitemap: {CONFIG['siteUrl']}/sitemap.xml\n")
    open(os.path.join(ROOT, ".nojekyll"), "w").close()

    # 9) Report.
    dtm = time.time() - started
    print(f"Open Glimmer build finished in {dtm:.1f}s at {iso(NOW)}")
    print(f"  raw items: {stats['total']}  |  live stories: {len(clean_live)}  |  archive: {len(clean_arch)}  |  countries: {len(countries)}")
    print(f"  dropped: {json.dumps(stories_doc['meta']['filteredOut'])}")
    print(f"  categories: {cat_counts}")
    for m in sources_out:
        print(f"  - {m['name']:<24} ok={m['ok']} items={m['items']:<3} kept={m['kept']:<3} {('ERR: ' + (m['error'] or '')[:70]) if not m['ok'] else ''}")
    if os.environ.get("GLIMMER_VERBOSE"):
        for s in clean_live[:80]:
            loc = s["location"]["name"] if s.get("location") else "-"
            print(f"   [{s['category']:<13}] [{loc:<16}] {s['title'][:90]}  ({s['source']['name']})")


# --------------------------------------------------------------------------------------
# Output writers
# --------------------------------------------------------------------------------------

def esc(s: str) -> str:
    return html.escape(s or "", quote=True)


def story_page_html(s, cfg, template, archived=False):
    site = cfg["siteUrl"].rstrip("/")
    share_url = f"{site}/s/{s['id']}/"
    cat = next((c for c in CATEGORIES if c["id"] == s.get("category")), CATEGORIES[3])
    img = s.get("image") or ""
    img_url = img if img.startswith("http") else f"{site}/assets/og-{cat['id']}.png"
    if not img:
        img_url = f"{site}/assets/og-{cat['id']}.png"
    title = s["title"]
    desc = s.get("summary") or f"A good-news story from {s['source']['name']}, found by Open Glimmer."
    pub = parse_date(s.get("publishedAt", ""))
    pub_h = pub.strftime("%b %-d, %Y") if pub and os.name != "nt" else (pub.strftime("%b %d, %Y").replace(" 0", " ") if pub else "")
    loc = s.get("location") or {}
    img_block = (f'<img class="hero-img" src="{esc(img)}" alt="" loading="eager" referrerpolicy="no-referrer" onerror="this.classList.add(\'gone\')">' if img else "")
    fallback = f'<div class="poster poster-{cat["id"]}"><span>{esc(cat["name"])}</span></div>'
    ld = {
        "@context": "https://schema.org", "@type": "Article", "headline": title, "description": desc,
        "datePublished": s.get("publishedAt", ""), "url": share_url, "mainEntityOfPage": share_url,
        "image": [img_url], "isBasedOn": s["url"], "isAccessibleForFree": True, "articleSection": cat["name"],
        "publisher": {"@type": "Organization", "name": "Open Glimmer", "url": site + "/"},
    }
    repl = {
        "{{LD_JSON}}": json.dumps(ld, ensure_ascii=False).replace("<", "\\u003c"),
        "{{TITLE}}": esc(title),
        "{{TITLE_OG}}": esc(truncate_title(title, 95)),
        "{{DESC}}": esc(truncate_title(desc, 200)),
        "{{SITE}}": site,
        "{{SHARE_URL}}": esc(share_url),
        "{{IMG}}": esc(img_url),
        "{{IMG_BLOCK}}": img_block,
        "{{FALLBACK}}": "" if img else fallback,
        "{{CATEGORY}}": esc(cat["name"]),
        "{{CAT_ID}}": cat["id"],
        "{{CAT_COLOR}}": cat["color"],
        "{{SOURCE}}": esc(s["source"]["name"]),
        "{{SOURCE_URL}}": esc(s["url"]),
        "{{SOURCE_HOME}}": esc(s["source"].get("homepage", "")),
        "{{SUMMARY}}": esc(desc),
        "{{DATE}}": esc(pub_h),
        "{{DATE_ISO}}": esc(s.get("publishedAt", "")),
        "{{LOCATION}}": esc(loc.get("name", "")),
        "{{LOCATION_BLOCK}}": (f'<span class="dot">·</span><span class="loc">{esc(loc["name"])}</span>' if loc.get("name") else ""),
        "{{ARCHIVE_NOTE}}": ('<div class="note">This glimmer is from an earlier day and has moved out of the live feed. The story is still worth a read.</div>' if archived else ""),
        "{{BOUNTY_URL}}": esc(cfg["bountyUrl"]),
        "{{REPO}}": esc(cfg["repo"]),
        "{{STORY_ID}}": s["id"],
    }
    out = template
    for k, v in repl.items():
        out = out.replace(k, v)
    return out


def write_story_pages(live, arch):
    tpl_path = os.path.join(TEMPLATES, "story.html")
    template = open(tpl_path, encoding="utf-8").read()
    sdir = os.path.join(ROOT, "s")
    os.makedirs(sdir, exist_ok=True)
    keep = set()
    for s in live:
        keep.add(s["id"])
        d = os.path.join(sdir, s["id"])
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "index.html"), "w", encoding="utf-8") as f:
            f.write(story_page_html(s, CONFIG, template, archived=False))
    for s in arch:
        keep.add(s["id"])
        d = os.path.join(sdir, s["id"])
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "index.html"), "w", encoding="utf-8") as f:
            f.write(story_page_html(s, CONFIG, template, archived=True))
    for name in os.listdir(sdir):
        if name not in keep:
            p = os.path.join(sdir, name)
            if os.path.isdir(p):
                shutil.rmtree(p, ignore_errors=True)


def rfc822(iso_str: str) -> str:
    d = parse_date(iso_str) or NOW
    return d.strftime("%a, %d %b %Y %H:%M:%S +0000")


def write_feed_xml(live):
    site = CONFIG["siteUrl"].rstrip("/")
    items = []
    for s in live[:45]:
        cat = next((c["name"] for c in CATEGORIES if c["id"] == s.get("category")), "Good News")
        desc = s.get("summary") or s["title"]
        items.append(
            "    <item>\n"
            f"      <title>{esc(s['title'])}</title>\n"
            f"      <link>{esc(s['url'])}</link>\n"
            f"      <guid isPermaLink=\"false\">{esc(site)}/s/{s['id']}/</guid>\n"
            f"      <pubDate>{rfc822(s['publishedAt'])}</pubDate>\n"
            f"      <category>{esc(cat)}</category>\n"
            f"      <source url=\"{esc(s['source']['homepage'])}\">{esc(s['source']['name'])}</source>\n"
            f"      <description>{esc(desc)} (via Open Glimmer · {esc(s['source']['name'])})</description>\n"
            "    </item>"
        )
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n'
        "  <channel>\n"
        "    <title>Open Glimmer — good things happening in the world</title>\n"
        f"    <link>{site}/</link>\n"
        f"    <atom:link href=\"{site}/feed.xml\" rel=\"self\" type=\"application/rss+xml\"/>\n"
        "    <description>Real, sourced good news from around the world. Rebuilt every 30 minutes from positive-news desks.</description>\n"
        "    <language>en</language>\n"
        f"    <lastBuildDate>{rfc822(iso(NOW))}</lastBuildDate>\n"
        + "\n".join(items) + "\n"
        "  </channel>\n</rss>\n"
    )
    with open(os.path.join(ROOT, "feed.xml"), "w", encoding="utf-8") as f:
        f.write(xml)


def write_sitemap(live, arch):
    site = CONFIG["siteUrl"].rstrip("/")
    urls = [f"  <url><loc>{site}/</loc><lastmod>{NOW.strftime('%Y-%m-%d')}</lastmod><changefreq>hourly</changefreq><priority>1.0</priority></url>"]
    for s in live:
        urls.append(f"  <url><loc>{site}/s/{s['id']}/</loc><lastmod>{s['publishedAt'][:10]}</lastmod><priority>0.7</priority></url>")
    for s in arch:
        urls.append(f"  <url><loc>{site}/s/{s['id']}/</loc><lastmod>{s.get('publishedAt', '')[:10]}</lastmod><priority>0.3</priority></url>")
    with open(os.path.join(ROOT, "sitemap.xml"), "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + "\n".join(urls) + "\n</urlset>\n")


if __name__ == "__main__":
    main()
