"""Genera el informe HTML (formato del Informe Radio Rumbos) a partir de la recolección.

    python3 -m informes.peregrinacion.informe --datos salida --codificacion codificacion.json --out informe.html

Entradas: los JSONL de recolectar.py y, opcional, un JSON con la lectura manual de la muestra
(lista de {"id": url, "muestra": "X"|..., "sentimiento": "Favorable"|"Crítico"|"Neutral", "tema": str}).
"""
from __future__ import annotations

import argparse
import html
import json
import math
import re
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

CCS = timezone(timedelta(hours=-4))
DIAS = ["2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"]
DIA_EVENTO = "2026-12-05"
ETQ_DIA = {
    "2026-12-04": "jue 4 (base)",
    "2026-12-05": "sáb 5 (peregrinación)",
    "2026-12-06": "dom 6",
    "2026-12-07": "lun 7",
}
CORTO = {"2026-12-04": "4 dic.", "2026-12-05": "5 dic.", "2026-12-06": "6 dic.", "2026-12-07": "7 dic."}
FUENTES = ["Noticias", "X", "Instagram", "TikTok", "YouTube", "Facebook"]
COLOR = {"Noticias": "#4b8f80", "X": "#2b2f36", "Instagram": "#8e3b5c", "TikTok": "#7a6aa8", "YouTube": "#b3bc95", "Facebook": "#8eaad6"}
TINTE = {"Noticias": "#e2edeb", "X": "#dddedf", "Instagram": "#ede0e5", "TikTok": "#eae7f1", "YouTube": "#f3f4ee", "Facebook": "#edf1f8"}
ARCHIVO = {"news": "Noticias", "x": "X", "instagram": "Instagram", "tiktok": "TikTok", "youtube": "YouTube", "facebook": "Facebook"}


def fold(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"\s+", " ", s)


# Palabras clave del cliente. Las genéricas cuentan solo con contexto.
CONTEXTO = r"(coromoto|guanare|peregrinacion|maria corina|machado|jubilar)"
CLAVES = [
    ("María Corina Machado", r"maria corina|\bmcm\b|mariacorina|machado"),
    ("Gran Peregrinación de la Esperanza", r"(gran )?peregrinacion de la esperanza|peregrinaciondelaesperanza"),
    ("Año Jubilar Coromotano", r"ano jubilar|jubileo coromotano|jubilar coromotano|anojubilar"),
    ("Virgen de Coromoto", r"virgen de (la )?coromoto|virgendecoromoto"),
    ("Nuestra Señora de Coromoto", r"nuestra senora de (la )?coromoto"),
    ("Guanare", r"guanare"),
    ("Portuguesa", r"portuguesa"),
    ("Santuario de la Virgen de Coromoto", r"santuario"),
    ("Fe", r"\bfe\b"),
    ("Esperanza", r"esperanza"),
    ("Peregrinación", r"peregrinacion|peregrin"),
    ("Misa de Guanare", r"misa (de|en) guanare|misa.{0,40}guanare|guanare.{0,40}misa"),
    ("5 de diciembre", r"5 de diciembre|5dic|#5d\b|5 dic"),
]
GENERICAS = {"Portuguesa", "Santuario de la Virgen de Coromoto", "Fe", "Esperanza", "Peregrinación", "5 de diciembre"}
RE_CLAVES = [(n, re.compile(p)) for n, p in CLAVES]
RE_CTX = re.compile(CONTEXTO)
RE_FOCO = re.compile(r"peregrin|coromoto|guanare|jubilar|santuario")
RE_MCM = re.compile(r"maria corina|\bmcm\b|mariacorina|machado")


def claves_de(texto: str) -> list[str]:
    t = fold(texto)
    ctx = bool(RE_CTX.search(t))
    out = []
    for n, rx in RE_CLAVES:
        if rx.search(t) and (n not in GENERICAS or ctx):
            out.append(n)
    return out


def num(n: float | int | None, dec: int = 0) -> str:
    if n is None:
        return "sin datos"
    if dec:
        s = f"{n:,.{dec}f}"
    else:
        s = f"{int(round(n)):,}"
    return s.replace(",", "X").replace(".", ",").replace("X", ".")


def pct(a: float, b: float) -> str:
    return "sin datos" if not b else f"{round(100 * a / b)} %"


def esc(s: str) -> str:
    return html.escape(s or "", quote=True)


# ---------------------------------------------------------------- carga

def cargar(datos: Path) -> list[dict]:
    filas, vistos = [], set()
    for arch, fuente in ARCHIVO.items():
        p = datos / f"{arch}.jsonl"
        if not p.exists():
            continue
        for line in p.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            r = json.loads(line)
            key = r.get("url") or (fuente + (r.get("titulo") or "") + r.get("publicada_en", ""))
            if key in vistos:
                continue
            vistos.add(key)
            dt = datetime.fromisoformat(r["publicada_en"].replace("Z", "+00:00")).astimezone(CCS)
            dia = dt.date().isoformat()
            if dia not in DIAS:
                continue
            ex = r.get("extra") or {}
            texto = " ".join(x for x in [r.get("titulo"), r.get("resumen")] if x)
            vistas = ex.get("views")
            likes = ex.get("likes")
            coms = ex.get("replies") if fuente == "X" else ex.get("comments")
            comp = ex.get("retweets") if fuente == "X" else ex.get("shares")
            inter = sum(v or 0 for v in (likes, coms, comp, ex.get("quotes") if fuente == "X" else 0))
            seg = ex.get("followers") or ex.get("page_followers") or ex.get("subscribers")
            cl = claves_de(texto)
            filas.append({
                "fuente": fuente, "dt": dt, "dia": dia, "hora": dt.hour, "texto": texto,
                "titulo": r.get("titulo") or "", "cuenta": r.get("fuente") or "", "tipo": r.get("fuente_tipo") or "",
                "url": r.get("url") or "", "vistas": vistas, "likes": likes, "coms": coms, "comp": comp,
                "inter": inter if fuente != "Noticias" else None, "seg": seg, "claves": cl,
                "conv": bool(cl), "foco": bool(RE_FOCO.search(fold(texto))) and bool(cl),
                "mcm": bool(RE_MCM.search(fold(texto))),
            })
    return filas


# ---------------------------------------------------------------- piezas HTML

def tabla(cab: list[str], filas: list[list], num_desde: int = 1, cls: str = "vol short", estilo: str = "") -> str:
    th = "".join(f'<th class="{"num" if i >= num_desde else ""}">{esc(c)}</th>' for i, c in enumerate(cab))
    trs = []
    for f in filas:
        tds = "".join(f'<td class="{"num" if i >= num_desde else ""}">{c}</td>' for i, c in enumerate(f))
        trs.append(f"<tr>{tds}</tr>")
    st = f' style="{estilo}"' if estilo else ""
    return f'<div class="keep"><table class="{cls}"{st}><thead><tr>{th}</tr></thead><tbody>{"".join(trs)}</tbody></table>'


def sq(f: str) -> str:
    return f'<span class="nw"><span class="sq" style="background:{COLOR[f]}"></span>{f}</span>'


def barras_h(titulo: str, items: list[tuple[str, float, str]], fuente: str, eje: str, fmt=num, izq: int = 150) -> str:
    h = 34 + 24 * len(items) + 70
    mx = max([v for _, v, _ in items] + [1])
    ancho = 584 - izq
    out = [f'<figure class="chart"><svg viewBox="0 0 660 {h}" role="img" aria-label="{esc(titulo)}" xmlns="http://www.w3.org/2000/svg"><text x="8" y="18" class="ct">{esc(titulo)}</text>']
    for i, (et, v, c) in enumerate(items):
        y = 37 + 24 * i
        w = ancho * v / mx
        out.append(f'<text x="{izq-8}" y="{y+12}" class="tk" text-anchor="end">{esc(et)}</text><rect x="{izq}" y="{y}" width="{w:.1f}" height="16" fill="{c}"/><text x="{izq+w+6:.1f}" y="{y+12}" class="vl">{fmt(v)}</text>')
    yb = 37 + 24 * len(items)
    out.append(f'<line x1="{izq}" x2="{izq}" y1="34" y2="{yb-3}" stroke="#5b6670"/><text x="{izq+ancho/2:.1f}" y="{yb+17}" class="al" text-anchor="middle">{esc(eje)}</text><text x="8" y="{h-6}" class="src">{esc(fuente)}</text></svg></figure>')
    return "".join(out)


def barras_v(titulo: str, etqs: list[str], vals: list[float], color: str, fuente: str, eje_x: str, banda: int | None = None, linea: list[float] | None = None, banda_txt: str = "") -> str:
    x0, x1, y0, y1 = 64, 644, 40, 228
    mx = max(vals + (linea or []) + [1])
    paso = 10 ** max(0, len(str(int(mx))) - 1)
    tope = math.ceil(mx / paso) * paso
    if tope / paso <= 2:
        paso /= 2
    n = len(vals)
    cw = (x1 - x0) / n
    out = [f'<figure class="chart"><svg viewBox="0 0 660 290" role="img" aria-label="{esc(titulo)}" xmlns="http://www.w3.org/2000/svg"><text x="{x0}" y="18" class="ct">{esc(titulo)}</text>']
    if banda is not None:
        out.append(f'<rect x="{x0 + cw*banda:.1f}" y="{y0}" width="{cw:.1f}" height="{y1-y0}" fill="#e4ebef"/>')
        if banda_txt:
            out.append(f'<text x="{x0 + cw*banda - 4:.1f}" y="52" class="vl" text-anchor="end">{esc(banda_txt)}</text>')
    v = 0.0
    while v <= tope + 1e-9:
        y = y1 - (y1 - y0) * v / tope
        out.append(f'<line x1="{x0}" x2="{x1}" y1="{y:.1f}" y2="{y:.1f}" stroke="#e3e7ea"/><text x="{x0-6}" y="{y+4:.1f}" class="tk" text-anchor="end">{num(v)}</text>')
        v += paso
    imax = vals.index(max(vals)) if vals else -1
    for i, val in enumerate(vals):
        bh = (y1 - y0) * val / tope
        bw = cw * (0.62 if n <= 6 else 0.62)
        bx = x0 + cw * i + (cw - bw) / 2
        out.append(f'<rect x="{bx:.1f}" y="{y1-bh:.1f}" width="{bw:.1f}" height="{bh:.1f}" fill="{color}"/>')
        if n <= 6 or i == imax:
            out.append(f'<text x="{bx+bw/2:.1f}" y="{y1-bh-5:.1f}" class="vl" text-anchor="middle">{num(val)}</text>')
        out.append(f'<text x="{bx+bw/2:.1f}" y="243" class="tk" text-anchor="middle">{esc(etqs[i])}</text>')
    if linea:
        pts = " ".join(f"{x0 + cw*i + cw/2:.1f},{y1 - (y1-y0)*v/tope:.1f}" for i, v in enumerate(linea))
        out.append(f'<polyline points="{pts}" fill="none" stroke="#1d5b79" stroke-width="2"/>')
    out.append(f'<line x1="{x0}" x2="{x1}" y1="{y1}" y2="{y1}" stroke="#5b6670"/><text x="{(x0+x1)/2}" y="266" class="al" text-anchor="middle">{esc(eje_x)}</text><text x="{x0}" y="284" class="src">{esc(fuente)}</text></svg></figure>')
    return "".join(out)


def apiladas(titulo: str, filas: list[tuple[str, float, float, float]], fuente: str) -> str:
    h = 34 + 30 * len(filas) + 60
    out = [f'<figure class="chart"><svg viewBox="0 0 660 {h}" role="img" aria-label="{esc(titulo)}" xmlns="http://www.w3.org/2000/svg"><text x="8" y="18" class="ct">{esc(titulo)}</text>']
    for i, (et, a, b, c) in enumerate(filas):
        y = 37 + 30 * i
        out.append(f'<text x="182" y="{y+14}" class="tk" text-anchor="end">{esc(et)}</text>')
        x = 190.0
        for v, col, fg in ((a, "#2e7d4f", "#fff"), (b, "#b03a3a", "#fff"), (c, "#c9d0d5", "#1c2228")):
            w = 450 * v / 100
            out.append(f'<rect x="{x:.1f}" y="{y}" width="{w:.1f}" height="22" fill="{col}" stroke="#fff" stroke-width=".8"/>')
            if v >= 6:
                out.append(f'<text x="{x+w/2:.1f}" y="{y+15}" class="vw" fill="{fg}" text-anchor="middle">{round(v)} %</text>')
            x += w
    yl = 37 + 30 * len(filas) + 10
    out.append(f'<rect x="190" y="{yl}" width="10" height="10" fill="#2e7d4f"/><text x="204" y="{yl+9}" class="tk">favorable</text><rect x="320" y="{yl}" width="10" height="10" fill="#b03a3a"/><text x="334" y="{yl+9}" class="tk">crítico</text><rect x="450" y="{yl}" width="10" height="10" fill="#c9d0d5"/><text x="464" y="{yl+9}" class="tk">neutral/otro</text><text x="8" y="{h-6}" class="src">{esc(fuente)}</text></svg></figure>')
    return "".join(out)


# ---------------------------------------------------------------- informe

def cuenta_publicable(r: dict) -> str:
    org = r["tipo"] and r["tipo"].lower() not in ("persona", "red social", "cuenta personal", "")
    if (r["seg"] or 0) >= 100_000 or org or r["fuente"] in ("Noticias",):
        c = r["cuenta"] or "Cuenta"
        extra = f", {num(r['seg'])} seguidores" if r["seg"] else ""
        return esc(f"{c}{extra}")
    return "Cuenta personal"


def frag(t: str, n: int = 9) -> str:
    w = (t or "").split()
    s = " ".join(w[:n]) + ("..." if len(w) > n else "")
    return esc(f'"{s}"')


def generar(filas: list[dict], cod: list[dict], resumen: dict) -> str:
    conv = [r for r in filas if r["conv"]]
    foco = [r for r in conv if r["foco"]]
    por = lambda rs, f, d: sum(1 for r in rs if r["fuente"] == f and r["dia"] == d)
    fuentes = [f for f in FUENTES if any(r["fuente"] == f for r in filas)]
    tot_dia = {d: sum(1 for r in conv if r["dia"] == d) for d in DIAS}
    base, ev = tot_dia[DIAS[0]], tot_dia[DIA_EVENTO]
    xconv = [r for r in conv if r["fuente"] == "X"]
    hx = [sum(1 for r in xconv if r["dia"] == DIA_EVENTO and r["hora"] == h) for h in range(24)]
    hx_foco = [sum(1 for r in xconv if r["dia"] == DIA_EVENTO and r["hora"] == h and r["foco"]) for h in range(24)]
    prom_base = sum(1 for r in xconv if r["dia"] == DIAS[0]) / 24
    hpico = hx.index(max(hx)) if any(hx) else 0
    vis_foco = sum(r["vistas"] or 0 for r in foco)
    int_foco = sum(r["inter"] or 0 for r in foco)
    noticias_foco = sorted([r for r in foco if r["fuente"] == "Noticias"], key=lambda r: r["dt"])
    ev_conv = [r for r in conv if r["dia"] == DIA_EVENTO]
    ev_conv_foco = sum(1 for r in ev_conv if r["foco"])

    S = []  # secciones
    # ---- portada
    S.append(f"""<section class="cover"><div class="rule"></div>
<h1>Informe de conversación: Gran Peregrinación de la Esperanza</h1>
<p class="sub">Guanare, estado Portuguesa, sábado 5 de diciembre de 2026</p>
<p class="period">Periodo: jueves 4 de diciembre, 00:00, al lunes 7 de diciembre de 2026, 23:59, hora de Caracas. El jueves 4 es el día base.</p>
<p class="period">Fuentes: {esc(', '.join(fuentes[:-1]) + ' y ' + fuentes[-1] if len(fuentes) > 1 else ''.join(fuentes))}.</p>
<ol class="toc"><li>Resumen ejecutivo</li><li>Volumen en el tiempo y palabras clave</li><li>Alcance e interacción</li><li>Reparto por plataforma</li><li>Sentimiento y temas principales</li><li>Publicaciones y voces destacadas</li><li>Cobertura de medios</li><li>La peregrinación frente a MCM sola</li><li>Metodología y límites</li></ol>
<p class="date">Fecha del informe: {datetime.now(CCS).day} de diciembre de 2026</p></section>""")

    # ---- 1 resumen
    tiles = [(num(len(filas)), f"Publicaciones recolectadas en {len(fuentes)} fuentes", "#1d5b79"),
             (num(len(conv)), "Publicaciones con las palabras clave", "#1d5b79"),
             (num(len(foco)), "Publicaciones sobre la peregrinación", "#1d5b79"),
             (num(vis_foco), "Visualizaciones registradas sobre la peregrinación", "#1d5b79")]
    for f in fuentes[:4]:
        tiles.append((num(sum(1 for r in foco if r["fuente"] == f)), f"Sobre la peregrinación en {f}", COLOR[f]))
    tiles_html = "".join(f'<div class="tile" style="--pc:{c}"><div class="tv">{v}</div><div class="tl">{esc(l)}</div></div>' for v, l, c in tiles)
    reparto = ", ".join(f"{num(sum(1 for r in conv if r['fuente']==f))} en {f}" for f in fuentes)
    hall = [
        f"Del jueves 4 al lunes 7 de diciembre se recolectaron {num(len(filas))} publicaciones en {len(fuentes)} fuentes. {num(len(conv))} usan las palabras clave del encargo: {reparto}.",
        f"La conversación pasó de {num(base)} publicaciones el jueves 4 (día base) a {num(ev)} el sábado 5, {num(ev/base if base else 0, 1)} veces la base. El domingo 6 sumó {num(tot_dia[DIAS[2]])} y el lunes 7, {num(tot_dia[DIAS[3]])}.",
        f"En X, la hora pico del sábado 5 fue las {hpico:02d}:00, con {num(hx[hpico])} publicaciones, {num(hx[hpico]/prom_base if prom_base else 0, 1)} veces el promedio horario del día base.",
        f"{num(len(foco))} publicaciones tratan la peregrinación, la Virgen de Coromoto, Guanare o el Año Jubilar. Sumaron {num(vis_foco)} visualizaciones registradas y {num(int_foco)} interacciones. Son cifras de cada plataforma, no personas únicas.",
        f"El sábado 5, {num(ev_conv_foco)} de {num(len(ev_conv))} publicaciones de la conversación ({pct(ev_conv_foco, len(ev_conv))}) hablan de la peregrinación. El resto habla de MCM u otros temas sin nombrarla.",
    ]
    if noticias_foco:
        hall.append(f"{num(len(noticias_foco))} artículos de {num(len({r['cuenta'] for r in noticias_foco}))} medios trataron la peregrinación; el primero del periodo tiene hora {noticias_foco[0]['dt'].strftime('%d/%m %H:%M')}.")
    sent = resumen_sentimiento(cod)
    if sent:
        a = sent[-1]
        hall.append(f"En una muestra de {num(a[1])} publicaciones leídas a mano, el {round(a[2])} % es favorable a MCM o a la peregrinación, el {round(a[3])} % es crítico y el {round(a[4])} % es neutral u otro.")
    S.append(f'<section class="exec"><h2><span class="no">1</span>Resumen ejecutivo</h2><div class="tiles">{tiles_html}</div><ol class="findings">{"".join(f"<li>{esc(h)}</li>" for h in hall)}</ol><p class="note">Las visualizaciones son las que muestra cada plataforma, no personas únicas. La sección 9 explica los límites de la recolección.</p></section>')

    # ---- 2 volumen
    def vol_tabla(rs):
        fl = [[sq(f)] + [num(por(rs, f, d)) for d in DIAS] + [num(sum(1 for r in rs if r["fuente"] == f))] for f in fuentes]
        fl.append(["<b>Total</b>"] + [f"<b>{num(sum(1 for r in rs if r['dia']==d))}</b>" for d in DIAS] + [f"<b>{num(len(rs))}</b>"])
        return tabla(["Fuente"] + [ETQ_DIA[d] for d in DIAS] + ["Total"], fl)
    s2 = [f'<section><h2><span class="no">2</span>Volumen en el tiempo y palabras clave</h2><p>Se cuentan las publicaciones que usan al menos una palabra clave del encargo. Las palabras genéricas (Fe, Esperanza, Portuguesa, Peregrinación, Santuario, 5 de diciembre) solo cuentan cuando aparecen junto a Coromoto, Guanare, peregrinación, Jubilar o María Corina Machado. Un conteo aparte incluye solo las publicaciones sobre la peregrinación.</p>']
    s2.append("<h3>Publicaciones con las palabras clave, por día</h3>" + vol_tabla(conv) + "</div>")
    s2.append(barras_v("Publicaciones con las palabras clave por día, todas las fuentes", [CORTO[d] for d in DIAS], [tot_dia[d] for d in DIAS], "#1d5b79", "Fuente: " + ", ".join(fuentes) + ". Hora de Caracas.", "Día de diciembre de 2026"))
    s2.append("<h3>Publicaciones sobre la peregrinación, por día</h3>" + vol_tabla(foco) + '<p class="note">Sobre la peregrinación: el texto nombra la peregrinación, Coromoto, Guanare, el santuario o el Año Jubilar.</p></div>')
    # palabras clave
    kc = {n: Counter() for n, _ in CLAVES}
    for r in conv:
        for n in r["claves"]:
            kc[n][r["dia"]] += 1
    kfl = sorted(([esc(n)] + [num(kc[n][d]) for d in DIAS] + [num(sum(kc[n].values()))] for n, _ in CLAVES), key=lambda x: -int(x[-1].replace(".", "")))
    s2.append("<h3>Publicaciones por palabra clave</h3>" + tabla(["Palabra clave"] + [ETQ_DIA[d] for d in DIAS] + ["Total"], kfl, cls="vol rank") + '<p class="note">Una publicación puede usar varias palabras clave, por eso la suma supera el total.</p></div>')
    s2.append(barras_h("Publicaciones por palabra clave, todo el periodo", [(n, sum(kc[n].values()), "#1d5b79") for n, _ in sorted(CLAVES, key=lambda c: -sum(kc[c[0]].values()))], "Fuente: todas las fuentes. Regla de contexto en la sección 9.", "Publicaciones", izq=230))
    s2.append(f'<h3>El sábado 5 de diciembre, hora por hora</h3><p>X es la serie principal porque tiene la mayor cantidad de publicaciones con hora. La hora pico fue las {hpico:02d}:00, con {num(hx[hpico])} publicaciones con las palabras clave. El promedio horario del día base fue de {num(prom_base)}.</p>')
    s2.append(barras_v("X, 5 de diciembre: publicaciones por hora", [str(h) for h in range(24)], hx, "#a6a8ab", "Fuente: X, búsqueda en español.", "Hora de Caracas. Barras: con palabras clave. Línea: sobre la peregrinación.", linea=hx_foco))
    s2.append("</section>")
    S.append("".join(s2))

    # ---- 3 alcance
    fl = []
    for f in fuentes:
        if f == "Noticias":
            continue
        rs = [r for r in conv if r["fuente"] == f]
        fl.append([sq(f)] + [num(sum(r["vistas"] or 0 for r in rs if r["dia"] == d)) for d in DIAS] + [num(sum(r["vistas"] or 0 for r in rs)), num(sum(r["inter"] or 0 for r in rs))])
    s3 = ['<section><h2><span class="no">3</span>Alcance e interacción</h2><p>Las visualizaciones registradas son las que muestra cada plataforma: impresiones en X, reproducciones en Instagram y TikTok, vistas en YouTube y vistas de video en Facebook. No son alcance único. Las noticias no tienen visualizaciones ni interacción. La interacción suma me gusta, comentarios o respuestas y compartidos o reposts cuando la plataforma los informa.</p>',
          "<h3>Toda la conversación con las palabras clave</h3>" + tabla(["Plataforma"] + [f"Visualizaciones {CORTO[d]}" for d in DIAS] + ["Visualizaciones total", "Interacción total"], fl) + "</div>"]
    fl2 = []
    for f in fuentes:
        if f == "Noticias":
            continue
        rs = [r for r in foco if r["fuente"] == f]
        fl2.append([sq(f), num(len(rs)), num(sum(r["vistas"] or 0 for r in rs)), num(sum(r["likes"] or 0 for r in rs)), num(sum(r["coms"] or 0 for r in rs)), num(sum(r["comp"] or 0 for r in rs)), num(sum(r["inter"] or 0 for r in rs))])
    s3.append("<h3>Solo publicaciones sobre la peregrinación</h3>" + tabla(["Plataforma", "Publicaciones", "Visualizaciones", "Me gusta", "Comentarios o respuestas", "Compartidos o reposts", "Interacción"], fl2) + "</div></section>")
    S.append("".join(s3))

    # ---- 4 reparto
    tot_p = len(foco) or 1
    tot_v = vis_foco or 1
    tot_i = int_foco or 1
    fl = []
    for f in fuentes:
        rs = [r for r in foco if r["fuente"] == f]
        if f == "Noticias":
            fl.append([sq(f), num(len(rs)), pct(len(rs), tot_p), "sin datos", "sin datos", "sin datos", "sin datos"])
        else:
            v, i = sum(r["vistas"] or 0 for r in rs), sum(r["inter"] or 0 for r in rs)
            fl.append([sq(f), num(len(rs)), pct(len(rs), tot_p), num(v), pct(v, tot_v), num(i), pct(i, tot_i)])
    s4 = ['<section><h2><span class="no">4</span>Reparto por plataforma</h2><p>Se usan solo las publicaciones sobre la peregrinación.</p>' + tabla(["Plataforma", "Publicaciones", "% de publicaciones", "Visualizaciones", "% de visualizaciones", "Interacción", "% de interacción"], fl) + "</div>"]
    s4.append(barras_h("Publicaciones sobre la peregrinación por plataforma", [(f, sum(1 for r in foco if r["fuente"] == f), COLOR[f]) for f in fuentes], "Fuente: " + ", ".join(fuentes) + ".", "Publicaciones"))
    s4.append(barras_h("Visualizaciones registradas sobre la peregrinación por plataforma", [(f, sum(r["vistas"] or 0 for r in foco if r["fuente"] == f), COLOR[f]) for f in fuentes if f != "Noticias"], "Fuente: plataformas. Cifras del momento de la recolección.", "Visualizaciones"))
    s4.append("</section>")
    S.append("".join(s4))

    # ---- 5 sentimiento
    s5 = ['<section><h2><span class="no">5</span>Sentimiento y temas principales</h2>']
    if sent:
        s5.append("<p><b>Es una muestra leída a mano, no un modelo automático.</b> Se tomó una muestra aleatoria con semilla fija entre las publicaciones sobre la peregrinación de cada plataforma. Cada ítem se leyó uno por uno y se le asignó un sentimiento hacia MCM o la peregrinación y un tema principal. Los resúmenes de lo ocurrido y las oraciones o bendiciones sin postura política cuentan como neutral.</p>")
        fl = [[esc(m), num(n), f"{round(a)} %", f"{round(b)} %", f"{round(c)} %", f"±{round(196*math.sqrt(.25/n))} pts" if n else ""] for m, n, a, b, c in sent]
        s5.append("<h3>Sentimiento hacia MCM o la peregrinación</h3>" + tabla(["Muestra", "Tamaño", "Favorable", "Crítico", "Neutral u otro", "Margen máx."], fl) + "</div>")
        s5.append(apiladas("Sentimiento por muestra (% de la muestra)", [(f"{m} (n = {n})", a, b, c) for m, n, a, b, c in sent], "Fuente: lectura manual."))
        temas = Counter(c["tema"] for c in cod)
        s5.append(barras_h(f"Tema principal ({len(cod)} publicaciones)", [(t, v, "#7a848c") for t, v in temas.most_common(12)], "Fuente: lectura manual. Un tema por publicación.", "Publicaciones", izq=330))
        notas = [c for c in cod if c.get("nota")]
        if notas:
            s5.append('<ul class="ex">' + "".join(f"<li>{esc(c['nota'])}</li>" for c in notas[:8]) + "</ul>")
        s5.append('<p class="note">Los sentimientos son del texto de cada publicación, no de las personas. Las afirmaciones no fueron verificadas.</p>')
    else:
        s5.append('<p class="note">Sin muestra codificada.</p>')
    s5.append("</section>")
    S.append("".join(s5))

    # ---- 6 destacadas
    s6 = ['<section><h2><span class="no">6</span>Publicaciones y voces destacadas</h2><p>Los fragmentos se atribuyen a la cuenta que publicó y no fueron verificados. Este informe publica el usuario solo de cuentas con 100.000 seguidores o más y de organizaciones. Las demás aparecen como "Cuenta personal".</p>']
    for f in fuentes:
        if f == "Noticias":
            continue
        rs = [r for r in foco if r["fuente"] == f]
        if not rs:
            continue
        for crit, nom in (("vistas", "más visualizaciones"), ("inter", "más interacción")):
            top = sorted(rs, key=lambda r: -(r[crit] or 0))[:5]
            if not top or not (top[0][crit] or 0):
                continue
            mx = top[0][crit] or 1
            fl = []
            for r in top:
                pub = cuenta_publicable(r)
                enlace = f'<a href="{esc(r["url"])}">ver</a>' if pub != "Cuenta personal" and r["url"] else ""
                bar = f'<span class="cb"><i style="width:{100*(r[crit] or 0)/mx:.1f}%"></i></span>'
                fl.append([pub, r["dt"].strftime("%d/%m %H:%M"), frag(r["texto"]), num(r["vistas"]) + (bar if crit == "vistas" else ""), num(r["inter"]) + (bar if crit == "inter" else ""), enlace])
            s6.append(f'<h3 class="ph"><span class="sq" style="background:{COLOR[f]}"></span>{f}: publicaciones sobre la peregrinación con {nom}</h3>' + tabla(["Cuenta", "Fecha y hora", "Texto (fragmento)", "Visualizaciones", "Interacción", "Enlace"], fl, num_desde=3, cls="vol short rank", estilo=f"--pc:{COLOR[f]};--pt:{TINTE[f]}").replace('<td class="num"><a', '<td class=""><a') + "</div>")
        # cuentas
        agg = defaultdict(lambda: [0, 0, 0, None])
        for r in rs:
            k = cuenta_publicable(r)
            k = k if k != "Cuenta personal" else f"Cuenta personal::{r['cuenta']}"
            a = agg[k]
            a[0] += 1
            a[1] += r["vistas"] or 0
            a[2] += r["inter"] or 0
        top = sorted(agg.items(), key=lambda kv: -kv[1][1])[:8]
        if top and top[0][1][1]:
            mx = top[0][1][1] or 1
            fl = [[k.split("::")[0], num(a[0]), num(a[1]) + f'<span class="cb"><i style="width:{100*a[1]/mx:.1f}%"></i></span>', num(a[2])] for k, a in top]
            s6.append(f'<h3 class="ph"><span class="sq" style="background:{COLOR[f]}"></span>{f}: cuentas con más visualizaciones</h3>' + tabla(["Cuenta", "Publicaciones", "Visualizaciones", "Interacción"], fl, cls="vol short rank", estilo=f"--pc:{COLOR[f]};--pt:{TINTE[f]}") + "</div>")
    s6.append("</section>")
    S.append("".join(s6))

    # ---- 7 medios
    s7 = [f'<section><h2><span class="no">7</span>Cobertura de medios</h2><p>{num(len(noticias_foco))} artículos de {num(len({r["cuenta"] for r in noticias_foco}))} medios en Google News tratan la peregrinación según su titular. La hora es la que Google News da al artículo.</p>']
    if noticias_foco:
        fl = [[esc(r["cuenta"]), esc(r["titulo"]), r["dt"].strftime("%d/%m %H:%M")] for r in noticias_foco[:60]]
        s7.append(tabla(["Medio", "Titular", "Fecha y hora"], fl, num_desde=9, cls="vol", estilo="--pc:#4b8f80;--pt:#e2edeb") + '<p class="note">Los titulares son de los medios y no fueron verificados.</p></div>')
        por_medio = Counter(r["cuenta"] for r in noticias_foco)
        s7.append(barras_h("Medios con más artículos sobre la peregrinación", [(m, v, "#4b8f80") for m, v in por_medio.most_common(10)], "Fuente: Google News, edición Venezuela.", "Artículos", izq=230))
    s7.append("</section>")
    S.append("".join(s7))

    # ---- 8 peregrinación vs MCM
    fl = []
    for f in fuentes:
        rs = [r for r in ev_conv if r["fuente"] == f]
        a = sum(1 for r in rs if r["foco"])
        fl.append([sq(f), num(len(rs)), num(a), pct(a, len(rs)), num(len(rs) - a), pct(len(rs) - a, len(rs))])
    a = sum(1 for r in ev_conv if r["foco"])
    fl.append(["<b>Total</b>", f"<b>{num(len(ev_conv))}</b>", f"<b>{num(a)}</b>", f"<b>{pct(a, len(ev_conv))}</b>", f"<b>{num(len(ev_conv)-a)}</b>", f"<b>{pct(len(ev_conv)-a, len(ev_conv))}</b>"])
    mcm_dia = {d: sum(1 for r in conv if r["mcm"] and r["dia"] == d) for d in DIAS}
    mcm_foco = {d: sum(1 for r in conv if r["mcm"] and r["foco"] and r["dia"] == d) for d in DIAS}
    s8 = ['<section><h2><span class="no">8</span>La peregrinación frente a MCM sola</h2><p>Esta sección separa, dentro de la conversación del sábado 5, las publicaciones que hablan de la peregrinación y las que hablan de MCM u otros temas sin nombrarla.</p>',
          "<h3>Publicaciones del 5 de diciembre que nombran la peregrinación y las que no</h3>" + tabla(["Plataforma", "Conversación", "Nombra la peregrinación", "%", "No la nombra", "%"], fl) + "</div>",
          barras_h("Conversación del 5 de diciembre: % que nombra la peregrinación", [(f, 100 * sum(1 for r in ev_conv if r["fuente"] == f and r["foco"]) / max(1, sum(1 for r in ev_conv if r["fuente"] == f)), COLOR[f]) for f in fuentes], "Fuente: todas las fuentes. Hora de Caracas.", "% de la conversación", fmt=lambda v: f"{round(v)} %"),
          "<h3>Publicaciones sobre MCM y cuántas nombran la peregrinación</h3>" + tabla(["Día", "Sobre MCM", "Sobre MCM y la peregrinación", "%"], [[ETQ_DIA[d], num(mcm_dia[d]), num(mcm_foco[d]), pct(mcm_foco[d], mcm_dia[d])] for d in DIAS]) + "</div></section>"]
    S.append("".join(s8))

    # ---- 9 metodología
    pl = resumen.get("plataformas", {})
    lineas = []
    for arch, f in ARCHIVO.items():
        if arch in pl:
            info = pl[arch]
            lineas.append(f"<li>{f}: {num(info.get('filas', 0))} filas recolectadas" + (f" (error: {esc(info['error'])})" if info.get("error") else "") + ".</li>")
    S.append(f"""<section><h2><span class="no">9</span>Metodología y límites</h2>
<h3>Fuentes y periodo</h3><ul>
<li>Periodo: jueves 4 de diciembre de 2026, 00:00, al lunes 7 de diciembre de 2026, 23:59, hora de Caracas (UTC-4). Cada ítem se asigna al día por su hora de publicación en Caracas. El jueves 4 es el día base, antes de la peregrinación del sábado 5.</li>
{''.join(lineas)}
<li>Noticias: Google News RSS, edición Venezuela en español, una consulta por palabra clave y por día.</li>
<li>X: búsqueda avanzada en español con consultas sobre la peregrinación, la Virgen de Coromoto, el Año Jubilar, Guanare, la misa, María Corina Machado y las palabras genéricas con contexto.</li>
<li>Instagram: etiquetas de la peregrinación, la Virgen, Guanare y MCM, más cuentas de MCM, partidos y medios. TikTok: búsqueda por palabras y cuentas. YouTube: búsqueda por palabras. Facebook: páginas públicas elegidas (Vente Venezuela y medios), leídas sin iniciar sesión.</li>
</ul><h3>Palabras clave y reglas</h3><ul>
<li>Palabras clave del encargo: {esc(', '.join(n for n, _ in CLAVES))}.</li>
<li>Fe, Esperanza, Portuguesa, Peregrinación, Santuario y 5 de diciembre son palabras de uso general. Solo cuentan cuando la publicación también nombra Coromoto, Guanare, peregrinación, Jubilar o a María Corina Machado. Sin esa regla el conteo incluiría fútbol, loterías y otros estados.</li>
<li>Sobre la peregrinación: el texto o el titular nombra la peregrinación, Coromoto, Guanare, el santuario o el Año Jubilar.</li>
</ul><h3>Otros límites</h3><ul>
<li>La recolección se hizo el 8 de diciembre, después del evento. Las búsquedas de Instagram y TikTok devuelven una muestra de lo publicado y pueden omitir publicaciones de esos días.</li>
<li>Facebook cubre solo las páginas elegidas. No se recolectaron perfiles personales ni grupos.</li>
<li>X no cuenta reposts. Las visualizaciones son las que muestra cada plataforma al momento de la recolección. No son personas únicas.</li>
<li>Las marcas de noticias leen solo el titular.</li>
<li>El sentimiento y los temas salen de una lectura manual de una muestra. El margen de error es de varios puntos.</li>
<li>El informe resume lo publicado y cuánto se publicó. Las afirmaciones se atribuyen a quien las hizo y no fueron verificadas.</li>
</ul></section>""")
    return HEAD + "".join(S) + "</body></html>"


def resumen_sentimiento(cod: list[dict]) -> list[tuple]:
    if not cod:
        return []
    g = defaultdict(list)
    for c in cod:
        g[c["muestra"]].append(c["sentimiento"])
    out = []
    for m, ss in g.items():
        n = len(ss)
        out.append((m, n, 100 * ss.count("Favorable") / n, 100 * ss.count("Crítico") / n, 100 * (n - ss.count("Favorable") - ss.count("Crítico")) / n))
    todas = [c["sentimiento"] for c in cod]
    n = len(todas)
    if len(g) > 1:
        out.append(("Todas las muestras", n, 100 * todas.count("Favorable") / n, 100 * todas.count("Crítico") / n, 100 * (n - todas.count("Favorable") - todas.count("Crítico")) / n))
    return out


HEAD = """<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Informe Gran Peregrinación de la Esperanza</title><style>
:root{--acc:#1d5b79;--ink:#1c2228;--mut:#5b6670;--grid:#e3e7ea;--at:#e4ebef;color-scheme:light}
@page{size:A4;margin:15mm 15mm 18mm 15mm;@bottom-center{content:"Información confidencial. Para uso exclusivo de sus destinatarios.";font:7.5pt -apple-system,"Helvetica Neue",Helvetica,Arial,sans-serif;color:#7a848c}}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
html{background:#fff}
body{margin:0 auto;max-width:820px;padding:24px 16px;background:#fff;color:var(--ink);font:10.5pt/1.5 -apple-system,"Helvetica Neue",Helvetica,Arial,sans-serif}
h1{font-size:24pt;line-height:1.2;margin:0 0 10px;letter-spacing:-.2px}
h2{font-size:16pt;color:var(--acc);display:flex;align-items:center;gap:10px;padding-bottom:6px;border-bottom:1px solid var(--grid);margin:0 0 12px}
h2 .no{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:5px;background:var(--acc);color:#fff;font-size:12.5pt;font-weight:700;flex:none}
h3{font-size:12pt;margin:18px 0 6px}
h3.ph{display:flex;align-items:center;gap:7px}
.sq{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:baseline;flex:none}
h3.ph .sq{margin-right:0}
section{padding-top:4px}
section.exec{break-before:page}
section.cover{min-height:245mm;display:flex;flex-direction:column;justify-content:center}
.cover .rule{width:56px;height:4px;background:var(--acc);margin:0 0 18px}
.sub{font-size:16pt;color:var(--mut);margin:0 0 10px}
.period,.date{color:var(--mut);margin:4px 0}
.toc{margin:28px 0;color:var(--ink);padding-left:22px;border-left:2px solid var(--grid)}
.toc li{margin:3px 0}
.tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:4px 0 16px;break-inside:avoid}
.tile{border:1px solid var(--grid);border-top:3px solid var(--pc);border-radius:4px;padding:8px 10px 7px;background:#fbfcfc}
.tv{font-size:17pt;font-weight:700;line-height:1.15;font-variant-numeric:tabular-nums;white-space:nowrap}
.tl{font-size:8pt;line-height:1.3;color:var(--mut);margin-top:3px}
ol.findings{list-style:none;padding:0;margin:0 0 8px;counter-reset:f}
.findings li{counter-increment:f;position:relative;margin:0 0 7px;padding:7px 10px 7px 38px;background:var(--at);border-left:3px solid var(--acc);border-radius:0 4px 4px 0;break-inside:avoid}
.findings li::before{content:counter(f);position:absolute;left:10px;top:8px;width:19px;height:19px;border-radius:50%;background:var(--acc);color:#fff;font-size:8.5pt;font-weight:700;text-align:center;line-height:19px}
.note{font-size:9pt;color:var(--mut)}
table{border-collapse:collapse;width:100%;margin:8px 0 10px;font-size:9.5pt;--pc:var(--acc);--pt:var(--at)}
table.short{break-inside:avoid}
thead{display:table-header-group}
tr{break-inside:avoid}
th{text-align:left;background:var(--pt);border-bottom:1.5px solid var(--pc);padding:5px 6px;font-weight:600}
td{border-bottom:1px solid var(--grid);padding:4px 6px;vertical-align:top}
tbody tr:nth-child(even) td{background:#f7f9fa}
table.rank tbody tr:first-child td{font-weight:700}
th.num,td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.cb{display:block;height:3px;background:var(--grid);margin-top:2px;min-width:56px}
.cb i{display:block;height:3px;background:var(--pc)}
figure.chart{margin:10px 0 14px;break-inside:avoid}
figure.chart svg{width:100%;height:auto;display:block}
.ct{font-size:13px;font-weight:600;fill:var(--ink)}.pt{font-size:12px;font-weight:600;fill:var(--ink)}
.tk{font-size:11px;fill:var(--mut)}.vl{font-size:11px;fill:var(--ink)}.vs{font-size:10px;fill:var(--ink)}.vw{font-size:11px}
.al{font-size:11px;fill:var(--mut)}.src{font-size:10px;fill:var(--mut)}
h2,h3{break-after:avoid}
ul.ex li{margin-bottom:4px}
a{color:var(--acc)}.nw{white-space:nowrap}
@media print{body{max-width:none;padding:0}}
</style></head><body>"""


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--datos", default="salida")
    ap.add_argument("--codificacion")
    ap.add_argument("--out", default="informe.html")
    a = ap.parse_args()
    datos = Path(a.datos)
    filas = cargar(datos)
    cod = json.loads(Path(a.codificacion).read_text(encoding="utf-8")) if a.codificacion else []
    res = json.loads((datos / "resumen.json").read_text(encoding="utf-8")) if (datos / "resumen.json").exists() else {}
    Path(a.out).write_text(generar(filas, cod, res), encoding="utf-8")
    print(f"{len(filas)} filas, {sum(1 for r in filas if r['conv'])} en la conversación")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
