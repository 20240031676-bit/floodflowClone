function defaultStreets(osmStreetCatalog) {
  const createdAt = new Date().toISOString();
  const streets = [
    { id: 1, name: "Villarin Street", coverage_area_id: 1, latitude: 8.4834, longitude: 124.6431, connected_street_ids: [], is_active: true, created_at: createdAt, flood_status: null },
    { id: 2, name: "Max Suniel Street", coverage_area_id: 2, latitude: 8.4819, longitude: 124.6493, connected_street_ids: [], is_active: true, created_at: createdAt, flood_status: null },
    { id: 3, name: "MacArthur Street", coverage_area_id: null, latitude: null, longitude: null, connected_street_ids: [], is_active: true, created_at: createdAt, flood_status: null },
  ];

  for (const road of osmStreetCatalog.streets) {
    const existing = streets.find((street) => street.name.toLocaleLowerCase("en") === road.name.toLocaleLowerCase("en"));
    const imported = {
      id: existing?.id ?? road.catalog_id,
      name: road.name,
      coverage_area_id: existing?.coverage_area_id ?? null,
      latitude: road.latitude,
      longitude: road.longitude,
      segment_count: road.segment_count,
      highway_types: road.highway_types,
      way_ids: road.way_ids,
      locations: road.locations,
      attributes: road.attributes,
      address: road.address,
      osm_source: "OpenStreetMap",
      catalog_id: road.catalog_id,
      connected_street_ids: existing?.connected_street_ids ?? [],
      is_active: existing?.is_active ?? true,
      created_at: existing?.created_at ?? osmStreetCatalog.generated_at,
      flood_status: null,
    };
    if (existing) Object.assign(existing, imported);
    else streets.push(imported);
  }
  return streets;
}

module.exports = defaultStreets;
