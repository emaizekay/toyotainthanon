"""Verify registered Ministry announcements and retain the last confirmed data."""
from datetime import datetime
from html.parser import HTMLParser
import json
from pathlib import Path
import re
from urllib.parse import urlparse
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data" / "kalayok.json"
THAI_DIGITS = str.maketrans("๐๑๒๓๔๕๖๗๘๙", "0123456789")
WEEKDAYS = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"]
LABELS = ["ธงชัย", "อธิบดี", "อุบาทว์", "โลกาวินาศ"]


class VisibleText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.skipped = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.skipped += 1

    def handle_endtag(self, tag):
        if tag in {"script", "style"}:
            self.skipped = max(0, self.skipped - 1)

    def handle_data(self, data):
        if not self.skipped:
            self.parts.append(data)


def official_url(url):
    parts = urlparse(url)
    return (parts.scheme == "https" and parts.netloc in {"culture.go.th", "www.culture.go.th"}
            and parts.path == "/culture_th/ewt_news.php"
            and re.search(r"(?:^|&)nid=[0-9]+(?:&|$)", parts.query))


def fetch(url):
    if not official_url(url):
        raise ValueError("Unrecognized source URL")
    request = Request(url, headers={"User-Agent": "Toyota-Inthanon-Kalayok/1.0"})
    with urlopen(request, timeout=20) as response:
        if not official_url(response.geturl()):
            raise ValueError("Unexpected source redirect")
        size_limit = 2_000_000
        body = response.read(size_limit + 1)
        if len(body) > size_limit:
            raise ValueError("Source response too large")
        return body.decode(response.headers.get_content_charset() or "utf-8", errors="replace")


def verify(year, html):
    parser = VisibleText()
    parser.feed(html)
    text = re.sub(r"\s+", " ", " ".join(parser.parts).translate(THAI_DIGITS))
    if not re.search(r"ประกาศสงกรานต์\s*(?:ปี)?\s*(?:พุทธศักราช|พ\.\s*ศ\.)\s*" + str(year) + r"\b", text):
        raise ValueError("Expected announcement title not found")
    match = re.search(
        r"วันที่\s*(\d{1,2})\s*เมษายน\s*เวลา\s*(\d{1,2})\s*นาฬิกา\s*(\d{1,2})\s*นาที\s*(\d{1,2})\s*วินาที"
        r".{0,90}?เปลี่ยนจุลศักราชใหม่\s*เป็น\s*(\d{4})(.{0,300})", text)
    if not match or int(match[5]) != year - 1181:
        raise ValueError("Era rollover or year did not match")
    weekdays = []
    for label in LABELS:
        day = re.search(r"วัน\s*(" + "|".join(WEEKDAYS) + r")\s*เป็น\s*" + label, match[6])
        if not day:
            raise ValueError("A day category is missing: " + label)
        weekdays.append(WEEKDAYS.index(day[1]))
    return {
        "weekdays": weekdays,
        "publishedTransition": datetime(year - 543, 4, *map(int, match.groups()[:4])).isoformat(),
    }


def reconcile(feed, sources, checked, fetch_page=fetch):
    for year, url in sorted(sources.items()):
        existing = feed["years"].get(year)
        try:
            if not official_url(url):
                raise ValueError("Unrecognized source URL")
            fresh = verify(int(year), fetch_page(url))
            if existing and any(existing[key] != value for key, value in fresh.items()):
                feed["checks"][year] = {"state": "conflict"}
                print(f"{year}: conflict, retained previous data")
                continue
            feed["years"][year] = {**fresh, "official": url, "checked": checked}
            feed["checks"].pop(year, None)
            print(f"{year}: verified")
        except (OSError, ValueError) as err:
            # A temporary failure cannot resolve an outstanding discrepancy.
            if feed["checks"].get(year, {}).get("state") != "conflict":
                feed["checks"][year] = {"state": "unavailable"}
            print(f"{year}: source unavailable or format changed: {err}")
    return feed


def main():
    feed = json.loads(DATA.read_text())
    sources = json.loads((ROOT / "data" / "kalayok-sources.json").read_text())
    checked = datetime.now(ZoneInfo("Asia/Bangkok")).date().isoformat()
    output = reconcile(feed, sources, checked)
    temp = DATA.with_suffix(".tmp")
    temp.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n")
    temp.replace(DATA)


if __name__ == "__main__":
    main()
