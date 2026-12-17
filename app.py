#!/usr/bin/env python3
"""
hianime relay — Flask.
fixed: playlist fetch reads full body, no stream=True on m3u8.
run: python app.py
"""
import base64, re, time, json
from urllib.parse import urljoin, quote, urlparse, unquote
from flask import Flask, request, jsonify, Response, stream_with_context
from flask_cors import CORS
from curl_cffi import requests as creq
from bs4 import BeautifulSoup

BASE = "https://hianime.fm"
REST = BASE + "/api/theme/"
OBF_KEY = "otaku-embed-v1"

app = Flask(__name__)
CORS(app)

def fresh_session():
    s = creq.Session(impersonate="chrome124")
    s.headers.update({
        "Referer": BASE + "/",
        "Accept-Language": "en-US,en;q=0.9",
        "X-Requested-With": "XMLHttpRequest",
    })
    return s

# ---------- cache ----------
_cache = {}
def cget(k):
    v = _cache.get(k)
    if v and v["exp"] > time.time():
        return v["val"]
    return None
def cset(k, val, ttl=600):
    _cache[k] = {"val": val, "exp": time.time() + ttl}

def b64(s):   return base64.b64encode(s.encode("utf-8")).decode()
def unb64(s):
    pad = "=" * (-len(s) % 4)
    return base64.b64decode(s + pad).decode("utf-8", errors="ignore")

EDGE_HOSTS_CACHE = []

# ---------- robust GET ----------

def robust_get(url, referer=None, timeout=12, retries=3, stream=False):
    backoffs = [0.5, 1.5, 3.0]
    headers = {"Referer": referer or (BASE + "/")}
    last_err = None
    for attempt in range(retries):
        try:
            s = fresh_session()
            r = s.get(url, headers=headers, timeout=timeout, stream=stream)
            if r.status_code == 200:
                return r
            last_err = f"status {r.status_code}"
        except Exception as e:
            last_err = str(e)
        if attempt < retries - 1:
            time.sleep(backoffs[min(attempt, len(backoffs) - 1)])
    raise RuntimeError(f"robust_get failed for {url[:80]}: {last_err}")

# ---------- deobfuscate ----------

def xor_key(s, key=OBF_KEY):
    out = []
    klen = len(key)
    for i, ch in enumerate(s):
        out.append(chr(ord(ch) ^ ord(key[i % klen])))
    return "".join(out)

def deobfuscate(blob):
    raw = base64.b64decode(blob + "=" * (-len(blob) % 4)).decode("latin-1")
    xored = xor_key(raw)
    escaped = "".join(c if ord(c) < 0x80 else f"%{ord(c):02X}" for c in xored)
    text = unquote(escaped, encoding="utf-8")
    return json.loads(text)

# ---------- scrape chain ----------

def search(q):
    r = robust_get(f"{BASE}/search?keyword={quote(q)}")
    soup = BeautifulSoup(r.text, "html.parser")
    out = []
    for card in soup.select("div.film_list-wrap .flw-item, div.flw-item"):
        a = card.select_one("a.film-poster") or card.select_one("a[href*='watch']")
        name = card.select_one("h3.film-name a") or card.select_one(".film-name a")
        if a and name:
            out.append({"title": name.get_text(strip=True), "href": a.get("href")})
    if not out:
        for a in soup.select("a[href*='watch']"):
            t = a.get_text(strip=True)
            if t:
                out.append({"title": t, "href": a.get("href")})
    return out

def ani_detail(href):
    url = href if href.startswith("http") else BASE + href
    r = robust_get(url)
    soup = BeautifulSoup(r.text, "html.parser")
    div = soup.select_one("#ani_detail")
    return {"anime_id": div.get("data-anime-id"), "ep_id": div.get("data-id")}

def episodes(anime_id):
    key = "eps:" + anime_id
    hit = cget(key)
    if hit:
        return hit
    r = robust_get(f"{REST}episode/list/{anime_id}")
    soup = BeautifulSoup(r.json().get("html", ""), "html.parser")
    eps = []
    for a in soup.select("a.ep-item, .ep-item, [data-number], a[href*='?ep=']"):
        n = a.get("data-number"); eid = a.get("data-id"); href = a.get("href")
        if not n and href:
            m = re.search(r'[?&]ep=(\d+)', href)
            if m: n = m.group(1); eid = eid or m.group(1)
        if n and str(n).isdigit():
            eps.append({"num": str(n), "id": eid, "href": href})
    eps.sort(key=lambda e: int(e["num"]))
    cset(key, eps)
    return eps

def servers(ep_id):
    key = "srv:" + str(ep_id)
    hit = cget(key)
    if hit:
        return hit
    r = robust_get(f"{REST}episode/servers?episodeId={ep_id}")
    soup = BeautifulSoup(r.json().get("html", ""), "html.parser")
    out = []
    for el in soup.select(".server-item"):
        h = el.get("data-hash")
        embed = None
        if h:
            try:
                embed = base64.b64decode(h + "=" * (-len(h) % 4)).decode("utf-8")
            except Exception:
                pass
        out.append({"name": el.get("data-server-name"),
                    "type": el.get("data-type"),
                    "embed": embed})
    cset(key, out)
    return out

def resolve_stream(embed_url):
    key = "res:" + embed_url
    hit = cget(key)
    if hit:
        return hit
    r = robust_get(embed_url, referer=BASE + "/", timeout=12, retries=3)
    m = re.search(r'window\.__P\s*=\s*"([^"]+)"', r.text)
    if not m:
        return None
    obj = deobfuscate(m.group(1))
    m3u8 = obj.get("src") or None
    edges = [h.get("base") for h in ((obj.get("edges") or {}).get("hosts") or []) if h.get("base")]
    payload = {
        "m3u8": m3u8,
        "edges": edges,
        "referer": embed_url,
        "subtitles": obj.get("subtitles") or [],
    }
    cset(key, payload, ttl=600)
    return payload

# ---------- edge fallback ----------

def fetch_abs(url, referer):
    if url.startswith("http"):
        try:
            r = robust_get(url, referer=referer, timeout=12, retries=2)
            return r, url
        except Exception:
            return None, None
    for host in EDGE_HOSTS_CACHE:
        absu = host.rstrip("/") + "/" + url.lstrip("/")
        try:
            r = robust_get(absu, referer=referer, timeout=12, retries=2)
            return r, absu
        except Exception:
            continue
    return None, None

def fetch_seg_with_fallback(url, ref, stream=False):
    try:
        r = robust_get(url, referer=ref, timeout=20, retries=2, stream=stream)
        return r, url
    except Exception:
        pass
    parsed = urlparse(url)
    path = parsed.path + (("?" + parsed.query) if parsed.query else "")
    for host in EDGE_HOSTS_CACHE:
        alt = host.rstrip("/") + path
        try:
            r = robust_get(alt, referer=ref, timeout=20, retries=2, stream=stream)
            return r, alt
        except Exception:
            continue
    return None, None

# ---------- m3u8 rewrite ----------

def rewrite_manifest(txt, base_url, ref, path_prefix="/api/proxy/seg"):
    base_dir = base_url.rsplit("/", 1)[0] + "/"
    def rewrite(u):
        absu = u if u.startswith("http") else urljoin(base_dir, u)
        return f"{path_prefix}?u={quote(b64(absu))}&ref={quote(b64(ref))}"
    txt = re.sub(r'URI="([^"]+)"', lambda m: f'URI="{rewrite(m.group(1))}"', txt)
    out_lines = []
    for line in txt.splitlines():
        t = line.strip()
        if not t or t.startswith("#"):
            out_lines.append(line)
        else:
            out_lines.append(rewrite(t))
    return "\n".join(out_lines)

# ---------- API ----------

@app.get("/api/anime/search")
def api_search():
    return jsonify({"results": search(request.args.get("q", ""))})

@app.get("/api/anime/<anime_id>/episodes")
def api_episodes(anime_id):
    return jsonify({"episodes": episodes(anime_id)})

@app.get("/api/anime/<anime_id>/stream")
def api_stream(anime_id):
    ep_num = request.args.get("ep", "1")
    eps = episodes(anime_id)
    ep = next((e for e in eps if e["num"] == str(ep_num)), None)
    if not ep:
        return jsonify({"error": "ep not found"}), 404

    svs = servers(ep.get("id") or ep["num"])
    sub = [s for s in svs if s["type"] == "sub"] or svs
    if not sub:
        return jsonify({"error": "no server"}), 404

    chosen = sub[0]
    try:
        res = resolve_stream(chosen["embed"])
    except Exception as e:
        return jsonify({"error": f"resolve failed: {e}", "embed": chosen["embed"]}), 504

    if not res or not res["m3u8"]:
        return jsonify({"error": "no m3u8", "embed": chosen["embed"]}), 502

    global EDGE_HOSTS_CACHE
    EDGE_HOSTS_CACHE = res["edges"] or []

    manifest_proxy = f"/api/proxy/manifest?u={quote(b64(res['m3u8']))}&ref={quote(b64(chosen['embed']))}"
    return jsonify({
        "episode": ep_num,
        "server": chosen["name"],
        "embed": chosen["embed"],
        "m3u8_raw": res["m3u8"],
        "edges": res["edges"],
        "manifest": manifest_proxy,
        "subtitles": res["subtitles"],
    })

@app.get("/api/proxy/manifest")
def proxy_manifest():
    url = unb64(request.args.get("u", ""))
    ref = unb64(request.args.get("ref", "")) or (BASE + "/")
    if not url:
        return jsonify({"error": "missing u"}), 400
    r, final_url = fetch_abs(url, ref)
    if not r:
        return jsonify({"error": "manifest fetch failed", "url": url}), 502
    txt = r.text
    rewritten = rewrite_manifest(txt, final_url, ref, path_prefix="/api/proxy/seg")
    return Response(rewritten, mimetype="application/vnd.apple.mpegurl")

@app.get("/api/proxy/seg")
def proxy_seg():
    url = unb64(request.args.get("u", ""))
    ref = unb64(request.args.get("ref", "")) or (BASE + "/")
    if not url:
        return jsonify({"error": "missing u"}), 400

    # detect playlist by URL suffix BEFORE fetching
    is_m3u8 = url.split("?")[0].lower().endswith(".m3u8")

    if is_m3u8:
        # full body fetch — no streaming
        r, final_url = fetch_seg_with_fallback(url, ref, stream=False)
        if not r:
            return jsonify({"error": "playlist fetch failed", "url": url}), 502
        txt = r.text
        rewritten = rewrite_manifest(txt, final_url, ref, path_prefix="/api/proxy/seg")
        return Response(rewritten, mimetype="application/vnd.apple.mpegurl")

    # else: segment, stream it
    r, final_url = fetch_seg_with_fallback(url, ref, stream=True)
    if not r:
        return jsonify({"error": "segment fetch failed", "url": url}), 502

    ctype_out = r.headers.get("Content-Type") or "video/mp2t"
    def gen():
        for chunk in r.iter_content(chunk_size=64 * 1024):
            if chunk:
                yield chunk
    return Response(stream_with_context(gen()), mimetype=ctype_out)

# ---------- debug endpoint ----------

@app.get("/api/debug/variant")
def debug_variant():
    """Fetch the variant m3u8 and return raw text so you can inspect it."""
    url = unb64(request.args.get("u", ""))
    ref = unb64(request.args.get("ref", "")) or (BASE + "/")
    if not url:
        return jsonify({"error": "missing u"}), 400
    r, final_url = fetch_seg_with_fallback(url, ref, stream=False)
    if not r:
        return jsonify({"error": "fetch failed"}), 502
    return jsonify({
        "final_url": final_url,
        "status": r.status_code,
        "ctype": r.headers.get("Content-Type"),
        "encoding": r.headers.get("Content-Encoding"),
        "len": len(r.content),
        "head": r.text[:1500],
    })

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=3000, threaded=True)