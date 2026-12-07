const sampleDatabase = db.getSiblingDB("floodflow_cdo");
const suffix = (index) => String(index + 1).padStart(2, "0");

const areas = Array.from({ length: 10 }, (_, index) => ({
  _id: `A${suffix(index)}`,
  name: index === 0 ? "Carmen" : `Sample Area ${suffix(index)}`,
  active: true,
}));

const users = Array.from({ length: 10 }, (_, index) => ({
  _id: `U${suffix(index)}`,
  name: `Test User ${suffix(index)}`,
  email: `u${suffix(index)}@example.test`,
  role: "admin",
  area_id: `A${suffix(index)}`,
}));

const streets = Array.from({ length: 10 }, (_, index) => ({
  _id: `S${suffix(index)}`,
  name: `Test Street ${suffix(index)}`,
  area_id: `A${suffix(index)}`,
}));

const reports = Array.from({ length: 10 }, (_, index) => ({
  _id: `R${suffix(index)}`,
  user_id: `U${suffix(index)}`,
  street_id: `S${suffix(index)}`,
  description: `Test flood ${suffix(index)}`,
  severity: "moderate",
  status: "pending",
}));

const advisories = Array.from({ length: 10 }, (_, index) => ({
  _id: `AD${suffix(index)}`,
  author_id: `U${suffix(index)}`,
  area_id: `A${suffix(index)}`,
  message: `Avoid floodwater ${suffix(index)}`,
  status: "published",
}));

const assistanceRequests = Array.from({ length: 10 }, (_, index) => ({
  _id: `AR${suffix(index)}`,
  user_id: `U${suffix(index)}`,
  street_id: `S${suffix(index)}`,
  description: `Test help ${suffix(index)}`,
  status: "pending",
}));

const notifications = Array.from({ length: 10 }, (_, index) => ({
  _id: `N${suffix(index)}`,
  user_id: `U${suffix(index)}`,
  message: `Test update ${suffix(index)}`,
  is_read: false,
}));

const collections = {
  coverage_areas: areas,
  users,
  streets,
  reports,
  advisories,
  assistance_requests: assistanceRequests,
  notifications,
};

for (const [collectionName, documents] of Object.entries(collections)) {
  const collection = sampleDatabase.getCollection(collectionName);
  collection.bulkWrite(
    documents.map((document) => ({
      replaceOne: {
        filter: { _id: document._id },
        replacement: document,
        upsert: true,
      },
    })),
    { ordered: true },
  );
  print(`${collectionName}: seeded ${documents.length} documents`);
}
