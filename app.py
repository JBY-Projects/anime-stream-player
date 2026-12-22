#!/usr/bin/env python3
"""
hianime relay — Flask.
home scrapes /homepage + /browse; search uses /browse?keyword=.
run: python app.py
"""
import base64, re, time, json
from urllib.parse import urljoin, quote, urlparse, unquote
from flask import Flask, request, jsonify, Response, stream_with_context
from library import install_library
from curl_cffi import requests as creq
from bs4 import BeautifulSoup

BASE = "https://hianime.fm"
REST = BASE + "/api/theme/"
OBF_KEY = "otaku-embed-v1"

app = Flask(__name__)
install_library(app)

def fresh_session():
    s = creq.Session(impersonate="chrome124")
    s.headers.update({
        "Referer": BASE + "/",
        "Accept-Language": "en-US,en;q=0.9",
        "X-Requested-With": "XMLHttpRequest",
    })
    return s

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

def proxy_img_url(url):
    if not url or not isinstance(url, str):
        return None
    url = url.strip()
    if url.startswith("data:"):
        return None
    if url.startswith("//"):
        url = "https:" + url
    elif url.startswith("/"):
        url = BASE + url
    return f"/api/proxy/img?u={quote(b64(url))}"

def _img_from(el):
    if not el:
        return None
    img = el.select_one("img")
    if not img:
        return None
    src = img.get("data-src") or img.get("data-original") or img.get("src")
    if src and isinstance(src, str) and not src.startswith("data:"):
        return src
    return None

def safe_select(soup, sel):
    try:
        return soup.select(sel)
    except Exception:
        return []

def _parse_browse_cards(html):
    """Parse /browse and /homepage anime cards."""
    if not html or not isinstance(html, str):
        return []
    soup = BeautifulSoup(html, "html.parser")
    out = []
    seen = set()

    # browse/homepage card containers — try broad card patterns
    card_selectors = (
        ".flw-item",
        ".film_list-wrap .item",
        ".anime-card",
        ".block_area .item",
        ".swiper-slide",
        ".item",
    )

    for sel in card_selectors:
        nodes = safe_select(soup, sel)
        for card in nodes:
            a = card.select_one("a[href*='/watch/']") or card.select_one("a[href*='/anime/']")
            if not a:
                continue
            href = a.get("href")
            if not href or href in seen:
                continue
            # title
            title = None
            for tsel in ("h3.film-name a", ".film-name a", ".dynamic-name", ".title", "h3", "h2", ".name"):
                el = card.select_one(tsel)
                if el and el.get_text(strip=True):
                    title = el.get_text(strip=True)
                    break
            if not title:
                title = a.get("title") or a.get_text(strip=True)
            if not title or len(title) < 2:
                continue
            poster = _img_from(card)
            seen.add(href)
            out.append({
                "title": title,
                "href": href,
                "poster": proxy_img_url(poster),
            })
        if out:
            return out

    # fallback: any anchor with /watch/ or /anime/
    for a in safe_select(soup, "a[href*='/watch/'], a[href*='/anime/']"):
        href = a.get("href")
        if not href or href in seen:
            continue
        title = a.get("title") or a.get_text(strip=True)
        if not title or len(title) < 2:
            continue
        seen.add(href)
        out.append({
            "title": title,
            "href": href,
            "poster": proxy_img_url(_img_from(a)),
        })
    return out

def browse_search(q, genre=""):
    """Use /browse?keyword= for search — reliable card markup."""
    url = f"{BASE}/genres/{genre}" if genre else f"{BASE}/browse?keyword={quote(q)}"
    r = robust_get(url)
    return _parse_browse_cards(r.text)

def home_feed():
    key = "home:feed"
    hit = cget(key)
    if hit:
        return hit

    # 1. trending / popular from /browse?sort=popularity
    top = []
    latest = []
    banner = None

    try:
        r_pop = robust_get(f"{BASE}/browse?sort=popularity")
        top = _parse_browse_cards(r_pop.text)[:12]
    except Exception:
        pass

    # 2. recent / latest from /browse
    try:
        r_lat = robust_get(f"{BASE}/browse")
        latest = _parse_browse_cards(r_lat.text)[:30]
    except Exception:
        pass

    # 3. try /homepage for banner + latest grid
    try:
        r_home = robust_get(f"{BASE}/homepage")
        open("dump_home.html", "w", encoding="utf-8").write(r_home.text)
        home_cards = _parse_browse_cards(r_home.text)
        if home_cards:
            if not latest:
                latest = home_cards[:30]
            if not top:
                top = home_cards[:12]

        soup = BeautifulSoup(r_home.text, "html.parser")
        # banner: swiper active or first big poster
        for bsel in (".swiper-slide-active", ".hero-banner", ".banner", ".slider"):
            b = soup.select_one(bsel)
            if b:
                a = b.select_one("a[href*='/watch/'], a[href*='/anime/']")
                img = _img_from(b)
                if a and img:
                    t = b.select_one("h2, h3, .title")
                    banner = {
                        "title": t.get_text(strip=True) if t else (a.get("title") or ""),
                        "href": a.get("href"),
                        "poster": proxy_img_url(img),
                        "synopsis": (b.select_one(".synopsis, .description, p") and b.select_one(".synopsis, .description, p").get_text(strip=True) or "")[:200],
                    }
                    break
    except Exception:
        pass

    # fallback banner from top
    if not banner and top:
        banner = {
            "title": top[0]["title"],
            "href": top[0]["href"],
            "poster": top[0]["poster"],
            "synopsis": "Trending now on HiAnime",
        }

    payload = {"banner": banner, "top": top, "latest": latest}
    cset(key, payload, ttl=300)
    return payload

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
        out.append({
            "name": el.get("data-server-name"),
            "type": el.get("data-type"),
            "embed": embed,
        })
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
        "markers": {kind: obj.get(kind) for kind in ("intro", "outro") if isinstance(obj.get(kind), dict)},
        "subtitles": obj.get("subtitles") or [],
    }
    cset(key, payload, ttl=600)
    return payload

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
        alt = host.rstrip("/") + "/" + path.lstrip("/")
        try:
            r = robust_get(alt, referer=ref, timeout=20, retries=2, stream=stream)
            return r, alt
        except Exception:
            continue
    return None, None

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

def clean_qualities(master_text):
    lines = master_text.splitlines()
    out = []
    for line in lines:
        if not line.startswith("#EXT-X-STREAM-INF"):
            continue
        m_res = re.search(r'RESOLUTION=(\d+)x(\d+)', line)
        m_bw  = re.search(r'BANDWIDTH=(\d+)', line)
        if m_res:
            h = int(m_res.group(2))
            if h >= 2160: label = "2160p"
            elif h >= 1440: label = "1440p"
            elif h >= 1080: label = "1080p"
            elif h >= 720:  label = "720p"
            elif h >= 480:  label = "480p"
            elif h >= 360:  label = "360p"
            else:           label = f"{h}p"
        elif m_bw:
            bw = int(m_bw.group(1))
            if bw >= 6_000_000:   label = "1080p"
            elif bw >= 2_500_000: label = "720p"
            elif bw >= 1_000_000: label = "480p"
            else:                 label = f"{bw//1000}k"
        else:
            label = "auto"
        out.append(label)
    return out

@app.get("/api/home")
def api_home():
    return jsonify(home_feed())

@app.get("/api/anime/search")
def api_search():
    query = request.args.get("q", "").strip()
    if len(query) > 150:
        return jsonify(error="Search must be 150 characters or fewer."), 400
    genre = request.args.get("genre", "")
    if genre not in {"", "action", "adventure", "comedy", "drama", "fantasy", "romance", "sci-fi"}:
        return jsonify(error="Unknown genre."), 400
    try:
        results = browse_search(query, genre)
    except RuntimeError:
        return jsonify(error="The catalog is temporarily unavailable. Try again."), 502
    if genre and query:
        results = [item for item in results if query.casefold() in item["title"].casefold()]
    return jsonify(results=results)

@app.get("/api/anime/<anime_id>/details")
def api_details(anime_id):
    title = request.args.get("title", "").strip()
    if not re.fullmatch(r"[0-9]{1,20}", anime_id) or not 0 < len(title) <= 300:
        return jsonify(error="Invalid series details request."), 400
    key = f"details:{anime_id}"
    cached = cget(key)
    if cached:
        return jsonify(cached)
    try:
        candidates = browse_search(title)
        for card in candidates:
            path = urlparse(card["href"]).path
            match = re.fullmatch(r"/(?:watch/|anime/)?([A-Za-z0-9-]+-" + anime_id + r")/?", path)
            if match:
                break
        else:
            return jsonify(error="Series details are unavailable."), 404
        response = robust_get(f"{BASE}/{match[1]}", timeout=6, retries=2)
    except RuntimeError:
        return jsonify(error="Series details are temporarily unavailable."), 502

    soup = BeautifulSoup(response.text, "html.parser")
    fields = {}
    for row in soup.select(".anisc-info .item"):
        label = row.select_one(".item-head")
        if label:
            name = label.get_text(strip=True).rstrip(":").lower()
            value = row.get_text(" ", strip=True).removeprefix(label.get_text(strip=True)).strip()
            fields[name] = value
    year = re.search(r"\b(?:19|20)\d{2}\b", fields.get("aired", ""))
    format_link = next((link for link in soup.select(".anisc-detail .breadcrumb a")
                        if urlparse(link.get("href", "")).path in {"/tv", "/movie", "/ova", "/ona", "/special", "/music"}), None)
    genres = [link.get_text(" ", strip=True) for link in soup.select(".anisc-info a[href*='/genres/']")]
    result = {
        "synopsis": fields.get("overview", ""),
        "year": year[0] if year else "",
        "format": format_link.get_text(" ", strip=True) if format_link else "",
        "genres": list(dict.fromkeys(genres)),
        "status": fields.get("status", ""),
        "studio": fields.get("studios", ""),
    }
    cset(key, result)
    return jsonify(result)


@app.get("/api/anime/<anime_id>/episodes")
def api_episodes(anime_id):
    if not re.fullmatch(r"[0-9]{1,20}", anime_id):
        return jsonify(error="Invalid series ID."), 400
    try:
        return jsonify(episodes=episodes(anime_id))
    except RuntimeError:
        return jsonify(error="Episodes are temporarily unavailable. Try again."), 502

@app.get("/api/anime/<anime_id>/stream")
def api_stream(anime_id):
    ep_num = request.args.get("ep", "1")
    if not re.fullmatch(r"[0-9]{1,20}", anime_id) or not re.fullmatch(r"[0-9]{1,12}(?:\.[0-9]{1,6})?", ep_num):
        return jsonify(error="Invalid series or episode."), 400
    want_type = request.args.get("type")
    want_server = request.args.get("server")

    eps = episodes(anime_id)
    ep = next((e for e in eps if e["num"] == str(ep_num)), None)
    if not ep:
        return jsonify({"error": "ep not found"}), 404

    svs = servers(ep.get("id") or ep["num"])
    if not svs:
        return jsonify({"error": "no servers"}), 404

    if want_type in ("sub", "dub"):
        filtered = [s for s in svs if s["type"] == want_type]
        if filtered:
            svs = filtered

    if want_server:
        chosen = next((s for s in svs if s["name"] == want_server), None)
    else:
        chosen = None
    if not chosen:
        chosen = svs[0]

    try:
        res = resolve_stream(chosen["embed"])
    except Exception as e:
        return jsonify({"error": f"resolve failed: {e}",
                        "embed": chosen["embed"],
                        "servers": svs}), 504

    if not res or not res["m3u8"]:
        return jsonify({"error": "no m3u8", "embed": chosen["embed"], "servers": svs}), 502

    global EDGE_HOSTS_CACHE
    EDGE_HOSTS_CACHE = res["edges"] or []

    qualities = []
    try:
        mr, _ = fetch_abs(res["m3u8"], chosen["embed"])
        if mr:
            qualities = clean_qualities(mr.text)
    except Exception:
        pass

    subs_out = []
    for s in (res.get("subtitles") or []):
        surl = s.get("url") or s.get("src") or s.get("file")
        if not surl:
            continue
        if not surl.startswith("http"):
            surl = urljoin(chosen["embed"], surl)
        subs_out.append({
            "label": s.get("label") or s.get("language") or s.get("lang") or "Sub",
            "lang":  s.get("lang") or s.get("language") or "en",
            "proxy": f"/api/proxy/sub?u={quote(b64(surl))}&ref={quote(b64(chosen['embed']))}",
        })

    manifest_proxy = f"/api/proxy/manifest?u={quote(b64(res['m3u8']))}&ref={quote(b64(chosen['embed']))}"
    return jsonify({
        "episode": ep_num,
        "type": chosen["type"],
        "server": chosen["name"],
        "embed": chosen["embed"],
        "m3u8_raw": res["m3u8"],
        "edges": res["edges"],
        "manifest": manifest_proxy,
        "markers": res.get("markers", {}),
        "qualities": qualities,
        "subtitles": subs_out,
        "servers": [
            {"name": s["name"], "type": s["type"]}
            for s in svs
        ],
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
    txt = rewrite_manifest(r.text, final_url, ref, path_prefix="/api/proxy/seg")
    return Response(txt, mimetype="application/vnd.apple.mpegurl")

@app.get("/api/proxy/seg")
def proxy_seg():
    url = unb64(request.args.get("u", ""))
    ref = unb64(request.args.get("ref", "")) or (BASE + "/")
    if not url:
        return jsonify({"error": "missing u"}), 400

    is_m3u8 = url.split("?")[0].lower().endswith(".m3u8")

    if is_m3u8:
        r, final_url = fetch_seg_with_fallback(url, ref, stream=False)
        if not r:
            return jsonify({"error": "playlist fetch failed", "url": url}), 502
        rewritten = rewrite_manifest(r.text, final_url, ref, path_prefix="/api/proxy/seg")
        return Response(rewritten, mimetype="application/vnd.apple.mpegurl")

    r, final_url = fetch_seg_with_fallback(url, ref, stream=True)
    if not r:
        return jsonify({"error": "segment fetch failed", "url": url}), 502

    ctype_out = (r.headers.get("Content-Type") or "").split(";", 1)[0].lower()
    if ctype_out not in {"video/mp2t", "video/mp4", "audio/mp4", "audio/aac", "audio/mpeg"}:
        ctype_out = "application/octet-stream"
    def gen():
        for chunk in r.iter_content(chunk_size=64 * 1024):
            if chunk:
                yield chunk
    return Response(stream_with_context(gen()), mimetype=ctype_out, headers={"X-Content-Type-Options": "nosniff"})

@app.get("/api/proxy/sub")
def proxy_sub():
    url = unb64(request.args.get("u", ""))
    ref = unb64(request.args.get("ref", "")) or (BASE + "/")
    if not url:
        return jsonify({"error": "missing u"}), 400
    r, final_url = fetch_abs(url, ref)
    if not r:
        return jsonify({"error": "subtitle fetch failed"}), 502
    return Response(r.text, mimetype="text/vtt")

@app.get("/api/proxy/img")
def proxy_img():
    url = unb64(request.args.get("u", ""))
    if not url:
        return jsonify({"error": "missing u"}), 400
    try:
        r = robust_get(url, referer=BASE + "/", timeout=15, retries=2, stream=True)
    except Exception:
        return jsonify({"error": "img fetch failed"}), 502
    ctype = (r.headers.get("Content-Type") or "").split(";", 1)[0].lower()
    if ctype not in {"image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"}:
        ctype = "application/octet-stream"
    def gen():
        for chunk in r.iter_content(chunk_size=32 * 1024):
            if chunk:
                yield chunk
    return Response(stream_with_context(gen()), mimetype=ctype, headers={"X-Content-Type-Options": "nosniff"})

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=3000, threaded=True)