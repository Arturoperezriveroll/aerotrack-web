"""Export validated Mexican aerodromes from a local airports.db to GeoJSON."""

from __future__ import annotations

import argparse
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path


MEXICO_BOUNDS = {
    "min_lat": 14.0,
    "max_lat": 33.0,
    "min_lon": -119.0,
    "max_lon": -86.0,
}

METERS_TO_FEET = 3.280839895

# Values validated against the supplied Mexico AIP take precedence over the
# older local airports.db snapshot.
AIP_OVERRIDES = {
    "MMPQ": {
        "properties": {
            "name": "Aeropuerto de Palenque",
            "municipality": "Palenque",
            "state": "Chiapas",
            "elev_m": 50.29,
            "elev_ft": 165,
            "operator": "Grupo Aeroportuario Olmeca-Maya-Mexica",
            "ops_hours": "1300/0100 UTC",
            "fuel_types": "JET A-1",
            "rwy_primary": "10/28",
            "rwy_count": 1,
            "rwy_surface": "ASPH",
            "tower_frequency": "118.75 MHz",
            "traffic": "IFR/VFR",
            "procedures": "SID PQE2A/PQE2B; VOR RWY 10/28",
            "data_source": "AIP Mexico AD 2 MMPQ",
            "last_updated": "2026-03-19",
        },
        "coordinates": [-92.01559025, 17.53301544],
    }
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("database", type=Path, help="Path to airports.db")
    parser.add_argument("output", type=Path, help="Destination GeoJSON file")
    return parser.parse_args()


def clean(value):
    return value.strip() if isinstance(value, str) else value


def main() -> None:
    args = parse_args()
    connection = sqlite3.connect(args.database)
    connection.row_factory = sqlite3.Row
    rows = connection.execute(
        """
        SELECT icao, iata, name, country, municipality, State AS state,
               elev_ft, lat, lon, type, operator, ops_hours, fuel_types,
               rwy_primary, rwy_count, rwy_surface, has_ils, has_rnav,
               data_source, last_updated
          FROM airports
         WHERE (country = 'MX' OR icao LIKE 'MM%')
         ORDER BY icao
        """
    ).fetchall()
    connection.close()

    features = []
    excluded = []
    for row in rows:
        lat = float(row["lat"])
        lon = float(row["lon"])
        valid = (
            MEXICO_BOUNDS["min_lat"] <= lat <= MEXICO_BOUNDS["max_lat"]
            and MEXICO_BOUNDS["min_lon"] <= lon <= MEXICO_BOUNDS["max_lon"]
        )
        if not valid:
            excluded.append({"icao": row["icao"], "lat": lat, "lon": lon})
            continue

        properties = {
            key: clean(row[key])
            for key in row.keys()
            if key not in {"lat", "lon"}
        }
        # Despite its legacy name, airports.db stores this column in metres.
        elevation_m = properties.pop("elev_ft", None)
        if elevation_m is not None:
            elevation_m = float(elevation_m)
            properties["elev_m"] = elevation_m
            properties["elev_ft"] = round(elevation_m * METERS_TO_FEET)
        properties["data_source"] = properties["data_source"] or "local airports.db"
        override = AIP_OVERRIDES.get(str(row["icao"]).upper())
        if override:
            properties.update(override["properties"])
            lon, lat = override["coordinates"]
        features.append(
            {
                "type": "Feature",
                "properties": properties,
                "geometry": {"type": "Point", "coordinates": [lon, lat]},
            }
        )

    reference_file = Path(__file__).resolve().parents[1] / "reference" / "mexico-international-airports.json"
    references = json.loads(reference_file.read_text(encoding="utf-8"))
    existing_codes = {feature["properties"]["icao"] for feature in features}
    added_codes = []
    for feature in references["additions"]:
        code = feature["properties"]["icao"]
        if code not in existing_codes:
            features.append(feature)
            added_codes.append(code)
            existing_codes.add(code)
    recovered = [record for record in excluded if record["icao"] in added_codes]
    excluded = [record for record in excluded if record["icao"] not in added_codes]

    collection = {
        "type": "FeatureCollection",
        "metadata": {
            "title": "Mexican aerodromes from local airports.db and reference additions",
            "generated_utc": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
            "record_count": len(features),
            "reference_additions": added_codes,
            "excluded_records": excluded,
            "recovered_records": recovered,
            "notice": "Local database snapshot. Verify against the current Mexico AIP before operational use.",
        },
        "features": features,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(collection, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Exported {len(features)} aerodromes; excluded {len(excluded)} invalid record(s).")


if __name__ == "__main__":
    main()
