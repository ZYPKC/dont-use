# KC speed limit data

KCSpeed.bin contains a Kansas City area extract derived from © OpenStreetMap contributors, licensed under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The database remains available under that license. See [OpenStreetMap copyright](https://www.openstreetmap.org/copyright).

The source files are Geofabrik's 2026-12-16 [Kansas](https://download.geofabrik.de/north-america/us/kansas.html) and [Missouri](https://download.geofabrik.de/north-america/us/missouri.html) OpenStreetMap extracts. To refresh, install osm-pbf-parser in your Node environment, then run from the repository root

    node ios/build-speed-data.cjs kansas.osm.pbf missouri.osm.pbf

Update the date in Settings and this notice after regeneration. The index keeps the general signed mph tags and nearby unmarked roads for disambiguation. There is no guarantee of coverage or accuracy. Always follow signs.

The file starts with a little-endian 32-bit cell count, then sorted 12-byte records with a signed cell ID, byte offset, and segment count. Each 17-byte segment contains two latitude/longitude pairs in signed 32-bit microdegrees followed by one byte for mph. Zero indicates an unknown limit.

