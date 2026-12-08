"""Recolección única para el informe "Gran Peregrinación de la Esperanza".

Reusa los colectores de ingest/ sin tocar Supabase: arma un contexto en memoria por
plataforma, corre cada colector en la ventana pedida y guarda los registros en JSONL.

Uso (GitHub Actions, con las claves del repo en el entorno):
    python3 -m informes.peregrinacion.recolectar --out salida --max-spend 25
"""
from __future__ import annotations

import argparse
import json
import sys
import traceback
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path

from ingest.collectors.facebook import collect_facebook
from ingest.collectors.instagram import collect_instagram
from ingest.collectors.news import collect_news
from ingest.collectors.tiktok import collect_tiktok
from ingest.collectors.x import collect_x
from ingest.collectors.youtube import collect_youtube
from ingest.models import CampaignContext, RunConfig, SpendGuard

# Jue 4 dic 00:00 a lun 8 dic 00:00, hora de Caracas (UTC-4).
SINCE = datetime(2026, 12, 4, 4, 0, tzinfo=timezone.utc)
UNTIL = datetime(2026, 12, 8, 4, 0, tzinfo=timezone.utc)


def _terms(*textos: str) -> list[dict]:
    return [{"id": f"t{i}", "texto": t, "tipo": "Término", "activo": True} for i, t in enumerate(textos)]


def _cuentas(red: str, *usuarios: str) -> list[dict]:
    return [{"red": red, "usuario": u} for u in usuarios]


def _ctx(nombre: str, terminos: list[dict], cuentas: list[dict] | None = None, figuras_nombres: list[str] | None = None) -> CampaignContext:
    figuras = [{"id": "f-cuentas", "nombre": "", "cuentas": cuentas or []}]
    for i, n in enumerate(figuras_nombres or []):
        figuras.append({"id": f"f{i}", "nombre": n, "cuentas": []})
    return CampaignContext(
        campana_id="informe-peregrinacion",
        campana={"id": "informe-peregrinacion", "nombre": nombre},
        figuras=figuras,
        terminos=terminos,
    )


EVENTO = '("Peregrinación de la Esperanza" OR "Peregrinacion de la Esperanza" OR "Gran Peregrinación" OR "Gran Peregrinacion" OR #PeregrinaciónDeLaEsperanza OR #PeregrinacionDeLaEsperanza)'
CONTEXTO = '(Coromoto OR Guanare OR peregrinación OR peregrinacion OR "María Corina" OR "Maria Corina")'

PLATAFORMAS = {
    "x": (
        collect_x,
        _ctx(
            "X",
            _terms(
                EVENTO,
                '("María Corina" OR "Maria Corina" OR MariaCorinaYA OR "@MariaCorinaYA")',
                '("Año Jubilar Coromotano" OR "Ano Jubilar Coromotano" OR "Jubileo Coromotano" OR "Año Jubilar")',
                'Coromoto',
                'Guanare',
                '("Misa de Guanare" OR "misa en Guanare")',
                f'Portuguesa {CONTEXTO}',
                f'"5 de diciembre" {CONTEXTO}',
                '(fe OR esperanza) (Coromoto OR Guanare OR peregrinación OR peregrinacion)',
            ),
        ),
    ),
    "news": (
        collect_news,
        _ctx(
            "Noticias",
            _terms(
                "María Corina Machado",
                "Peregrinación de la Esperanza",
                "Virgen de Coromoto",
                "Guanare",
                "Año Jubilar Coromotano",
                "Santuario Coromoto",
            ),
        ),
    ),
    "instagram": (
        collect_instagram,
        _ctx(
            "Instagram",
            _terms(
                "peregrinaciondelaesperanza",
                "virgendecoromoto",
                "coromoto",
                "guanare",
                "mariacorinamachado",
                "añojubilarcoromotano",
            ),
            _cuentas(
                "instagram",
                "mariacorinamachado", "ventevenezuela", "convzlacomando", "edmundogu",
                "eldiario", "impactove", "albertorodnews", "evtvmiami", "talcualdigital",
                "efectococuyo", "elpitazotv", "lapatilla", "ntn24", "vpitv",
            ),
        ),
    ),
    "tiktok": (
        collect_tiktok,
        _ctx(
            "TikTok",
            _terms(
                "Peregrinación de la Esperanza",
                "Virgen de Coromoto",
                "Guanare",
                "María Corina Machado",
            ),
            _cuentas("tiktok", "ventevenezuela_", "mariacorinaya_"),
        ),
    ),
    "youtube": (
        collect_youtube,
        _ctx(
            "YouTube",
            _terms("Peregrinación de la Esperanza"),
            [],
            figuras_nombres=[
                "Peregrinación de la Esperanza Guanare",
                "María Corina Machado Guanare",
                "Virgen de Coromoto peregrinación",
            ],
        ),
    ),
    "facebook": (
        collect_facebook,
        _ctx(
            "Facebook",
            _terms("Coromoto", "Guanare", "peregrinación", "peregrinacion", "María Corina", "Maria Corina", "Machado", "Jubilar", "Esperanza"),
            _cuentas(
                "facebook",
                "ventevenezuela", "eldiario", "impactovenezuela", "evtvmiami", "lapatilla",
                "efectococuyo", "ntn24",
            ),
        ),
    ),
}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="salida")
    ap.add_argument("--max-spend", type=float, default=25.0)
    ap.add_argument("--platforms", default="x,news,instagram,tiktok,youtube,facebook")
    args = ap.parse_args(argv)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    spend = SpendGuard(max_usd=args.max_spend)
    resumen: dict = {"since": SINCE.isoformat(), "until": UNTIL.isoformat(), "plataformas": {}}

    for name in [p.strip() for p in args.platforms.split(",") if p.strip()]:
        fn, ctx = PLATAFORMAS[name]
        cfg = RunConfig(campana_id=ctx.campana_id, since=SINCE, until=UNTIL, max_items_per_query=0, spend=spend)
        antes = spend.spent_usd
        try:
            recs = fn(ctx, cfg)
            with (out / f"{name}.jsonl").open("w", encoding="utf-8") as fh:
                for r in recs:
                    fh.write(json.dumps(asdict(r), ensure_ascii=False) + "\n")
            resumen["plataformas"][name] = {"filas": len(recs), "gasto_usd": round(spend.spent_usd - antes, 4)}
        except Exception as exc:  # seguir con las demás plataformas
            traceback.print_exc()
            resumen["plataformas"][name] = {"error": str(exc), "gasto_usd": round(spend.spent_usd - antes, 4)}
        print(name, json.dumps(resumen["plataformas"][name]), flush=True)

    resumen["gasto_total_usd"] = round(spend.spent_usd, 4)
    resumen["ledger"] = spend.ledger
    (out / "resumen.json").write_text(json.dumps(resumen, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
