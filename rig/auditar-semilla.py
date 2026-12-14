#!/usr/bin/env python3
"""Inventario de datos de ejemplo que siguen en una base real. Solo lectura.

Compara cada fila de supabase/seed/*.json con la misma fila (por id) en la base y lista
las columnas cuyo valor sigue idéntico al de la semilla: esos valores nunca los escribió
la ingesta, así que son inventados. Solo mira campañas reales (es_demo = false) y las
tablas de organización (organizaciones, personas, figuras).

Uso: SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... python3 rig/auditar-semilla.py [salida.json]
"""
from __future__ import annotations

import glob
import json
import os
import sys
import urllib.parse
import urllib.request

URL = os.environ["SUPABASE_URL"].rstrip("/")
KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
RAIZ = os.environ.get("SEMILLA_DIR") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "supabase", "seed")
TABLAS_ORG = {"organizaciones", "personas", "figuras", "borradores"}


def get(tabla: str, params: dict[str, str]) -> list[dict]:
    q = urllib.parse.urlencode(params)
    req = urllib.request.Request(f"{URL}/rest/v1/{tabla}?{q}", headers={"apikey": KEY, "Authorization": f"Bearer {KEY}"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def main() -> None:
    reales = {c["id"] for c in get("campanas", {"select": "id", "es_demo": "eq.false"})}
    informe: dict[str, dict] = {"campanas_reales": sorted(reales), "tablas": {}}
    for ruta in sorted(glob.glob(os.path.join(RAIZ, "*.json"))):
        tabla = os.path.basename(ruta)[:-5]
        semilla = [f for f in json.load(open(ruta, encoding="utf-8")) if isinstance(f, dict) and f.get("id")]
        if tabla == "campanas":
            semilla = [f for f in semilla if f["id"] in reales]
        elif tabla not in TABLAS_ORG:
            semilla = [f for f in semilla if f.get("campana_id") in reales]
        if not semilla:
            continue
        ids = [f["id"] for f in semilla]
        en_base: dict[str, dict] = {}
        for i in range(0, len(ids), 100):
            lote = ",".join(f'"{x}"' for x in ids[i : i + 100])
            for fila in get(tabla, {"select": "*", "id": f"in.({lote})"}):
                en_base[fila["id"]] = fila
        filas = []
        for f in semilla:
            b = en_base.get(f["id"])
            if b is None:
                continue
            iguales = sorted(k for k, v in f.items() if k not in ("id", "campana_id", "orden") and k in b and b[k] == v and v not in (None, "", [], {}))
            distintas = sorted(k for k, v in f.items() if k in b and b[k] != v)
            filas.append({"id": f["id"], "iguales_a_semilla": iguales, "cambiadas_por_la_ingesta": distintas})
        informe["tablas"][tabla] = {"en_semilla": len(semilla), "siguen_en_base": len(filas), "filas": filas}
    salida = sys.argv[1] if len(sys.argv) > 1 else "auditoria-semilla.json"
    json.dump(informe, open(salida, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    for t, d in informe["tablas"].items():
        print(f"{t}: {d['siguen_en_base']} de {d['en_semilla']} filas de ejemplo siguen en la base")
        for f in d["filas"]:
            if f["iguales_a_semilla"]:
                print(f"   {f['id']}: {', '.join(f['iguales_a_semilla'])}")
    print(f"Detalle en {salida}")


if __name__ == "__main__":
    main()
