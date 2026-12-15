const fs = require("fs");
const path = require("path");

// Read the Overpass input and prepare output settings
const inputPath = process.argv[2];
const outputPath = process.argv[3] || path.join(__dirname, "..", "data", "cdo-streets.json");
const roadTypes = new Set([
  "motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link",
  "secondary", "secondary_link", "tertiary", "tertiary_link", "unclassified",
  "residential", "living_street", "service", "road",
]);

if (!inputPath) {
  console.error("Usage: node scripts/import-cdo-streets.js <overpass-json> [output-json]");
  process.exit(1);
}

const source = JSON.parse(fs.readFileSync(path.resolve(inputPath), "utf8"));
if (!Array.isArray(source.elements)) throw new Error("Overpass response is missing its elements array.");

const groups = new Map();
const unnamedSegments = [];
let roadSegmentCount = 0;
let namedSegmentCount = 0;

// Group named ways and preserve unnamed ways as individual catalog entries
for (const way of source.elements) {
  const tags = way.tags || {};
  if (!roadTypes.has(tags.highway)) continue;
  roadSegmentCount += 1;
  if (!way.center) continue;
  if (!tags.name) {
    const name = `Unnamed ${tags.highway.replaceAll("_", " ")} road segment (OSM way ${way.id})`;
    const addressTags = new Map();
    const attributes = new Map();
    for (const [tag, value] of Object.entries(tags)) {
      if (tag === "highway") continue;
      const target = tag.startsWith("addr:") ? addressTags : attributes;
      target.set(tag, new Set([value]));
    }
    const center = { way_id: way.id, latitude: way.center.lat, longitude: way.center.lon };
    const address = valuesObject(addressTags);
    unnamedSegments.push({
      name,
      highway_types: [tags.highway],
      way_ids: [way.id],
      locations: [center],
      attributes: valuesObject(attributes),
      address_tags: address,
      latitude: center.latitude,
      longitude: center.longitude,
    });
    continue;
  }
  namedSegmentCount += 1;

  const name = tags.name.trim();
  const key = name.toLocaleLowerCase("en");
  let street = groups.get(key);
  if (!street) {
    street = {
      name,
      highway_types: new Set(),
      way_ids: [],
      locations: [],
      attributes: new Map(),
      address_tags: new Map(),
    };
    groups.set(key, street);
  }

  street.highway_types.add(tags.highway);
  street.way_ids.push(way.id);
  street.locations.push({ way_id: way.id, latitude: way.center.lat, longitude: way.center.lon });
  for (const [tag, value] of Object.entries(tags)) {
    if (tag === "name" || tag === "highway") continue;
    const target = tag.startsWith("addr:") ? street.address_tags : street.attributes;
    if (!target.has(tag)) target.set(tag, new Set());
    target.get(tag).add(value);
  }
}

function valuesObject(tags) {
  return Object.fromEntries([...tags.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, values]) => {
      const sorted = [...values].sort();
      return [key, sorted.length === 1 ? sorted[0] : sorted];
    }));
}
function singleValue(value) {
  if (Array.isArray(value)) return value.join("; ");
  return value || null;
}

// Normalize grouped ways and write the generated street catalog
const namedStreets = [...groups.values()]
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((street) => {
    const latitude = street.locations.reduce((sum, point) => sum + point.latitude, 0) / street.locations.length;
    const longitude = street.locations.reduce((sum, point) => sum + point.longitude, 0) / street.locations.length;
    const addressTags = valuesObject(street.address_tags);
    const houseNumber = singleValue(addressTags["addr:housenumber"]);
    const barangay = singleValue(addressTags["addr:suburb"]);
    const addressParts = [houseNumber, street.name, barangay, "Cagayan de Oro", "Northern Mindanao", "Philippines"].filter(Boolean);
    return {
      name: street.name,
      latitude,
      longitude,
      segment_count: street.locations.length,
      highway_types: [...street.highway_types].sort(),
      way_ids: street.way_ids,
      locations: street.locations,
      attributes: valuesObject(street.attributes),
      address: {
        house_number: houseNumber,
        barangay,
        city: "Cagayan de Oro",
        region: "Northern Mindanao",
        country: "Philippines",
        tags: addressTags,
        formatted: addressParts.join(", "),
      },
      is_named: true,
    };
  });
unnamedSegments.sort((a, b) => a.way_ids[0] - b.way_ids[0]);
const streets = [...namedStreets, ...unnamedSegments].map((street, index) => ({
  ...street,
  catalog_id: 100000000 + index,
  segment_count: street.segment_count || 1,
  address: {
    house_number: street.address?.house_number || null,
    barangay: street.address?.barangay || null,
    city: "Cagayan de Oro",
    region: "Northern Mindanao",
    country: "Philippines",
    tags: street.address?.tags || street.address_tags || {},
    formatted: street.address?.formatted || `${street.name} near ${street.latitude.toFixed(5)}, ${street.longitude.toFixed(5)}, Cagayan de Oro, Philippines`,
  },
  address_tags: undefined,
}));

fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
fs.writeFileSync(path.resolve(outputPath), `${JSON.stringify({
  source: "OpenStreetMap",
  boundary_relation_id: 2387482,
  generated_at: new Date().toISOString(),
  road_segment_count: roadSegmentCount,
  named_road_segment_count: namedSegmentCount,
  named_street_count: namedStreets.length,
  unnamed_segment_count: unnamedSegments.length,
  street_count: streets.length,
  streets,
}, null, 2)}\n`);
console.log(`Imported ${namedStreets.length} named streets and ${unnamedSegments.length} unnamed road segments.`);
