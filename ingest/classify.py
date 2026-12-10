"""Mention classifier: entity attribution (figuras, temas, narrativas, eventos) and sentiment."""
from __future__ import annotations

import concurrent.futures
import json
import re
import threading
import urllib.error
import urllib.request
from datetime import date, datetime, time, timedelta, timezone
from typing import Any

from .env import get_env
from .models import CARACAS_TZ, CampaignContext
from .supabase_client import SupabaseClient
from .text_utils import clean_whitespace, estimate_importancia, fold

VALID_SENTIMIENTOS = ("Favorable", "Neutral", "Desfavorable")

SPANISH_STOPWORDS = {
    "a", "al", "algo", "ante", "asi", "aun", "bajo", "cada", "como", "con",
    "contra", "cual", "cuando", "de", "del", "desde", "donde", "durante", "e",
    "el", "ella", "ellas", "ellos", "en", "entre", "era", "es", "esa", "esas",
    "ese", "eso", "esos", "esta", "estaba", "estado", "estan", "estas", "este",
    "esto", "estos", "fue", "fueron", "ha", "han", "hasta", "hay", "la", "las",
    "le", "les", "lo", "los", "mas", "me", "mi", "mis", "mucho", "muy", "ni",
    "no", "nos", "o", "otra", "otro", "para", "pero", "por", "porque", "que",
    "quien", "se", "sea", "segun", "ser", "si", "sido", "sin", "sobre", "son",
    "su", "sus", "tambien", "te", "tiene", "tienen", "todo", "todos", "tras",
    "tu", "un", "una", "uno", "unos", "y", "ya",
}

NEGATION_WORDS = {"no", "ni", "sin", "nunca", "jamas", "tampoco", "nada"}

# Accent-folded Spanish political sentiment lexicon (single words & bigrams).
POSITIVE_TERMS: dict[str, float] = {
    "acierto": 1.2,
    "acuerdo": 0.8,
    "adelante": 0.8,
    "admirable": 1.5,
    "alegra": 1.0,
    "alegria": 1.2,
    "aliado": 0.7,
    "alivio": 1.0,
    "aplaude": 1.3,
    "aplauden": 1.3,
    "aplauso": 1.3,
    "aplausos": 1.3,
    "apoya": 1.4,
    "apoyan": 1.4,
    "apoyo": 1.4,
    "aprobo": 0.9,
    "avanza": 1.1,
    "avance": 1.1,
    "avances": 1.1,
    "beneficio": 1.1,
    "beneficios": 1.1,
    "bien": 0.8,
    "bienestar": 1.3,
    "brillante": 1.5,
    "buen": 0.9,
    "buena": 0.9,
    "buenas": 0.9,
    "bueno": 0.9,
    "calidad": 0.9,
    "cambio": 0.6,
    "capacidad": 0.9,
    "celebra": 1.2,
    "celebran": 1.2,
    "compromiso": 1.0,
    "confianza": 1.3,
    "consenso": 1.0,
    "constructivo": 1.2,
    "convoca": 0.7,
    "crece": 1.0,
    "crecimiento": 1.2,
    "cumple": 1.2,
    "cumplio": 1.2,
    "defiende": 0.8,
    "democracia": 0.9,
    "democratico": 0.9,
    "destaca": 1.1,
    "destacado": 1.2,
    "dialogo": 0.8,
    "dignidad": 1.0,
    "eficiente": 1.3,
    "elogia": 1.4,
    "elogio": 1.4,
    "elogios": 1.4,
    "esperanza": 1.3,
    "estabilidad": 1.1,
    "excelente": 1.6,
    "exito": 1.5,
    "exitosa": 1.5,
    "exitoso": 1.5,
    "favor": 1.0,
    "favorable": 1.4,
    "felicita": 1.3,
    "felicitaciones": 1.4,
    "firme": 0.8,
    "firmeza": 0.9,
    "fortalece": 1.2,
    "fortaleza": 1.1,
    "futuro": 0.6,
    "gana": 1.2,
    "ganador": 1.3,
    "ganadora": 1.3,
    "gano": 1.2,
    "garantiza": 1.0,
    "gracias": 1.0,
    "gran": 0.9,
    "grande": 0.9,
    "honesta": 1.4,
    "honestidad": 1.4,
    "honesto": 1.4,
    "impulsa": 1.0,
    "iniciativa": 0.8,
    "innovacion": 1.0,
    "integra": 1.1,
    "integridad": 1.3,
    "inversion": 0.9,
    "justicia": 0.9,
    "libertad": 1.1,
    "lider": 0.9,
    "liderazgo": 1.3,
    "lleno": 0.7,
    "logra": 1.3,
    "logro": 1.4,
    "logros": 1.4,
    "masivo": 1.0,
    "mejora": 1.3,
    "mejorar": 1.0,
    "mejoras": 1.3,
    "merito": 1.2,
    "multitud": 0.9,
    "multitudinario": 1.3,
    "oportunidad": 0.9,
    "orgullo": 1.4,
    "ovacion": 1.5,
    "paz": 1.0,
    "positivo": 1.4,
    "positiva": 1.4,
    "progreso": 1.3,
    "promete": 0.6,
    "propuesta": 0.8,
    "propuestas": 0.8,
    "prosperidad": 1.3,
    "reconoce": 1.0,
    "reconocimiento": 1.3,
    "recuperacion": 1.2,
    "respalda": 1.5,
    "respaldan": 1.5,
    "respaldo": 1.5,
    "resultado": 0.8,
    "resultados": 0.9,
    "saluda": 0.8,
    "solida": 1.1,
    "solido": 1.1,
    "solucion": 1.2,
    "soluciones": 1.2,
    "supera": 1.1,
    "transparencia": 1.3,
    "transparente": 1.3,
    "triunfo": 1.6,
    "unidad": 1.1,
    "valiente": 1.4,
    "valentia": 1.3,
    "victoria": 1.6,
}

NEGATIVE_TERMS: dict[str, float] = {
    "abandono": 1.3,
    "abusa": 1.5,
    "abuso": 1.5,
    "abusos": 1.5,
    "acusa": 1.3,
    "acusacion": 1.3,
    "acusaciones": 1.3,
    "acusan": 1.3,
    "amenaza": 1.4,
    "amenazas": 1.4,
    "apagon": 1.3,
    "apagones": 1.3,
    "arrogante": 1.3,
    "ataque": 1.2,
    "ataques": 1.2,
    "atropello": 1.4,
    "autoritario": 1.5,
    "autoritarismo": 1.5,
    "burla": 1.3,
    "caida": 1.1,
    "caos": 1.5,
    "censura": 1.5,
    "cinismo": 1.4,
    "colapso": 1.5,
    "complicidad": 1.4,
    "condena": 1.3,
    "condenan": 1.3,
    "conflicto": 0.9,
    "corrupcion": 1.8,
    "corrupta": 1.8,
    "corrupto": 1.8,
    "corruptos": 1.8,
    "crisis": 1.2,
    "critica": 1.2,
    "critican": 1.3,
    "criticas": 1.3,
    "culpa": 1.2,
    "culpable": 1.4,
    "cuestiona": 1.1,
    "cuestionan": 1.2,
    "dano": 1.3,
    "decepcion": 1.4,
    "decepciona": 1.4,
    "deficit": 1.0,
    "delincuencia": 1.2,
    "delito": 1.5,
    "denuncia": 1.2,
    "denuncian": 1.3,
    "denuncias": 1.3,
    "derrota": 1.3,
    "desastre": 1.6,
    "desastrosa": 1.6,
    "desastroso": 1.6,
    "desconfianza": 1.4,
    "desempleo": 1.1,
    "desgaste": 1.2,
    "desigualdad": 1.0,
    "despilfarro": 1.5,
    "deterioro": 1.3,
    "dictador": 1.7,
    "dictadura": 1.6,
    "division": 1.0,
    "engana": 1.5,
    "engano": 1.5,
    "error": 1.1,
    "errores": 1.1,
    "escandalo": 1.7,
    "escandalos": 1.7,
    "escasez": 1.3,
    "estafa": 1.7,
    "exige": 0.7,
    "falla": 1.2,
    "fallas": 1.2,
    "falsa": 1.3,
    "falso": 1.3,
    "fracasa": 1.6,
    "fracaso": 1.6,
    "fraude": 1.8,
    "grave": 1.1,
    "hambre": 1.3,
    "ilegal": 1.5,
    "impunidad": 1.6,
    "incapacidad": 1.5,
    "incapaz": 1.5,
    "incumple": 1.4,
    "incumplimiento": 1.4,
    "indignacion": 1.5,
    "ineficiencia": 1.4,
    "ineficiente": 1.4,
    "inepto": 1.6,
    "inflacion": 1.1,
    "inhabilitacion": 1.3,
    "injusticia": 1.4,
    "injusto": 1.4,
    "inseguridad": 1.2,
    "insulto": 1.4,
    "irresponsable": 1.5,
    "ladron": 1.8,
    "ladrones": 1.8,
    "lamenta": 1.0,
    "lamentable": 1.4,
    "mal": 1.0,
    "mala": 1.1,
    "malo": 1.1,
    "manipulacion": 1.5,
    "mentira": 1.6,
    "mentiras": 1.6,
    "miente": 1.6,
    "miseria": 1.4,
    "negligencia": 1.5,
    "nefasto": 1.6,
    "nefasta": 1.6,
    "opaco": 1.3,
    "peor": 1.4,
    "perdida": 1.2,
    "persecucion": 1.5,
    "pesima": 1.6,
    "pesimo": 1.6,
    "pobreza": 1.1,
    "polemica": 1.1,
    "preocupa": 1.0,
    "preocupacion": 1.0,
    "protesta": 1.2,
    "protestas": 1.2,
    "queja": 1.1,
    "quejas": 1.1,
    "rechaza": 1.4,
    "rechazan": 1.4,
    "rechazo": 1.4,
    "reclamo": 1.1,
    "represion": 1.6,
    "repudio": 1.6,
    "riesgo": 0.9,
    "roba": 1.7,
    "robo": 1.7,
    "ruptura": 1.1,
    "sancion": 1.2,
    "sanciones": 1.2,
    "soborno": 1.7,
    "sobornos": 1.7,
    "terrible": 1.5,
    "traicion": 1.7,
    "traidor": 1.7,
    "trampa": 1.5,
    "verguenza": 1.6,
    "violacion": 1.5,
    "violencia": 1.5,
}

POSITIVE_PHRASES: dict[str, float] = {
    "buen trabajo": 1.6,
    "gran apoyo": 1.8,
    "respaldo popular": 1.8,
    "alta aprobacion": 1.6,
    "gana terreno": 1.4,
    "lidera encuestas": 1.6,
    "lidera las encuestas": 1.6,
    "acuerdo historico": 1.5,
}

NEGATIVE_PHRASES: dict[str, float] = {
    "mal gobierno": 1.7,
    "mala gestion": 1.7,
    "falta de transparencia": 1.6,
    "perdida de apoyo": 1.6,
    "cae en encuestas": 1.6,
    "caida en encuestas": 1.6,
    "violacion de derechos": 1.7,
    "presos politicos": 1.4,
    "crisis economica": 1.4,
    "sin soluciones": 1.5,
}

# Topic enrichment keywords keyed by folded stem in tema nombre.
TOPIC_SYNONYMS: dict[str, set[str]] = {
    "econom": {"economia", "economica", "economico", "inflacion", "dolar", "salario", "salarios", "sueldo", "sueldos", "empleo", "pib", "precio", "precios", "banco", "divisas", "inversion", "comercio", "bolivar"},
    "segurid": {"seguridad", "delincuencia", "policia", "crimen", "homicidio", "violencia", "patrullaje", "guardia"},
    "salud": {"salud", "hospital", "hospitales", "medicina", "medicinas", "medico", "clinica", "vacuna", "emergencia"},
    "educac": {"educacion", "escuela", "escuelas", "universidad", "docente", "docentes", "maestro", "estudiantes", "clases"},
    "servici": {"servicios", "electricidad", "luz", "apagon", "apagones", "agua", "gas", "gasolina", "transporte", "metro", "internet"},
    "elecc": {"elecciones", "electoral", "voto", "votar", "cne", "primarias", "candidato", "candidata", "candidatura", "boleta", "escrutinio", "observacion"},
    "derech": {"derechos", "humanos", "libertad", "presos", "detenido", "detenidos", "represion", "censura", "justicia"},
    "corrupc": {"corrupcion", "soborno", "desfalco", "lavado", "contraloria", "auditoria", "transparencia", "impunidad"},
    "migrac": {"migracion", "migrantes", "diaspora", "exilio", "frontera", "remesas", "retorno"},
    "petrol": {"petroleo", "pdvsa", "crudo", "energia", "refineria", "sanciones", "licencia", "chevron"},
    "polit": {"politica", "gobierno", "oposicion", "partido", "coalicion", "asamblea", "parlamento", "dialogo", "negociacion"},
    "campan": {"campana", "mitin", "gira", "debate", "encuesta", "encuestas", "propuesta", "propuestas", "plan"},
}


def _tokenize(folded_text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", folded_text)


def _significant_tokens(text: str | None) -> set[str]:
    return {
        tok
        for tok in _tokenize(fold(text))
        if len(tok) >= 4 and tok not in SPANISH_STOPWORDS
    }


def _compile_pattern(term: str) -> re.Pattern[str] | None:
    folded = fold(clean_whitespace(term))
    if len(folded) < 2:
        return None
    escaped = re.escape(folded)
    return re.compile(rf"(?<!\w){escaped}(?!\w)")


def _parse_iso_datetime(value: str | None) -> datetime | None:
    if not value:
        return None
    raw = value.strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError:
        try:
            d = date.fromisoformat(raw[:10])
            return datetime.combine(d, time.min, tzinfo=CARACAS_TZ).astimezone(timezone.utc)
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _build_figura_matchers(ctx: CampaignContext) -> list[dict[str, Any]]:
    terms_by_figura: dict[str, list[tuple[str, float]]] = {}
    for t in ctx.terminos:
        if not t.get("activo", True) or t.get("tipo") == "Exclusión":
            continue
        fid = t.get("figura_id")
        txt = clean_whitespace(t.get("texto"))
        if fid and txt:
            weight = 2.0 if t.get("tipo") in ("Nombre", "Apodo") else 1.5
            terms_by_figura.setdefault(fid, []).append((txt, weight))

    matchers: list[dict[str, Any]] = []
    for idx, fig in enumerate(ctx.figuras):
        fid = fig.get("id")
        if not fid:
            continue
        candidates: list[tuple[str, float]] = []
        nombre = clean_whitespace(fig.get("nombre"))
        if nombre:
            candidates.append((nombre, 3.0))
        nombre_corto = clean_whitespace(fig.get("nombre_corto"))
        if nombre_corto and fold(nombre_corto) != fold(nombre):
            candidates.append((nombre_corto, 2.2))
        for txt, weight in terms_by_figura.get(fid, []):
            candidates.append((txt, weight))
        cuentas = fig.get("cuentas") or []
        if isinstance(cuentas, list):
            for c in cuentas:
                user = clean_whitespace((c or {}).get("usuario")).lstrip("@")
                if len(user) >= 3:
                    candidates.append((f"@{user}", 2.0))
                    candidates.append((user, 1.3))

        seen_folded: set[str] = set()
        compiled: list[tuple[re.Pattern[str], float, str]] = []
        for raw_term, weight in candidates:
            key = fold(raw_term)
            if not key or key in seen_folded:
                continue
            pat = _compile_pattern(raw_term)
            if pat is not None:
                seen_folded.add(key)
                compiled.append((pat, weight, key))

        matchers.append(
            {
                "id": fid,
                "nombre": nombre or fid,
                "is_propia": fig.get("relacion") == "Propia" or fid == ctx.campana.get("figura_propia_id"),
                "order": idx,
                "patterns": compiled,
            }
        )
    return matchers


def _match_figuras(
    titulo_folded: str,
    resumen_folded: str,
    fuente_folded: str,
    matchers: list[dict[str, Any]],
    existing_figura_id: str | None = None,
) -> tuple[str | None, list[tuple[str, list[tuple[int, int]]]]]:
    """Return (primary_figura_id, [(figura_id, [(start, end), ...]), ...])."""
    combined = f"{titulo_folded} {resumen_folded}".strip()
    scored: list[dict[str, Any]] = []

    for m in matchers:
        score = 0.0
        first_pos = 10**9
        spans: list[tuple[int, int]] = []
        for pat, weight, _ in m["patterns"]:
            for match in pat.finditer(titulo_folded):
                score += weight * 2.0
                first_pos = min(first_pos, match.start())
            for match in pat.finditer(resumen_folded):
                score += weight
                first_pos = min(first_pos, len(titulo_folded) + 1 + match.start())
            if fuente_folded and pat.search(fuente_folded):
                score += weight * 0.8
            for match in pat.finditer(combined):
                spans.append((match.start(), match.end()))
        if score > 0:
            scored.append(
                {
                    "id": m["id"],
                    "score": score,
                    "is_propia": m["is_propia"],
                    "first_pos": first_pos,
                    "order": m["order"],
                    "spans": spans,
                }
            )

    if not scored:
        if existing_figura_id:
            return existing_figura_id, [(existing_figura_id, [])]
        return None, []

    scored.sort(key=lambda item: (-item["score"], not item["is_propia"], item["first_pos"], item["order"]))
    primary_id = scored[0]["id"]
    matched = [(item["id"], item["spans"]) for item in scored]

    if existing_figura_id and existing_figura_id not in {fid for fid, _ in matched}:
        matched.append((existing_figura_id, []))

    return primary_id, matched


def _build_tema_matchers(ctx: CampaignContext) -> list[dict[str, Any]]:
    matchers: list[dict[str, Any]] = []
    for tema in ctx.temas:
        tid = tema.get("id")
        nombre = clean_whitespace(tema.get("nombre"))
        if not tid or not nombre:
            continue
        folded_name = fold(nombre)
        exact_pat = _compile_pattern(nombre)
        keywords = _significant_tokens(nombre)

        detalle = tema.get("detalle")
        if isinstance(detalle, dict):
            for key in ("keywords", "terminos", "palabras_clave", "sinonimos"):
                extra_vals = detalle.get(key)
                if isinstance(extra_vals, list):
                    for item in extra_vals:
                        if isinstance(item, str):
                            keywords.update(_significant_tokens(item))
                            folded_item = fold(item)
                            if len(folded_item) >= 3:
                                keywords.add(folded_item)

        for stem, syns in TOPIC_SYNONYMS.items():
            if stem in folded_name:
                keywords.update(syns)

        matchers.append(
            {
                "id": tid,
                "exact_pat": exact_pat,
                "keywords": keywords,
            }
        )
    return matchers


def _match_tema(
    titulo_folded: str,
    resumen_folded: str,
    matchers: list[dict[str, Any]],
    existing_tema_id: str | None = None,
) -> str | None:
    titulo_tokens = set(_tokenize(titulo_folded))
    resumen_tokens = set(_tokenize(resumen_folded))
    best_id: str | None = None
    best_score = 0.0

    for m in matchers:
        score = 0.0
        exact_pat = m["exact_pat"]
        if exact_pat is not None:
            if exact_pat.search(titulo_folded):
                score += 4.0
            elif exact_pat.search(resumen_folded):
                score += 2.5
        for kw in m["keywords"]:
            if " " in kw:
                if kw in titulo_folded:
                    score += 2.5
                elif kw in resumen_folded:
                    score += 1.5
            else:
                if kw in titulo_tokens:
                    score += 1.8
                elif kw in resumen_tokens:
                    score += 1.0
        if score > best_score:
            best_score = score
            best_id = m["id"]

    return best_id if best_score > 0 else existing_tema_id


def _build_narrativa_matchers(ctx: CampaignContext) -> list[dict[str, Any]]:
    matchers: list[dict[str, Any]] = []
    for nar in ctx.narrativas:
        nid = nar.get("id")
        nombre = clean_whitespace(nar.get("nombre"))
        if not nid or not nombre:
            continue
        keywords = _significant_tokens(nombre)
        keywords.update(_significant_tokens(nar.get("descripcion")))
        detalle = nar.get("detalle")
        if isinstance(detalle, dict):
            for key in ("keywords", "terminos", "palabras_clave", "hashtags"):
                vals = detalle.get(key)
                if isinstance(vals, list):
                    for item in vals:
                        if isinstance(item, str):
                            keywords.update(_significant_tokens(item))
        matchers.append(
            {
                "id": nid,
                "exact_pat": _compile_pattern(nombre),
                "keywords": keywords,
                "tema_id": nar.get("tema_id"),
                "figura_id": nar.get("figura_id"),
                "activa": nar.get("estado", "Activa") == "Activa",
            }
        )
    return matchers


def _match_narrativa(
    titulo_folded: str,
    resumen_folded: str,
    matched_figura_ids: set[str],
    tema_id: str | None,
    matchers: list[dict[str, Any]],
    existing_narrativa_id: str | None = None,
) -> str | None:
    titulo_tokens = set(_tokenize(titulo_folded))
    resumen_tokens = set(_tokenize(resumen_folded))
    all_tokens = titulo_tokens | resumen_tokens
    best_id: str | None = None
    best_score = 0.0

    for m in matchers:
        exact_hit = False
        score = 0.0
        exact_pat = m["exact_pat"]
        if exact_pat is not None:
            if exact_pat.search(titulo_folded):
                score += 5.0
                exact_hit = True
            elif exact_pat.search(resumen_folded):
                score += 3.5
                exact_hit = True

        kw_hits = 0
        for kw in m["keywords"]:
            if kw in titulo_tokens:
                score += 1.6
                kw_hits += 1
            elif kw in all_tokens:
                score += 1.0
                kw_hits += 1

        context_bonus = 0.0
        if tema_id and m["tema_id"] == tema_id:
            context_bonus += 0.8
        if m["figura_id"] and m["figura_id"] in matched_figura_ids:
            context_bonus += 0.8

        # Require either an exact phrase hit, >=2 keyword hits, or 1 keyword hit + context match.
        if not (exact_hit or kw_hits >= 2 or (kw_hits >= 1 and context_bonus > 0)):
            continue

        total = score + context_bonus + (0.2 if m["activa"] else 0.0)
        if total > best_score:
            best_score = total
            best_id = m["id"]

    return best_id if best_score > 0 else existing_narrativa_id


def _build_evento_matchers(ctx: CampaignContext) -> list[dict[str, Any]]:
    terms_by_evento: dict[str, list[str]] = {}
    for t in ctx.terminos:
        if not t.get("activo", True) or t.get("tipo") == "Exclusión":
            continue
        eid = t.get("evento_id")
        txt = clean_whitespace(t.get("texto"))
        if eid and txt:
            terms_by_evento.setdefault(eid, []).append(txt)

    matchers: list[dict[str, Any]] = []
    for ev in ctx.eventos:
        eid = ev.get("id")
        if not eid or ev.get("estado") == "Cancelado":
            continue
        fecha_inicio_raw = ev.get("fecha_inicio")
        if not fecha_inicio_raw:
            continue
        try:
            start_d = date.fromisoformat(str(fecha_inicio_raw)[:10])
        except ValueError:
            continue
        fecha_fin_raw = ev.get("fecha_fin") or fecha_inicio_raw
        try:
            end_d = date.fromisoformat(str(fecha_fin_raw)[:10])
        except ValueError:
            end_d = start_d

        ventana_horas = int(ev.get("ventana_horas") or 72)
        start_utc = datetime.combine(start_d, time.min, tzinfo=CARACAS_TZ).astimezone(timezone.utc)
        end_base_utc = datetime.combine(end_d, time(23, 59, 59), tzinfo=CARACAS_TZ).astimezone(timezone.utc)
        window_end_utc = end_base_utc + timedelta(hours=ventana_horas)

        patterns: list[re.Pattern[str]] = []
        for tag in ev.get("hashtags") or []:
            if isinstance(tag, str) and tag.strip():
                pat = _compile_pattern(tag)
                if pat is not None:
                    patterns.append(pat)
                clean_tag = tag.strip().lstrip("#")
                if len(clean_tag) >= 3:
                    pat2 = _compile_pattern(clean_tag)
                    if pat2 is not None:
                        patterns.append(pat2)
        for term in terms_by_evento.get(eid, []):
            pat = _compile_pattern(term)
            if pat is not None:
                patterns.append(pat)

        keywords = _significant_tokens(ev.get("nombre"))
        keywords.update(_significant_tokens(ev.get("ciudad")))
        keywords.update(_significant_tokens(ev.get("sede")))

        matchers.append(
            {
                "id": eid,
                "start_utc": start_utc,
                "window_end_utc": window_end_utc,
                "duration_seconds": (window_end_utc - start_utc).total_seconds(),
                "patterns": patterns,
                "keywords": keywords,
            }
        )
    return matchers


def _match_evento(
    publicada_en: str | None,
    titulo_folded: str,
    resumen_folded: str,
    matchers: list[dict[str, Any]],
    existing_evento_id: str | None = None,
) -> str | None:
    pub_dt = _parse_iso_datetime(publicada_en)
    if pub_dt is None:
        return existing_evento_id

    combined = f"{titulo_folded} {resumen_folded}".strip()
    tokens = set(_tokenize(combined))
    candidates: list[tuple[float, float, str]] = []

    for m in matchers:
        if not (m["start_utc"] <= pub_dt <= m["window_end_utc"]):
            continue
        text_score = 0.0
        for pat in m["patterns"]:
            if pat.search(combined):
                text_score += 3.0
        for kw in m["keywords"]:
            if kw in tokens:
                text_score += 1.0
        # Higher text_score wins; tie-break by narrower event window.
        candidates.append((text_score, -m["duration_seconds"], m["id"]))

    if not candidates:
        return existing_evento_id

    candidates.sort(reverse=True)
    return candidates[0][2]


def classify_sentiment_lexicon(text: str) -> str:
    """Classify Spanish political text into Favorable | Neutral | Desfavorable."""
    folded = fold(text)
    if not folded.strip():
        return "Neutral"

    score = 0.0
    for phrase, weight in POSITIVE_PHRASES.items():
        if phrase in folded:
            score += weight
    for phrase, weight in NEGATIVE_PHRASES.items():
        if phrase in folded:
            score -= weight

    tokens = _tokenize(folded)
    for idx, tok in enumerate(tokens):
        pos_w = POSITIVE_TERMS.get(tok, 0.0)
        neg_w = NEGATIVE_TERMS.get(tok, 0.0)
        if pos_w == 0.0 and neg_w == 0.0:
            continue
        window = tokens[max(0, idx - 3) : idx]
        negated = any(w in NEGATION_WORDS for w in window)
        if pos_w > 0.0:
            score += -pos_w * 0.8 if negated else pos_w
        if neg_w > 0.0:
            score += neg_w * 0.6 if negated else -neg_w

    if score >= 0.9:
        return "Favorable"
    if score <= -0.9:
        return "Desfavorable"
    return "Neutral"


def classify_sentiment_llm(
    text: str,
    figura_nombre: str | None = None,
    timeout: int = 20,
    errors: list[str] | None = None,
) -> str | None:
    """Optional OpenAI-compatible sentiment classifier. Returns None on unavailability/error.

    When ``errors`` is given, the reason for every failed call is appended to it so the
    caller can surface it instead of silently falling back to the lexicon.
    """
    api_key = get_env("OPENAI_API_KEY")
    if not api_key:
        if errors is not None:
            errors.append("OPENAI_API_KEY is not set")
        return None

    base_url = (get_env("OPENAI_BASE_URL") or "https://api.openai.com/v1").rstrip("/")
    model = get_env("OPENAI_MODEL") or "gpt-4o-mini"

    target = f" respecto a {figura_nombre}" if figura_nombre else ""
    payload = {
        "model": model,
        "temperature": 0,
        "response_format": {"type": "json_object"},
        "messages": [
            {
                "role": "system",
                "content": (
                    "Eres un analista de comunicación política en español. "
                    "Clasifica el sentimiento de la mención exactamente como "
                    "'Favorable', 'Neutral' o 'Desfavorable'. "
                    'Responde únicamente JSON válido: {"sentimiento": "..."}'
                ),
            },
            {
                "role": "user",
                "content": f"Clasifica el sentimiento{target} del siguiente texto:\n{text[:1500]}",
            },
        ],
    }

    req = urllib.request.Request(
        f"{base_url}/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        content = body["choices"][0]["message"]["content"]
        parsed = json.loads(content)
        sent = parsed.get("sentimiento")
        if sent in VALID_SENTIMIENTOS:
            return sent
        if errors is not None:
            errors.append(f"LLM returned an invalid label: {str(sent)[:60]!r}")
    except urllib.error.HTTPError as exc:
        if errors is not None:
            detail = ""
            try:
                detail = exc.read().decode("utf-8", errors="replace")[:200]
            except Exception:
                pass
            errors.append(f"LLM HTTP {exc.code}: {detail}")
        return None
    except (urllib.error.URLError, KeyError, IndexError, ValueError, TimeoutError, OSError) as exc:
        if errors is not None:
            errors.append(f"LLM {type(exc).__name__}: {str(exc)[:200]}")
        return None
    return None


LLM_WORKERS = 8
UPDATE_WORKERS = 8
# Stop calling the LLM once this many calls in a row have failed: a bad key or empty
# balance should cost one batch of errors, not one timeout per pending mention.
LLM_BREAKER_THRESHOLD = 20


def _run_llm_batch(
    jobs: list[tuple[str, str, str | None]],
) -> tuple[dict[str, str | None], list[str]]:
    """Classify (mention_id, text, figura_nombre) jobs concurrently with a circuit breaker."""
    results: dict[str, str | None] = {}
    errors: list[str] = []
    lock = threading.Lock()
    state = {"consecutive_failures": 0, "open": False}

    def _one(job: tuple[str, str, str | None]) -> None:
        mid, text, figura = job
        with lock:
            if state["open"]:
                return
        local_errors: list[str] = []
        sent = classify_sentiment_llm(text, figura_nombre=figura, errors=local_errors)
        with lock:
            results[mid] = sent
            if sent is None:
                errors.extend(local_errors or ["LLM returned no label"])
                state["consecutive_failures"] += 1
                if state["consecutive_failures"] >= LLM_BREAKER_THRESHOLD:
                    state["open"] = True
            else:
                state["consecutive_failures"] = 0

    if not jobs:
        return results, errors
    with concurrent.futures.ThreadPoolExecutor(max_workers=LLM_WORKERS) as pool:
        list(pool.map(_one, jobs))
    if state["open"]:
        errors.insert(0, f"LLM circuit breaker opened after {LLM_BREAKER_THRESHOLD} consecutive failures")
    return results, errors


def _sentiment_for_figure_context(
    combined_folded: str,
    spans: list[tuple[int, int]],
    fallback_sentiment: str,
) -> str:
    if not spans:
        return fallback_sentiment
    sentences = [m for m in re.finditer(r"[^.!?\n]+", combined_folded)]
    snippets: list[str] = []
    for start, end in spans[:4]:
        sent_match = next((s.group(0) for s in sentences if s.start() <= start < s.end()), None)
        if sent_match:
            snippets.append(sent_match)
        else:
            snippets.append(combined_folded[max(0, start - 50) : min(len(combined_folded), end + 50)])
    local_sent = classify_sentiment_lexicon(" ".join(snippets))
    return local_sent if local_sent != "Neutral" else fallback_sentiment


def classify_pending_mentions(
    sb: SupabaseClient,
    ctx: CampaignContext,
    dry_run: bool = False,
    use_llm: bool = False,
    limit: int | None = None,
) -> dict[str, Any]:
    """Classify all pending ('Por procesar') mentions for a campaign."""
    filters = {"campana_id": f"eq.{ctx.campana_id}", "estado": "eq.Por procesar"}
    if hasattr(sb, "select_all"):
        max_rows = limit if (limit is not None and limit > 0) else 50000
        pending = sb.select_all("menciones", params=filters, max_rows=max_rows)
    else:
        pending = sb.select("menciones", filters, limit=limit if (limit is not None and limit > 0) else None)
    summary: dict[str, Any] = {
        "campana_id": ctx.campana_id,
        "pending": len(pending),
        "processed": 0,
        "updated": 0,
        "mencion_figuras_upserted": 0,
        "llm_used": 0,
        "lexicon_used": 0,
        "by_sentimiento": {"Favorable": 0, "Neutral": 0, "Desfavorable": 0},
        "dry_run": dry_run,
    }
    if not pending:
        return summary

    figura_matchers = _build_figura_matchers(ctx)
    tema_matchers = _build_tema_matchers(ctx)
    narrativa_matchers = _build_narrativa_matchers(ctx)
    evento_matchers = _build_evento_matchers(ctx)
    figura_names = {f["id"]: f.get("nombre") for f in ctx.figuras if f.get("id")}

    llm_enabled = bool(use_llm)
    mencion_figuras_rows: list[dict[str, Any]] = []
    updates: list[tuple[str, dict[str, Any]]] = []
    llm_results: dict[str, str | None] = {}
    if llm_enabled and not dry_run:
        jobs: list[tuple[str, str, str | None]] = []
        for mention in pending:
            mid = mention.get("id")
            if not mid or mention.get("estado") != "Por procesar":
                continue
            if mention.get("sentimiento") in VALID_SENTIMIENTOS:
                continue
            titulo_m = clean_whitespace(mention.get("titulo"))
            resumen_m = clean_whitespace(mention.get("resumen"))
            text_m = f"{titulo_m}. {resumen_m}".strip(". ")
            primary_m, _ = _match_figuras(
                fold(titulo_m),
                fold(resumen_m),
                fold(clean_whitespace(mention.get("fuente"))),
                figura_matchers,
                existing_figura_id=mention.get("figura_id"),
            )
            jobs.append((mid, text_m, figura_names.get(primary_m) if primary_m else None))
        llm_results, llm_errors = _run_llm_batch(jobs)
        summary["llm_requested"] = len(jobs)
        summary["llm_errors"] = len(llm_errors)
        if llm_errors:
            summary["llm_error_sample"] = llm_errors[0]
        if jobs and not any(v is not None for v in llm_results.values()):
            summary["llm_failed"] = True

    for mention in pending:
        if mention.get("estado") != "Por procesar":
            continue
        mention_id = mention.get("id")
        titulo = clean_whitespace(mention.get("titulo"))
        resumen = clean_whitespace(mention.get("resumen"))
        fuente = clean_whitespace(mention.get("fuente"))
        titulo_folded = fold(titulo)
        resumen_folded = fold(resumen)
        fuente_folded = fold(fuente)
        full_text = f"{titulo}. {resumen}".strip(". ")
        combined_folded = f"{titulo_folded} {resumen_folded}".strip()

        primary_figura_id, matched_figuras = _match_figuras(
            titulo_folded,
            resumen_folded,
            fuente_folded,
            figura_matchers,
            existing_figura_id=mention.get("figura_id"),
        )
        matched_figura_ids = {fid for fid, _ in matched_figuras}

        tema_id = _match_tema(
            titulo_folded,
            resumen_folded,
            tema_matchers,
            existing_tema_id=mention.get("tema_id"),
        )
        narrativa_id = _match_narrativa(
            titulo_folded,
            resumen_folded,
            matched_figura_ids,
            tema_id,
            narrativa_matchers,
            existing_narrativa_id=mention.get("narrativa_id"),
        )
        evento_id = _match_evento(
            mention.get("publicada_en"),
            titulo_folded,
            resumen_folded,
            evento_matchers,
            existing_evento_id=mention.get("evento_id"),
        )

        existing_sentimiento = mention.get("sentimiento")
        sentimiento: str | None = existing_sentimiento if existing_sentimiento in VALID_SENTIMIENTOS else None
        if sentimiento is None and mention_id and mention_id in llm_results:
            sentimiento = llm_results[mention_id]
            if sentimiento is not None:
                summary["llm_used"] += 1

        if sentimiento is None:
            sentimiento = classify_sentiment_lexicon(full_text)
            summary["lexicon_used"] += 1

        importancia = mention.get("importancia") or estimate_importancia(
            mention.get("interacciones"), mention.get("alcance")
        )
        requiere_revision = bool(mention.get("requiere_revision")) or importancia == "alto"

        patch: dict[str, Any] = {
            "figura_id": primary_figura_id,
            "tema_id": tema_id,
            "narrativa_id": narrativa_id,
            "evento_id": evento_id,
            "sentimiento": sentimiento,
            "importancia": importancia,
            "requiere_revision": requiere_revision,
            "estado": "Procesada",
        }

        if mention_id and matched_figuras:
            for fid, spans in matched_figuras:
                if len(matched_figuras) == 1 or fid == primary_figura_id:
                    fig_sent = sentimiento
                else:
                    fig_sent = _sentiment_for_figure_context(combined_folded, spans, sentimiento)
                mencion_figuras_rows.append(
                    {
                        "campana_id": ctx.campana_id,
                        "mencion_id": mention_id,
                        "figura_id": fid,
                        "sentimiento": fig_sent,
                    }
                )

        if not dry_run and mention_id:
            updates.append((mention_id, patch))

        summary["processed"] += 1
        summary["by_sentimiento"][sentimiento] += 1

    if updates:
        # One PATCH per mention (each row gets its own patch), run concurrently so a
        # few thousand pending mentions don't take tens of minutes.
        def _apply(item: tuple[str, dict[str, Any]]) -> None:
            mid, body = item
            sb.update("menciones", {"id": f"eq.{mid}"}, body)

        with concurrent.futures.ThreadPoolExecutor(max_workers=UPDATE_WORKERS) as pool:
            for fut in concurrent.futures.as_completed([pool.submit(_apply, u) for u in updates]):
                try:
                    fut.result()
                    summary["updated"] += 1
                except Exception as exc:
                    summary["update_errors"] = summary.get("update_errors", 0) + 1
                    summary.setdefault("update_error_sample", str(exc)[:300])

    if not dry_run and mencion_figuras_rows:
        for i in range(0, len(mencion_figuras_rows), 50):
            batch = mencion_figuras_rows[i : i + 50]
            sb.upsert("mencion_figuras", batch, on_conflict="mencion_id,figura_id", returning=False)
        summary["mencion_figuras_upserted"] = len(mencion_figuras_rows)
    elif dry_run:
        summary["mencion_figuras_planned"] = len(mencion_figuras_rows)

    return summary


if __name__ == "__main__":
    class _MockSupabase:
        def __init__(self, tables: dict[str, list[dict[str, Any]]]) -> None:
            self.tables = {k: [dict(r) for r in v] for k, v in tables.items()}

        def select(
            self,
            table: str,
            filters: dict[str, str] | None = None,
            select: str = "*",
            limit: int | None = None,
        ) -> list[dict[str, Any]]:
            rows = list(self.tables.get(table, []))
            for col, expr in (filters or {}).items():
                if expr.startswith("eq."):
                    val = expr[3:]
                    rows = [r for r in rows if str(r.get(col)) == val]
            if limit is not None:
                rows = rows[:limit]
            return [dict(r) for r in rows]

        def update(self, table: str, filters: dict[str, str], patch: dict[str, Any]) -> list[dict[str, Any]]:
            updated: list[dict[str, Any]] = []
            for row in self.tables.get(table, []):
                match = True
                for col, expr in filters.items():
                    if expr.startswith("eq.") and str(row.get(col)) != expr[3:]:
                        match = False
                if match:
                    row.update(patch)
                    updated.append(dict(row))
            return updated

        def upsert(
            self,
            table: str,
            rows: list[dict[str, Any]] | dict[str, Any],
            on_conflict: str,
            returning: bool = True,
        ) -> list[dict[str, Any]]:
            payload = rows if isinstance(rows, list) else [rows]
            keys = [k.strip() for k in on_conflict.split(",")]
            dest = self.tables.setdefault(table, [])
            out: list[dict[str, Any]] = []
            for item in payload:
                key_tuple = tuple(item.get(k) for k in keys)
                existing = next((r for r in dest if tuple(r.get(k) for k in keys) == key_tuple), None)
                if existing is not None:
                    existing.update(item)
                    out.append(dict(existing))
                else:
                    dest.append(dict(item))
                    out.append(dict(item))
            return out if returning else []

    ctx_mock = CampaignContext(
        campana_id="camp-1",
        campana={"id": "camp-1", "nombre": "Presidenciales", "figura_propia_id": "fig-mcm"},
        figuras=[
            {"id": "fig-mcm", "nombre": "María Corina Machado", "nombre_corto": "Machado", "relacion": "Propia"},
            {"id": "fig-dr", "nombre": "Delcy Rodríguez", "nombre_corto": "D. Rodríguez", "relacion": "Rival"},
        ],
        terminos=[
            {"id": "t1", "campana_id": "camp-1", "figura_id": "fig-mcm", "texto": "MCM", "tipo": "Apodo", "activo": True},
            {"id": "t2", "campana_id": "camp-1", "figura_id": "fig-dr", "texto": "Delcy", "tipo": "Nombre", "activo": True},
        ],
        temas=[
            {"id": "tema-econ", "nombre": "Economía e inflación"},
            {"id": "tema-elec", "nombre": "Elecciones y voto"},
        ],
        narrativas=[
            {
                "id": "nar-1",
                "nombre": "Plan de recuperación económica",
                "descripcion": "Propuestas de salarios, dólar y empleo",
                "tema_id": "tema-econ",
                "figura_id": "fig-mcm",
                "estado": "Activa",
            },
        ],
        eventos=[
            {
                "id": "ev-mitin",
                "nombre": "Mitin Caracas",
                "fecha_inicio": "2026-11-28",
                "fecha_fin": "2026-11-28",
                "ventana_horas": 72,
                "hashtags": ["#CaracasConMCM"],
                "estado": "En curso",
            },
        ],
    )

    mock_sb = _MockSupabase(
        {
            "menciones": [
                {
                    "id": "m-1",
                    "campana_id": "camp-1",
                    "canal": "X",
                    "fuente": "Cuenta pública",
                    "titulo": "Gran apoyo a MCM en el mitin de Caracas #CaracasConMCM",
                    "resumen": "María Corina Machado presentó su plan de recuperación económica con excelente respaldo popular y propuestas de salarios. Críticas de Delcy por corrupción.",
                    "publicada_en": "2026-11-29T15:00:00+00:00",
                    "alcance": 60000,
                    "interacciones": 1200,
                    "estado": "Por procesar",
                },
                {
                    "id": "m-2",
                    "campana_id": "camp-1",
                    "canal": "Medio digital",
                    "fuente": "Efecto Cocuyo",
                    "titulo": "Denuncian fraude y escándalo en gestión de Delcy Rodríguez",
                    "resumen": "Analistas rechazan la crisis y el colapso electoral rumbo a las elecciones.",
                    "publicada_en": "2026-11-20T12:00:00+00:00",
                    "alcance": 8000,
                    "interacciones": 150,
                    "estado": "Por procesar",
                },
                {
                    "id": "m-3",
                    "campana_id": "camp-1",
                    "canal": "Radio",
                    "fuente": "Radio Rumbos",
                    "titulo": "Boletín informativo del mediodía",
                    "resumen": "Machado anunció rueda de prensa para mañana sobre el cronograma electoral.",
                    "publicada_en": "2026-11-25T16:00:00+00:00",
                    "alcance": 2000,
                    "interacciones": 20,
                    "estado": "Por procesar",
                },
            ],
            "mencion_figuras": [],
        }
    )

    result = classify_pending_mentions(mock_sb, ctx_mock, dry_run=False, use_llm=False)  # type: ignore[arg-type]
    assert result["pending"] == 3
    assert result["processed"] == 3
    assert result["updated"] == 3
    assert result["mencion_figuras_upserted"] == 4  # m-1 (2 figs), m-2 (1), m-3 (1)

    by_id = {m["id"]: m for m in mock_sb.tables["menciones"]}
    assert by_id["m-1"]["estado"] == "Procesada"
    assert by_id["m-1"]["figura_id"] == "fig-mcm"
    assert by_id["m-1"]["tema_id"] == "tema-econ"
    assert by_id["m-1"]["narrativa_id"] == "nar-1"
    assert by_id["m-1"]["evento_id"] == "ev-mitin"
    assert by_id["m-1"]["sentimiento"] == "Favorable"
    assert by_id["m-1"]["importancia"] == "alto"

    assert by_id["m-2"]["figura_id"] == "fig-dr"
    assert by_id["m-2"]["tema_id"] == "tema-elec"
    assert by_id["m-2"]["evento_id"] is None
    assert by_id["m-2"]["sentimiento"] == "Desfavorable"

    assert by_id["m-3"]["figura_id"] == "fig-mcm"
    assert by_id["m-3"]["sentimiento"] == "Neutral"

    mf_pairs = {(r["mencion_id"], r["figura_id"]): r["sentimiento"] for r in mock_sb.tables["mencion_figuras"]}
    assert ("m-1", "fig-mcm") in mf_pairs and ("m-1", "fig-dr") in mf_pairs
    assert mf_pairs[("m-1", "fig-dr")] == "Desfavorable"

    print("classify.py self-test OK:", json.dumps(result, ensure_ascii=False))
