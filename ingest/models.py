"""Shared data models, campaign context, and vendor spend guard."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import threading
from typing import Any

from .text_utils import CUENTA_PERSONAL, compute_impacto, importancia_por_impacto

CARACAS_TZ = timezone(timedelta(hours=-4))

VALID_CANALES = {
    "X",
    "Facebook",
    "TikTok",
    "Instagram",
    "Medio digital",
    "YouTube",
    "Radio",
    "Televisión",
}


@dataclass
class MentionRecord:
    """Normalized mention ready for public.menciones upsert."""

    canal: str
    fuente: str
    fuente_tipo: str
    titulo: str
    resumen: str
    url: str
    publicada_en: str  # ISO-8601 UTC timestamp
    alcance: int | None = None
    interacciones: int | None = None
    figura_id: str | None = None
    tema_id: str | None = None
    narrativa_id: str | None = None
    evento_id: str | None = None
    sentimiento: str | None = None  # Favorable | Neutral | Desfavorable
    importancia: str | None = None  # alto | medio | bajo; None = derived from impacto
    # Post metrics, wherever the platform gives them. seguidores_autor is kept even
    # when the poster stays anonymous ("Cuenta personal"): numbers, never identity.
    seguidores_autor: int | None = None
    me_gusta: int | None = None
    comentarios: int | None = None
    compartidos: int | None = None
    vistas: int | None = None
    extra: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.importancia is None:
            self.importancia = importancia_por_impacto(self.impacto)

    @property
    def impacto(self) -> int:
        return compute_impacto(
            canal=self.canal,
            vistas=self.vistas,
            seguidores=self.seguidores_autor,
            me_gusta=self.me_gusta,
            comentarios=self.comentarios,
            compartidos=self.compartidos,
            alcance=self.alcance,
            interacciones=self.interacciones,
        )

    def metric_row(self, campana_id: str) -> dict[str, Any]:
        """Metric columns only: used to refresh posts that were already stored."""
        return {
            "campana_id": campana_id,
            "url": self.url,
            "seguidores_autor": self.seguidores_autor,
            "me_gusta": self.me_gusta,
            "comentarios": self.comentarios,
            "compartidos": self.compartidos,
            "vistas": self.vistas,
            "alcance": self.alcance,
            "interacciones": self.interacciones,
            "impacto": self.impacto,
        }

    def to_db_row(self, campana_id: str) -> dict[str, Any]:
        canal = self.canal if self.canal in VALID_CANALES else "Medio digital"
        impacto = self.impacto
        importancia = self.importancia or importancia_por_impacto(impacto)  # set in __post_init__
        return {
            "campana_id": campana_id,
            "canal": canal,
            "fuente": self.fuente or CUENTA_PERSONAL,
            "fuente_tipo": self.fuente_tipo or "Red social",
            "titulo": (self.titulo or "")[:240] or None,
            "resumen": (self.resumen or "")[:1200] or None,
            "url": self.url or None,
            "publicada_en": self.publicada_en,
            "figura_id": self.figura_id,
            "tema_id": self.tema_id,
            "narrativa_id": self.narrativa_id,
            "evento_id": self.evento_id,
            "sentimiento": self.sentimiento,
            "importancia": importancia,
            "alcance": self.alcance,
            "interacciones": self.interacciones,
            "seguidores_autor": self.seguidores_autor,
            "me_gusta": self.me_gusta,
            "comentarios": self.comentarios,
            "compartidos": self.compartidos,
            "vistas": self.vistas,
            "impacto": impacto,
            "requiere_revision": importancia == "alto",
            "estado": "Por procesar" if self.sentimiento is None else "Procesada",
            "origen": "Ingesta",
            "extra": self.extra,
        }


@dataclass
class CampaignContext:
    """Active campaign entities loaded from Supabase for collection and matching."""

    campana_id: str
    campana: dict[str, Any]
    figuras: list[dict[str, Any]] = field(default_factory=list)
    terminos: list[dict[str, Any]] = field(default_factory=list)
    temas: list[dict[str, Any]] = field(default_factory=list)
    narrativas: list[dict[str, Any]] = field(default_factory=list)
    eventos: list[dict[str, Any]] = field(default_factory=list)

    def active_keywords(self) -> list[str]:
        seen: set[str] = set()
        out: list[str] = []
        for t in self.terminos:
            if not t.get("activo", True) or t.get("tipo") == "Exclusión":
                continue
            txt = (t.get("texto") or "").strip()
            if txt and txt.lower() not in seen:
                seen.add(txt.lower())
                out.append(txt)
        if not out:
            for f in self.figuras:
                name = (f.get("nombre") or "").strip()
                if name and name.lower() not in seen:
                    seen.add(name.lower())
                    out.append(name)
        return out

    def exclusions(self) -> list[str]:
        return [
            (t.get("texto") or "").strip()
            for t in self.terminos
            if t.get("activo", True) and t.get("tipo") == "Exclusión" and (t.get("texto") or "").strip()
        ]

    def handles_for_platform(self, platform: str) -> list[str]:
        """Extract social handles for a platform (e.g., instagram, tiktok, youtube, facebook, x)."""
        target = platform.lower()
        handles: list[str] = []
        seen: set[str] = set()
        for f in self.figuras:
            cuentas = f.get("cuentas") or []
            if isinstance(cuentas, list):
                for c in cuentas:
                    red = (c.get("red") or "").lower()
                    user = (c.get("usuario") or "").strip().lstrip("@")
                    if user and (red == target or target in red) and user.lower() not in seen:
                        seen.add(user.lower())
                        handles.append(user)
        return handles


@dataclass
class SpendGuard:
    """Tracks estimated vendor spend in USD and enforces a hard cap."""

    max_usd: float = 10.0
    spent_usd: float = 0.0
    ledger: list[dict[str, Any]] = field(default_factory=list)
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False, compare=False)

    def remaining(self) -> float:
        with self._lock:
            return max(0.0, self.max_usd - self.spent_usd)

    def can_spend(self, estimate_usd: float) -> bool:
        with self._lock:
            return (self.spent_usd + estimate_usd) <= self.max_usd

    def record(self, vendor: str, amount_usd: float, detail: str = "") -> None:
        with self._lock:
            if (self.spent_usd + amount_usd) > self.max_usd:
                remaining = max(0.0, self.max_usd - self.spent_usd)
                raise RuntimeError(
                    f"Spend cap exceeded: {vendor} requested ${amount_usd:.2f}, "
                    f"remaining ${remaining:.2f} of ${self.max_usd:.2f}"
                )
            self.spent_usd += amount_usd
            self.ledger.append(
                {
                    "ts": datetime.now(timezone.utc).isoformat(),
                    "vendor": vendor,
                    "usd": round(amount_usd, 4),
                    "detail": detail,
                }
            )


@dataclass
class RunConfig:
    """Execution parameters passed to every collector."""

    campana_id: str
    since: datetime
    until: datetime
    # 0 means unlimited within [since, until], bounded only by spend guard.
    max_items_per_query: int = 0
    dry_run: bool = False
    spend: SpendGuard = field(default_factory=SpendGuard)
