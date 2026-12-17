#!/usr/bin/env python3
"""
probe — full chain with real deobfuscate.
pip install curl_cffi beautifulsoup4
run: python probe_stream.py naruto 1
"""
import re, sys, base64, json, time
from urllib.parse import unquote
from curl_cffi import requests as creq
from bs4 import BeautifulSoup

BASE = "https://hianime.fm"
REST = BASE + "/api/theme/"
OBF_KEY = "otaku-embed-v1"

S = creq.Session(impersonate="chrome124")
S.headers.update({
    "Referer": BASE + "/",
    "Accept-Language": "en-US,en;q=0.9",
    "X-Requested-With": "XMLHttpRequest",
})

def b64d(s):
    return base64.b64decode(s + "=" * (-len(s) % 4)).decode("latin-1")

def xor_key(s, key=OBF_KEY):
    out = []
    klen = len(key)
    for i, ch in enumerate(s):
        out.append(chr(ord(ch) ^ ord(key[i % klen])))
    return "".join(out)

def deobfuscate(blob):
    """Mirror of the site's deobfuscate(blob) -> JSON object."""
    raw = b64d(blob)                       # atob
    xored = xor_key(raw)                   # xor with OBF_KEY
    # JS: decodeURIComponent(escape(xored))
    # escape() turns UTF-16 code units into %XX for non-ASCII;
    # unescape + decodeURIComponent ≈ latin-1 decode then UTF-8 decode
    try:
        # encodeURIComponent handled by taking the latin-1 bytes and decoding utf-8
        utf8_bytes = xored.encode("latin-1", errors="ignore")
        text = utf8_bytes.decode("utf-8", errors="ignore")
    except Exception:
        text = xored
    return json.loads(text)

# ---------- chain ----------

def search(q):
    r = S.get(f"{BASE}/search", params={"keyword": q}, timeout=20)
    soup = BeautifulSoup(r.text, "html.parser")
    for card in soup.select("div.film_list-wrap .flw-item, div.flw-item"):
        a = card.select_one("a.film-poster") or card.select_one("a[href*='watch']")
        name = card.select_one("h3.film-name a") or card.select_one(".film-name a")
        if a and name:
            return {"title": name.get_text(strip=True), "href": a.get("href")}
    return None

def ani_detail(href):
    r = S.get(href if href.startswith("http") else BASE + href, timeout=20)
    soup = BeautifulSoup(r.text, "html.parser")
    div = soup.select_one("#ani_detail")
    return {"anime_id": div.get("data-anime-id"), "ep_id": div.get("data-id")}

def episodes(anime_id):
    r = S.get(f"{REST}episode/list/{anime_id}", timeout=20)
    soup = BeautifulSoup(r.json().get("html", ""), "html.parser")
    eps = []
    for a in soup.select("a.ep-item, .ep-item, [data-number], a[href*='?ep=']"):
        n = a.get("data-number"); eid = a.get("data-id"); href = a.get("href")
        if not n and href:
            m = re.search(r'[?&]ep=(\d+)', href)
            if m: n = m.group(1); eid = eid or m.group(1)
        if n and str(n).isdigit():
            eps.append({"num": str(n), "id": eid})
    eps.sort(key=lambda e: int(e["num"]))
    return eps

def servers(ep_id):
    r = S.get(f"{REST}episode/servers", params={"episodeId": ep_id}, timeout=20)
    soup = BeautifulSoup(r.json().get("html", ""), "html.parser")
    out = []
    for el in soup.select(".server-item"):
        h = el.get("data-hash")
        embed = None
        if h:
            try:
                embed = base64.b64decode(h + "=" * (-len(h) % 4)).decode("utf-8")
            except Exception:
                embed = None
        out.append({"name": el.get("data-server-name"),
                    "type": el.get("data-type"),
                    "embed": embed})
    return out

def resolve_m3u8(embed_url):
    r = S.get(embed_url, headers={"Referer": BASE + "/"}, timeout=20)
    html = r.text
    m = re.search(r'window\.__P\s*=\s*"([^"]+)"', html)
    if not m:
        return None, "no __P in embed"
    try:
        obj = deobfuscate(m.group(1))
    except Exception as e:
        return None, f"deobfuscate failed: {e}"

    print(f"[5] deobfuscated keys: {list(obj.keys())}")
    print(f"    sample: {json.dumps(obj)[:400]}")

    # hunt the manifest url across all fields
    m3u8 = None
    def hunt(o):
        nonlocal m3u8
        if isinstance(o, dict):
            for k, v in o.items():
                if isinstance(v, str) and (".m3u8" in v or "playlist" in v.lower()):
                    m3u8 = v
                else:
                    hunt(v)
        elif isinstance(o, list):
            for v in o:
                hunt(v)

    hunt(obj)
    if m3u8:
        return m3u8, "deobfuscate"
    # also check for a "file"/"url"/"source" key
    for key in ("file", "url", "source", "link", "src"):
        val = obj.get(key) if isinstance(obj, dict) else None
        if val and isinstance(val, str):
            return val, f"key={key}"
    return None, "deobfuscated but no m3u8"

def main(query, ep_num):
    print(f"[1] search {query!r}")
    hit = search(query)
    print("    ->", hit)
    info = ani_detail(hit["href"])
    print(f"[2] ani_detail {info}")
    eps = episodes(info["anime_id"])
    ep = next((e for e in eps if e["num"] == str(ep_num)), eps[0])
    print(f"[3] ep {ep['num']} id={ep['id']}")
    svs = servers(ep["id"])
    print(f"[4] {len(svs)} servers")
    sub = [s for s in svs if s["type"] == "sub"] or svs
    embed = sub[0]["embed"]
    print(f"[5] resolving {embed}")
    m3u8, how = resolve_m3u8(embed)
    if not m3u8:
        print(f"[5] FAIL — {how}")
        return
    print(f"[5] m3u8 OK via {how}: {m3u8}")

    # fetch manifest
    r = S.get(m3u8, headers={"Referer": embed}, timeout=20)
    print(f"[6] manifest status={r.status_code} len={len(r.text)}")
    print(r.text[:600])
    if not r.text.startswith("#EXTM3U"):
        print("[6] FAIL — not HLS"); return

    # pick a segment (master -> variant -> segment)
    lines = [l.strip() for l in r.text.splitlines() if l.strip()]
    variant = next((l for l in lines if not l.startswith("#")), None)
    if "#EXT-X-STREAM-INF" in r.text and variant:
        vurl = variant if variant.startswith("http") else m3u8.rsplit("/", 1)[0] + "/" + variant
        r2 = S.get(vurl, headers={"Referer": embed}, timeout=20)
        seg = next((l.strip() for l in r2.text.splitlines()
                    if l.strip() and not l.startswith("#")), None)
        seg_url = seg if seg.startswith("http") else vurl.rsplit("/", 1)[0] + "/" + seg
    else:
        seg_url = variant if variant.startswith("http") else m3u8.rsplit("/", 1)[0] + "/" + variant

    print(f"[7] segment {seg_url[:120]}")
    r3 = S.get(seg_url, headers={"Referer": embed}, timeout=30)
    print(f"    status={r3.status_code} bytes={len(r3.content)} ctype={r3.headers.get('Content-Type')}")
    print(f"    magic={r3.content[:4]!r}")
    if len(r3.content) > 1000:
        print("[7] SEGMENT OK — stream is live")
    else:
        print("[7] FAIL — tiny/empty segment")

if __name__ == "__main__":
    q = sys.argv[1] if len(sys.argv) > 1 else "naruto"
    ep = sys.argv[2] if len(sys.argv) > 2 else "1"
    main(q, ep)