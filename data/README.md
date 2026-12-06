# Cagayan de Oro street data

`cdo-streets.json` is derived from OpenStreetMap ways inside the Cagayan de Oro administrative boundary (relation 2387482). The snapshot contains 11,299 mapped road segments: 1,961 named segments grouped into 859 named streets, plus 9,338 individually addressable unnamed segments (10,197 catalog entries). It includes drivable highway classes, groups named road segments by their OSM `name` tag, and keeps unnamed road segments addressable by their OSM way id and coordinates. The imported attributes and address tags are those present in OSM; missing house numbers and barangays are left empty rather than inferred. The catalog is not a turn-by-turn routing graph and does not assign barangay boundaries where OSM does not provide them.

The data is licensed under the Open Database License (ODbL). Map and data attribution: OpenStreetMap contributors, https://www.openstreetmap.org/copyright.

To regenerate the derived file, download an Overpass JSON response for relation 2387482 containing highway ways with `out center tags`, then run:

```sh
node scripts/import-cdo-streets.js /path/to/overpass-response.json
```

The source snapshot represents data available on November 24, 2026.
